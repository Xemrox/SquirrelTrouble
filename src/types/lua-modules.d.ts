// The modules that are still Lua, as far as TypeScript code uses them. A module leaves this file when it is ported.

declare module "scripts.runtime" {
  export function register(): void;
}

declare module "scripts.squirrels.belt_theft" {
  import type { LuaEntity, uint32 } from "factorio:runtime";

  /** Reads the intent, the item and the line of the target from the record. Returns the entity that now sits there. */
  export function start_belt_block(
    record: import("../scripts/storage").SquirrelRecord,
    entity: LuaEntity,
    belt_entity: LuaEntity,
    tick: uint32,
  ): LuaEntity;
}

declare module "scripts.squirrels.module" {
  import type {
    BoundingBox,
    ChunkPosition,
    int32,
    LuaEntity,
    LuaPlayer,
    LuaSurface,
    MapPosition,
    uint32,
  } from "factorio:runtime";

  type SquirrelState = import("../scripts/storage").SquirrelState;
  type DebugReport = { squirrels: { squirrel_id: uint32 }[]; stashes: { stash_id: uint32 }[]; tick: uint32 };

  export function is_squirrel_entity(entity: LuaEntity | undefined): boolean | undefined;
  export function squirrel_id_for_entity(entity: LuaEntity | undefined): uint32 | undefined;
  /** The squirrel flees from the player. Returns its entity, which can be another one after that. */
  export function on_hurt(entity: LuaEntity, tick: uint32 | undefined, player: LuaPlayer): LuaEntity;
  /** The squirrel lives in the other region from now on. Returns nil when nothing moved. */
  export function relocate_squirrel(
    squirrel_id: uint32,
    region_x: int32,
    region_y: int32,
    tick?: uint32,
  ): { position: MapPosition; region_x: int32; region_y: int32 } | undefined;
  /** The squirrel flees from the player, unless this player scared it a short time ago. */
  export function on_step(entity: LuaEntity, tick: uint32, player: LuaPlayer): void;
  export function entity_for_squirrel_id(squirrel_id: uint32 | undefined): LuaEntity | undefined;
  export function snapshot(squirrel_id: uint32):
    | {
        surface_index: uint32;
        region_x: int32;
        region_y: int32;
        position: MapPosition;
        home_position: MapPosition;
        mode: string;
        feared_player_index?: uint32;
        fear_until_tick?: uint32;
      }
    | undefined;
  export function selection_overlay_state(
    entity: LuaEntity | undefined,
    tick?: uint32,
  ):
    | {
        state: SquirrelState;
        local_radius: number;
        belt_interest_radius: number;
        region_x: int32;
        region_y: int32;
        habitat_pressure?: number;
      }
    | undefined;
  /** Returns how many squirrels it added. With `fill_now`, it adds all that are missing at once. */
  export function ensure_population_in_region(
    surface: LuaSurface,
    region_x: int32,
    region_y: int32,
    tick: uint32,
    fill_now?: boolean,
  ): uint32;
  export function seed_chunk_population(
    surface: LuaSurface | undefined,
    chunk_position: ChunkPosition,
    area?: BoundingBox,
    tick?: uint32,
  ): uint32;
  /** Returns how many stashes it removed. */
  export function cleanup_empty_stashes(surface_index?: uint32): uint32;
  /** Returns how many squirrels it removed. */
  export function debug_clear_surface(surface_index?: uint32): uint32;
  export function debug_report(surface_index?: uint32, tick?: uint32): DebugReport;
  export function debug_advance_runtime(duration: uint32, start_tick?: uint32): DebugReport;
  export function debug_target_for_squirrel(squirrel_id: uint32, tick?: uint32): { state: SquirrelState } | undefined;
  export function debug_state_for_position(surface_index: uint32, position: MapPosition, tick?: uint32): SquirrelState;
  export function debug_item_desirability(item_name: string): number;
  export function debug_belt_block_count(surface_index: uint32, position: MapPosition): uint32;
  /** The position is only a wish: the squirrel appears at a free place near it. */
  export function debug_spawn_squirrel(surface_index: uint32, position: MapPosition, tick?: uint32): uint32 | undefined;
  export function rebuild_indexes(): void;
  export function debug_force_belt_sit(
    surface_index: uint32,
    squirrel_id: uint32,
    position: MapPosition,
    tick?: uint32,
  ): { entity_name: string } | undefined;
  export function debug_force_single_belt_grab(
    surface_index: uint32,
    squirrel_id: uint32,
    position: MapPosition,
    tick?: uint32,
  ): { entity_name: string } | undefined;
}

// The inner modules of the squirrels. Only the tests in INNER_IMPORTS of tooling/lint-rules.ts can use them.

declare module "scripts.squirrels.variant" {
  import type { defines, LuaEntity } from "factorio:runtime";

  /** Replaces the entity of the squirrel when it has another name, and returns the entity. */
  export function ensure_entity_variant(
    record: ReturnType<typeof storage.squirrels.get>,
    desired_name: string,
    direction?: defines.direction,
  ): LuaEntity | undefined;
}
