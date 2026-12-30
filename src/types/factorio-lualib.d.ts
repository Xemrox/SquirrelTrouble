// The Lua libraries of Factorio, as far as TypeScript code uses them and typed-factorio does not describe them.
// They are in data/core/lualib/ of the game.

declare module "math2d" {
  import type { MapPosition } from "factorio:runtime";

  export namespace position {
    function distance_squared(this: void, p1: MapPosition, p2: MapPosition): number;
  }
}
