// The modules that are still Lua, as far as TypeScript code uses them. A module leaves this file when it is ported.

declare module "scripts.feeders.module" {
  import type { BoundingBox, LuaEntity, LuaSurface, MapPosition, uint32 } from "factorio:runtime";

  export function protection_radius(feeder_name: string): number;
  export function region_credit(
    surface: LuaSurface,
    area: BoundingBox,
  ): { feeder_count: uint32; stocked_feeders: uint32; stocked_feeder_credit: number };
  export function find_protecting_feeder(surface_index: uint32, position: MapPosition): LuaEntity | undefined;
}
