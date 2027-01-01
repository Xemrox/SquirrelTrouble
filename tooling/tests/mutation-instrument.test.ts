import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { Instrumenter } from "@stryker-mutator/instrumenter";
import { JsxEmit, ModuleKind, ScriptTarget } from "typescript";
import { LuaLibImportKind, LuaTarget, transpileString } from "typescript-to-lua";
import { instrument } from "../mutation/instrument.ts";
import { luaSwitch } from "../mutation/lua-switch.ts";

const NONE = new Set<string>();

/** Returns the changes, and the Lua code that holds them all. */
async function translate(source: string, leftOut = NONE) {
  const { changes, write } = await instrument(source);
  const { file, diagnostics } = transpileString(write(leftOut), {
    luaTarget: LuaTarget.Lua52,
    luaLibImport: LuaLibImportKind.RequireMinimal,
    luaPlugins: [{ plugin: luaSwitch }],
    strict: true,
    noImplicitSelf: true,
    noHeader: true,
    target: ScriptTarget.ESNext,
    module: ModuleKind.ESNext,
    jsx: JsxEmit.None,
    types: [path.join(import.meta.dirname, "../../node_modules/@typescript-to-lua/language-extensions")],
  });
  // A diagnostic leads to the whole program. To print it after a failure takes more than 12 GB.
  assert.deepEqual(
    diagnostics.map(({ messageText }) => messageText),
    [],
  );
  return { changes, lua: file?.lua ?? "" };
}

/** Finds the id of a change by its new code. */
const idOf = ({ changes }: { changes: { id: string; replacement: string }[] }, replacement: string) => {
  const found = changes.filter((change) => change.replacement === replacement);
  assert.equal(found.length, 1, `changes to ${replacement}: ${JSON.stringify(changes)}`);
  return found[0]!.id;
};

const lines = (lua: string) => lua.split("\n").map((line) => line.trim());

// These tests need no compiler of Lua, so they are fast. They come first, because a mutation test ends at the first failure.

/** The code with all changes, without line breaks and indents. */
const writeAll = async (source: string, prefix?: string) =>
  (await instrument(source, prefix)).write(NONE).replaceAll(/\s+/g, " ").trim();

// The form of each change decides which types the compiler still sees, see the top of instrument.ts.
const FORMS: Record<string, [string, string]> = {
  "an expression with several changes": [
    "const a = b > c;",
    'const a = (__changes("3", b <= c, "2", b >= c, "1", false, "0", true), b > c);',
  ],
  "a statement, and one in braces": [
    "if (a()) b(); else { c(); }",
    `if ((__changes("1", false, "0", true), a())) { if (false) { __change("2"); ; } else { b(); } }
     else { if (false) { __change("3"); { } } else { if (false) { __change("4"); ; } else { c(); } } }`,
  ],
  "a text after typeof, which stands directly there": [
    "const a = typeof b === `c` ? 1 : 2;",
    'const a = ((__changes("2", typeof b !== `c`, "1", false, "0", true), (__changes("3", typeof b === ``), typeof b === `c`))) ? 1 : 2;',
  ],
  "a comparison of a type with something else than a text": [
    'const a = typeof b === (c ? "d" : e);',
    'const a = (__changes("2", typeof b !== (c ? "d" : e), "1", false, "0", true), typeof b === (c ? (__changes("3", ""), "d") : e));',
  ],
  "a function without the name that Stryker gives it": [
    "const a = () => 1;",
    'const a = (__changes("0", () => undefined), () => 1);',
  ],
  "functions of ours that look almost like those of Stryker": [
    "const a = (() => { const f = 1; return f; })(), b = (() => { const f = () => g; return h; })();",
    `const a = (() => { if (false) { __change("0"); { } } else { const f = 1; return f; } })(),
     b = (() => { if (false) { __change("1"); { } } else { const f = (__changes("2", () => undefined), () => g); return h; } })();`,
  ],
  "a function whose name is almost one of Stryker": [
    "stryNS_9(); function stryX() {}",
    'if (false) { __change("0"); ; } else { stryNS_9(); } function stryX() { }',
  ],
  "each kind of literal under `as const`": [
    "const a = [true, `b`, { c: false }, (`d${1}`)] as const;",
    `const a = ((__changes("0", []), ([(__changes("1", false), (true) as const), (__changes("2", \`\`), (\`b\`) as const),
     (__changes("3", {}), ({ c: (__changes("4", true), (false) as const) }) as const),
     (__changes("5", \`\`), (\`d\${1}\`) as const)]) as const)) as const;`,
  ],
  "something else than a literal under `as const`": [
    'const a = [b("c"), d + 1] as const;',
    `const a = ((__changes("0", []), ([b((__changes("1", ""), "c")), (__changes("2", d - 1), d + 1)]) as const)) as const;`,
  ],
  "literals under a cast to another type": [
    'const a = ["b"] as C;',
    'const a = ((__changes("0", []), [(__changes("1", ""), "b")])) as C;',
  ],
  "several casts, each with its own type": [
    "const a = (b as C | undefined)?.d, e = [f as const, (g as H[])];",
    `const a = (__changes("0", ((b) as C | undefined).d), ((b) as C | undefined)?.d),
     e = (__changes("1", []), [(f) as const, (g) as H[]]);`,
  ],
};
for (const [name, [source, expected]] of Object.entries(FORMS)) {
  test(`writes ${name}`, async () => {
    assert.equal(await writeAll(source), `// @ts-nocheck ${expected.replaceAll(/\s+/g, " ")}`);
  });
}

test("the place of a change is that in the source, also after casts in several lines", async () => {
  const source = `const a = [
  (b as
    Long).c + 1,
  (d as E) + (e as F), 3 + 4
];
const z = 5 - 6;`;
  const { changes } = await instrument(source);
  const rows = source.split("\n");
  const cut = ({ location: { start, end } }: (typeof changes)[number]) =>
    rows
      .slice(start.line - 1, end.line)
      .map((row, index, all) => (index === all.length - 1 ? row.slice(0, end.column - 1) : row))
      .join("\n")
      .slice(start.column - 1);
  assert.deepEqual(
    changes.map((change) => [cut(change), change.replacement]),
    [
      [source.slice(source.indexOf("["), source.indexOf(";")), "[]"],
      ["(b as\n    Long).c + 1", "((b) as Long).c - 1"],
      ["(d as E) + (e as F)", "((d) as E) - ((e) as F)"],
      ["3 + 4", "3 - 4"],
      ["5 - 6", "5 + 6"],
    ],
  );
});

test("an explanation why nothing happens is not changed, but everything beside it is", async () => {
  const source = `const a = { nothing_because: "b " + ("c " + \`d\`), e: "f" };
const g = { nothing_because: h("i") };`;
  const { changes, write } = await instrument(source, "p");
  assert.deepEqual(
    changes.map(({ mutatorName, replacement }) => [mutatorName, replacement]),
    [
      ["ObjectLiteral", "{}"],
      ["StringLiteral", '""'],
      ["ObjectLiteral", "{}"],
      ["StringLiteral", '""'],
    ],
  );
  const code = write(NONE);
  // Brackets mean nothing here.
  const plain = code.replaceAll(/[()]/g, "").replaceAll(/\s+/g, " ");
  assert.match(plain, /nothing_because: "b " \+ "c " \+ `d`, e: __changes"p\d", "", "f"/);
  assert.match(plain, /nothing_because: h__changes"p\d", "", "i"/);
});

test("fails when a new version of Stryker writes other code", async (t) => {
  const outputs = {
    'const a = stryMutAct_9fa48("0") ? 1 : 2;': "2",
    "const a = stryMutAct_9fa48(0) ? 1 : 2;": "0",
    "const a = stryMutAct_9fa48() ? 1 : 2;": "undefined",
    'if (stryMutAct_9fa48("0")) {} else b();': "b();",
    'if (stryMutAct_9fa48("0")) {}': "undefined",
    'if (stryMutAct_9fa48("0")) b(); else { c; }': "b();",
  };
  for (const [content, unknown] of Object.entries(outputs)) {
    const mock = t.mock.method(Instrumenter.prototype, "instrument", async () => ({
      files: [{ name: "module.ts", mutate: true, content }],
      mutants: [],
    }));
    const { write } = await instrument("");
    assert.throws(() => write(NONE), {
      message: `Stryker wrote code that this tool does not know: ${unknown}`,
    });
    mock.mock.restore();
  }
});

test("the game chooses between an expression and its change", async () => {
  const module = await translate("export function f(a: number, b: number) { return a + b; }");
  const id = idOf(module, "a - b");
  assert.ok(
    lines(module.lua).includes(
      `return mutation_unbox(mutation_active("${id}") and mutation_box(a - b) or mutation_box(a + b))`,
    ),
    module.lua,
  );
});

test("a change has the place and the code of the TypeScript, with lines and columns from 1", async () => {
  const { changes } = await instrument("export const a = 1;\nexport const b =\n  a + 2;\n");
  assert.deepEqual(changes, [
    {
      id: "0",
      mutatorName: "ArithmeticOperator",
      replacement: "a - 2",
      location: { start: { line: 3, column: 3 }, end: { line: 3, column: 8 } },
    },
  ]);
});

test("a removed block and a changed assignment need no local variable", async () => {
  const module = await translate("export function f(a: number) { let b = a; b += 1; return b; }");
  const [block, assignment] = [idOf(module, "{}"), idOf(module, "b -= 1")];
  assert.deepEqual(lines(module.lua).slice(1, -3), [
    "function ____exports.f(a)",
    `if mutation_active("${block}") then`,
    "do",
    "end",
    "else",
    "local b = a",
    `if mutation_active("${assignment}") then`,
    "b = b - 1",
    "else",
    "b = b + 1",
    "end",
    "return b",
    "end",
  ]);
});

test("a function can hold more changes than Lua allows local variables", async () => {
  const sums = Array.from({ length: 150 }, (_, index) => `a + ${index}`);
  const { lua } = await translate(`export function f(a: number) { return [${sums.join(", ")}]; }`);
  assert.equal(lua.match(/\blocal\b/g)?.length, 1, "only the table of the exports");
});

test("a change of the only statement after `else` has a condition that the game can answer", async () => {
  const module = await translate(
    `declare function g(): void; declare function h(): void;
     export function f(a: boolean, b: boolean) { if (a) g(); else if (b) g(); else h(); }`,
  );
  assert.equal(module.changes.length, 8);
  for (const { id, replacement } of module.changes) {
    assert.ok(module.lua.includes(`mutation_active("${id}")`), `${id} ${replacement}\n${module.lua}`);
  }
});

test("an optional chain, which needs several statements, runs only when its side is chosen", async () => {
  const module = await translate("export const f = (a?: { f?: (this: void) => number }) => a?.f?.();");
  const id = idOf(module, "a.f");
  const code = lines(module.lua);
  const start = code.indexOf(`if mutation_active("${id}") then`);
  const end = code.indexOf("else", start);
  assert.ok(start > 0 && end > start, module.lua);
  assert.ok(
    code.slice(start, end).some((line) => line.endsWith("= a.f")),
    module.lua,
  );
});

// In each function, the last line is only correct when the compiler knows the type from the lines before it.
const TYPES = {
  "after a check for undefined": [
    "function f(list: string[] | undefined) { if (!list) { return; } list.push('a'); }",
    "list[#list + 1] = ",
  ],
  "after a check with typeof": [
    "function f(value: string | number) { if (typeof value !== 'string') { return ''; } return value + value; }",
    "value .. value",
  ],
  "of a list in a loop": [
    "function f(list: string[] | undefined) { if (list === undefined) { return; } for (const text of list) { print(text); } }",
    "in ipairs(list) do",
  ],
  "of an object with a kind": [
    "function f(shape: { kind: 'text'; size: string[] } | { kind: 'number'; size: number }) { if (shape.kind === 'text') { return shape.size.length; } return 0; }",
    "#shape.size",
  ],
  "after an assignment": ["function f(list?: string[]) { list ??= []; list.push('a'); }", "list[#list + 1] = "],
  "of the parameters of a function with a name": [
    "const f: (list: string[]) => number = (list) => list.length;",
    "return #list",
  ],
} as const;

for (const [name, [source, expected]] of Object.entries(TYPES)) {
  test(`the compiler still knows the type ${name}`, async () => {
    const { lua } = await translate(`declare function print(text: string): void; export ${source}`);
    assert.ok(lua.includes(expected), lua);
  });
}

test("a function still returns several results", async () => {
  const { lua } = await translate("export function f(a: number) { return $multi(a + 1, a > 0); }");
  assert.match(lua, /return mutation_unbox\(.*\), mutation_unbox\(.*\)\n/);
});

test("the literals in an object with `as const` keep their types", async () => {
  const { write, changes } = await instrument('export const MODES = { idle: ["a"] } as const;');
  const code = write(NONE).replaceAll(/\s+/g, " ");
  assert.deepEqual(
    changes.map(({ replacement, location }) => [replacement, location.start.column, location.end.column]),
    [
      ["{}", 22, 37],
      ["[]", 30, 35],
      ['""', 31, 34],
    ],
  );
  assert.ok(code.includes('("a") as const'), code);
  assert.equal(code.match(/as const/g)?.length, 4, code);
});

test("the code in a cast can change, and the output shows the cast as it was", async () => {
  const module = await translate("export const f = (a: unknown) => ((a as number) + 1) as number;");
  const change = module.changes[0]!;
  assert.deepEqual(
    module.changes.map(({ replacement }) => replacement.replaceAll(/[()]/g, "")),
    [" => undefined", "a as number - 1"],
  );
  assert.deepEqual(change.location, { start: { line: 1, column: 18 }, end: { line: 1, column: 63 } });
  assert.match(module.lua, /mutation_box\(a - 1\) or mutation_box\(a \+ 1\)/);
});

test("a change that is left out is not in the code, and all others are", async () => {
  const source = "export function f(a: number) { let b = a + 1; b += 2; return b; }";
  const all = await translate(source);
  const { lua } = await translate(source, new Set([idOf(all, "a - 1"), idOf(all, "{}")]));
  assert.deepEqual(
    [...lua.matchAll(/mutation_active\("(\d+)"\)/g)].map(([, id]) => id),
    [idOf(all, "b -= 2")],
  );
});

test("a comment that turns off changes is an error", async () => {
  for (const comment of ["// Stryker disable all", "// Stryker disable next-line ArithmeticOperator: harmless"]) {
    await assert.rejects(instrument(`${comment}\nexport const a = 1 + 2;`), /line 2: a comment turns off a change/);
  }
});

test("each id starts with the prefix of the module, also when a change is left out", async () => {
  const { changes, write } = await instrument("export const f = (a: number) => {\n  return a > 1;\n};\n", "7:");
  const ids = changes.map(({ id }) => id);
  assert.deepEqual(
    ids,
    ids.map((_, index) => `7:${index}`),
  );
  const [first = "", ...others] = ids;
  const all = write(new Set());
  for (const id of ids) assert.ok(all.includes(`"${id}"`), id);
  const rest = write(new Set([first]));
  assert.ok(!rest.includes(`"${first}"`));
  for (const id of others) assert.ok(rest.includes(`"${id}"`), id);
});

test("a module that uses the name of a hidden cast is an error", async () => {
  const { write } = await instrument("const __cast7 = 1;");
  assert.throws(() => write(NONE), /uses the name __cast7/);
});
