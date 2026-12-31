import type { int32, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import type { Region } from "../storage";
import type { Area } from "../util/position";
import * as cluster from "./cluster";
import * as events from "./events";
import type { RegionEventField } from "./events";
import * as factors from "./factors";
import type { ClusterReport, RegionReportBase } from "./factors";
import * as queue from "./queue";
import * as recompute from "./recompute";
import * as store from "./store";
import type { RegionCoord } from "./store";

export function position_to_region_coord(position: MapPosition): RegionCoord {
  return store.position_to_region_coord(position);
}

export function region_area(region_x: int32, region_y: int32): Area {
  return store.region_area(region_x, region_y);
}

/** It stands here and not in factors.ts, because the squirrels need it too. */
export interface RegionReport extends RegionReportBase {
  surface_index: uint32;
  region_x: int32;
  region_y: int32;
  recent_tree_loss_window_ticks: uint32;
  recent_conflict_window_ticks: uint32;
  last_updated_tick: uint32;
}

export interface RegionReportOptions {
  /** Recompute the region first when it needs it. */
  fresh?: boolean;
  tick?: uint32 | undefined;
}

export function serialize(region: Region): RegionReport {
  const report: Partial<RegionReport> = {
    surface_index: region.surface_index,
    region_x: region.region_x,
    region_y: region.region_y,
    recent_tree_loss_window_ticks: constants.recent_tree_loss_window,
    recent_conflict_window_ticks: constants.squirrel_conflict_window,
    last_updated_tick: region.last_updated_tick,
    drivers: region.drivers,
  };
  factors.copy_to_report(region, report);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the line above has added all other fields
  return report as RegionReport;
}

function note_event(
  surface_index: uint32,
  position: MapPosition,
  field: RegionEventField,
  amount?: number,
  tick?: uint32,
): Region {
  const coord = store.position_to_region_coord(position);
  const region = store.get_or_create(surface_index, coord.x, coord.y);
  events.note(region, field, amount, tick);
  region.dirty = true;
  queue.enqueue_if_active(surface_index, position, tick);
  return region;
}

export function note_tree_loss(surface_index: uint32, position: MapPosition, amount?: number, tick?: uint32): Region {
  return note_event(surface_index, position, "tree_loss_events", amount, tick);
}

export function note_squirrel_death(
  surface_index: uint32,
  position: MapPosition,
  amount?: number,
  tick?: uint32,
): Region {
  return note_event(surface_index, position, "squirrel_death_events", amount, tick);
}

export function note_rough_handling(
  surface_index: uint32,
  position: MapPosition,
  amount?: number,
  tick?: uint32,
): Region {
  return note_event(surface_index, position, "rough_handling_events", amount, tick);
}

/**
 * Records a relocation in the origin region at position. When
 * destination_position is given, the destination region is queued for a
 * refresh too (if it needs one); the event itself counts for the origin only.
 */
export function note_successful_relocation(
  surface_index: uint32,
  position: MapPosition,
  amount?: number,
  tick?: uint32,
  destination_position?: MapPosition,
): Region {
  const region = note_event(surface_index, position, "relocation_events", amount, tick);
  if (destination_position) queue.enqueue_if_active(surface_index, destination_position, tick);
  return region;
}

export function mark_dirty(surface_index: uint32, position: MapPosition): Region {
  const coord = store.position_to_region_coord(position);
  const region = store.get_or_create(surface_index, coord.x, coord.y);
  region.dirty = true;
  queue.enqueue_if_active(surface_index, position, game.tick);
  return region;
}

export function forget_expired_events(tick: uint32): void {
  events.forget_expired(tick);
}

/** Called from the runtime tick dispatcher: recomputes up to limit queued regions. */
export function process_queue(limit?: uint32, tick?: uint32): { processed: uint32; queued: uint32 } {
  return queue.process(limit, tick);
}

/**
 * Queues the regions around each connected player. force re-queues even when
 * the player stayed in the same region.
 */
export function refresh_active_regions(force?: boolean): uint32 {
  return queue.refresh(force);
}

/**
 * Returns the region report at a region coordinate. The report is the cached
 * one by default; pass options.fresh = true to recompute the region first when
 * it needs it (dirty, never computed, or stale at options.tick).
 */
export function get_region_report_by_coord(
  surface: LuaSurface,
  region_x: int32,
  region_y: int32,
  options?: RegionReportOptions,
): RegionReport {
  if (options && options.fresh) {
    return serialize(recompute.ensure_region_recomputed(surface, region_x, region_y, options.tick ?? game.tick));
  }

  return serialize(store.get_or_create(surface.index, region_x, region_y));
}

/** Returns the region report at a map position. Same options as get_region_report_by_coord. */
export function get_region_report_at_position(
  surface: LuaSurface,
  position: MapPosition,
  options?: RegionReportOptions,
): RegionReport {
  const coord = store.position_to_region_coord(position);
  return get_region_report_by_coord(surface, coord.x, coord.y, options);
}

/**
 * The forest cluster report is a separate report: it spans the connected
 * forest around position, not one region.
 */
export function get_forest_cluster_report_at_position(
  surface: LuaSurface,
  position: MapPosition,
  tick?: uint32,
): ClusterReport {
  return cluster.build_forest_cluster(surface, position, tick);
}
