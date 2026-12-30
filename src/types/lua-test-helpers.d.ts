// The test helpers that are still Lua, as far as TypeScript tests use them. A helper leaves this file when it is ported.

declare module "tests.player_messages" {
  import type { LocalisedString, LuaForce, LuaPlayer } from "factorio:runtime";

  /** Returns a stand-in that adds the key of each printed message to `shown`. */
  export function noting(
    original: LuaPlayer | LuaForce,
    shown: string[],
  ): { print: (this: void, message: LocalisedString) => void };
}

declare module "tests.scene" {
  import type { LuaEntity, LuaSurface, MapPosition } from "factorio:runtime";

  export function surface(): LuaSurface;
  export function set_up(...places: MapPosition[]): void;
  export function tear_down(): void;
  /** Lets `tear_down` remove an entity that can be outside of the places, and returns it. */
  export function track_entity<T extends LuaEntity | undefined>(entity: T): T;
}
