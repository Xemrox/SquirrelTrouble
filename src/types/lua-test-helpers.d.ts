// The test helpers that are still Lua, as far as TypeScript tests use them. A helper leaves this file when it is ported.

declare module "tests.scene" {
  import type { LuaEntity, LuaSurface, MapPosition } from "factorio:runtime";

  export function surface(): LuaSurface;
  export function set_up(...places: MapPosition[]): void;
  export function tear_down(): void;
  /** Lets `tear_down` remove an entity that can be outside of the places, and returns it. */
  export function track_entity<T extends LuaEntity | undefined>(entity: T): T;
}
