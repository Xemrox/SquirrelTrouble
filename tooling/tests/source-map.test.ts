import assert from "node:assert/strict";
import { test } from "node:test";
import { readSegments } from "../source-map.ts";

const mapOf = (mappings: string) => JSON.stringify({ version: 3, sources: ["a.ts"], names: [], mappings });

test("returns each place that the map names, with lines that start at 1 and columns that start at 0", () => {
  // Line 1 has places in columns 0 and 4, line 2 has none, and line 3 has one in column 2, from line 3 of the TypeScript code.
  assert.deepEqual(readSegments("local a\n\n  b()", mapOf("AAAA,IACE;;EAEA")), [
    { luaLine: 1, luaColumn: 0, luaOffset: 0, line: 1, column: 0 },
    { luaLine: 1, luaColumn: 4, luaOffset: 4, line: 2, column: 2 },
    { luaLine: 3, luaColumn: 2, luaOffset: 11, line: 4, column: 2 },
  ]);
});

test("finds a place at the end of a line", () => {
  assert.deepEqual(readSegments("ab", mapOf("EAAA")), [{ luaLine: 1, luaColumn: 2, luaOffset: 2, line: 1, column: 0 }]);
});

test("code without a place in the map has none", () => {
  assert.deepEqual(readSegments("local ____exports = {}", mapOf("")), []);
});
