// Writes all changes of a TypeScript module into its code, so that one build holds them all.
//
// Stryker makes the changes, each behind a condition: `active("1") ? a - b : a + b`. The compiler does not see through such a
// condition, for example that a value cannot be undefined after `if (!value) return`. Then it would write other Lua code than for
// the real module. So this file brings each change into a form that keeps the types of the original code:
//
//   (__changes("1", a - b), a + b)                                          an expression has the type of its last part
//   if (false) { __change("2"); } else { the original statements }          the compiler ignores what follows from `if (false)`
//
// The plugin in lua-switch.ts turns them into the real conditions.
import { Instrumenter } from "@stryker-mutator/instrumenter";
import ts from "typescript";

export const CHANGES = "__changes";
export const CHANGE = "__change";
const CAST = "__cast";
const CASTS = new RegExp(`\\b${CAST}(\\d+)\\b`, "g");

/** A position in the original code. Lines and columns start at 1, as in the reports of Stryker. */
export interface Position {
  line: number;
  column: number;
}

export interface Change {
  id: string;
  mutatorName: string;
  /** The new code for the location. */
  replacement: string;
  location: { start: Position; end: Position };
}

export interface Instrumented {
  changes: Change[];
  /** Returns the code with all changes except those with the given ids. */
  write: (leftOut: ReadonlySet<string>) => string;
}

const parse = (code: string): ts.SourceFile => ts.createSourceFile("module.ts", code, ts.ScriptTarget.ESNext, true);

/** Stryker makes no change inside of `value as Type`. So this replaces it by a call, `__cast0(value)`. */
function hideCasts(source: string) {
  const file = parse(source);
  const types: string[] = [];
  // Which part of the new code is a copy of which part of the source.
  const copies: { from: number; to: number; length: number }[] = [];
  let code = "";
  let copied = 0;
  const copyUntil = (end: number) => {
    copies.push({ from: copied, to: code.length, length: end - copied });
    code += source.slice(copied, end);
    copied = end;
  };
  const visit = (node: ts.Node): void => {
    if (!ts.isAsExpression(node)) {
      ts.forEachChild(node, visit);
      return;
    }
    copyUntil(node.getStart(file));
    code += `${CAST}${types.push(node.type.getText(file)) - 1}(`;
    visit(node.expression);
    copyUntil(node.expression.end);
    code += ")";
    copied = node.end;
  };
  visit(file);
  copyUntil(source.length);

  const hidden = parse(code);
  // Stryker counts lines from 0 here.
  const toOriginal = ({ line, column }: Position): Position => {
    const position = hidden.getPositionOfLineAndCharacter(line, column);
    // The first copy starts at 0, and the others follow in the order of the code.
    const copy = copies.reduce((last, next) => (next.to <= position ? next : last));
    const original = file.getLineAndCharacterOfPosition(copy.from + Math.min(position - copy.to, copy.length));
    return { line: original.line + 1, column: original.character + 1 };
  };
  return { code, types, toOriginal };
}

/** Fails when a new version of Stryker writes other code than this file expects. */
function expectNode<Kind extends ts.Node>(node: ts.Node | undefined, is: (node: ts.Node) => node is Kind): Kind {
  if (node && is(node)) return node;
  throw new Error(`Stryker wrote code that this tool does not know: ${node?.getText()}`);
}

export function skipParentheses(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ? skipParentheses(node.expression) : node;
}

const calledName = (node: ts.Node): string | undefined =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) ? node.expression.text : undefined;

/** Returns the id in `stryMutAct_9fa48("1")`, the condition of Stryker. */
const idOfCondition = (node: ts.Node): string | undefined =>
  ts.isCallExpression(node) && calledName(node)?.startsWith("stryMutAct_")
    ? expectNode(node.arguments[0], ts.isStringLiteral).text
    : undefined;

/** Returns the statements of `(() => { … })()`, or none for another expression. */
function statementsOfCall(node: ts.Expression): readonly ts.Statement[] {
  if (!ts.isCallExpression(node) || !ts.isParenthesizedExpression(node.expression)) return [];
  const wrapper = node.expression.expression;
  return ts.isArrowFunction(wrapper) && ts.isBlock(wrapper.body) ? wrapper.body.statements : [];
}

/** `const f = (() => { const f = () => 1; return f; })()` hides the type of `f`. Stryker writes it to give a function a name. */
function withoutName(node: ts.Expression): ts.Expression {
  const [first, second, ...more] = statementsOfCall(node);
  if (!first || !ts.isVariableStatement(first) || !second || !ts.isReturnStatement(second) || more.length > 0) {
    return node;
  }
  const [declaration] = first.declarationList.declarations;
  const named = declaration?.initializer;
  return named && ts.isArrowFunction(named) && second.expression?.getText() === declaration.name.getText()
    ? named
    : node;
}

const isLiteral = (node: ts.Expression): boolean =>
  ts.isLiteralExpression(node) ||
  ts.isTemplateExpression(node) ||
  ts.isObjectLiteralExpression(node) ||
  ts.isArrayLiteralExpression(node) ||
  node.kind === ts.SyntaxKind.TrueKeyword ||
  node.kind === ts.SyntaxKind.FalseKeyword;

/** Whether a cast to `const` around the node reaches the literals in it. */
const passesCast = (node: ts.Node): boolean =>
  ts.isObjectLiteralExpression(node) ||
  ts.isPropertyAssignment(node) ||
  ts.isArrayLiteralExpression(node) ||
  ts.isParenthesizedExpression(node);

interface Changed {
  id: string;
  changed: ts.Expression;
}

/** Splits an expression with the conditions of Stryker into the changes and the original. */
function splitExpression(node: ts.Expression): { changes: Changed[]; original: ts.Expression } {
  const changes: Changed[] = [];
  let rest = node;
  while (ts.isConditionalExpression(rest)) {
    const id = idOfCondition(rest.condition);
    if (id === undefined) break;
    changes.push({ id, changed: rest.whenTrue });
    rest = skipParentheses(rest.whenFalse);
  }
  // `(stryCov_9fa48("1"), the original)`
  const { right } = expectNode(rest, ts.isBinaryExpression);
  return { changes, original: withoutName(skipParentheses(right)) };
}

const { factory } = ts;
const call = (name: string, values: ts.Expression[]) =>
  factory.createCallExpression(factory.createIdentifier(name), undefined, values);

const cast = (expression: ts.Expression, type: string) =>
  factory.createAsExpression(factory.createParenthesizedExpression(expression), factory.createTypeReferenceNode(type));

function joinExpression(changes: Changed[], original: ts.Expression): ts.Expression {
  const values = changes.flatMap(({ id, changed }) => [factory.createStringLiteral(id), changed]);
  const joined = values.length === 0 ? original : factory.createComma(call(CHANGES, values), original);
  return factory.createParenthesizedExpression(joined);
}

/** Stryker puts its own functions at the top. */
const isOfStryker = (statement: ts.Statement) =>
  ts.isFunctionDeclaration(statement)
    ? /^stry\w+_9fa48$/.test(statement.name?.text ?? "")
    : ts.isExpressionStatement(statement) && calledName(statement.expression) === "stryNS_9fa48";

/** Brings the output of Stryker into our form, see above, and brings the casts back. Each id gets the prefix. */
function rewrite(code: string, types: string[], prefix: string, leftOut: ReadonlySet<string>): string {
  const transform: ts.TransformerFactory<ts.SourceFile> = (context) => {
    const visitExpression = (node: ts.Expression, fixed?: string): ts.Expression =>
      ts.visitNode(node, (child) => visit(child, fixed), ts.isExpression);
    const visitStatements = (statements: readonly ts.Statement[]): ts.Statement[] =>
      statements.map((statement) => ts.visitNode(statement, (child) => visit(child), ts.isStatement));
    const visitChanges = (changes: Changed[]): Changed[] =>
      changes
        .filter(({ id }) => !leftOut.has(prefix + id))
        .map(({ id, changed }) => ({ id: prefix + id, changed: visitExpression(changed) }));

    // `fixed` is the cast to `const` around the node. It reaches the literals in a literal, but not through our form.
    const rewriteExpression = (node: ts.ConditionalExpression, fixed: string | undefined): ts.Expression => {
      const { changes, original } = splitExpression(node);
      const result = visitExpression(original, fixed);
      return joinExpression(
        visitChanges(changes),
        fixed !== undefined && isLiteral(original) ? cast(result, fixed) : result,
      );
    };

    // The compiler knows the type after `typeof value === "string"` only when the text stands directly there.
    const rewriteTypeof = (node: ts.BinaryExpression, text: ts.ConditionalExpression): ts.Expression => {
      const { changes, original } = splitExpression(text);
      const compare = (value: ts.Expression) =>
        factory.createBinaryExpression(visitExpression(node.left), node.operatorToken, value);
      return joinExpression(
        visitChanges(changes).map(({ id, changed }) => ({ id, changed: compare(changed) })),
        compare(original),
      );
    };

    const rewriteStatement = (node: ts.Statement): ts.Statement => {
      const id = ts.isIfStatement(node) ? idOfCondition(node.expression) : undefined;
      if (id === undefined || !ts.isIfStatement(node)) {
        // `{ stryCov_9fa48("1"); the original }`
        return factory.createBlock(visitStatements(expectNode(node, ts.isBlock).statements.slice(1)));
      }
      const rest = rewriteStatement(expectNode(node.elseStatement, ts.isStatement));
      if (leftOut.has(prefix + id)) return rest;
      const marker = factory.createExpressionStatement(call(CHANGE, [factory.createStringLiteral(prefix + id)]));
      const changed = visitStatements(expectNode(node.thenStatement, ts.isBlock).statements);
      return factory.createIfStatement(
        factory.createFalse(),
        factory.createBlock([marker, ...changed]),
        ts.isBlock(rest) ? rest : factory.createBlock([rest]),
      );
    };

    // TypeScriptToLua writes `else if` itself and does not ask lua-switch.ts, so the condition of a change there would stay false.
    const rewriteElse = (node: ts.IfStatement, change: ts.Statement): ts.Statement =>
      factory.updateIfStatement(
        node,
        visitExpression(node.expression),
        ts.visitNode(node.thenStatement, (child) => visit(child), ts.isStatement),
        factory.createBlock([rewriteStatement(change)]),
      );

    const visit = (node: ts.Node, fixed?: string): ts.Node => {
      if (ts.isConditionalExpression(node) && idOfCondition(node.condition) !== undefined) {
        return rewriteExpression(node, fixed);
      }
      if (ts.isBinaryExpression(node) && ts.isTypeOfExpression(node.left)) {
        const right = skipParentheses(node.right);
        if (ts.isConditionalExpression(right) && idOfCondition(right.condition) !== undefined) {
          return rewriteTypeof(node, right);
        }
      }
      if (ts.isIfStatement(node)) {
        if (idOfCondition(node.expression) !== undefined) return rewriteStatement(node);
        const { elseStatement: last } = node;
        if (last && ts.isIfStatement(last) && idOfCondition(last.expression) !== undefined)
          return rewriteElse(node, last);
      }
      const name = calledName(node);
      if (ts.isCallExpression(node) && name?.startsWith(CAST)) {
        const isFixed = types[Number(name.slice(CAST.length))] === "const";
        return cast(visitExpression(expectNode(node.arguments[0], ts.isExpression), isFixed ? name : undefined), name);
      }
      const inner = passesCast(node) ? fixed : undefined;
      return ts.visitEachChild(node, (child) => visit(child, inner), context);
    };

    return (root) =>
      factory.updateSourceFile(root, visitStatements(root.statements.filter((statement) => !isOfStryker(statement))));
  };

  const { transformed } = ts.transform(parse(code), [transform]);
  const printer = ts.createPrinter();
  return transformed
    .map((file) => printer.printFile(file))
    .join("")
    .replaceAll(CASTS, (name, index: string) => {
      const type = types[Number(index)];
      if (type === undefined)
        throw new Error(`The module uses the name ${name}, which stands for a cast here. Rename it`);
      return type;
    });
}

/** Brings the casts back into the new code of a change. */
function showCasts(replacement: string, types: string[]): string {
  if (!replacement.includes(CAST)) return replacement;
  const code = rewrite(`(${replacement})`, types, "", new Set()).trim();
  return code.slice(1, code.lastIndexOf(")"));
}

/** The mod never uses this text, see `Nothing` in src/scripts/entity_kinds.ts. It only tells readers of the code why nothing happens. */
const EXPLANATION = "nothing_because";

/** Returns a function that tells whether a change only replaces a text of an explanation. */
function findExplanations(source: string): (change: Change) => boolean {
  const file = parse(source);
  const texts = new Set<number>();
  const visit = (node: ts.Node, isExplanation: boolean): void => {
    if (isExplanation && ts.isStringLiteralLike(node)) texts.add(node.getStart(file));
    const isInside =
      ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === EXPLANATION
        ? true
        : isExplanation && (ts.isBinaryExpression(node) || ts.isParenthesizedExpression(node));
    ts.forEachChild(node, (child) => visit(child, isInside));
  };
  visit(file, false);
  return ({ mutatorName, location: { start } }) =>
    mutatorName === "StringLiteral" && texts.has(file.getPositionOfLineAndCharacter(start.line - 1, start.column - 1));
}

const ignore = () => {};
const LOGGER = {
  isTraceEnabled: () => false,
  isDebugEnabled: () => false,
  isInfoEnabled: () => false,
  isWarnEnabled: () => false,
  isErrorEnabled: () => false,
  isFatalEnabled: () => false,
  trace: ignore,
  debug: ignore,
  info: ignore,
  warn: ignore,
  error: ignore,
  fatal: ignore,
};

/** The ids of the changes start with the prefix, so that a build can hold the changes of several modules. */
export async function instrument(source: string, prefix = ""): Promise<Instrumented> {
  const { code, types, toOriginal } = hideCasts(source);
  const { files, mutants } = await new Instrumenter(LOGGER).instrument(
    [{ name: "module.ts", mutate: true, content: code }],
    { plugins: null, legacyDecorators: false, ignorers: [], excludedMutations: [] },
  );

  const all = mutants.map(({ id, mutatorName, replacement, location, statusReason }) => {
    const [start, end] = [toOriginal(location.start), toOriginal(location.end)];
    if (statusReason !== undefined) {
      throw new Error(
        `line ${start.line}: a comment turns off a change (${statusReason}). Remove it, because it would hide a survivor.`,
      );
    }
    return { id: prefix + id, mutatorName, replacement: showCasts(replacement, types), location: { start, end } };
  });
  const isExplanation = findExplanations(source);
  const changes = all.filter((change) => !isExplanation(change));
  const explanations = all.filter(isExplanation).map(({ id }) => id);
  // The changed code has errors that say nothing about the module, for example an operator that does not fit the types.
  const write = (leftOut: ReadonlySet<string>) =>
    `// @ts-nocheck\n${files.map(({ content }) => rewrite(content, types, prefix, new Set([...leftOut, ...explanations]))).join("")}`;
  return { changes, write };
}
