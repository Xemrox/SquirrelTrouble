import type { int32, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import type { PlayerRegionCenter, QueuedRegion, StorageBeforeEnsure } from "../storage";
import * as player_places from "../util/player_places";
import * as recompute from "./recompute";
import * as store from "./store";
import type { RegionCoord } from "./store";

// Joins texts and numbers with `..`, as in math.ts.
declare const concat: LuaConcat<int32 | string, int32 | string, string>;

interface RegionOffset {
  dx: int32;
  dy: int32;
  distance_squared: int32;
  manhattan: int32;
}

let ACTIVE_REGION_OFFSETS: RegionOffset[] | undefined;

function refresh_region_key(surface_index: uint32, region_x: int32, region_y: int32): string {
  return concat(surface_index, concat(":", concat(region_x, concat(":", region_y))));
}

function get_region_refresh_queue(): QueuedRegion[] {
  const stored: StorageBeforeEnsure = storage;
  stored.region_refresh_queue ??= [];
  return stored.region_refresh_queue;
}

function get_region_refresh_enqueued(): LuaMap<string, true> {
  const stored: StorageBeforeEnsure = storage;
  stored.region_refresh_enqueued ??= new LuaMap();
  return stored.region_refresh_enqueued;
}

function get_player_region_centers(): LuaMap<uint32 | string, PlayerRegionCenter> {
  const stored: StorageBeforeEnsure = storage;
  stored.player_region_centers ??= new LuaMap();
  return stored.player_region_centers;
}

function active_region_offsets(): RegionOffset[] {
  if (ACTIVE_REGION_OFFSETS) return ACTIVE_REGION_OFFSETS;

  const offsets: RegionOffset[] = [];

  for (const dx of $range(-constants.active_region_radius, constants.active_region_radius)) {
    for (const dy of $range(-constants.active_region_radius, constants.active_region_radius)) {
      offsets.push({
        dx,
        dy,
        distance_squared: dx * dx + dy * dy,
        manhattan: math.abs(dx) + math.abs(dy),
      });
    }
  }

  table.sort(offsets, (left, right) => {
    if (left.distance_squared !== right.distance_squared) return left.distance_squared < right.distance_squared;

    if (left.manhattan !== right.manhattan) return left.manhattan < right.manhattan;

    if (left.dx !== right.dx) return left.dx < right.dx;

    return left.dy < right.dy;
  });

  ACTIVE_REGION_OFFSETS = offsets;
  return ACTIVE_REGION_OFFSETS;
}

function needs_recompute(surface: LuaSurface, region_x: int32, region_y: int32, tick: uint32): boolean {
  return recompute.region_needs_recompute(store.get_or_create(surface.index, region_x, region_y), tick);
}

function enqueue(surface: LuaSurface | undefined, region_x: int32, region_y: int32, tick: uint32): boolean {
  if (!(surface && surface.valid)) return false;

  if (!needs_recompute(surface, region_x, region_y, tick)) return false;

  const key = refresh_region_key(surface.index, region_x, region_y);
  const enqueued = get_region_refresh_enqueued();
  if (enqueued.has(key)) return false;

  get_region_refresh_queue().push({ surface_index: surface.index, region_x, region_y });
  enqueued.set(key, true);
  return true;
}

interface ActiveCenter {
  key: uint32 | string;
  surface: LuaSurface;
  center: RegionCoord;
}

/** Returns each active place of the connected players with its surface and region. */
function active_centers(): ActiveCenter[] {
  const centers: ActiveCenter[] = [];

  for (const place of player_places.active()) {
    centers.push({
      key: place.key,
      surface: place.surface,
      center: store.position_to_region_coord(place.position),
    });
  }

  return centers;
}

function in_active_area(surface_index: uint32, region_x: int32, region_y: int32): boolean {
  for (const entry of active_centers()) {
    if (
      entry.surface.index === surface_index &&
      math.abs(region_x - entry.center.x) <= constants.active_region_radius &&
      math.abs(region_y - entry.center.y) <= constants.active_region_radius
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Queues the region at position when it lies in a connected player's active
 * area. Regions outside every active area stay dirty until refresh reaches them.
 */
export function enqueue_if_active(surface_index: uint32, position: MapPosition, tick?: uint32): boolean {
  const coord = store.position_to_region_coord(position);
  if (!in_active_area(surface_index, coord.x, coord.y)) return false;

  return enqueue(game.surfaces[surface_index], coord.x, coord.y, tick ?? game.tick);
}

export function process(limit?: uint32, tick?: uint32): { processed: uint32; queued: uint32 } {
  const queue = get_region_refresh_queue();
  const enqueued = get_region_refresh_enqueued();
  let processed = 0;
  const current_tick = tick ?? game.tick;
  const batch_limit = limit ?? constants.region_refresh_batch_size;

  while (processed < batch_limit) {
    const entry = table.remove(queue, 1);
    if (!entry) break;

    const key = refresh_region_key(entry.surface_index, entry.region_x, entry.region_y);
    enqueued.delete(key);

    const surface = game.surfaces[entry.surface_index];
    if (surface && needs_recompute(surface, entry.region_x, entry.region_y, current_tick)) {
      recompute.recompute_region(surface, entry.region_x, entry.region_y, current_tick);
      processed += 1;
    }
  }

  return { processed, queued: queue.length };
}

export function refresh(force?: boolean): uint32 {
  const seen = new LuaSet<string>();
  const player_centers = get_player_region_centers();
  const active_keys = new LuaSet<uint32 | string>();
  let enqueued = 0;
  const current_tick = game.tick;

  for (const entry of active_centers()) {
    const { surface, center } = entry;
    const previous = player_centers.get(entry.key);
    const center_changed =
      force ||
      !previous ||
      previous.surface_index !== surface.index ||
      previous.x !== center.x ||
      previous.y !== center.y;

    active_keys.add(entry.key);
    player_centers.set(entry.key, { surface_index: surface.index, x: center.x, y: center.y });

    if (center_changed) {
      for (const offset of active_region_offsets()) {
        const region_x = center.x + offset.dx;
        const region_y = center.y + offset.dy;
        const key = refresh_region_key(surface.index, region_x, region_y);

        if (!seen.has(key)) {
          if (enqueue(surface, region_x, region_y, current_tick)) enqueued += 1;
          seen.add(key);
        }
      }
    }
  }

  for (const [key] of player_centers) {
    if (!active_keys.has(key)) player_centers.delete(key);
  }

  if (force || enqueued > 0) storage.last_refresh_tick = current_tick;

  return enqueued;
}
