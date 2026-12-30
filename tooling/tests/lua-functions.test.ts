import assert from "node:assert/strict";
import { test } from "node:test";
import { findLuaFunctions } from "../lua-functions.ts";

/** Returns the lines of each function, the code from its start on, and the code of its body. */
const find = (code: string) =>
  findLuaFunctions(code).map(({ key, start, body }) => [
    key,
    code.slice(start, start + 14),
    code.slice(body.start, body.end),
  ]);

test("finds a function with its lines and its body", () => {
  assert.deepEqual(find("local x = 1\nlocal function f(a, b)\n  return (a)\nend\n"), [
    ["2-4", "local function", "\n  return (a)\n"],
  ]);
});

test("finds the body of a function without parameters, with a method name, and without a name", () => {
  assert.deepEqual(find("function M.go() run() end").at(0)?.[2], " run() ");
  assert.deepEqual(find("function M:go(...) run() end").at(0)?.[2], " run() ");
  assert.deepEqual(find("(run)(function() return 1 end)").at(0)?.[2], " return 1 ");
});

test("finds a function inside of another one, the inner one first", () => {
  assert.deepEqual(
    find("function a()\n  return function(x) return x end\nend").map(([key]) => key),
    ["2-2", "1-3"],
  );
});
