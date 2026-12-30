// The modules that are still Lua, as far as TypeScript code uses them. A module leaves this file when it is ported.

declare module "scripts.feeders.module" {
  import type { BoundingBox, LuaEntity, LuaSurface, MapPosition, uint32 } from "factorio:runtime";

  export function is_feeder_entity(entity: LuaEntity | undefined): boolean | undefined;
  export function debug_state(
    surface_index: uint32,
    position: MapPosition,
  ): { name: string; nut_count: uint32; stocked: boolean; inventory_size: uint32 } | undefined;
  export function protection_radius(feeder_name: string): number;
  export function region_credit(
    surface: LuaSurface,
    area: BoundingBox,
  ): { feeder_count: uint32; stocked_feeders: uint32; stocked_feeder_credit: number };
  export function find_protecting_feeder(surface_index: uint32, position: MapPosition): LuaEntity | undefined;
}

declare module "scripts.retaliation.module" {
  import type { uint32 } from "factorio:runtime";

  export function process_feedback_expiry(tick: uint32): uint32;
}

declare module "scripts.squirrels.module" {
  import type { LuaEntity, uint32 } from "factorio:runtime";

  export function entity_for_squirrel_id(squirrel_id: uint32 | undefined): LuaEntity | undefined;
}
