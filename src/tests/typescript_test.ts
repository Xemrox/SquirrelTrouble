// The generated Lua works in the game, and next to the modules that are still Lua.

import { noting } from "tests.player_messages";

/** Returns the message that the stand-in of the Lua module noted, and how many it noted. */
function note(message: string): LuaMultiReturn<[string | undefined, number]> {
  const shown: string[] = [];
  noting(game.forces["player"]!, shown).print([message]);
  return $multi(shown[0], shown.length);
}

describe("TypeScript in the mod", () => {
  it("calls a Lua module, and gets several results from a function", () => {
    const [message, count] = note("a message");

    assert.equal("a message", message);
    assert.equal(1, count);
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
