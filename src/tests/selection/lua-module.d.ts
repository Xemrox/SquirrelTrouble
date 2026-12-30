// The main module of the selection, which is still Lua, as far as the tests use it. Delete this file when it is ported.
// It is here and not in src/types/, because only the package itself may import its inner modules.

declare module "scripts.selection.module" {
  import type { int32, LuaPlayer, uint32 } from "factorio:runtime";

  export const feeder: typeof import("../../scripts/selection/feeder");
  export const survey: typeof import("../../scripts/selection/survey");
  /** The overlay of squirrels is still Lua. */
  export const squirrel: {
    state: (
      this: void,
      player_index: uint32,
    ) => { relocation_region_x?: int32; relocation_region_y?: int32 } | undefined;
  };
  export function reset(): void;
  export function update_for_player(player: LuaPlayer | undefined, tick: uint32): void;
}
