// The modules that are still Lua, as far as TypeScript code uses them. A module leaves this file when it is ported.

declare module "scripts.habitat.module" {
  import type { MapPosition, uint32 } from "factorio:runtime";

  export function resolve_pending_replacements(current_tick: uint32, surface_index?: uint32): uint32;
  export function unregister_sapling(surface_index: uint32, position: MapPosition): void;
  export function force_recover_all_harvested_nut_trees(current_tick: uint32, surface_index?: uint32): uint32;
}

declare module "scripts.incidents.module" {
  import type { LuaEntity, LuaPlayer, uint32 } from "factorio:runtime";

  export function report_rough_handling(
    squirrel: LuaEntity | undefined,
    player: LuaPlayer,
    tick: uint32,
  ): { kind: string } | undefined;
}

declare module "scripts.retaliation.module" {
  import type { uint32 } from "factorio:runtime";

  export function process_feedback_expiry(tick: uint32): uint32;
}

declare module "scripts.squirrels.module" {
  import type { int32, LuaEntity, MapPosition, uint32 } from "factorio:runtime";

  export function is_squirrel_entity(entity: LuaEntity | undefined): boolean | undefined;
  export function squirrel_id_for_entity(entity: LuaEntity | undefined): uint32 | undefined;
  export function entity_for_squirrel_id(squirrel_id: uint32 | undefined): LuaEntity | undefined;
  export function snapshot(
    squirrel_id: uint32,
  ):
    | { surface_index: uint32; region_x: int32; region_y: int32; position: MapPosition; home_position: MapPosition }
    | undefined;
  export function selection_overlay_state(
    entity: LuaEntity | undefined,
    tick?: uint32,
  ):
    | {
        state: "calm" | "curious" | "mischievous" | "agitated" | "grieving";
        local_radius: number;
        belt_interest_radius: number;
        region_x: int32;
        region_y: int32;
        habitat_pressure?: number;
      }
    | undefined;
  /** The position is only a wish: the squirrel appears at a free place near it. */
  export function debug_spawn_squirrel(surface_index: uint32, position: MapPosition, tick?: uint32): uint32 | undefined;
  export function debug_force_belt_sit(
    surface_index: uint32,
    squirrel_id: uint32,
    position: MapPosition,
    tick?: uint32,
  ): { entity_name: string } | undefined;
}
