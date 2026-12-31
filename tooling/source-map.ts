// Reads the source maps that TypeScriptToLua writes beside the generated Lua files.
import { SourceMap, type SourceMapPayload } from "node:module";

/** A place in the Lua code, and the place in the TypeScript code that it comes from. Lines start at 1, columns at 0. */
export interface Segment {
  luaLine: number;
  luaColumn: number;
  /** The position in the whole Lua code. */
  luaOffset: number;
  line: number;
  column: number;
}

/** Returns all places that the map names. Code that TypeScriptToLua adds, such as `____exports`, has none. */
export function readSegments(lua: string, map: string): Segment[] {
  const sourceMap = new SourceMap(JSON.parse<SourceMapPayload>(map));
  let lineStart = 0;
  return lua.split("\n").flatMap((text, row) => {
    const segments: Segment[] = [];
    for (let column = 0; column <= text.length; column += 1) {
      const entry = sourceMap.findEntry(row, column);
      // Between two places, it returns the one before, also from an earlier line.
      if (!("originalLine" in entry) || entry.generatedLine !== row || entry.generatedColumn !== column) continue;
      segments.push({
        luaLine: row + 1,
        luaColumn: column,
        luaOffset: lineStart + column,
        line: entry.originalLine + 1,
        column: entry.originalColumn,
      });
    }
    lineStart += text.length + 1;
    return segments;
  });
}
