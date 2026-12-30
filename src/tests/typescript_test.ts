// The generated Lua works in the game, and next to the modules that are still Lua.

import { clamp } from "scripts.regions.math";

function limits(value: number): LuaMultiReturn<[number, number]> {
  return $multi(clamp(value, 0, 64), clamp(value, -32, 0));
}

describe("TypeScript in the mod", () => {
  it("calls a Lua module, and gets several results from a function", () => {
    const [positive, negative] = limits(100);

    assert.equal(64, positive);
    assert.equal(0, negative);
  });

  it("uses the helper library of TypeScriptToLua", () => {
    assert.same(
      [2, 4],
      [1, 2, 3, 4].filter((value) => value % 2 === 0),
    );
  });

  it("creates an object as plain data, without a metatable", () => {
    const base = { x: 1 };

    assert.is_nil(getmetatable({ ...base, y: 2 }));
  });

  it("names the TypeScript file in a stack trace", () => {
    assert.is_not_nil(string.find(debug.traceback(), "/tests/typescript_test%.ts:%d+: "));
  });

  it("reads the game", () => {
    assert.is_not_nil(game.surfaces["nauvis"]);
  });
});
