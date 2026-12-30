import assert from "node:assert/strict";
import { test } from "node:test";
import { measureFunctions } from "../functions.ts";

const complexityOf = (body: string) => measureFunctions("a.js", `async function* run(a, b) { ${body} }`)[0]?.complexity;

test("each branch, loop, and logical operator adds one to the complexity", () => {
  const examples = {
    "return a + b;": 1,
    "if (a) b();": 2,
    "if (a) b(); else if (b) a(); else run();": 3,
    "return a ? 1 : 2;": 2,
    "for (let i = 0; i < a; i += 1) b();": 2,
    "for (const key in a) b(key);": 2,
    "for (const value of a) b(value);": 2,
    "for await (const value of a) b(value);": 2,
    "while (a) b();": 2,
    "do b(); while (a);": 2,
    "try { a(); } catch { b(); } finally { a(); }": 2,
    "switch (a) { case 1: case 2: return b; default: return a; }": 3,
    "return a && b;": 2,
    "return a || b;": 2,
    "return a ?? b;": 2,
    "a &&= b; a ||= b; a ??= b;": 4,
    "a = b; a += b;": 1,
    "return a?.b;": 2,
    "return a?.[0]?.(b).c;": 3,
  };
  for (const [body, expected] of Object.entries(examples)) assert.equal(complexityOf(body), expected, body);
});

test("a function has its name, its lines, and only its own branches", () => {
  const code = `#!/usr/bin/env node
if (a) b();
const plain = () => 1;
function outer(list) {
  return list.map((x) => x || 1);
}
const api = { show() { return a && b; }, hide: function () {} };
exports.run = async (a) => {
  if (a) await a;
};
class Queue {
  static #size = () => 1;
}
function withDefault(start = () => 1) {}
`;
  const found = measureFunctions("scripts/a.js", code);
  assert.deepEqual(found[0], { file: "scripts/a.js", name: "plain", complexity: 1, start: 3, end: 3 });
  assert.deepEqual(
    found.map(({ name, complexity, start, end }) => [name, complexity, start, end]),
    [
      ["plain", 1, 3, 3],
      ["outer", 1, 4, 6],
      ["(anonymous)", 2, 5, 5],
      ["show", 2, 7, 7],
      ["hide", 1, 7, 7],
      ["exports.run", 2, 8, 10],
      ["#size", 1, 12, 12],
      ["withDefault", 1, 14, 14],
      ["(anonymous)", 1, 14, 14],
    ],
  );
});

test("types are no functions and no branches, and a function keeps its name behind a type", () => {
  const code = `
/** A comment. */
export function clone(a: A): A;
export function clone(a: A | undefined): A | undefined {
  const b: A extends string ? 1 : 2 = a!;
  return b;
}
type Callback = (a: number) => void;
const cast = ((a) => a ?? 1) as Callback;
abstract class Box {
  constructor(readonly size: number) {}
  abstract area(): number;
  get half() { return this.size > 1 ? this.size / 2 : 0; }
}`;
  assert.deepEqual(
    measureFunctions("a.ts", code).map(({ name, complexity, start, end }) => [name, complexity, start, end]),
    [
      ["clone", 1, 4, 7],
      ["cast", 2, 9, 9],
      ["constructor", 1, 11, 11],
      ["half", 2, 13, 13],
    ],
  );
});
