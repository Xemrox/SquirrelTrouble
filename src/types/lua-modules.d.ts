// The modules that are still Lua, as far as TypeScript code uses them. A module leaves this file when it is ported.

// The inner modules of the squirrels. Outside of the package, only the tests in INNER_IMPORTS of tooling/lint-rules.ts can
// use them.

declare module "scripts.squirrels.debug" {
  import type { int32, MapPosition, uint32 } from "factorio:runtime";

  type SnapshotOrNil = ReturnType<typeof import("../scripts/squirrels/module").snapshot>;

  interface SquirrelDebugTarget {
    target_type: import("../scripts/storage").SquirrelTargetType;
    item_name?: string;
    count: uint32;
    position: MapPosition;
  }

  export interface SquirrelTargetReport {
    state: import("../scripts/storage").SquirrelState;
    local_target?: SquirrelDebugTarget;
    local_intent?: import("../scripts/storage").SquirrelIntent;
    excursion_target?: SquirrelDebugTarget;
    excursion_intent?: import("../scripts/storage").SquirrelIntent;
    chosen_target?: SquirrelDebugTarget;
  }

  interface SquirrelReportEntry {
    squirrel_id: uint32;
    entity_name: string;
    state: import("../scripts/storage").SquirrelState;
    mode: import("../scripts/storage").SquirrelMode;
    intent?: import("../scripts/storage").SquirrelIntent;
    region_x: int32;
    region_y: int32;
    /** The name of the item. */
    carrying?: string;
    stash_id?: uint32;
    belt_riding: boolean;
    position: MapPosition;
    home_position: MapPosition;
    last_action_tick: uint32;
  }

  interface StashReportEntry {
    stash_id: uint32;
    region_x: int32;
    region_y: int32;
    position: MapPosition;
    item_count: uint32;
  }

  export interface SquirrelDebugReport {
    squirrels: SquirrelReportEntry[];
    stashes: StashReportEntry[];
    tick: uint32;
  }

  export function debug_clear_surface(surface_index?: uint32): uint32;
  export function debug_force_belt_sit(
    surface_index: uint32,
    squirrel_id: uint32,
    position: MapPosition,
    tick?: uint32,
  ): SnapshotOrNil;
  export function debug_force_single_belt_grab(
    surface_index: uint32,
    squirrel_id: uint32,
    position: MapPosition,
    tick?: uint32,
  ): SnapshotOrNil;
  export function debug_target_for_squirrel(squirrel_id: uint32, tick?: uint32): SquirrelTargetReport | undefined;
  export function debug_report(surface_index?: uint32, tick?: uint32): SquirrelDebugReport;
  export function debug_state_for_position(
    surface_index: uint32,
    position: MapPosition,
    tick?: uint32,
  ): import("../scripts/storage").SquirrelState;
  export function debug_item_desirability(item_name: string): number;
  export function debug_belt_block_count(surface_index: uint32, position: MapPosition): uint32;
  export function debug_spawn_squirrel(surface_index: uint32, position: MapPosition, tick?: uint32): uint32 | undefined;
}

declare module "scripts.squirrels.population" {
  import type { BoundingBox, ChunkPosition, int32, LuaSurface, MapPosition, uint32 } from "factorio:runtime";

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
  export function relocate(
    squirrel_id: uint32,
    region_x: int32,
    region_y: int32,
    tick?: uint32,
  ): { position: MapPosition; region_x: int32; region_y: int32 } | undefined;
  /** Puts away the squirrels that are far from every player, and then adds some to the regions around the players. */
  export function update(tick: uint32): void;
}
