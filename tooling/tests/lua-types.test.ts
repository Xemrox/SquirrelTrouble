import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { describeForLua, writeLuaTypes } from "../lua-types.ts";

test("describes functions, and the types that they use, for the Lua type check", () => {
  const source = `
    import type { LuaEntity, LuaSurface, MapPosition } from "factorio:runtime";
    import { chunk_size } from "scripts.constants";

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
  "a constant": "export const a = 1;",
  "a class": "export class A {}",
  "a default export": "export default function f(): void {}",
  "an exported expression": "export default 1;",
  "a list of exports": "const a = 1; export { a };",
})) {
  test(`refuses ${what} in an export, and names the line`, () => {
    assert.throws(() => describeForLua("scripts/a.ts", `\n${code}`), /^Error: src\/scripts\/a\.ts:2: /);
  });
}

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

  writeLuaTypes(path.join(root, "src"), path.join(root, "types"));

  const files = fs.readdirSync(path.join(root, "types"), { recursive: true, withFileTypes: true });
  assert.deepEqual(
    files.filter((entry) => entry.isFile()).map((entry) => entry.name),
    ["a.lua"],
  );
  assert.match(fs.readFileSync(path.join(root, "types/scripts/util/a.lua"), "utf8"), /function M\.f\(\) end/);
});
