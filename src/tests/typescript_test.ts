// The generated Lua works in the game, and next to the modules that are still Lua.

import * as position from "scripts.util.position";

function corners(area: ReturnType<typeof position.chunk_area>): LuaMultiReturn<[number, number]> {
  return $multi(area.left_top.x, area.right_bottom.y);
}

describe("TypeScript in the mod", () => {
  it("calls a Lua module, and gets several results from a function", () => {
    const [left, bottom] = corners(position.chunk_area({ x: 2, y: -1 }));

    assert.equal(64, left);
    assert.equal(0, bottom);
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

  it("reads the game", () => {
    assert.is_not_nil(game.surfaces["nauvis"]);
  });
});
