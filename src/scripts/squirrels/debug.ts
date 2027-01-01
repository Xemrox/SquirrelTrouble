// What only the debug commands and tests need of the squirrels. Gameplay code uses scripts/squirrels/module.ts and must not
// import this file.

import type { BoundingBox, ChunkPosition, int32, LuaEntity, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as regions from "../regions/module";
import { run_due } from "../repeating_jobs";
import type {
  CarriedItems,
  SquirrelInAnyMode,
  SquirrelIntent,
  SquirrelMode,
  SquirrelRecord,
  SquirrelState,
  SquirrelTarget,
  SquirrelTargetType,
} from "../storage";
import * as belt_ops from "./belt";
import * as belt_theft from "./belt_theft";
import * as item_choice from "./item_choice";
import * as lifecycle from "./lifecycle";
import { jobs } from "./module";
import * as population from "./population";
import * as position_ops from "./position";
import * as record_ops from "./record";
import * as stash_ops from "./stash";
import type { AvailableStash } from "./stash";
import * as state_ops from "./state";
import * as storage_ops from "./storage";
import * as target_ops from "./target";
import * as targeting from "./targeting";
import * as variant_ops from "./variant";
import * as view from "./view";
import type { SquirrelSnapshot } from "./view";

export interface SquirrelDebugTarget {
  target_type: SquirrelTargetType;
  item_name?: string | undefined;
  count: uint32;
  position: MapPosition;
}

export interface SquirrelTargetReport {
  state: SquirrelState;
  local_target?: SquirrelDebugTarget | undefined;
  local_intent?: SquirrelIntent | undefined;
  excursion_target?: SquirrelDebugTarget | undefined;
  excursion_intent?: SquirrelIntent | undefined;
  chosen_target?: SquirrelDebugTarget | undefined;
}

export interface SquirrelReportEntry {
  squirrel_id: uint32;
  entity_name: string;
  state: SquirrelState;
  mode: SquirrelMode;
  intent?: SquirrelIntent | undefined;
  region_x: int32;
  region_y: int32;
  /** The name of the item. */
  carrying?: string | undefined;
  stash_id?: uint32 | undefined;
  belt_riding: boolean;
  position: MapPosition;
  home_position: MapPosition;
  last_action_tick: uint32;
}

export interface StashReportEntry {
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

export const snapshot: (this: void, squirrel_id: uint32) => SquirrelSnapshot | undefined = view.snapshot;

/** Returns how many squirrels it added. With `fill_now`, it adds all that are missing at once. */
export const ensure_population_in_region: (
  this: void,
  surface: LuaSurface,
  region_x: int32,
  region_y: int32,
  tick: uint32,
  fill_now?: boolean,
) => uint32 = population.ensure_population_in_region;
/** What the event of a new chunk does. */
export const seed_chunk_population: (
  this: void,
  surface: LuaSurface | undefined,
  chunk_position: ChunkPosition,
  area?: BoundingBox,
  tick?: uint32,
) => uint32 = population.seed_chunk_population;
export const count_region_squirrels: (this: void, surface_index: uint32, region_x: int32, region_y: int32) => uint32 =
  population.count_region_squirrels;

/** Returns the entity that the squirrel has now. */
export const ensure_entity_variant: (
  this: void,
  record: SquirrelRecord | undefined,
  desired_name: string,
  direction?: defines.direction,
) => LuaEntity | undefined = variant_ops.ensure_entity_variant;

/** Returns how many stashes it removed. */
export const cleanup_empty_stashes: (this: void, surface_index?: uint32) => uint32 = stash_ops.cleanup_empty_stashes;
export const available_region_stashes: (
  this: void,
  surface_index: uint32,
  region_x: int32,
  region_y: int32,
) => AvailableStash[] = stash_ops.available_region_stashes;
export const register_stash: (
  this: void,
  entity: LuaEntity | undefined,
  region_x: int32,
  region_y: int32,
) => uint32 | undefined = stash_ops.register_stash;
export const set_record_stash: (this: void, record: SquirrelRecord | undefined, stash_id: uint32 | undefined) => void =
  stash_ops.set_record_stash;
/** Returns the stash for the loot of the squirrel, and creates one when it is needed. */
export const ensure_stash: (
  this: void,
  record: SquirrelRecord,
  item_stack?: CarriedItems,
  origin_position?: MapPosition,
) => LuaEntity | undefined = stash_ops.ensure_stash;

/** Runs only the jobs of the squirrels, without the game loop. */
export function run_jobs(tick: uint32): void {
  run_due(jobs, tick);
}

function serialize_debug_target(target: SquirrelTarget | undefined): SquirrelDebugTarget | undefined {
  if (!target) return undefined;

  return {
    target_type: target.target_type,
    item_name: target.item_name,
    count: target.count,
    position: position_ops.clone(target.position),
  };
}

/** Without a surface, also when a command passes false, every squirrel and stash counts. */
function is_wanted(surface_index: uint32 | false | undefined, own_surface_index: uint32): boolean {
  return surface_index === undefined || surface_index === false || surface_index === own_surface_index;
}

/** Returns how many squirrels it removed. */
export function debug_clear_surface(surface_index?: uint32 | false): uint32 {
  let destroyed = 0;

  for (const [, record] of storage_ops.get_squirrel_store()) {
    if (is_wanted(surface_index, record.surface_index) && lifecycle.discard(record)) destroyed += 1;
  }

  return destroyed;
}

function find_belt_at(surface_index: uint32, position: MapPosition): LuaEntity | undefined {
  const surface = game.surfaces[surface_index];
  return (
    surface &&
    surface.find_entities_filtered({
      position,
      type: target_ops.BELT_TYPE_LIST,
      limit: 1,
    })[0]
  );
}

/**
 * Puts the squirrel on the belt at position. An empty belt is good enough for an inspection.
 * Returns nil when nothing happened.
 */
function sit_on_belt(
  surface_index: uint32,
  squirrel_id: uint32,
  position: MapPosition,
  tick: uint32,
  inspect: boolean,
): LuaMultiReturn<[record: SquirrelRecord | undefined, entity: LuaEntity | undefined]> {
  const [record, entity] = storage_ops.find_squirrel(squirrel_id);
  const belt = find_belt_at(surface_index, position);
  if (!(record && entity && belt)) return $multi(undefined, undefined);

  // The squirrel gets its target before its mode, so the record is of no single mode here.
  const changeable: SquirrelInAnyMode = record;
  changeable.target = item_choice.choose_belt_item(belt, record.last_loot_name, inspect);
  if (!changeable.target) return $multi(undefined, undefined);

  if (inspect) changeable.intent = "inspect";
  entity.teleport(belt.position);
  const sitting = belt_theft.start_belt_block(record, entity, belt, tick);
  belt_ops.advance_belt_ride(record, sitting, tick);
  return $multi(record, sitting);
}

export function debug_force_belt_sit(
  surface_index: uint32,
  squirrel_id: uint32,
  position: MapPosition,
  tick?: uint32,
): SquirrelSnapshot | undefined {
  const [record] = sit_on_belt(surface_index, squirrel_id, position, tick ?? game.tick, true);
  return record && view.snapshot(squirrel_id);
}

/** Puts the squirrel on the belt at the position, where it grabs once. Returns nil when it finds nothing there. */
export function debug_force_single_belt_grab(
  surface_index: uint32,
  squirrel_id: uint32,
  position: MapPosition,
  tick?: uint32,
): SquirrelSnapshot | undefined {
  const current_tick = tick ?? game.tick;
  const [record, entity] = sit_on_belt(surface_index, squirrel_id, position, current_tick, false);
  if (!(record && entity)) return undefined;

  belt_theft.perform_belt_theft(record, entity, current_tick);
  return view.snapshot(squirrel_id);
}

export function debug_target_for_squirrel(squirrel_id: uint32, tick?: uint32): SquirrelTargetReport | undefined {
  const [record, entity] = storage_ops.find_squirrel(squirrel_id);
  if (!(record && entity)) return undefined;

  const current_tick = tick ?? game.tick;
  const [state, report] = state_ops.squirrel_state_for_region(
    record.surface_index,
    record.region_x,
    record.region_y,
    current_tick,
    true,
  );
  const [local_target, local_intent] = targeting.find_local_target(
    record,
    state,
    report,
    current_tick,
    entity.position,
  );
  const [excursion_target, excursion_intent] = targeting.find_excursion_target(
    record,
    state,
    report,
    current_tick,
    entity.position,
  );
  const chosen_target = local_target ?? excursion_target;

  return {
    state,
    local_target: serialize_debug_target(local_target),
    local_intent,
    excursion_target: serialize_debug_target(excursion_target),
    excursion_intent,
    chosen_target: serialize_debug_target(chosen_target),
  };
}

function report_squirrels(surface_index: uint32 | false | undefined): SquirrelReportEntry[] {
  const entries: SquirrelReportEntry[] = [];

  for (const [squirrel_id, record] of storage_ops.get_squirrel_store()) {
    if (is_wanted(surface_index, record.surface_index)) {
      const entity = target_ops.resolve_entity_reference(record.entity);
      if (entity) {
        entries.push({
          squirrel_id,
          entity_name: entity.name,
          state: record.state,
          mode: record.mode,
          intent: record.intent,
          region_x: record.region_x,
          region_y: record.region_y,
          carrying: record.carrying && record.carrying.name,
          stash_id: record.stash_id,
          belt_riding: record.belt_ride !== undefined,
          position: position_ops.clone(entity.position),
          home_position: position_ops.clone(record.home_position),
          last_action_tick: record.last_action_tick,
        });
      }
    }
  }

  table.sort(entries, (left, right) => left.squirrel_id < right.squirrel_id);

  return entries;
}

function report_stashes(surface_index: uint32 | false | undefined): StashReportEntry[] {
  const entries: StashReportEntry[] = [];

  for (const [current_surface_index, stashes] of storage_ops.get_stashes()) {
    if (is_wanted(surface_index, current_surface_index)) {
      for (const [stash_id, stash] of stashes) {
        const entity = target_ops.resolve_entity_reference(stash.entity);
        if (entity) {
          const inventory = entity.get_inventory(defines.inventory.chest);
          entries.push({
            stash_id,
            region_x: stash.region_x,
            region_y: stash.region_y,
            position: position_ops.clone(entity.position),
            item_count: stash_ops.inventory_total_count(inventory),
          });
        }
      }
    }
  }

  table.sort(entries, (left, right) => left.stash_id < right.stash_id);

  return entries;
}

export function debug_report(surface_index?: uint32 | false, tick?: uint32): SquirrelDebugReport {
  return {
    squirrels: report_squirrels(surface_index),
    stashes: report_stashes(surface_index),
    tick: tick ?? game.tick,
  };
}

/** Calls `run_jobs` for each tick of the time, without the game loop. It begins after the start tick. */
export function debug_advance_runtime(duration: uint32, start_tick?: uint32): SquirrelDebugReport {
  let final_tick = start_tick ?? game.tick;

  for (const _ of $range(1, duration)) {
    final_tick += 1;
    run_jobs(final_tick);
  }

  return debug_report(undefined, final_tick);
}

export function debug_state_for_position(surface_index: uint32, position: MapPosition, tick?: uint32): SquirrelState {
  const coord = regions.position_to_region_coord(position);
  const [state] = state_ops.squirrel_state_for_region(surface_index, coord.x, coord.y, tick ?? game.tick, true);
  return state;
}

export function debug_item_desirability(item_name: string): number {
  return item_choice.item_desirability(item_name);
}

/** How many squirrels block a place on the belt at the position. */
export function debug_blocked_place_count(surface_index: uint32, position: MapPosition): uint32 {
  const belt = find_belt_at(surface_index, position);
  if (!belt) return 0;

  let count = 0;
  for (const line_index of $range(1, belt.get_max_transport_line_index())) {
    count += belt.get_transport_line(line_index).get_item_count(constants.names.belt_placeholder);
  }
  return count;
}

/** The position is only a wish: the squirrel appears at a free place near it. */
export function debug_spawn_squirrel(surface_index: uint32, position: MapPosition, tick?: uint32): uint32 | undefined {
  const surface = game.surfaces[surface_index];
  if (!surface) return undefined;

  const squirrel_force = record_ops.ensure_squirrel_force();
  const spawn_position = population.spawn_position_near_anchor(surface, position, 16, squirrel_force);
  if (!spawn_position) return undefined;

  const coord = regions.position_to_region_coord(spawn_position);
  const record = lifecycle.spawn(surface, spawn_position, coord.x, coord.y, tick ?? game.tick);
  return record && record.squirrel_id;
}
