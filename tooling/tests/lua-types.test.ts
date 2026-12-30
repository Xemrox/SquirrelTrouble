import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { describeForLua, readFactorioNames, writeLuaTypes } from "../lua-types.ts";

test("describes functions, and the types that they use, for the Lua type check", () => {
  const source = `
    import type { LuaEntity, LuaSurface, MapPosition } from "factorio:runtime";
    import { clamp } from "scripts.regions.math";

    /** A place. */
    export interface Place {
      key: uint | string;
      readonly position: MapPosition;
      surface?: LuaSurface;
    }
    export type Mode = "roam" | "flee";
    export type Area = { left_top: MapPosition };
    const secret = 1;
    function helper() {}

    export function find(position: MapPosition, radius?: number): LuaMultiReturn<[nearest: LuaEntity | undefined, number]> {}
    export function active(accept: (this: void, position: MapPosition) => MapPosition): (Place | undefined)[] {}
    export function box(corner: { x: number; y?: number }): void {}
  `;

  assert.equal(
    describeForLua("scripts/util/places.ts", source),
    `-- Generated from src/scripts/util/places.ts. Do not edit.
---@diagnostic disable: unused, missing-return
local M = {}

---@class (exact) Place
---@field key (uint|string)
---@field position MapPosition.struct
---@field surface? LuaSurface

---@alias Mode ("roam"|"flee")

---@alias Area {left_top: MapPosition.struct}

---@param position MapPosition
---@param radius? number
---@return (LuaEntity|nil)
---@return number
function M.find(position, radius) end

---@param accept fun(position: MapPosition.struct): MapPosition
---@return (Place|nil)[]
function M.active(accept) end

---@param corner {x: number, y?: number}
function M.box(corner) end

return M
`,
  );
});

test("describes an interface that extends others, so that Lua code also knows their fields", () => {
  const source = `
    export interface Report extends Factors, Place { scope: "cluster" }
    export interface Copy extends Report {}
  `;

  assert.deepEqual(describeForLua("a.ts", source).split("\n\n").slice(1), [
    '---@class (exact) Report : Factors, Place\n---@field scope "cluster"',
    "---@class (exact) Copy : Report",
    "return M\n",
  ]);
});

test("describes tables with any keys, and tables of which fields can be missing", () => {
  const source = `
    export function names(ids: Record<string, uint32>): LuaMap<uint32, MapPosition> {}
    export function fill(region: Partial<Region>, all: LuaMap<string, Partial<Region>>): void {}
    type Counts = { trees: number };
    export function place(positions: LuaMap<uint32, MapPosition>, counts: Partial<Counts>): void {}
  `;

  const code = describeForLua("a.ts", source);

  assert.match(code, /---@param ids table<string, uint32>\n---@return table<uint32, MapPosition\.struct>\n/);
  assert.match(code, /---@param region Partial<Region>\n---@param all table<string, Partial<Region>>\n/);
  assert.match(code, /---@param positions table<uint32, MapPosition>\n---@param counts Partial<Counts>\n/);
});

test("describes a function by the name that Lua code uses, when a function in TypeScript cannot have it", () => {
  const source = `
    function create(kind: Kind): View {}
    export { create as new };
  `;

  assert.match(describeForLua("a.ts", source), /---@param kind Kind\n---@return View\nfunction M\.new\(kind\) end\n/);
});

test("describes a module with the functions of an object as a class, also when another module contains it", () => {
  const clear = "const clear: (this: void, player_index: uint32) => boolean = view.clear;";

  assert.match(
    describeForLua("scripts/a/b.ts", `export ${clear}`),
    /\n---@class \(exact\) scripts\.a\.b\nlocal M = \{\}\n\n---@type fun\(player_index: uint32\): boolean\nM\.clear = nil\n/,
  );
  assert.doesNotMatch(describeForLua("scripts/a/b.ts", `${clear} export const a: boolean = true;`), /---@class/);
});

test("describes a module that another one passes on, so that Lua code can call its functions", () => {
  const source = `
    import * as feeder from "./feeder";
    import * as math from "../util/math";
    import * as squirrels from "scripts.squirrels.module";
    export { feeder, math, squirrels };
  `;

  assert.deepEqual(describeForLua("scripts/selection/module.ts", source).split("\n\n").slice(1), [
    'M.feeder = require("scripts.selection.feeder")',
    'M.math = require("scripts.util.math")',
    'M.squirrels = require("scripts.squirrels.module")',
    "return M\n",
  ]);
});

test("describes any object as a table", () => {
  assert.match(describeForLua("a.ts", "export interface Content { state: object }"), /---@field state table\n/);
});

test("describes a type from defines by its name, which the types of Factorio for Lua have too", () => {
  const source =
    "export function turn(direction: defines.direction, others: defines.direction[]): defines.command | undefined {}";

  assert.match(
    describeForLua("a.ts", source),
    /---@param direction defines\.direction\n---@param others defines\.direction\[\]\n---@return \(defines\.command\|nil\)\n/,
  );
});

test("describes each overload, but not the signature of the implementation", () => {
  const source = `
    export function clone(value: string): string;
    export function clone(value: string | undefined): string | undefined;
    export function clone(value: string | undefined): string | undefined { return value; }
  `;

  assert.match(
    describeForLua("a.ts", source),
    /---@overload fun\(value: string\): string\n---@param value \(string\|nil\)\n---@return \(string\|nil\)\nfunction M\.clone\(value\) end\n\nreturn M/,
  );
});

test("describes any number of values as the last parameter", () => {
  const source = `
export function f(a: string, ...places: MapPosition[]): void {}
export const g: (this: void, ...a: (number | undefined)[]) => void = f;
`;
  const code = describeForLua("a.ts", source);

  assert.match(code, /---@param a string\n---@param \.\.\. MapPosition\nfunction M\.f\(a, \.\.\.\) end\n/);
  assert.match(code, /---@type fun\(\.\.\.: \(number\|nil\)\)\nM\.g = nil\n/);
});

test("describes a function that proves that its parameter exists, so that Lua code can use it after the check", () => {
  const source = `
    export function is_usable(tick: uint32, surface: LuaSurface | undefined): surface is LuaSurface {}
    export function is_place(value?: MapPosition): value is MapPosition {}
    export function is_either(value: LuaEntity | undefined | LuaTile): value is LuaEntity | LuaTile {}
  `;

  const code = describeForLua("a.ts", source);

  // Only nil goes away. With the name of the type here, Lua code would lose a more exact type, and mistakes
  // after a failed check would stay hidden. Without `else`, the value could be nil after a failed check, also when the
  // code knew before that it exists.
  assert.match(
    code,
    /---@param surface \(LuaSurface\|nil\)\n---@return boolean\n---@return_cast surface -nil else -never\nfunction M\.is_usable\(/,
  );
  assert.match(code, /---@return boolean\n---@return_cast value -nil else -never\nfunction M\.is_place\(/);
  assert.match(code, /---@return boolean\n---@return_cast value -nil else -never\nfunction M\.is_either\(/);
});

test("writes the values of constants, so that the Lua type check finds their types", () => {
  const source = `
    const hidden = 60;
    export const count = 3;
    export const step = 0.5, below = -step;
    export const ticks = hidden * 60 * (count + 7) - 1;
    export const mod_name = "squirrel_madness";
    export const names = { feeder: "squirrel-feeder", size: 32, on: true } as const;
    export const half = names.size / 2;
    export const nut = names.feeder;
    export const text = "a \\"b\\" \\\\ c\\n";
    export const list = [names.feeder, "nut", false] as const;
    export const alias = names;
  `;

  assert.deepEqual(describeForLua("scripts/a.ts", source).split("\n\n").slice(1), [
    "M.count = 3",
    "M.step = 0.5",
    "M.below = -0.5",
    "M.ticks = 35999",
    'M.mod_name = "squirrel_madness"',
    '---@class (exact) scripts.a.names\nM.names = {feeder = "squirrel-feeder", size = 32, on = true}',
    "M.half = 16",
    'M.nut = "squirrel-feeder"',
    String.raw`M.text = "a \"b\" \\ c\n"`,
    'M.list = {"squirrel-feeder", "nut", false}',
    '---@class (exact) scripts.a.alias\nM.alias = {feeder = "squirrel-feeder", size = 32, on = true}',
    "return M\n",
  ]);
});

test("describes a constant with a written type by this type, and not by its value", () => {
  const source = `
    export const debug: boolean = false;
    export const place: MapPosition = { x: 0, y: 0 };
    export const is_feeder: Record<string, true> = { [names.feeder]: true };
  `;

  assert.deepEqual(describeForLua("a.ts", source).split("\n\n").slice(1), [
    "---@type boolean\nM.debug = nil",
    "---@type MapPosition.struct\nM.place = nil",
    "---@type table<string, true>\nM.is_feeder = nil",
    "return M\n",
  ]);
});

test("describes a module without exports, so that Lua code can load it", () => {
  assert.match(describeForLua("prototypes/recipes.ts", "data.extend([]);"), /local M = \{\}\n\nreturn M\n$/);
});

// Lua code could use each of these wrongly, and the type check would not see it.
for (const [what, code] of Object.entries({
  "a missing return type": "export function f() {}",
  "a function with another name that it could have itself": "export { f as g }; function f(): void {}",
  "a function with another name that is a word only in some places": "export { f as type }; function f(): void {}",
  "a function under its own name": "export { f }; function f(): void {}",
  "a constant with another name": "export { a as new }; const a = 1;",
  "a function of another module": 'export { f as new } from "./b"; function f(): void {}',
  "a function of another module under its own name": 'import { f } from "./b";export { f };',
  "a module with another name": 'import * as b from "./b";export { b as c };',
  "only the types of a module": 'import * as b from "./b";export type { b };',
  "a module of which only the types are imported": 'import type * as b from "./b";export { b };',
  "a module that is only a type": 'import * as b from "./b";export { type b };',
  "a module that is exported directly": 'export * as b from "./b";',
  "a missing parameter type": "export function f(a): void {}",
  "a function that proves a type by an error": "export function f(a: B | undefined): asserts a is B {}",
  "a function that proves a type, and has overloads":
    "export function f(a: string): boolean;export function f(a: B): a is B;export function f(a: B): a is B {}",
  "a function that proves one of several types": "export function f(a: string | B | undefined): a is B {}",
  "a function that proves a more exact type": "export function f(a: A | undefined): a is B {}",
  "a function that proves the type of a parameter that always exists": "export function f(a: B): a is B {}",
  "a function that proves a type which includes undefined": "export function f(a?: B): a is B | undefined {}",
  "a function that proves that nothing is there": "export function f(a: B | undefined): a is undefined {}",
  "a constant that is a function which proves a type": "export const a: (this: void, b?: B) => b is B = c;",
  "a parameter that is taken apart": "export function f({ a }: B): void {}",
  "a rest parameter whose type is no list": "export function f(...a: B): void {}",
  "a type parameter": "export function f<T>(a: T): void {}",
  "the type any": "export function f(a: any): void {}",
  "a type with arguments": "export function f(a: LuaTable<string, number>): void {}",
  "a type of a namespace": "export function f(a: b.C): void {}",
  "a type of a defines of our own":
    "declare namespace defines { type direction = string }export function f(a: defines.direction): void {}",
  "a type of an imported defines": 'import * as defines from "./b";export function f(a: defines.direction): void {}',
  "a type of another import with the name defines":
    'import type { defines } from "./b";export function f(a: defines.direction): void {}',
  "a type deeper inside of defines": "export function f(a: defines.b.C): void {}",
  "a part of a type from defines": "export function f(a: Partial<defines.direction>): void {}",
  "a part of a type without a name": "export function f(a: Partial<{ b: number }>): void {}",
  "a part of a position": "export function f(a: Partial<MapPosition>): void {}",
  "a part of a type without fields": "type B = C | D;export function f(a: Partial<B>): void {}",
  "a type with another name than in its file": 'import type { B as C } from "./b";export function f(a: C): void {}',
  "a part of a type with another name": 'import type { B as C } from "./b";export function f(a: Partial<C>): void {}',
  "an interface that extends a type with another name":
    'import { a, type B as C } from "./b";export interface A extends C {}',
  "a part of a type with arguments": "export function f(a: Partial<Record<string, number>>): void {}",
  "a method": "export interface A { f(): void }",
  "an interface that extends a type with arguments": "export interface A extends Partial<B> {}",
  "an interface that extends a type of a namespace": "export interface A extends b.C {}",
  "a variable that can change": "export let a = 1;",
  "a constant that is taken apart": "export const { a } = { a: 1 };",
  "a constant with a written type that Lua code cannot use": "export const a: Set<string> = b;",
  "a constant that is the result of a function": "export const a = f();",
  "a constant that is a function": "export const a = (): number => 1;",
  "a constant that uses an unknown name": "export const a = b;",
  "a constant that uses a name of another file": 'import { b } from "./b";export const a = b;',
  "a constant that uses a field with a written type": "const b: { c: number } = { c: 1 };export const a = b.c;",
  "a constant that uses a missing field": "const b = { c: 1 };export const a = b.d;",
  "a constant that uses a variable that can change": "let b = 1;export const a = b;",
  "a calculation with a text": 'export const a = 1 + "b";',
  "a calculation that starts with a text": 'export const a = "b" + 1;',
  "a calculation that the tool does not know": "export const a = 5 % 2;",
  "a calculation without a result": "export const a = 1 / 0;",
  "a plus sign": "export const a = +1;",
  "a plus sign before a text": 'export const a = +"1";',
  "another sign than minus": "export const a = ~1;",
  "minus before a text": 'export const a = -"1";',
  // The Lua type check would not find a misspelled field in the inner object.
  "an object in an object": "export const a = { b: { c: 1 } };",
  "an object in a list": "export const a = [{ c: 1 }];",
  "an object with a calculated key": "const b = 'c';export const a = { [b]: true };",
  "an object with a key that is no name": 'export const a = { "b-c": true };',
  "an object with the fields of another one": "const b = { c: 1 };export const a = { ...b };",
  "an object with a short field": "const b = 1;export const a = { b };",
  "a field of an object with a spread": "const b: { c?: number } = {};const d = { c: 1, ...b };export const a = d.c;",
  "a field of an object with a calculated key": "const b = 'c';const d = { c: 1, [b]: 2 };export const a = d.c;",
  "constants that use each other": "const b = c;const c = b;export const a = c;",
  "a constant that calculates with itself": "export const a = a + 1;",
  "a list that contains itself": "export const a = [a];",
  "an object that uses its own field": "export const a = { b: a.b };",
  // The build writes no code for these.
  "a declared constant": "export declare const a = 1;",
  "a declared constant with a type": "export declare const a: number;",
  "a declared function": "export declare function f(): void;",
  "a constant that uses a declared one": "declare const b = 1;export const a = b;",
  "a type assertion": "export const a = 1 as number;",
  "a class": "export class A {}",
  "a default export": "export default function f(): void {}",
  "an exported expression": "export default 1;",
  "a list of exports": "const a = 1; export { a };",
  "a type with a second name": "interface A { a: number } export type { A as LuaEntity };",
  "a type of another module": 'export type { LuaEntity } from "./b";',
  "all exports of another module": 'export * from "./b";',
  "an enum": "export enum LuaEntity { a }",
})) {
  test(`refuses ${what} in an export, and names the line`, () => {
    assert.throws(() => describeForLua("scripts/a.ts", `\n${code}`), /^Error: src\/scripts\/a\.ts:2: /);
  });
}

/** Writes a library with the types of Factorio, as the generator formats them. */
function writeLibrary(t: TestContext, runtime: string): string {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), "library-"));
  t.after(() => fs.rmSync(library, { recursive: true }));
  fs.mkdirSync(path.join(library, "runtime-api"));
  fs.writeFileSync(path.join(library, "runtime-api/a.lua"), runtime);
  fs.writeFileSync(
    path.join(library, "data.lua"),
    "---@class (exact) RecipePrototype:Prototype\n---@class EntitySearchFilters\n---@alias TriggerEffect (string)\n",
  );
  return library;
}

test("refuses a type with the name of a type of Factorio, and says what to do", (t) => {
  const library = writeLibrary(
    t,
    "---@class LuaEntity:LuaControl\n---@class (partial) LuaForce\n---@alias ForceID (string)|(LuaForce)\n  ---@enum Side\n---The class Area.\n",
  );
  const names = readFactorioNames(library);

  assert.deepEqual([...names].toSorted(), [
    "EntitySearchFilters",
    "ForceID",
    "LuaEntity",
    "LuaForce",
    "RecipePrototype",
    "Side",
    "TriggerEffect",
  ]);
  for (const [name, code] of Object.entries({
    LuaEntity: "export interface LuaEntity { a: number }",
    LuaForce: "export type LuaForce = { a: number };",
    ForceID: "export interface ForceID { a: number }",
    RecipePrototype: "export type RecipePrototype = { a: number };",
    Side: "export interface Side { a: number }",
  })) {
    assert.throws(
      () => describeForLua("scripts/a.ts", `\n${code}`, names),
      new RegExp(`^Error: src/scripts/a\\.ts:2: Factorio has a type ${name} too, so give this one another name: `),
    );
  }
  const good =
    'import type { LuaEntity } from "factorio:runtime";\ntype Side = string;\nexport type Area = { entity: LuaEntity };';
  assert.match(describeForLua("scripts/a.ts", good, names), /---@alias Area \{entity: LuaEntity\}/);
});

test("stops when the types of Factorio are missing", (t) => {
  const library = writeLibrary(t, "");

  assert.throws(() => readFactorioNames(path.join(library, "nothing")), /ENOENT/);
  assert.throws(() => readFactorioNames(library), /do not contain LuaEntity/);
  fs.writeFileSync(path.join(library, "runtime-api/a.lua"), "---@class LuaEntity\n");
  fs.writeFileSync(path.join(library, "data.lua"), "---@class RecipePrototype\n---@alias TriggerEffect (string)\n");
  assert.throws(() => readFactorioNames(library), /do not contain EntitySearchFilters/);
  fs.writeFileSync(path.join(library, "data.lua"), "---@class RecipePrototype\n---@class EntitySearchFilters\n");
  assert.throws(() => readFactorioNames(library), /do not contain TriggerEffect/);
  fs.writeFileSync(path.join(library, "runtime-api/a.lua"), "---@class LuaEntity\n");
  fs.rmSync(path.join(library, "data.lua"));
  assert.throws(() => readFactorioNames(library), /do not contain RecipePrototype/);
});

test("the Lua type check compares the names with the types that it gives to EmmyLua", () => {
  const script = fs.readFileSync(path.join(import.meta.dirname, "../../scripts/check-lua.sh"), "utf8");

  const [, compared] = /^ *node tooling\/lua-types\.ts "(.+)"$/m.exec(script) ?? [];

  assert.ok(compared);
  assert.ok(script.includes(`"library": ["${compared}"]`));
});

/** Creates `src/` with the files, and returns the paths of `src/` and of the folder for the output, `types/`. */
function createFolders(t: TestContext, files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lua-types-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return { root, source: path.join(root, "src"), output: path.join(root, "types") };
}

const listFiles = (folder: string): string[] =>
  fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);

test("writes one file for each module, and removes those of deleted modules", (t) => {
  const { root, source, output } = createFolders(t, {
    "src/scripts/util/a.ts": "export function f(): void {}",
    "src/tests/util/a_test.ts": "",
    "src/types/b.d.ts": "",
    "types/scripts/old.lua": "",
    "types/scripts/util/a.lua": "old",
  });

  writeLuaTypes(source, output, writeLibrary(t, "---@class LuaEntity\n"));

  assert.deepEqual(listFiles(output), ["a.lua"]);
  assert.match(fs.readFileSync(path.join(output, "scripts/util/a.lua"), "utf8"), /function M\.f\(\) end/);
  assert.deepEqual(fs.readdirSync(root).toSorted(), ["src", "types"]);
});

test("keeps all old files when it refuses a module", (t) => {
  const { source, output } = createFolders(t, {
    "src/a.ts": "export const a = 1;",
    "src/b.ts": "export let b = 1;",
    "types/a.lua": "old",
    "types/old.lua": "",
  });

  assert.throws(() => writeLuaTypes(source, output), /src\/b\.ts:1/);

  assert.deepEqual(listFiles(output).toSorted(), ["a.lua", "old.lua"]);
  assert.equal(fs.readFileSync(path.join(output, "a.lua"), "utf8"), "old");
});

test("refuses a part of a type without fields from another module", (t) => {
  const { source, output } = createFolders(t, {
    "src/a.ts": "export interface B { b: number }export interface C { c: number }export type D = B | C;",
    "src/d.ts": 'import type { D } from "./a";export function f(a: Partial<D>): void {}',
    "types/old.lua": "",
  });

  assert.throws(() => writeLuaTypes(source, output), /src\/d\.ts: .*Partial<D>/);

  assert.deepEqual(listFiles(output), ["old.lua"]);
});

test("accepts a part of a type with fields from another module", (t) => {
  const { source, output } = createFolders(t, {
    "src/a.ts": "export interface B { b: number }export type C = { c: number };export type D = B | C;",
    "src/d.ts": 'import type { B, C } from "./a";export function f(a: Partial<B>, b: Partial<C>): void {}',
    "types/old.lua": "",
  });

  writeLuaTypes(source, output);

  assert.deepEqual(listFiles(output).toSorted(), ["a.lua", "d.lua"]);
});

test("compares the names of all modules with the types of Factorio", (t) => {
  const { source, output } = createFolders(t, { "src/scripts/util/b.ts": "export interface LuaEntity { a: number }" });

  assert.throws(
    () => writeLuaTypes(source, output, writeLibrary(t, "---@class LuaEntity\n")),
    /src\/scripts\/util\/b\.ts:1: Factorio has a type LuaEntity too/,
  );
});

test("two runs at the same time both succeed", async (t) => {
  const { source, output } = createFolders(t, {
    "src/scripts/a.ts": "export const a = 1;",
    "src/scripts/b.ts": "export const b = 1;",
    "types/scripts/old.lua": "",
  });
  // Each pass has a file to write and one to remove, so the runs meet often.
  const code = `
    import fs from "node:fs";
    import { writeLuaTypes } from ${JSON.stringify(new URL("../lua-types.ts", import.meta.url).href)};
    const [source, output] = ${JSON.stringify([source, output])};
    for (let i = 0; i < 200; i++) {
      fs.writeFileSync(output + "/scripts/old.lua", "");
      fs.writeFileSync(output + "/scripts/a.lua", "old");
      writeLuaTypes(source, output);
    }`;
  const run = async () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe"] });
    let errors = "";
    child.stderr.on("data", (text) => (errors += String(text)));
    const [status] = await once(child, "close");
    return { status, errors };
  };

  const results = await Promise.all([run(), run()]);

  for (const { status, errors } of results) assert.equal(status, 0, errors);
  writeLuaTypes(source, output);
  assert.deepEqual(listFiles(output).toSorted(), ["a.lua", "b.lua"]);
});
