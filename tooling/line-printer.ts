// A plugin of TypeScriptToLua that prints the operands of `and` and `or` on lines of their own.
//
// Lua counts lines. TypeScriptToLua prints `a &&⏎ b` and `a ?⏎ b :⏎ c` as one Lua line, so operands that never ran would count
// as covered together with the first one. Here a new Lua line starts at each operand from another TypeScript line:
//
//   return (a and
//       b
//   )
//
// The parentheses do not change the value, because `and` and `or` always return exactly one. They are needed because Lua gives
// what follows the last operand, such as the `return`, the line of the last token before it. That line would count when `a` is false.
import * as tstl from "typescript-to-lua";

type SourceNode = ReturnType<tstl.LuaPrinter["printExpression"]>;
type Logical = tstl.BinaryExpression & {
  operator: tstl.SyntaxKind.AndOperator | tstl.SyntaxKind.OrOperator;
};

const isLogical = (node: tstl.Expression): node is Logical =>
  tstl.isBinaryExpression(node) &&
  (node.operator === tstl.SyntaxKind.AndOperator || node.operator === tstl.SyntaxKind.OrOperator);

/** The TypeScript lines from which the printed code comes. */
function linesOf(node: SourceNode): Set<number> {
  const lines = new Set<number>();
  node.walk((_, { line }) => {
    // Code that TypeScriptToLua adds has no line.
    if (line) lines.add(line);
  });
  return lines;
}

class LinePrinter extends tstl.LuaPrinter {
  override printBinaryExpression(expression: tstl.BinaryExpression): SourceNode {
    if (!isLogical(expression)) return super.printBinaryExpression(expression);
    this.pushIndent();
    const { node, broken } = this.printLogical(expression);
    this.popIndent();
    return broken ? this.createSourceNode(expression, ["(", node, "\n", this.indent(")")]) : node;
  }

  /** `broken` says whether the code got a new line. */
  private printLogical(expression: Logical): { node: SourceNode; broken: boolean } {
    const left = this.printOperand(expression.left, expression, false);
    const right = this.printOperand(expression.right, expression, true);
    const broken = !linesOf(right.node).isSubsetOf(linesOf(left.node));
    const separator = broken ? ["\n", this.indent()] : [" "];
    return {
      node: this.createSourceNode(expression, [
        left.node,
        " ",
        this.printOperator(expression.operator),
        ...separator,
        right.node,
      ]),
      broken: broken || left.broken || right.broken,
    };
  }

  private printOperand(operand: tstl.Expression, parent: Logical, isRight: boolean) {
    const { node, broken } = isLogical(operand)
      ? this.printLogical(operand)
      : { node: this.printExpression(operand), broken: false };
    // `and` binds more than `or`, and both start at the left. The rest binds more than both, but Lua cannot call or index
    // a function or a table without parentheses, so TypeScriptToLua always writes them.
    const needsParentheses = isLogical(operand)
      ? operand.operator === parent.operator
        ? isRight
        : operand.operator === tstl.SyntaxKind.OrOperator
      : tstl.isFunctionExpression(operand) || tstl.isTableExpression(operand);
    return { node: needsParentheses ? this.createSourceNode(operand, ["(", node, ")"]) : node, broken };
  }
}

const plugin: tstl.Plugin = {
  printer: (program, emitHost, fileName, file) => new LinePrinter(emitHost, program, fileName).print(file),
};
export default plugin;
