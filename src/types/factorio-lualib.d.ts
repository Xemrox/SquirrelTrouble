// The Lua libraries of Factorio, as far as TypeScript code uses them and typed-factorio does not describe them.
// They are in data/core/lualib/ of the game.

declare module "math2d" {
  import type { MapPosition } from "factorio:runtime";

  export namespace position {
    function distance(this: void, p1: MapPosition, p2: MapPosition): number;
    function distance_squared(this: void, p1: MapPosition, p2: MapPosition): number;
    function add(this: void, p1: MapPosition, p2: MapPosition): MapPosition;
    function subtract(this: void, p1: MapPosition, p2: MapPosition): MapPosition;
    function multiply_scalar(this: void, vec: MapPosition, scalar: number): MapPosition;
  }

  export namespace vector {
    function length(this: void, vec: MapPosition): number;
  }
}
