// The globals that the game has only in the data stage, and that typed-factorio does not describe.
// They are in data/core/lualib/util.lua of the game, which the base game loads there. At runtime, they are nil, but not in tests, because FactorioTest loads the file.

/** The weight of one gram. */
declare const grams: number;

declare const util: typeof import("util");

declare namespace table {
  function deepcopy<T>(this: void, table: T): T;
}
