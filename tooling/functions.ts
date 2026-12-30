// Finds the functions in TypeScript or JavaScript code, and counts their branches. The CRAP check of both uses this.
import ts from "typescript";

const LOOPS_AND_CONDITIONS = new Set([
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.CatchClause,
  ts.SyntaxKind.CaseClause,
]);
const LOGICAL_OPERATORS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

export type FunctionNode = ts.FunctionLikeDeclaration & { body: ts.Node };

export interface FoundFunction {
  node: FunctionNode;
  name: string;
  /** The cyclomatic complexity: 1, and 1 more for each branch. Those of inner functions do not count. */
  complexity: number;
}

export interface MeasuredFunction {
  file: string;
  name: string;
  complexity: number;
  /** The first and the last line. Lines start at 1. */
  start: number;
  end: number;
}

export const parse = (file: string, code: string): ts.SourceFile =>
  ts.createSourceFile(file, code, ts.ScriptTarget.ESNext, true);

/** An overload or an abstract method has no body, so it is no function that can run. */
const isFunction = (node: ts.Node): node is FunctionNode =>
  ts.isFunctionLike(node) && "body" in node && node.body !== undefined;

const isBranch = (node: ts.Node): boolean =>
  LOOPS_AND_CONDITIONS.has(node.kind) ||
  (ts.isBinaryExpression(node) && LOGICAL_OPERATORS.has(node.operatorToken.kind)) ||
  // `a?.b`, `a?.[b]` and `a?.(b)`, but not the calls after it in the same chain.
  ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node)) &&
    node.questionDotToken !== undefined);

/** Returns the variable, key, or left side of `=` that gets the function, also through parentheses or `as`. */
function findTarget(node: ts.Node): ts.Node | undefined {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent)) return findTarget(parent);
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent))
    return parent.name;
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) return parent.left;
  return undefined;
}

function nameOf(node: FunctionNode): string {
  if (ts.isConstructorDeclaration(node)) return "constructor";
  return (node.name ?? findTarget(node))?.getText() ?? "(anonymous)";
}

/** Returns the functions in the order of the code. */
export function findFunctions(source: ts.SourceFile): FoundFunction[] {
  const functions: FoundFunction[] = [];
  const visit = (node: ts.Node, around: FoundFunction | undefined): void => {
    let current = around;
    if (isFunction(node)) {
      current = { node, name: nameOf(node), complexity: 1 };
      functions.push(current);
    } else if (current && isBranch(node)) {
      current.complexity += 1;
    }
    ts.forEachChild(node, (child) => visit(child, current));
  };
  visit(source, undefined);
  return functions;
}

export function describeFunction(file: string, { node, name, complexity }: FoundFunction): MeasuredFunction {
  const source = node.getSourceFile();
  const lineOf = (position: number) => source.getLineAndCharacterOfPosition(position).line + 1;
  return { file, name, complexity, start: lineOf(node.getStart()), end: lineOf(node.end) };
}

/** Returns the functions with their complexity and their lines. */
export const measureFunctions = (file: string, code: string): MeasuredFunction[] =>
  findFunctions(parse(file, code)).map((found) => describeFunction(file, found));
