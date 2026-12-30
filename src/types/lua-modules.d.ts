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

declare module "scripts.regions.module" {
  import type { LuaSurface, MapPosition, uint32 } from "factorio:runtime";

  // Each returns the stored region, but no TypeScript code uses it yet.
  export function note_tree_loss(surface_index: uint32, position: MapPosition, amount?: number, tick?: uint32): void;
  export function note_squirrel_death(
    surface_index: uint32,
    position: MapPosition,
    amount?: number,
    tick?: uint32,
  ): void;
  export function note_rough_handling(
    surface_index: uint32,
    position: MapPosition,
    amount?: number,
    tick?: uint32,
  ): void;
  export function note_successful_relocation(
    surface_index: uint32,
    position: MapPosition,
    amount?: number,
    tick?: uint32,
  ): void;
  /** Returns a report. Without `fresh`, it does not calculate the region again. */
  export function get_region_report_by_coord(
    surface: LuaSurface,
    region_x: number,
    region_y: number,
    options?: { fresh?: boolean; tick?: uint32 },
  ): void;
}
