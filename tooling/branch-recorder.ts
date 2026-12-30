// A plugin of TypeScriptToLua that makes the mod record the outcomes of the conditions in src/scripts/, for the branch coverage.
//
// It changes the generated Lua code and not the TypeScript code: `if (a) …` becomes `if __condition("…+", "…-", a) then …`. So the
// compiler still sees the original types. With a call in the TypeScript code, it would not know any more that `typeof a === "string"`
// was checked, and would write other Lua code, for example an addition instead of `..`.
import path from "node:path";
import ts from "typescript";
import * as tstl from "typescript-to-lua";
import { findConditions, isLogicalAssignment, type Condition } from "./branches.ts";

const { SyntaxKind } = ts;

/** All kinds of expressions that can be a condition. When one is missing here, `findUnrecorded` in branches.ts stops the run. */
const EXPRESSIONS = [
  SyntaxKind.ArrayLiteralExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.AsExpression,
  SyntaxKind.BinaryExpression,
  SyntaxKind.CallExpression,
  SyntaxKind.ConditionalExpression,
  SyntaxKind.DeleteExpression,
  SyntaxKind.ElementAccessExpression,
  SyntaxKind.FunctionExpression,
  SyntaxKind.Identifier,
  SyntaxKind.NewExpression,
  SyntaxKind.NonNullExpression,
  SyntaxKind.ObjectLiteralExpression,
  SyntaxKind.ParenthesizedExpression,
  SyntaxKind.PostfixUnaryExpression,
  SyntaxKind.PrefixUnaryExpression,
  SyntaxKind.PropertyAccessExpression,
  SyntaxKind.SatisfiesExpression,
  SyntaxKind.TaggedTemplateExpression,
  SyntaxKind.TemplateExpression,
  SyntaxKind.ThisKeyword,
  SyntaxKind.TypeOfExpression,
] as const;

const conditionsOfFiles = new WeakMap<ts.SourceFile, Map<ts.Node, Condition>>();

function findCondition(node: ts.Node, { sourceFile, options }: tstl.TransformationContext): Condition | undefined {
  let conditions = conditionsOfFiles.get(sourceFile);
  if (!conditions) {
    if (!options.rootDir) throw new Error("The branch coverage needs the option rootDir in tsconfig.json");
    const file = path.relative(options.rootDir, sourceFile.fileName).replaceAll("\\", "/");
    conditions = file.startsWith("scripts/")
      ? findConditions(`src/${file}`, sourceFile)
      : new Map<ts.Node, Condition>();
    conditionsOfFiles.set(sourceFile, conditions);
  }
  return conditions.get(node);
}

const record = ({ second, outcomes }: Condition, value: tstl.Expression): tstl.Expression =>
  tstl.createCallExpression(tstl.createIdentifier(second === "nil" ? "__present" : "__condition"), [
    ...outcomes.map((outcome) => tstl.createStringLiteral(outcome)),
    value,
  ]);

/**
 * Records the test in the Lua code of `a ||= b`. It is either `a = a or b`, or an `if` with `a`, `not a` or `a == nil`. Code for the
 * parts of `a` can stand in front of it, and assignments after it.
 */
function recordAssignment(condition: Condition, statements: tstl.Statement[]): void {
  for (const statement of statements.toReversed()) {
    if (tstl.isIfStatement(statement)) {
      const test = statement.condition;
      if (tstl.isUnaryExpression(test) && test.operator === tstl.SyntaxKind.NotOperator)
        test.operand = record(condition, test.operand);
      else if (condition.second === "nil" && tstl.isBinaryExpression(test)) test.left = record(condition, test.left);
      else statement.condition = record(condition, test);
      return;
    }
    const value = tstl.isAssignmentStatement(statement) ? statement.right[0] : undefined;
    if (value && tstl.isBinaryExpression(value)) {
      value.left = record(condition, value.left);
      return;
    }
  }
  throw new Error(`${condition.file}:${condition.line}: the branch coverage cannot record this assignment`);
}

function visitExpression(node: ts.Expression, context: tstl.TransformationContext): tstl.Expression {
  const assigned = isLogicalAssignment(node) ? findCondition(node.left, context) : undefined;
  if (assigned) context.pushPrecedingStatements();
  let value = context.superTransformExpression(node);
  if (assigned) {
    const statements = context.popPrecedingStatements();
    recordAssignment(assigned, statements);
    context.addPrecedingStatements(statements);
  }
  const condition = findCondition(node, context);
  if (condition && !condition.assigned) value = record(condition, value);
  return value;
}

/** TypeScriptToLua writes other code for an assignment whose value is not used, without a visit to its expression. */
function visitStatement(node: ts.ExpressionStatement, context: tstl.TransformationContext): tstl.Statement[] {
  const statements = context.superTransformStatements(node);
  const assigned = isLogicalAssignment(node.expression) ? findCondition(node.expression.left, context) : undefined;
  if (assigned) recordAssignment(assigned, statements);
  return statements;
}

const plugin: tstl.Plugin = {
  visitors: {
    ...Object.fromEntries(EXPRESSIONS.map((kind) => [kind, visitExpression])),
    [SyntaxKind.ExpressionStatement]: visitStatement,
  },
};
export default plugin;
