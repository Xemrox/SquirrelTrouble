import assert from "node:assert/strict";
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

test("writes the values of constants, so that the Lua type check finds their types", () => {
  const source = `
    const hidden = 60;
    export const count = 3;
    export const step = 0.5, below = -step;
    export const ticks = hidden * 60 * (count + 7) - 1;
    export const half = names.size / 2;
    export const mod_name = "squirrel_madness";
    export const names = { feeder: "squirrel-feeder", size: 32, on: true } as const;
    export const nut = names.feeder;
    export const list = [names.feeder, "nut", false] as const;
    export const alias = names;
  `;

  assert.deepEqual(describeForLua("scripts/a.ts", source).split("\n\n").slice(1), [
    "M.count = 3",
    "M.step = 0.5",
    "M.below = -0.5",
    "M.ticks = 35999",
    "M.half = 16",
    'M.mod_name = "squirrel_madness"',
    '---@class (exact) scripts.a.names\nM.names = {feeder = "squirrel-feeder", size = 32, on = true}',
    'M.nut = "squirrel-feeder"',
    'M.list = {"squirrel-feeder", "nut", false}',
    '---@class (exact) scripts.a.alias\nM.alias = {feeder = "squirrel-feeder", size = 32, on = true}',
    "return M\n",
  ]);
});

test("describes a constant with a written type by this type, and not by its value", () => {
  const source = `
    export const debug: boolean = false;
    export const is_feeder: Record<string, true> = { [names.feeder]: true };
  `;

  assert.deepEqual(describeForLua("a.ts", source).split("\n\n").slice(1), [
    "---@type boolean\nM.debug = nil",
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
  "a missing parameter type": "export function f(a): void {}",
  "a parameter that is taken apart": "export function f({ a }: B): void {}",
  "a rest parameter": "export function f(...a: number[]): void {}",
  "a type parameter": "export function f<T>(a: T): void {}",
  "the type any": "export function f(a: any): void {}",
  "a type with arguments": "export function f(a: LuaMap<string, number>): void {}",
  "a method": "export interface A { f(): void }",
  "an interface that extends another one": "export interface A extends B {}",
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
  "another sign than minus": 'export const a = +"1";',
  "minus before a text": 'export const a = -"1";',
  // The Lua type check would not find a misspelled field in the inner object.
  "an object in an object": "export const a = { b: { c: 1 } };",
  "an object in a list": "export const a = [{ c: 1 }];",
  "an object with a calculated key": "const b = 'c';export const a = { [b]: true };",
  "an object with a key that is no name": 'export const a = { "b-c": true };',
  "an object with the fields of another one": "const b = { c: 1 };export const a = { ...b };",
  "an object with a short field": "const b = 1;export const a = { b };",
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

test("writes one file for each module, and removes those of deleted modules", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lua-types-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };
  write("src/scripts/util/a.ts", "export function f(): void {}");
  write("src/tests/util/a_test.ts", "");
  write("src/types/b.d.ts", "");
  write("types/scripts/old.lua", "");

  const library = writeLibrary(t, "---@class LuaEntity\n");

  writeLuaTypes(path.join(root, "src"), path.join(root, "types"), library);

  const files = fs.readdirSync(path.join(root, "types"), { recursive: true, withFileTypes: true });
  assert.deepEqual(
    files.filter((entry) => entry.isFile()).map((entry) => entry.name),
    ["a.lua"],
  );
  assert.match(fs.readFileSync(path.join(root, "types/scripts/util/a.lua"), "utf8"), /function M\.f\(\) end/);

  write("src/scripts/util/b.ts", "export interface LuaEntity { a: number }");
  assert.throws(
    () => writeLuaTypes(path.join(root, "src"), path.join(root, "types"), library),
    /src\/scripts\/util\/b\.ts:1: Factorio has a type LuaEntity too/,
  );
});
