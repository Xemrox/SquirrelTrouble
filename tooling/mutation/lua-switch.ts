// A plugin of TypeScriptToLua. It writes the changes of instrument.ts as conditions that switch.lua answers in the game.
import ts from "typescript";
import * as tstl from "typescript-to-lua";
import { CHANGE, CHANGES, skipParentheses } from "./instrument.ts";

const callOf = (name: string, node: ts.Node): ts.CallExpression | undefined =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name ? node : undefined;

/** instrument.ts writes each id as a text. */
function idIn(node: ts.Expression | undefined): string {
  if (!node || !ts.isStringLiteral(node)) throw new Error("A change has no id");
  return node.text;
}

/** Returns the changes and the original in `(__changes("1", a - b), a + b)`. */
function splitExpression(node: ts.Expression) {
  const comma = skipParentheses(node);
  if (!ts.isBinaryExpression(comma) || comma.operatorToken.kind !== ts.SyntaxKind.CommaToken) return undefined;
  const call = callOf(CHANGES, comma.left);
  if (!call) return undefined;
  const changes = [];
  // An id, and then its change.
  for (const [index, changed] of call.arguments.entries()) {
    if (index % 2 === 1) changes.push({ id: idIn(call.arguments[index - 1]), changed });
  }
  return { changes, original: comma.right };
}

/** Returns the id in `if (false) { __change("1"); }`. */
function idOfStatement(node: ts.Statement): string | undefined {
  if (!ts.isIfStatement(node) || !ts.isBlock(node.thenStatement)) return undefined;
  const [first] = node.thenStatement.statements;
  const call = first && ts.isExpressionStatement(first) ? callOf(CHANGE, first.expression) : undefined;
  return call && idIn(call.arguments[0]);
}

/** Returns the id of the change that contains the position. */
export function findChange(file: ts.SourceFile, position: number): string | undefined {
  let found: string | undefined;
  const visit = (node: ts.Node): void => {
    if (position < node.pos || position >= node.end) return;
    const call = callOf(CHANGES, node);
    const index = call?.arguments.findIndex(({ pos, end }) => position >= pos && position < end) ?? -1;
    if (call && index >= 0) found = idIn(call.arguments[index - (index % 2)]);
    if (ts.isIfStatement(node) && position < node.thenStatement.end) found = idOfStatement(node) ?? found;
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const call = (name: string, ...values: tstl.Expression[]) =>
  tstl.createCallExpression(tstl.createIdentifier(name), values);
const isActive = (id: string) => call("mutation_active", tstl.createStringLiteral(id));

/** Translates a value, and returns also the statements that it needs before it. */
function translate(context: tstl.TransformationContext, node: ts.Expression) {
  context.pushPrecedingStatements();
  const value = context.transformExpression(node);
  return { value, before: context.popPrecedingStatements() };
}

function switchExpression(context: tstl.TransformationContext, node: ts.BinaryExpression): tstl.Expression {
  const parts = splitExpression(node);
  if (!parts) return context.superTransformExpression(node);

  const original = translate(context, parts.original);
  const changes = parts.changes.map(({ id, changed }) => ({ id, ...translate(context, changed) }));
  if ([original, ...changes].every(({ before }) => before.length === 0)) {
    let result: tstl.Expression = call("mutation_box", original.value);
    for (const { id, value } of changes) {
      const changed = tstl.createBinaryExpression(
        isActive(id),
        call("mutation_box", value),
        tstl.SyntaxKind.AndOperator,
      );
      result = tstl.createBinaryExpression(changed, result, tstl.SyntaxKind.OrOperator);
    }
    return call("mutation_unbox", result);
  }

  const name = context.createTempNameForNode(node);
  const assign = ({ value, before }: { value: tstl.Expression; before: tstl.Statement[] }) =>
    tstl.createBlock([...before, tstl.createAssignmentStatement(tstl.cloneIdentifier(name), value)]);
  let choice = assign(original);
  for (const change of changes) {
    choice = tstl.createBlock([tstl.createIfStatement(isActive(change.id), assign(change), choice)]);
  }
  context.addPrecedingStatements([tstl.createVariableDeclarationStatement(name), ...choice.statements]);
  return tstl.cloneIdentifier(name);
}

/** Such a statement, for example `(__changes("1", count -= 1), count += 1);`, needs no value. */
function switchExpressionStatement(
  context: tstl.TransformationContext,
  node: ts.ExpressionStatement,
): tstl.Statement[] {
  if (callOf(CHANGE, node.expression)) return [];
  const parts = splitExpression(node.expression);
  if (!parts) return context.superTransformStatements(node);

  const block = (expression: ts.Expression) =>
    tstl.createBlock(context.transformStatements(ts.factory.createExpressionStatement(expression)));
  let choice = block(parts.original);
  for (const { id, changed } of parts.changes) {
    choice = tstl.createBlock([tstl.createIfStatement(isActive(id), block(changed), choice)]);
  }
  return choice.statements;
}

function switchStatement(context: tstl.TransformationContext, node: ts.IfStatement): tstl.Statement[] {
  const statements = context.superTransformStatements(node);
  const id = idOfStatement(node);
  const condition = statements.at(-1);
  if (id !== undefined && condition && tstl.isIfStatement(condition)) condition.condition = isActive(id);
  return statements;
}

export const luaSwitch: tstl.Plugin = {
  visitors: {
    [ts.SyntaxKind.BinaryExpression]: (node, context) => switchExpression(context, node),
    [ts.SyntaxKind.ExpressionStatement]: (node, context) => switchExpressionStatement(context, node),
    [ts.SyntaxKind.IfStatement]: (node, context) => switchStatement(context, node),
  },
};
