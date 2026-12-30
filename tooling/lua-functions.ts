// Finds the functions in generated Lua code.
import luaparse, { type FunctionDeclaration, type Node } from "luaparse";

export interface LuaFunction {
  /** The first and the last line, as Lua names a function too. Several functions can have the same name. */
  key: string;
  /** The offset of `function`, or of `local` before it. */
  start: number;
  /** The offsets of the code between the parameters and `end`. */
  body: { start: number; end: number };
}

const isFunction = (node: Node): node is FunctionDeclaration => node.type === "FunctionDeclaration";

export function findLuaFunctions(code: string): LuaFunction[] {
  const functions: LuaFunction[] = [];
  const onCreateNode = (node: Node): void => {
    if (!isFunction(node)) return;
    const [start, end] = node.range;
    const lastName = node.parameters.at(-1) ?? node.identifier;
    functions.push({
      key: `${node.loc.start.line}-${node.loc.end.line}`,
      start,
      body: { start: code.indexOf(")", lastName?.range[1] ?? start) + 1, end: end - "end".length },
    });
  };
  luaparse.parse(code, { luaVersion: "5.2", locations: true, ranges: true, comments: false, onCreateNode });
  return functions;
}
