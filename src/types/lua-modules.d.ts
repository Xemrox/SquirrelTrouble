// The modules that are still Lua, as far as TypeScript code uses them. A module leaves this file when it is ported.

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
  export interface SquirrelSnapshot {
    surface_index: uint32;
    region_x: int32;
    region_y: int32;
    entity_name: string;
    position: MapPosition;
    home_position: MapPosition;
    mode: import("../scripts/storage").SquirrelMode;
    intent?: import("../scripts/storage").SquirrelIntent;
    destination?: MapPosition;
    belt_riding: boolean;
    /** Whether the squirrel has its sitting variant. */
    belt_pose_render: boolean;
    feared_player_index?: uint32;
    fear_until_tick?: uint32;
    fear_position?: MapPosition;
    /** Whether the picture of the loot is there. */
    render_sprite: boolean;
    /** Whether the count of the loot is there. */
    render_count: boolean;
    carrying?: { name: string; count: uint32 };
  }

  export function snapshot(squirrel_id: uint32): SquirrelSnapshot | undefined;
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
  /** Calls `on_tick` for each tick of the time, without the game loop. It begins after the start tick. */
  export function debug_advance_runtime(duration: uint32, start_tick?: uint32): DebugReport;
  export function debug_target_for_squirrel(squirrel_id: uint32, tick?: uint32): { state: SquirrelState } | undefined;
  export function debug_state_for_position(surface_index: uint32, position: MapPosition, tick?: uint32): SquirrelState;
  export function debug_item_desirability(item_name: string): number;
  export function debug_belt_block_count(surface_index: uint32, position: MapPosition): uint32;
  /** The position is only a wish: the squirrel appears at a free place near it. */
  export function debug_spawn_squirrel(surface_index: uint32, position: MapPosition, tick?: uint32): uint32 | undefined;
  export function rebuild_indexes(): void;
  export function on_tick(tick: uint32): void;
  export function on_squirrel_removed(entity: LuaEntity | undefined, tick?: uint32): void;
  export function register_cloned_stash(entity: LuaEntity): void;
  export function forget_expired_targets(tick: uint32): void;
  export function forget_unused_belt_blocks(): void;
  /** Gives each squirrel that looks panicked its normal entity again. */
  export function normalize_entity_variants(): void;
  export function debug_force_belt_sit(
    surface_index: uint32,
    squirrel_id: uint32,
    position: MapPosition,
    tick?: uint32,
  ): SquirrelSnapshot | undefined;
  /** Puts the squirrel on the belt at the position, where it grabs once. Returns nil when it finds nothing there. */
  export function debug_force_single_belt_grab(
    surface_index: uint32,
    squirrel_id: uint32,
    position: MapPosition,
    tick?: uint32,
  ): SquirrelSnapshot | undefined;
}

// The inner modules of the squirrels. Outside of the package, only the tests in INNER_IMPORTS of tooling/lint-rules.ts can
// use them.

declare module "scripts.squirrels.cooldowns" {
  import type { LuaEntity, uint32 } from "factorio:runtime";

  export function target_is_on_cooldown(entity: LuaEntity, tick: uint32): boolean | undefined;
  export function note_target_cooldown(entity: LuaEntity, tick: uint32): void;
  export function theft_is_available(record: import("../scripts/storage").SquirrelRecord, tick: uint32): boolean;
  /** From now on, the squirrel and its region wait before the next theft. */
  export function note_theft(record: import("../scripts/storage").SquirrelRecord, tick: uint32): void;
}

declare module "scripts.squirrels.excursion" {
  // The tests of the lint rules copy only this folder, where a union with a type from outside is a finding.
  type Maybe<T> = T | undefined;

  /** Stores a copy of the target, and the intent. Without a target, the squirrel forgets both. */
  export function set_excursion_focus(
    record: import("../scripts/storage").SquirrelRecord,
    target: Maybe<import("../scripts/storage").SquirrelTarget>,
    intent: Maybe<import("../scripts/storage").SquirrelIntent>,
  ): void;
}

declare module "scripts.squirrels.targeting" {
  import type { MapPosition, uint32 } from "factorio:runtime";

  type Maybe<T> = T | undefined;

  export function find_excursion_target(
    record: import("../scripts/storage").SquirrelRecord,
    state: import("../scripts/storage").SquirrelState,
    report: Maybe<import("../scripts/regions/module").RegionReport>,
    tick: uint32,
    origin_position: MapPosition,
  ): LuaMultiReturn<
    [
      target: Maybe<import("../scripts/storage").SquirrelTarget>,
      intent: Maybe<import("../scripts/storage").SquirrelIntent>,
    ]
  >;
  /** The next belt for a thief: one where it can sit, or an underground belt beside it. */
  export function find_nearby_belt_target(
    record: import("../scripts/storage").SquirrelRecord,
    state: import("../scripts/storage").SquirrelState,
    report: Maybe<import("../scripts/regions/module").RegionReport>,
    tick: uint32,
    origin_position: MapPosition,
    item_name: string,
    quality: string | undefined,
  ): Maybe<import("../scripts/storage").SquirrelTarget>;
}

declare module "scripts.squirrels.variant" {
  import type { defines, LuaEntity } from "factorio:runtime";

  /** Replaces the entity of the squirrel when it has another name, and returns the entity. */
  export function ensure_entity_variant(
    record: ReturnType<typeof storage.squirrels.get>,
    desired_name: string,
    direction?: defines.direction,
  ): LuaEntity | undefined;
}

declare module "scripts.surface_data" {
  import type { uint32 } from "factorio:runtime";

  export function remove(surface_index: uint32): void;
}
