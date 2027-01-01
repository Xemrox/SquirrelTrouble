// The lint rules find the traps that docs/typescript.md names. stages.test.ts tests the mistakes that are type errors.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { listFiles } from "../build-mod.ts";
import { INNER_IMPORTS } from "../lint-rules.ts";

const ROOT = path.join(import.meta.dirname, "../..");
// The settings and arguments of `pnpm run lint:ts`, without the folders at the end.
const LINT = /"lint:ts": "oxlint (.*) src tooling tools\/tests"/.exec(
  fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
)?.[1];
const OXLINT = path.join(ROOT, "node_modules/oxlint/bin/oxlint");

type Finding = {
  code?: string;
  message: string;
  help?: string;
  filename: string;
  labels: { span: { line: number } }[];
};

/** Returns what the linter finds in the files. The keys are paths such as `src/a.ts`. */
function findings(t: TestContext, files: Record<string, string>): Finding[] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lint-rules-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  // With the path of our rules and not with a copy of them, so that the CRAP check sees which of them the tests cover.
  const settings = fs.readFileSync(path.join(ROOT, ".oxlintrc.json"), "utf8");
  const rules = JSON.stringify(path.join(ROOT, "tooling/lint-rules.ts"));
  fs.writeFileSync(
    path.join(root, ".oxlintrc.json"),
    settings.replace('"./tooling/lint-rules.ts"', () => rules),
  );
  // The rules that need types read the settings and the declarations. Windows creates a junction without special rights.
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"), "junction");
  fs.copyFileSync(path.join(ROOT, "tsconfig.base.json"), path.join(root, "tsconfig.base.json"));
  fs.cpSync(path.join(ROOT, "src/types"), path.join(root, "src/types"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "src/tsconfig.json"), path.join(root, "src/tsconfig.json"));
  fs.mkdirSync(path.join(root, "tooling"));
  for (const [file, code] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), code);
  }
  const { stdout } = spawnSync(
    process.execPath,
    [OXLINT, ...String(LINT).split(" "), "--format=json", "src", "tooling"],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  // Otherwise a linter that did not start would look like one without findings.
  assert.match(stdout, /"diagnostics": \[/);
  const { diagnostics } = JSON.parse<{ diagnostics: Finding[] }>(stdout);
  // Code that the linter cannot read would look like code without findings.
  for (const { code, message } of diagnostics) assert.ok(code !== undefined || message.startsWith("Unused "), message);
  return diagnostics;
}

/** Returns the rules that the files break. */
function lint(t: TestContext, files: Record<string, string>): string[] {
  return findings(t, files)
    .map(({ code }) => String(code))
    .toSorted();
}

// Each line of `bad` breaks the rule once, and no line of `good` does. The advice is in the message or the help of the rule.
const RULES: { name: string; rule: string; advice: RegExp; file?: string; bad: string[]; good: string[] }[] = [
  {
    name: "events are registered only in the module event_binding",
    rule: "eslint(no-restricted-properties)",
    advice: /scripts\/event_binding/,
    bad: [
      "script.on_event(defines.events.on_tick, f);",
      "script.on_nth_tick(60, f);",
      'script["on_event"](defines.events.on_tick, f);',
      "script[`on_event`](defines.events.on_tick, f);",
      "script?.on_event(defines.events.on_tick, f);",
      "script!.on_event(defines.events.on_tick, f);",
      "(script as Events).on_event(defines.events.on_tick, f);",
      "const { on_event } = script;",
      "const { on_nth_tick: register } = script;",
      "const events = script; events.on_event(defines.events.on_tick, f);",
      "script.on_init(f);",
      "script.on_load(f);",
      "script.on_configuration_changed(f);",
      "const { on_init: start } = script;",
    ],
    good: ["const on_event = 1;", "f(defines.events.on_tick);"],
  },
  {
    name: "an entity is not looked up by its unit number",
    rule: "eslint(no-restricted-properties)",
    advice: /Store the LuaEntity itself/,
    // This file may register events, but the other entry of the rule still applies.
    file: "src/scripts/event_binding.ts",
    bad: ["f(() => game.get_entity_by_unit_number(1));", "f(() => { const { get_entity_by_unit_number } = game; });"],
    good: [
      "script.on_event(defines.events.on_tick, f);",
      "script.on_nth_tick(60, f);",
      "script.on_init(f); script.on_load(f); script.on_configuration_changed(f);",
      "f(() => game.get_player(1));",
    ],
  },
  {
    name: "a module is not loaded with require()",
    rule: "eslint(no-restricted-globals)",
    advice: /Import the module at the top of the file/,
    bad: [
      'const a = require("scripts.a");',
      'function late(): void { require("scripts.a"); }',
      'pcall(require, "scripts.a");',
    ],
    good: ['import * as a from "scripts.a";', "a.require();"],
  },
  {
    name: "a module is not loaded late with import()",
    rule: "mod(no-late-import)",
    advice: /Import the module at the top of the file/,
    bad: ['function late(): void { void import("./a"); }', 'void import("./a").then(f);'],
    good: ['import * as a from "./a";', 'type A = import("./a").A;'],
  },
  {
    name: "code that runs while the file loads does not use the game",
    rule: "mod(no-game-while-loading)",
    advice: /Move this into a function that runs in an event, .* is not ready\./,
    bad: [
      "const tick = game.tick;",
      "const { surfaces } = game;",
      "const the_game = game;",
      "storage.squirrels = {};",
      'f(storage["squirrels"]);',
      "if (x) rendering.clear();",
      "for (const p of pairs(game.players)) f(p);",
      "const now = (() => game.tick)();",
      "const ticks = [1, 2].map((n) => game.tick + n);",
      "class A { static tick = game.tick; }",
      'describe("a", () => { const tick = game.tick; });',
      'describe.skip("a", () => { describe("b", function () { storage.squirrels = {}; }); });',
      'describe.each([1, 2])("a %d", (n) => { f(game.tick + n); });',
      "const at_once = (function () { return game.tick; } as Read)();",
      "f([1].every((n) => game.tick > n));",
      "f([1].filter((n) => game.tick > n));",
      "f([1].find((n) => game.tick > n));",
      "f([1].findIndex((n) => game.tick > n));",
      "f([1].flatMap((n) => [game.tick, n]));",
      "[1].forEach((n) => { f(game.tick, n); });",
      "f([1].reduce((sum, n) => sum + n * game.tick, 0));",
      "f([1].some((n) => game.tick > n));",
      "([1].map)((n) => game.tick + n);",
      // The name of a field is needed as soon as the class exists, but not its value.
      "class C { [game.tick] = 1; }",
    ],
    good: [
      "function now(): number { return game.tick; }",
      "const later = () => game.tick;",
      "script.on_init(() => { storage.squirrels = {}; });",
      "const entity = prototypes.entity, startup = settings.startup;",
      "class B { tick = game.tick; now() { return game.tick; } }",
      "type Game = typeof game;",
      "type Squirrels = typeof storage.squirrels;",
      "interface Players { all: typeof game.players.length; }",
      "const a = { game: 1, storage: 2 }; f(a.game, a.storage);",
      "function g(game: number): number { return game; }",
      'describe("a", () => { before_each(() => { storage.squirrels = {}; }); it("b", () => { f(game.tick); }); });',
      'for (const n of [1, 2]) it("a", () => { f(game.tick + n); });',
      "handlers.add(() => { f(game.tick); });",
      "map(() => game.tick);",
      "f(new Later(() => game.tick));",
      'helper.describe("a", () => { f(game.tick); });',
      "f(game_state.tick, end_game.tick, storage_keys, my_storage);",
      "{ const game = { tick: 1 }; f(game.tick); }",
      "f([1].map((game) => game + 1));",
    ],
  },
  {
    name: "a spill says whether items can land on belts",
    rule: "mod(spill-names-belts)",
    advice: /Also pass allow_belts/,
    bad: [
      "surface.spill_item_stack({ position, stack });",
      'surface["spill_item_stack"]({ position, stack });',
      "surface?.spill_item_stack({ position, stack } as Spill);",
      "const options = { position, stack }; surface.spill_item_stack(options);",
      "const typed = { position, stack } as Spill; surface.spill_item_stack(typed);",
      "surface.spill_item_stack({ position, stack } satisfies Spill);",
      "surface.spill_item_stack(<Spill>{ position, stack });",
      "surface.spill_item_stack({ position, stack }!);",
    ],
    good: [
      "surface.spill_item_stack({ position, stack, allow_belts: false });",
      "surface.spill_item_stack({ position, stack, allow_belts });",
      'surface.spill_item_stack({ position, stack, "allow_belts": true });',
      "surface.spill_item_stack({ ...defaults, position, stack });",
      "surface.spill_item_stack(unknown_options);",
      "surface.spill_inventory({ position, inventory });",
      "surface.spill_item_stack();",
      // Something else can add the option before the call.
      "let later = { position, stack }; later = complete(later); surface.spill_item_stack(later);",
      "const { inner } = { position, stack }; surface.spill_item_stack(inner);",
      "for (const each of all) surface.spill_item_stack(each);",
      "function spill(given: Spill): void { surface.spill_item_stack(given); }",
    ],
  },
  {
    name: "the contents of an inventory are read as a list",
    rule: "mod(contents-are-a-list)",
    advice: /Write for \(const \{ name, count \} of/,
    bad: [
      "for (const [name, count] of pairs(inventory.get_contents())) f(name, count);",
      "for (const name of Object.keys(inventory.get_contents())) f(name);",
      "for (const [name, count] of Object.entries(inventory.get_contents())) f(name, count);",
      "const contents = inventory.get_contents(); for (const [name] of pairs(contents)) f(name);",
    ],
    good: [
      "for (const { name, count } of inventory.get_contents()) f(name, count);",
      "const items = inventory.get_contents(); for (const item of items) f(item);",
      "for (const [key] of pairs(counts)) f(key);",
      "for (const [i, item] of ipairs(inventory.get_contents())) f(i, item);",
      "f(Object.keys(counts), pairs(f()));",
      "f(Object.values(inventory.get_contents()));",
      "f(counter.keys(inventory.get_contents()), counter.pairs(inventory.get_contents()));",
      "f(pairs());",
    ],
  },
  {
    name: "only the storage module says what the storage has",
    rule: "mod(one-storage-type)",
    advice: /Use the global storage without a declaration here, and add a missing key in src\/scripts\/storage\.ts/,
    bad: ["declare const storage: { squirels: number };", "declare global { const storage: { squirels: number }; }"],
    good: ["declare const other: number;", "function g(): void { const storage = 1; f(storage); }"],
  },
  {
    name: "the contents of an inventory are not read with for…in",
    rule: "typescript(no-for-in-array)",
    advice: /for-of/,
    bad: [
      'import type { LuaInventory } from "factorio:runtime"; export function f(items: LuaInventory): void { for (const name in items.get_contents()) print(name); }',
      "export function g(items: { get_contents: () => string[] }): void { const all = items.get_contents(); for (const name in all) print(name); }",
    ],
    good: [
      "export function f(items: { get_contents: () => string[] }): void { for (const item of items.get_contents()) print(item); }",
    ],
  },
  {
    name: "a cast does not give the storage other keys",
    rule: "typescript(no-unsafe-type-assertion)",
    advice: /Unsafe/,
    bad: [
      "declare const storage: { squirrels: number }; print((storage as unknown as { squirels: number }).squirels);",
      "print((storage as { squirrels: number; squirels: number }).squirels);",
    ],
    good: ["declare const storage: { squirrels: number }; print(storage.squirrels);"],
  },
  {
    name: "another package uses only the interface of a package",
    rule: "mod(package-interface)",
    advice: /Import scripts\/regions\/module instead\. Only the debug commands in scripts\/debug\/ and tests import/,
    file: "src/scripts/habitat/world.ts",
    bad: [
      'import { a } from "../regions/queue";',
      'import * as b from "../regions/queue";',
      'import type { C } from "../regions/queue";',
      'import { type D } from "../regions/queue";',
      'import "../regions/queue";',
      'export { e } from "../regions/queue";',
      'export type { F } from "../regions/queue";',
      'export * from "../regions/queue";',
      'export * as g from "../regions/queue";',
      'type H = import("../regions/queue").H;',
      'void import("../regions/queue");',
      'import i = require("../regions/queue");',
      'import j from "./../regions/queue";',
      'import k from "../habitat/../regions/queue";',
      'import l from "../../../src/scripts/regions/queue";',
      'import m from "../regions/queue.ts";',
      'import n from "../regions/queue/index";',
      'import o from "../regions/index";',
      'import p from "..\\\\regions\\\\queue";',
      'import q from "../regions/debug/report";',
      'import r from "../regions/queue.js";',
      'import s from "../regions/queue.d.ts";',
      'import t from "../regions/module_parts";',
      'import u from "../regions/old_debug";',
      'import * as v from "../regions/debug";',
      'import type { W } from "../regions/debug";',
    ],
    good: [
      'import * as a from "../regions/module";',
      'export type { B } from "../regions/module";',
      'import * as c from "./debug";',
      'import * as d from "./seeding";',
      'import * as e from "../habitat/seeding";',
      'import * as f from "../util/nearest";',
      'import * as g from "../storage";',
      'import type { LuaEntity } from "factorio:runtime";',
      'import { position } from "math2d";',
      'export const j = "../regions/queue";',
    ],
  },
  {
    name: "the debug commands use the debug functions of a package, but not its inside",
    rule: "mod(package-interface)",
    advice: /Import scripts\/regions\/module instead/,
    file: "src/scripts/debug/module.ts",
    bad: ['import a from "../regions/queue";', 'import b from "../regions/migrations";'],
    good: ['import c from "../regions/debug";', 'import d from "../regions/module";'],
  },
  {
    name: "gameplay code outside of a package does not use debug functions",
    rule: "mod(package-interface)",
    advice: /Only the debug commands in scripts\/debug\/ and tests import scripts\/regions\/debug/,
    file: "src/scripts/debug_steps.ts",
    bad: ['import a from "./regions/debug";'],
    good: ['import b from "./regions/module";'],
  },
  {
    name: "a test uses the inside of its own package, but not of another one",
    rule: "mod(package-interface)",
    advice: /Import scripts\/feeders\/module instead/,
    file: "src/tests/regions/recompute_test.ts",
    // The regions may use the coverage, but their tests may not.
    bad: ['import a from "../../scripts/feeders/coverage";'],
    good: ['import b from "../../scripts/regions/queue";', 'import c from "../../scripts/feeders/module";'],
  },
  {
    name: "a test of no package uses only the interfaces",
    rule: "mod(package-interface)",
    advice: /Import scripts\/\w+\/module instead/,
    file: "src/tests/scene.ts",
    bad: ['import a from "../scripts/regions/store";', 'import b from "../scripts/squirrels/stash";'],
    good: ['import c from "../scripts/regions/debug";', 'import d from "../scripts/regions/module";'],
  },
  {
    name: "a migration uses the entry point for migrations, but not the inside of a package",
    rule: "mod(package-interface)",
    advice: /Only migrations and tests import scripts\/squirrels\/migrations/,
    file: "src/migrations/2026-12-28-rename-flee-goals.ts",
    bad: [
      'import a from "../scripts/squirrels/flee";',
      'import b from "../scripts/squirrels/migrations/old";',
      'import e from "../scripts/squirrels/debug";',
    ],
    good: ['import c from "../scripts/squirrels/migrations";', 'import d from "../scripts/squirrels/module";'],
  },
  {
    name: "a test uses the entry point for migrations, because no test can run a migration",
    rule: "mod(package-interface)",
    advice: /Import scripts\/squirrels\/module instead/,
    file: "src/tests/runtime_test.ts",
    bad: ['import a from "../scripts/squirrels/stash";'],
    good: ['import b from "../scripts/squirrels/migrations";'],
  },
  {
    name: "gameplay code does not use the entry point for migrations",
    rule: "mod(package-interface)",
    advice: /Only migrations and tests import scripts\/squirrels\/migrations/,
    file: "src/scripts/surface_data.ts",
    bad: ['import a from "./squirrels/migrations";'],
    good: ['import b from "./squirrels/module";'],
  },
  {
    name: "a library is not a package of ours, also when its name looks like one",
    rule: "mod(package-interface)",
    advice: /Import scripts\/regions\/module instead/,
    file: "src/control.ts",
    bad: ['import a from "./scripts/regions/queue";'],
    good: ['import b from "scripts/regions/queue";', 'import c from "nuts/../scripts/regions/queue";'],
  },
  {
    name: "the regions use the coverage of the feeders, as #6 says",
    rule: "mod(package-interface)",
    advice: /Import scripts\/feeders\/module instead/,
    file: "src/scripts/regions/recompute.ts",
    bad: ['import a from "../feeders/inventory";'],
    good: ['import b from "../feeders/coverage";'],
  },
  {
    name: "new prototypes name their type",
    rule: "mod(extend-names-type)",
    advice: /Write data\.extend<RecipePrototype>\(\[…\]\)/,
    file: "src/prototypes/a.ts",
    bad: [
      "data.extend([{}]);",
      "data.extend([{}] as RecipePrototype[]);",
      'data["extend"]([{}]);',
      "data[`extend`]([{}]);",
      "data?.extend([{}]);",
      "data!.extend([{}]);",
      "(data as Data).extend([{}]);",
      "(data.extend)([{}]);",
      "const all = data; all.extend([{}]);",
      "const { extend } = data;",
      "const { extend: add } = data;",
      "const add_all = data.extend;",
      "f(data.extend<RecipePrototype>);",
      "f<RecipePrototype>(data.extend);",
      'const { "extend": quoted } = data;',
    ],
    good: [
      "data.extend<RecipePrototype>([{}]);",
      "data.extend<RecipePrototype | ItemPrototype>([{}]);",
      'data["extend"]<RecipePrototype>([{}]);',
      "data!.extend<RecipePrototype>([{}]);",
      "const extend = 1; f({ extend });",
      "data[`extend${suffix}`]([{}]);",
      "data[extend]([{}]);",
      "class A { #extend(): void {} f(): void { this.#extend(); } }",
      "const { raw, ...rest } = data;",
    ],
  },
  {
    name: "the value of ??=, ||= and &&= is not used",
    rule: "mod(no-logical-assignment-value)",
    advice:
      /^The compiler runs the left side twice here\. Write the assignment as a statement of its own, and read the value after it\./,
    bad: [
      "const a = (get().value ??= 1);",
      "const b = (get().value ||= 1);",
      "const c = (get().value &&= 1);",
      "const d = (get().list[key()] ??= []);",
      "function e(): number { return (get().value ??= 1); }",
      "const g = () => (get().value ??= 1);",
      "const h: () => void = () => (get().value ??= 1);",
      "const i = () => void (get().value ??= 1);",
      "export default (get().value ??= 1);",
      "if (get().value ??= 1) f();",
      "while (get().value ??= 1) f();",
      "for (; (get().value ??= 1); ) f();",
      "f(get().value ??= 1);",
      "f() && (get().value ??= 1);",
      "get().value ??= other.value ??= 1;",
      "void (get().value ??= 1);",
      "(get().value ??= 1) as number;",
      "(get().value ??= 1)!;",
      // The brackets alone make the compiler read the value.
      "(get().value ??= 1);",
      "( /* the reason */ get().value ??= 1 );",
      "for ((get().value ??= 1); ; ) f();",
      // These run the left side once, but they are rare, and the rule stays simple.
      "for (get().value ??= 1; ; ) f();",
      "for (; ; get().value ??= 1) f();",
      "get().value ??= 1, f();",
      "f(local ??= 1);",
    ],
    good: [
      "get().value ??= 1;",
      "get().value ||= 1;",
      "get().value &&= 1;",
      "get().list[key()] ??= [];",
      "(get() as Item).value ??= 1;",
      "(get().value) ??= 1;",
      "get().value ??= (1 + 2);",
      "if (f()) get().value ??= 1; else get().value ??= 2;",
      "const j = () => { get().value ??= 1; };",
      "local ??= 1; f(local);",
      "list.length &&= 0;",
      "const k = (get().value += 1);",
      "f(get().value++, ++get().value, (get().value = 1));",
      "(get().value += 1);",
      "const l = get().value ?? 1, m = get().value || 1, n = get().value && 1;",
    ],
  },
  {
    name: "a comment that hides type errors is an error, except an expected error with a reason",
    rule: "typescript(ban-ts-comment)",
    advice: /@ts-expect-error/,
    bad: ["// @ts-ignore", "/* @ts-ignore: the reason */", "/// @ts-ignore", "// @ts-expect-error"],
    good: ["// @ts-expect-error the test needs a wrong key"],
  },
  {
    name: "no comment turns off the type check of a file",
    rule: "mod(no-ts-nocheck)",
    advice: /^Remove this comment/,
    bad: ["// @ts-nocheck", "/// @ts-nocheck: the reason", "//@TS-NoCheck"],
    good: ["// Never write @ts-nocheck."],
  },
];

for (const { name, rule, advice, file = "src/scripts/bad.ts", bad, good } of RULES) {
  test(name, (t) => {
    const found = findings(t, { [file]: bad.join("\n") }).filter(({ code }) => code === rule);
    assert.deepEqual(
      found.map(({ labels }) => labels[0]?.span.line).toSorted((a, b) => Number(a) - Number(b)),
      bad.map((_, i) => i + 1),
    );
    for (const { message, help } of found) assert.match(`${message} ${help}`, advice);

    const wrong = findings(t, { [file]: good.join("\n") }).filter(({ code }) => code === rule);
    assert.deepEqual(wrong, []);
  });
}

for (const name of ["Map", "Set", "WeakMap", "WeakSet"]) {
  test(`the mod does not use ${name}, but the tools can`, (t) => {
    const code = `export const a = new ${name}();\n`;

    assert.deepEqual(lint(t, { "src/a.ts": code, "tooling/a.ts": code }), ["eslint(no-restricted-globals)"]);
  });
}

test("a module does not export a variable that changes", (t) => {
  const code = "export let a = 1;\nexport function next(): void {\n  a += 1;\n}\n";

  assert.deepEqual(lint(t, { "src/a.ts": code }), ["import(no-mutable-exports)"]);
});

test("modules do not import each other in a circle", (t) => {
  const files = {
    "src/a.ts": 'import { b } from "./b";\nexport const a = (): number => b();\n',
    "src/b.ts": 'import { a } from "./a";\nexport const b = (): number => a();\n',
  };

  assert.deepEqual(lint(t, files), ["import(no-cycle)", "import(no-cycle)"]);
});

test("modules can use the types of each other in a circle, because only types disappear from the Lua code", (t) => {
  const files = {
    "src/a.ts": 'import type { B } from "./b";\nexport type A = { b?: B };\n',
    "src/b.ts": 'import type { A } from "./a";\nexport type B = { a?: A };\n',
  };

  assert.deepEqual(lint(t, files), []);
});

test("an event that another file registers is found in each folder, also in the runtime module", (t) => {
  const code = "script.on_event(defines.events.on_tick, () => {});\n";
  const files = [
    "src/control.ts",
    "src/scripts/runtime.ts",
    "src/scripts/a/b.ts",
    "src/migrations/a.ts",
    "src/tests/a_test.ts",
  ];

  assert.deepEqual(
    lint(t, Object.fromEntries(files.map((file) => [file, code]))),
    files.map(() => "eslint(no-restricted-properties)"),
  );
});

test("the rules check every folder of the mod, and leave the tools alone", (t) => {
  const code = "script.on_nth_tick(60, f);\nvoid import('./a');\nsurface.spill_item_stack({ stack });\n";
  const places = [
    "control.ts",
    "data.ts",
    "settings.ts",
    "migrations/a.ts",
    "prototypes/a.ts",
    "scripts/a/b.ts",
    "tests/a_test.ts",
  ];
  const files = Object.fromEntries(
    [...places.map((place) => `src/${place}`), "tooling/a.ts"].map((file) => [file, code]),
  );

  const found = findings(t, files).filter(({ code: rule }) => /restricted-properties|^mod/.test(String(rule)));

  const counts = places.map(
    (place) => found.filter(({ filename }) => filename.replaceAll("\\", "/") === `src/${place}`).length,
  );
  assert.deepEqual(
    counts,
    places.map(() => 3),
  );
  assert.equal(found.length, 3 * places.length);
});

test("only the data stage must name the type for extend, because other code can have a method with this name", (t) => {
  const code = "export const a = f.extend([]);\n";
  const files = [
    "data.ts",
    "data-updates.ts",
    "settings.ts",
    "prototypes/a.ts",
    "prototypes/a/b.ts",
    "control.ts",
    "scripts/a.ts",
  ];

  const found = findings(t, Object.fromEntries(files.map((file) => [`src/${file}`, code])));

  const places = found.filter(({ code: rule }) => rule === "mod(extend-names-type)").map(({ filename }) => filename);
  assert.deepEqual(
    places.map((file) => file.replaceAll("\\", "/")).toSorted(),
    files
      .slice(0, 5)
      .map((file) => `src/${file}`)
      .toSorted(),
  );
});

test("the folder of a package is not a second interface", (t) => {
  const files = {
    "src/scripts/regions/index.ts": "export const a = 1;",
    "src/scripts/other.ts": 'import { a } from "./regions";\nprint(a);',
  };

  assert.deepEqual(lint(t, files), ["mod(package-interface)"]);
});

/** The uses of the inside of another package in our code, as `<file> -> <module>`. */
function innerUses(): string[] {
  return listFiles(path.join(ROOT, "src"))
    .filter((name) => name.endsWith(".ts"))
    .flatMap((name) => {
      const file = name.slice(0, -".ts".length);
      const code = fs.readFileSync(path.join(ROOT, "src", name), "utf8");
      return [...code.matchAll(/\b(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)].map(([, target = ""]) => [
        file,
        path.posix.join(path.posix.dirname(file), target),
      ]);
    })
    .filter(([file = "", target = ""]) => {
      const inner = /^scripts\/((?!util\/)[^/]+)\/(?!module$)/.exec(target)?.[1];
      if (/^(scripts\/debug|tests)\//.test(file) && /^scripts\/[^/]+\/debug$/.test(target)) return false;
      if (/^(migrations|tests)\//.test(file) && /^scripts\/[^/]+\/migrations$/.test(target)) return false;
      return inner !== undefined && /^(?:scripts|tests)\/([^/]+)\//.exec(file)?.[1] !== inner;
    })
    .map(([file, target]) => `${file} -> ${target}`);
}

const permits = ({ from, to }: (typeof INNER_IMPORTS)[number], use: string): boolean =>
  use.startsWith(from) && use.endsWith(` -> ${to}`);

test("the rule for packages lists each place where our code uses the inside of another package", () => {
  const uses = innerUses();

  assert.deepEqual(
    uses.filter((use) => !INNER_IMPORTS.some((entry) => permits(entry, use))),
    [],
  );
  // An entry without a use would allow a new one. Delete it.
  const unused = INNER_IMPORTS.filter((entry) => !uses.some((use) => permits(entry, use)));
  assert.deepEqual(unused, []);
});

test("a migration can use the game at once, because it runs when the game is ready", (t) => {
  const code = "export const a = game.tick + rendering.get_all_objects().length;\n";

  assert.deepEqual(lint(t, { "src/migrations/a.ts": code }), []);
  assert.deepEqual(lint(t, { "src/control.ts": code }), ["mod(no-game-while-loading)", "mod(no-game-while-loading)"]);
});

test("a declaration of the storage does not hide its use while the file loads", (t) => {
  const code = "declare const storage: { squirrels: number };\nexport const a = storage.squirrels;\n";

  for (const file of ["src/scripts/storage.ts", "src/types/storage.d.ts"]) {
    assert.deepEqual(lint(t, { [file]: code }), ["mod(no-game-while-loading)"]);
  }
});

test("a storage module of a package does not declare the storage again", (t) => {
  const code = "declare const storage: { squirels: number };\n";
  const files = ["src/scripts/squirrels/storage.ts", "src/scripts/storage_keys.ts", "src/types/old/storage.d.ts"];

  const found = findings(t, Object.fromEntries(files.map((file) => [file, code])));

  const places = found.filter(({ code: rule }) => rule === "mod(one-storage-type)").map(({ filename }) => filename);
  assert.deepEqual(places.map((file) => file.replaceAll("\\", "/")).toSorted(), files);
});

test("a permission for one folder does not count for a folder with a similar name", (t) => {
  const code = 'import a from "../feeders/coverage";\nf(a);\n';

  const found = findings(t, { "src/scripts/regions/a.ts": code, "src/scripts/regions_tools/a.ts": code });

  const places = found.filter(({ code: rule }) => rule === "mod(package-interface)").map(({ filename }) => filename);
  assert.deepEqual(
    places.map((file) => file.replaceAll("\\", "/")),
    ["src/scripts/regions_tools/a.ts"],
  );
});

test("each permission is for a folder, and names the issue that explains it", () => {
  for (const { from, to, spec } of INNER_IMPORTS) {
    assert.match(from, /\/$/, `${from} -> ${to}`);
    assert.match(spec, /^#\d+$/, `${from} -> ${to}`);
  }
});

test("a comment that turns off a rule without a finding is an error", (t) => {
  const code = "// oxlint-disable-next-line no-restricted-properties -- the reason\nprint(1);\n";

  const [finding, ...others] = findings(t, { "src/a.ts": code });

  assert.match(String(finding?.message), /Unused oxlint-disable directive/);
  assert.deepEqual(others, []);
});

// Each comment has its own file, because it also hides the finding of the next one.
test("a comment that turns off lint rules names them", (t) => {
  const bad = [
    "// eslint-disable-next-line",
    "// oxlint-disable -- the reason",
    "/* eslint-disable */",
    "f(); // oxlint-disable-line",
  ];
  const good = "// oxlint-disable-next-line no-restricted-properties -- the reason";
  const event = "\nscript.on_nth_tick(60, () => {});\n";

  const files = Object.fromEntries(bad.map((comment, i) => [`src/${i}.ts`, comment + event]));
  const found = findings(t, files).filter(({ code: rule }) => rule === "unicorn(no-abusive-eslint-disable)");

  assert.equal(found.length, bad.length);
  for (const { help } of found) assert.match(String(help), /Specify the rules/);
  assert.deepEqual(lint(t, { "src/a.ts": good + event }), []);
});
