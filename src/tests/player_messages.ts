// Notes the messages that players see. A script cannot read what LuaPlayer.print and LuaForce.print show, so a
// test puts a stand-in in place of the real object.

import type { LocalisedString, LuaForce, LuaPlayer, PlayerIndex } from "factorio:runtime";

/** Runs the action while the global variable has another value. */
export function with_global(name: string, value: object, action: (this: void) => void): void {
  const globals: Record<string, unknown> = _G;
  const original = globals[name];
  rawset(globals, name, value);
  const [ok, message] = pcall(action);
  rawset(globals, name, original);
  assert(ok, message);
}

/**
 * Returns a stand-in that adds the key of each printed message to `shown`, and has all other values of the original.
 * `values` are those that differ from the original.
 */
export function noting(
  original: LuaPlayer | LuaForce,
  shown: string[],
  values?: object,
): { print: (this: void, message: LocalisedString) => void } {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the next statement adds the function
  const stand_in = (values ?? {}) as ReturnType<typeof noting>;
  stand_in.print = (message) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the mod prints only lists that start with a key
    shown.push((message as [string])[0]);
  };
  return setmetatable(stand_in, {
    __index(this: object, key: keyof typeof original): unknown {
      return original[key];
    },
  });
}

/**
 * Runs the action while `game.get_player` returns a stand-in for the first player. Returns the keys of the messages
 * to this player and to its force.
 */
export function during(action: (this: void) => void): string[] {
  const shown: string[] = [];
  const real_game = game;
  const player = real_game.players[1]!;
  const force = noting(player.force, shown);
  const reader = noting(player, shown, { force });
  const stand_in = setmetatable(
    {
      get_player: (index: PlayerIndex) => (index === player.index ? reader : real_game.get_player(index)),
    },
    { __index: real_game },
  );

  with_global("game", stand_in, action);
  return shown;
}
