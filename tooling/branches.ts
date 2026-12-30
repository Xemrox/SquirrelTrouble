// Finds the conditions in the TypeScript code in src/scripts/, and reports which of their outcomes happened in the tests.
//
// The list comes from the code and not from the test run, so code that no test calls stays visible.
// branch-recorder.ts makes the built mod record the outcomes. docs/quality-gates.md explains what counts.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { listCode } from "./build-mod.ts";
import { parse } from "./functions.ts";

export interface Condition {
  /** Relative to the root of the repository. */
  file: string;
  /** Lines start at 1. */
  line: number;
  /** The code on one line, shortened when it is long. */
  text: string;
  /** The second outcome of `??`, `??=` and `?.` is nil, and that of all others is false, which includes nil. */
  second: "false" | "nil";
  /** The keys under which the game records that the value was true, or not nil, and the opposite. */
  outcomes: [string, string];
  /** `a` in `a ||= b`. Lua assigns to it, so the recorder cannot put it into a call. */
  assigned: boolean;
}

export interface Module {
  file: string;
  code: string;
  conditions: Condition[];
}

/**
 * Goes in front of the code of each stage, because data.lua loads modules of src/scripts/ too. On one line, so that all line
 * numbers stay the same. Each function returns the value as it is, but only the first one, like `and`, `or` and `if`.
 */
export const RECORDER =
  "__branches = __branches or {} " +
  "function __condition(yes, no, value) __branches[value and yes or no] = true return value end " +
  "function __present(yes, no, value) __branches[value ~= nil and yes or no] = true return value end ";

/** Goes at the end of the list of the tests. Writes one outcome per line. */
const WRITER = `
after_all(function()
  local outcomes = {}
  for outcome in pairs(__branches) do outcomes[#outcomes + 1] = outcome end
  helpers.write_file("branches.txt", table.concat(outcomes, "\\n"))
end)
`;

const STAGES = ["settings", "data", "control"].flatMap((stage) =>
  ["", "-updates", "-final-fixes"].map((step) => `${stage}${step}.lua`),
);

const LOGICAL = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken]);
const LOGICAL_ASSIGNMENT = new Set([
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);
const CONSTANTS = new Set([
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NullKeyword,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
]);

export const isLogicalAssignment = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && LOGICAL_ASSIGNMENT.has(node.operatorToken.kind);

type Found = { node: ts.Expression; second: Condition["second"] };

function conditionOfOperator({ operatorToken: { kind }, left }: ts.BinaryExpression): Found | undefined {
  if (kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.QuestionQuestionEqualsToken)
    return { node: left, second: "nil" };
  return LOGICAL.has(kind) || LOGICAL_ASSIGNMENT.has(kind) ? { node: left, second: "false" } : undefined;
}

/** Returns the condition that decides what the node does. */
function conditionOf(node: ts.Node): Found | undefined {
  if (ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node))
    return { node: node.expression, second: "false" };
  if (ts.isForStatement(node)) return node.condition && { node: node.condition, second: "false" };
  if (ts.isConditionalExpression(node)) return { node: node.condition, second: "false" };
  if (ts.isBinaryExpression(node)) return conditionOfOperator(node);
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
    return node.questionDotToken && { node: node.expression, second: "nil" };
  // Not for `a.b?.()`: TypeScriptToLua reads `a` and `b` one by one there, to pass `a` along.
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression))
    return node.questionDotToken && { node: node.expression, second: "nil" };
  return undefined;
}

/** A constant such as in `while (true)` has only one outcome. */
const isConstant = (node: ts.Expression): boolean =>
  ts.isParenthesizedExpression(node) ? isConstant(node.expression) : CONSTANTS.has(node.kind);

function shorten(code: string): string {
  const text = code.replaceAll(/\s+/g, " ");
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/** Returns the conditions in the order of the code, an outer one before those inside of it. */
export function findConditions(file: string, source: ts.SourceFile): Map<ts.Node, Condition> {
  const conditions = new Map<ts.Node, Condition>();
  const visit = (parent: ts.Node): void => {
    const found = conditionOf(parent);
    if (found && !isConstant(found.node)) {
      const { node, second } = found;
      const key = `${file}#${conditions.size + 1}`;
      conditions.set(node, {
        file,
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        text: shorten(node.getText(source)),
        second,
        outcomes: [`${key}+`, `${key}-`],
        assigned: isLogicalAssignment(parent),
      });
    }
    ts.forEachChild(parent, visit);
  };
  visit(source);
  return conditions;
}

/** Reads all modules in src/scripts/. */
export const readModules = (root: string): Module[] =>
  listCode(path.join(root, "src/scripts")).map((name) => {
    const file = `src/scripts/${name}`;
    const code = fs.readFileSync(path.join(root, file), "utf8");
    return { file, code, conditions: [...findConditions(file, parse(file, code)).values()] };
  });

/** Makes a mod that was built with branch-recorder.ts record the outcomes, and write them after the tests. */
export function addRecorder(built: string): void {
  for (const stage of STAGES.map((name) => path.join(built, name)).filter((file) => fs.existsSync(file)))
    fs.writeFileSync(stage, RECORDER + fs.readFileSync(stage, "utf8"));
  fs.appendFileSync(path.join(built, "scripts/tests.lua"), WRITER);
}

/** Returns a message for each condition that the built mod does not record. In the report, it would look as if no test reached it. */
export function findUnrecorded(modules: Module[], built: string): string[] {
  return modules.flatMap(({ file, conditions }) => {
    const lua = fs.readFileSync(path.join(built, file.replace(/^src\/(.*)\.ts$/, "$1.lua")), "utf8");
    return conditions
      .filter(({ outcomes: [first] }) => !lua.includes(`"${first}"`))
      .map(({ line, text }) => `${file}:${line}: ${text}`);
  });
}

function describeMissing({ second, outcomes }: Condition, happened: Set<string>): string | undefined {
  const [first, opposite] = outcomes.map((outcome) => happened.has(outcome));
  if (first && opposite) return undefined;
  if (!first && !opposite) return "never reached";
  if (first) return `never ${second}`;
  return second === "nil" ? "always nil" : "never true";
}

export interface Report {
  /** A record in the lcov format for each module with conditions, with a row for both outcomes of each one. */
  lcov: string;
  /** For the terminal: the outcomes that never happened. */
  summary: string;
}

/** `happened` holds the keys of the outcomes that the game recorded. */
export function report(modules: Module[], happened: Set<string>): Report {
  const conditions = modules.flatMap((module) => module.conditions);
  const taken = conditions.flatMap(({ outcomes }) => outcomes).filter((outcome) => happened.has(outcome)).length;
  const missing = conditions.flatMap((condition) => {
    const problem = describeMissing(condition, happened);
    return problem ? [`${condition.file}:${condition.line}: ${problem}: ${condition.text}`] : [];
  });
  const records = modules
    .filter((module) => module.conditions.length > 0)
    .map(({ file, conditions: own }) => {
      const rows = own.flatMap(({ line, outcomes }, index) =>
        outcomes.map((outcome, branch) => `BRDA:${line},${index + 1},${branch},${happened.has(outcome) ? 1 : 0}\n`),
      );
      return `SF:${file}\n${rows.join("")}end_of_record\n`;
    });
  const total = `Conditions: ${taken} of ${conditions.length * 2} outcomes happened in the tests.`;
  return { lcov: records.join(""), summary: [...missing, total].join("\n") };
}
