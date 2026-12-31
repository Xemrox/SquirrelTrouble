import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import luaparse, { type Expression, type Statement } from "luaparse";
import ts from "typescript";
import { LuaLibImportKind, LuaTarget, transpileString } from "typescript-to-lua";
import { findChange, luaSwitch } from "../mutation/lua-switch.ts";

// The input is the code that instrument.ts writes. mutation-instrument.test.ts tests both files together.

/** Finds the change at the `|` in the code. */
const changeAt = (marked: string) => {
  const code = marked.replace("|", "");
  assert.equal(code.length, marked.length - 1);
  return findChange(ts.createSourceFile("module.ts", code, ts.ScriptTarget.ESNext, true), marked.indexOf("|"));
};

// These tests need no compiler, so they are fast. They come first, because a mutation test ends at the first failure.

const PLACES: Record<string, [string | undefined, string[]]> = {
  "in one of several changes of an expression": [
    "2",
    [
      'const a = (__changes("1", b - c, "2", |b * c, "3", b / c), b + c);',
      'const a = (__changes("1", b - c, "2", b * |c, "3", b / c), b + c);',
      'const a = (__changes("1", b - c, |"2", b * c, "3", b / c), b + c);',
    ],
  ],
  "in the first and in the last change of an expression": [
    "1",
    ['const a = (__changes(|"1", b - c, "2", d), b + c);', 'const a = (__changes("2", d, "1", b - |c), b + c);'],
  ],
  "outside of the changes of an expression": [
    undefined,
    [
      'const a| = (__changes("1", b - c), b + c);',
      'const a = (__chan|ges("1", b - c), b + c);',
      'const a = (__changes("1"|, b - c), b + c);',
      'const a = (__changes("1", b - c|), b + c);',
      'const a = (__changes("1", b - c), b| + c);',
      'const a = (__changes("1", b - c), b + c); d(|1);',
      'const a = other("1", |b);',
      'const a = b.__changes("1", |b);',
    ],
  ],
  "in a changed statement": [
    "1",
    [
      'if (false) { __change("|1"); } else { a(); }',
      'if (false) { __change("1"); b(|); } else { a(); }',
      'if (false) { __change("1"); if (b) { c(|); } } else { a(); }',
    ],
  ],
  "in the original statement or outside of all": [
    undefined,
    [
      'if (false) { __change("1"); } else { a(|); }',
      'a(|); if (false) { __change("1"); } else { b(); }',
      'if (false) { __change("1"); }| else { a(); }',
      'if (false) { __change("1"); } else { a(); } b(|);',
      "if (a) { b(|); }",
      "if (a) |b();",
      "if (a) { |}",
      'if (a) { __other("1"); b(|); }',
      'if (a) { const b = 1; __change("1"); c(|); }',
    ],
  ],
  "in a change inside of another one": [
    "2",
    [
      'const a = (__changes("1", (__changes("2", |b), c)), d);',
      'const a = (__changes("1", b), (__changes("2", |c), d));',
      'if (false) { __change("1"); a((__changes("2", |b), c)); } else { d(); }',
      'if (false) { __change("1"); } else { if (false) { __change("2"); a(|); } else { b(); } }',
      'const a = (__changes("1", () => { if (false) { __change("2"); b(|); } else { c(); } }), d);',
    ],
  ],
  "in a change, but not in the one inside of it": [
    "1",
    [
      'const a = (__changes("1", (__changes("2", b), |c)), d);',
      'if (false) { __change("1"); if (false) { __change("2"); } else { a(|); } } else { b(); }',
    ],
  ],
};
for (const [name, [expected, codes]] of Object.entries(PLACES)) {
  test(`finds the change for a position ${name}`, () => {
    for (const code of codes) assert.equal(changeAt(code), expected, code);
  });
}

test("fails for a change whose id is not a text", () => {
  for (const code of ["(__changes(b, |c), d);", "if (false) { __change(|); }", "if (false) { __change(1|); }"]) {
    assert.throws(() => changeAt(code), { message: "A change has no id" });
  }
});

// One module for all tests below, because each run of the compiler takes long. Without the library of TypeScript it takes a
// tenth of a second, but the compiler still asks for these types.
const CODE = `// @ts-nocheck
declare global {
  interface Array<T> {} interface Boolean {} interface CallableFunction {} interface Function {} interface IArguments {}
  interface NewableFunction {} interface Number {} interface Object {} interface RegExp {} interface String {}
}
declare function __changes(...values: unknown[]): void;
declare function __change(id: string): void;
declare function other(...values: unknown[]): void;
declare function run<T>(name: string, value?: T): T;
interface Part { get?: (this: void) => string; }

export function plain(a: number, part?: Part) {
  let b = (run("left"), a + 1);
  if (a > 1) { run("then"); } else if (part?.get?.()) b += 2;
  if (a > 2) { const c = 1; b = c; }
  if (a > 3) { }
  a > b && run("and");
  run("one"), run("two");
  other("1"), run("three");
  b = (other("1", a - b), a * b);
  return b;
}
export function value() {
  return (__changes("1", run("first", undefined), "2", run("second", false)), run("original", 0));
}
export function nested() {
  return (__changes("1", (__changes("2", 10), 20) - 1), (__changes("3", 30), 40) + 1);
}
export function longOriginal(part?: Part) {
  return (__changes("1", run("first", 1), "2", run("second", 2)), part?.get?.());
}
export function longChange() {
  return (__changes("1", (run("before"), run("first", 1)), "2", run("second", 2)), run("original", 3));
}
export function longNested() {
  return 1 + (__changes("1", (__changes("2", (run("before 2"), 2)), 3)), (run("before"), 4));
}
export function statement(count: number) {
  (__changes("1", count -= 1, "2", count *= 5), count += 1);
  return count;
}
export function longStatement(part?: Part) {
  (__changes("1", (run("before"), run("first"))), part?.get?.());
}
export function block() {
  if (false) { __change("1"); run("change"); } else {
    if (false) { __change("2"); } else { run("original"); }
  }
  return "end";
}
`;

function translate(luaPlugins: { plugin: typeof luaSwitch }[]) {
  const { file, diagnostics } = transpileString(CODE, {
    luaTarget: LuaTarget.Lua52,
    luaLibImport: LuaLibImportKind.None,
    luaPlugins,
    strict: true,
    noImplicitSelf: true,
    noHeader: true,
    noLib: true,
    types: [],
  });
  // Only the texts, because a diagnostic leads to the whole program.
  assert.deepEqual(
    diagnostics.map(({ messageText }) => messageText),
    [],
  );
  return file?.lua ?? "";
}

/** Returns the parameters and the Lua code of a function of the module. */
function findFunction(lua: string, name: string) {
  const [, parameters = "", body] =
    new RegExp(`function ____exports\\.${name}\\(([^\\n]*)\\)\\n(.*?)\\nend\\n`, "s").exec(lua) ?? [];
  assert.ok(body !== undefined, lua);
  return { parameters, body };
}

let translated: string | undefined;
const ours = (name: string) => findFunction((translated ??= translate([{ plugin: luaSwitch }])), name);

// The tests run the Lua code. No Lua is installed, so they translate the few parts of Lua in it to JavaScript.

function writeExpression(node: Expression): string {
  switch (node.type) {
    case "Identifier":
      return node.name;
    case "NilLiteral":
      return "undefined";
    case "StringLiteral":
    case "NumericLiteral":
    case "BooleanLiteral":
      return node.raw;
    case "MemberExpression":
      return `${writeExpression(node.base)}.${node.identifier.name}`;
    case "CallExpression":
      return `${writeExpression(node.base)}(${node.arguments.map(writeExpression).join(", ")})`;
    case "LogicalExpression":
      return `${node.operator}(${writeExpression(node.left)}, () => ${writeExpression(node.right)})`;
    case "BinaryExpression": {
      const operator = node.operator === "~=" ? "!==" : node.operator;
      return `(${writeExpression(node.left)} ${operator} ${writeExpression(node.right)})`;
    }
    default:
      throw new Error(`The test cannot run ${node.type}`);
  }
}

const writeBlock = (statements: Statement[]): string => `{ ${statements.map(writeStatement).join(" ")} }`;

function writeStatement(node: Statement): string {
  switch (node.type) {
    case "LocalStatement":
    case "AssignmentStatement": {
      const names = node.variables.map(writeExpression).join(", ");
      const values = node.init.map(writeExpression).join(", ");
      return `${node.type === "LocalStatement" ? "let " : ""}${names}${values && ` = ${values}`};`;
    }
    case "CallStatement":
      return `${writeExpression(node.expression)};`;
    case "DoStatement":
      return writeBlock(node.body);
    case "ReturnStatement":
      return `return ${node.arguments.map(writeExpression).join(", ")};`;
    case "IfStatement":
      return node.clauses
        .map((clause) => {
          const condition = clause.type === "ElseClause" ? "" : `if (isTrue(${writeExpression(clause.condition)})) `;
          return condition + writeBlock(clause.body);
        })
        .join(" else ");
    default:
      throw new Error(`The test cannot run ${node.type}`);
  }
}

// In Lua, 0 and "" are true.
const isTrue = (value: unknown) => value !== undefined && value !== false;

/** Runs a function with one active change, and returns its result and the names of all calls of `run`. */
function runWith(active: string | undefined, name: string, ...values: unknown[]) {
  const { parameters, body } = ours(name);
  const calls: string[] = [];
  let boxed: unknown;
  // The functions with `mutation` do the same as those in switch.lua.
  const globals = {
    isTrue,
    and: (left: unknown, right: () => unknown) => (isTrue(left) ? right() : left),
    or: (left: unknown, right: () => unknown) => (isTrue(left) ? left : right()),
    mutation_active: (id: string) => id === active,
    mutation_box: (value: unknown) => {
      boxed = value;
      return true;
    },
    mutation_unbox: () => {
      const value = boxed;
      boxed = undefined;
      return value;
    },
    run: (call: string, value: unknown) => {
      calls.push(call);
      return value;
    },
  };
  const chunk = luaparse.parse(body, { luaVersion: "5.2", comments: false });
  const code = `(${parameters}) => ${writeBlock(chunk.body)}`;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the code is a function
  const start = vm.runInNewContext(code, globals) as (...given: unknown[]) => unknown;
  return [start(...values), ...calls];
}

test("an expression evaluates only the chosen part, also when its value is nil or false", () => {
  assert.deepEqual(runWith(undefined, "value"), [0, "original"]);
  assert.deepEqual(runWith("1", "value"), [undefined, "first"]);
  assert.deepEqual(runWith("2", "value"), [false, "second"]);
});

test("a change inside of another one, or of the original, counts only when that part is chosen", () => {
  assert.deepEqual(runWith(undefined, "nested"), [41]);
  assert.deepEqual(runWith("1", "nested"), [19]);
  assert.deepEqual(runWith("2", "nested"), [41]);
  assert.deepEqual(runWith("3", "nested"), [31]);
});

test("an expression that needs no statements needs no local variable", () => {
  for (const name of ["value", "nested"]) assert.doesNotMatch(ours(name).body, /\blocal\b/);
});

test("statements before the original run only when no change is active", () => {
  const part = { get: () => "part" };
  assert.deepEqual(runWith(undefined, "longOriginal", part), ["part"]);
  assert.deepEqual(runWith(undefined, "longOriginal"), [undefined]);
  assert.deepEqual(runWith("1", "longOriginal", part), [1, "first"]);
  assert.deepEqual(runWith("2", "longOriginal", part), [2, "second"]);
});

test("statements before a change run only when it is active", () => {
  assert.deepEqual(runWith(undefined, "longChange"), [3, "original"]);
  assert.deepEqual(runWith("1", "longChange"), [1, "before", "first"]);
  assert.deepEqual(runWith("2", "longChange"), [2, "second"]);
});

test("each part keeps its own statements when changes are nested", () => {
  assert.deepEqual(runWith(undefined, "longNested"), [5, "before"]);
  assert.deepEqual(runWith("1", "longNested"), [4]);
  assert.deepEqual(runWith("2", "longNested"), [5, "before"]);
});

test("a statement runs only its chosen part, without a local variable for a value", () => {
  assert.deepEqual(runWith(undefined, "statement", 10), [11]);
  assert.deepEqual(runWith("1", "statement", 10), [9]);
  assert.deepEqual(runWith("2", "statement", 10), [50]);
  assert.doesNotMatch(ours("statement").body, /\blocal\b/);
});

test("a statement whose parts need more statements runs only those of its chosen part", () => {
  const got: string[] = [];
  const part = { get: () => got.push("get") };
  assert.deepEqual(runWith("1", "longStatement", part), [undefined, "before", "first"]);
  assert.deepEqual(got, []);
  assert.deepEqual(runWith(undefined, "longStatement", part), [undefined]);
  assert.deepEqual(got, ["get"]);
});

test("a changed or removed block runs instead of the original, and the code after it always", () => {
  assert.deepEqual(runWith(undefined, "block"), ["end", "original"]);
  assert.deepEqual(runWith("1", "block"), ["end", "change"]);
  assert.deepEqual(runWith("2", "block"), ["end"]);
  assert.doesNotMatch(ours("block").body, /__change/);
});

test("code without changes stays as TypeScriptToLua writes it", () => {
  assert.deepEqual(ours("plain"), findFunction(translate([]), "plain"));
});
