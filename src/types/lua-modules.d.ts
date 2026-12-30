// The modules that are still Lua, as far as TypeScript code uses them. A module leaves this file when it is ported.

declare module "scripts.util.position" {
  import type { MapPosition } from "factorio:runtime";

  export function chunk_area(chunk: { x: number; y: number }): {
    left_top: { x: number; y: number };
    right_bottom: { x: number; y: number };
  };
  export function clone(position: MapPosition | undefined): { x: number; y: number } | undefined;
}
