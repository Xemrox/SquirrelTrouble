// The part of luaparse that we use. The package has no types.
declare module "luaparse" {
  export interface Node {
    type: string;
    /** The offsets of the first character, and of the one after the last. */
    range: [start: number, end: number];
    loc: { start: { line: number }; end: { line: number } };
  }
  export interface FunctionDeclaration extends Node {
    type: "FunctionDeclaration";
    identifier: Node | null;
    parameters: Node[];
  }
  export interface Options {
    luaVersion: "5.2";
    locations: boolean;
    ranges: boolean;
    comments: boolean;
    onCreateNode: (node: Node) => void;
  }
  const luaparse: { parse: (code: string, options: Options) => Node };
  export default luaparse;
}
