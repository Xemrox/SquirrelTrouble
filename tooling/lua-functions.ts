// Finds the functions in generated Lua code.
import luaparse, { type Node } from "luaparse";

export interface LuaFunction {
  /** The first and the last line, as Lua names a function too. Several functions can have the same name. */
  key: string;
  /** The offset of `function`, or of `local` before it. */
  start: number;
  /** The offsets of the code between the parameters and `end`. */
  body: { start: number; end: number };
}

// The types of luaparse leave out these fields. With the options below, each node has them.
type Place = { range: [start: number, end: number]; loc: { start: { line: number }; end: { line: number } } };
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const placeOf = (node: object) => node as Place;

export function findLuaFunctions(code: string): LuaFunction[] {
  const functions: LuaFunction[] = [];
  const onCreateNode = (node: Node): void => {
    if (node.type !== "FunctionDeclaration") return;
    const { range, loc } = placeOf(node);
    const [start, end] = range;
    const lastName = node.parameters.at(-1) ?? node.identifier;
    functions.push({
      key: `${loc.start.line}-${loc.end.line}`,
      start,
      body: { start: code.indexOf(")", lastName ? placeOf(lastName).range[1] : start) + 1, end: end - "end".length },
    });
  };
  luaparse.parse(code, { luaVersion: "5.2", locations: true, ranges: true, comments: false, onCreateNode });
  return functions;
}
