import type {
  BoundingBox,
  ChunkPosition,
  int32,
  LuaEntity,
  LuaForce,
  LuaSurface,
  MapPosition,
  uint32,
} from "factorio:runtime";
import * as constants from "../constants";
import * as living_trees from "../living_trees";
import * as regions from "../regions/module";
import type { RegionReport } from "../regions/module";
import * as player_places from "../util/player_places";
import * as util_position from "../util/position";
import * as carrying_ops from "./carrying";
import * as decisions from "./decisions";
import * as flee from "./flee";
import * as lifecycle from "./lifecycle";
import * as modes from "./modes";
import * as movement_ops from "./movement";
import * as position_ops from "./position";
import * as record_ops from "./record";
import * as state_ops from "./state";
import * as storage_ops from "./storage";
import * as target_ops from "./target";

// Joins texts and numbers with `..`. A template such as `${region_x}:` also calls tostring() for each number.
declare const concat: LuaConcat<int32 | string, int32 | string, string>;

export interface ActiveRegionCoord {
  surface_index: uint32;
  region_x: int32;
  region_y: int32;
}

function can_spawn_at(
  surface: LuaSurface,
  position: MapPosition,
  force: LuaForce,
  minimum_player_distance: number | undefined,
): boolean {
  return (
    position_ops.position_respects_player_buffer(surface.index, position, minimum_player_distance) &&
    surface.can_place_entity({ name: constants.names.squirrel, position, force })
  );
}

export function spawn_position_near_anchor(
  surface: LuaSurface,
  anchor: MapPosition,
  radius: number | undefined,
  force: LuaForce,
  minimum_player_distance?: number,
): MapPosition | undefined {
  const max_radius = radius ?? 8;
  const found = util_position.first_in_rings(anchor, max_radius, (position) =>
    can_spawn_at(surface, position, force, minimum_player_distance),
  );
  if (found) return found;

  const fallback = surface.find_non_colliding_position(constants.names.squirrel, anchor, max_radius, 0.5, false);
  if (fallback && position_ops.position_respects_player_buffer(surface.index, fallback, minimum_player_distance)) {
    return fallback;
  }

  return undefined;
}

function region_search_anchors(area: BoundingBox): MapPosition[] {
  const center = {
    x: (area.left_top.x + area.right_bottom.x) / 2,
    y: (area.left_top.y + area.right_bottom.y) / 2,
  };

  return [
    center,
    { x: area.left_top.x + 8, y: area.left_top.y + 8 },
    { x: area.right_bottom.x - 8, y: area.left_top.y + 8 },
    { x: area.left_top.x + 8, y: area.right_bottom.y - 8 },
    { x: area.right_bottom.x - 8, y: area.right_bottom.y - 8 },
    { x: center.x, y: area.left_top.y + 10 },
    { x: center.x, y: area.right_bottom.y - 10 },
    { x: area.left_top.x + 10, y: center.y },
    { x: area.right_bottom.x - 10, y: center.y },
  ];
}

function squirrel_population_target(report: RegionReport | undefined): uint32 {
  if (!report) return 0;

  if (
    report.tree_count < constants.squirrel_min_tree_count ||
    report.forest_health < constants.squirrel_min_forest_health
  ) {
    return 0;
  }

  let target =
    1 +
    math.floor(
      math.max(report.tree_count - constants.squirrel_min_tree_count, 0) /
        constants.squirrel_tree_count_per_population_step,
    );
  if (
    report.tree_count >= constants.squirrel_stable_tree_count ||
    report.forest_health >= 25 ||
    report.squirrel_trust >= 35
  ) {
    target += 1;
  }

  if (
    report.tree_count >= constants.squirrel_dense_tree_count ||
    report.forest_health >= 40 ||
    report.squirrel_trust >= 50
  ) {
    target += 1;
  }

  if (report.habitat_pressure >= 40 || report.squirrel_unrest >= 35) target += 1;

  if (report.habitat_pressure >= 60 || report.squirrel_unrest >= 55) target += 1;

  return math.min(target, constants.max_visible_squirrels_per_region);
}

function select_spawn_tree(
  surface_index: uint32,
  trees: LuaEntity[],
  existing_count: uint32 | undefined,
): LuaEntity | undefined {
  const best: { tree: LuaEntity; distance: number }[] = [];

  for (const tree of trees) {
    if (tree.valid) {
      const entry = {
        tree,
        distance: position_ops.nearest_player_distance_squared(surface_index, tree.position) ?? math.huge,
      };
      let inserted = false;

      for (const index of $range(1, best.length)) {
        if (entry.distance > best[index - 1]!.distance) {
          table.insert(best, index, entry);
          inserted = true;
          break;
        }
      }

      if (!inserted && best.length < 4) {
        best.push(entry);
      } else if (inserted && best.length > 4) {
        best.pop();
      }
    }
  }

  if (best.length === 0) return undefined;

  return best[(existing_count ?? 0) % best.length]!.tree;
}

function eligible_spawn_position_in_area(
  surface: LuaSurface,
  area: BoundingBox,
  existing_count: uint32 | undefined,
  force: LuaForce,
): MapPosition | undefined {
  const trees = living_trees.find(surface, area);
  const minimum_distances = [constants.squirrel_spawn_player_buffer, constants.squirrel_spawn_relaxed_player_buffer];

  if (trees.length > 0) {
    const tree = select_spawn_tree(surface.index, trees, existing_count)!;
    const tree_anchors: MapPosition[] = [
      tree.position,
      { x: tree.position.x + 2.5, y: tree.position.y },
      { x: tree.position.x - 2.5, y: tree.position.y },
      { x: tree.position.x, y: tree.position.y + 2.5 },
      { x: tree.position.x, y: tree.position.y - 2.5 },
      { x: tree.position.x + 3, y: tree.position.y + 3 },
      { x: tree.position.x - 3, y: tree.position.y + 3 },
      { x: tree.position.x + 3, y: tree.position.y - 3 },
      { x: tree.position.x - 3, y: tree.position.y - 3 },
    ];

    for (const minimum_distance of minimum_distances) {
      for (const anchor of tree_anchors) {
        const position = spawn_position_near_anchor(surface, anchor, 10, force, minimum_distance);
        if (position) return position;
      }
    }
  }

  const anchors = region_search_anchors(area);
  table.sort(anchors, (left, right) => {
    const left_distance = position_ops.nearest_player_distance_squared(surface.index, left) ?? math.huge;
    const right_distance = position_ops.nearest_player_distance_squared(surface.index, right) ?? math.huge;
    return left_distance > right_distance;
  });

  for (const minimum_distance of minimum_distances) {
    for (const anchor of anchors) {
      const position = spawn_position_near_anchor(surface, anchor, 14, force, minimum_distance);
      if (position) return position;
    }
  }

  return undefined;
}

export function eligible_spawn_position(
  surface: LuaSurface,
  region_x: int32,
  region_y: int32,
  existing_count: uint32 | undefined,
  force: LuaForce,
): MapPosition | undefined {
  return eligible_spawn_position_in_area(surface, regions.region_area(region_x, region_y), existing_count, force);
}

function active_region_key(surface_index: uint32, region_x: int32, region_y: int32): string {
  return concat(surface_index, concat(":", concat(region_x, concat(":", region_y))));
}

export function active_region_coords(): ActiveRegionCoord[] {
  const seen = new LuaSet<string>();
  const coords: ActiveRegionCoord[] = [];

  for (const place of player_places.active()) {
    const center = regions.position_to_region_coord(place.position);

    for (const dx of $range(-constants.squirrel_active_region_radius, constants.squirrel_active_region_radius)) {
      for (const dy of $range(-constants.squirrel_active_region_radius, constants.squirrel_active_region_radius)) {
        const region_x = center.x + dx;
        const region_y = center.y + dy;
        const key = active_region_key(place.surface.index, region_x, region_y);
        if (!seen.has(key)) {
          seen.add(key);
          coords.push({ surface_index: place.surface.index, region_x, region_y });
        }
      }
    }
  }

  return coords;
}

export function count_region_squirrels(surface_index: uint32, region_x: int32, region_y: int32): uint32 {
  return storage_ops.get_region_squirrel_entry(surface_index, region_x, region_y).count;
}

/** fill_now reads a fresh region report and spawns up to the full target at once instead of one batch. */
export function ensure_population_in_region(
  surface: LuaSurface,
  region_x: int32,
  region_y: int32,
  tick: uint32,
  fill_now?: boolean,
): uint32 {
  const squirrel_force = record_ops.ensure_squirrel_force();
  const report = state_ops.region_report(surface.index, region_x, region_y, tick, fill_now);
  const target = squirrel_population_target(report);
  const existing = count_region_squirrels(surface.index, region_x, region_y);
  let created = 0;
  const remaining_capacity = target - existing;

  if (remaining_capacity <= 0) return 0;

  let spawn_budget = math.min(remaining_capacity, constants.squirrel_spawn_batch_per_update);

  if (fill_now) spawn_budget = remaining_capacity;

  while (created < spawn_budget) {
    const position = eligible_spawn_position(surface, region_x, region_y, existing + created, squirrel_force);
    if (!position) break;

    const record = lifecycle.spawn(surface, position, region_x, region_y, tick);
    if (!record) break;

    decisions.process_idle_decision(record, record.entity, tick);
    created += 1;
  }

  return created;
}

export function seed_chunk_population(
  surface: LuaSurface | undefined,
  chunk_position: ChunkPosition,
  area?: BoundingBox,
  tick?: uint32,
): uint32 {
  if (!(surface && surface.valid && surface.name === constants.primary_surface_name)) return 0;

  const target_area = area ?? util_position.chunk_area(chunk_position);
  const tree_count = living_trees.count(surface, target_area);

  if (tree_count < constants.squirrel_chunk_seed_min_tree_count) return 0;

  const coord = regions.position_to_region_coord({
    x: (target_area.left_top.x + target_area.right_bottom.x) / 2,
    y: (target_area.left_top.y + target_area.right_bottom.y) / 2,
  });
  const existing = count_region_squirrels(surface.index, coord.x, coord.y);

  if (existing >= math.min(constants.max_visible_squirrels_per_region, 4)) return 0;

  const squirrel_force = record_ops.ensure_squirrel_force();
  const position = eligible_spawn_position_in_area(surface, target_area, existing, squirrel_force);
  if (!position) return 0;

  return lifecycle.spawn(surface, position, coord.x, coord.y, tick ?? game.tick) ? 1 : 0;
}

export function remove_distant_squirrels(active_coords: ActiveRegionCoord[]): void {
  const is_active = new LuaSet<string>();
  for (const coord of active_coords) {
    is_active.add(active_region_key(coord.surface_index, coord.region_x, coord.region_y));
  }

  for (const [surface_index, regions_with_squirrels] of storage.squirrel_region_index ?? new LuaMap()) {
    for (const [current_region_key, region_entry] of regions_with_squirrels) {
      const [region_x, region_y] = storage_ops.parse_region_key(current_region_key);
      if (
        region_x !== undefined &&
        region_y !== undefined &&
        !is_active.has(active_region_key(surface_index, region_x, region_y))
      ) {
        const squirrel_ids: uint32[] = [];

        for (const [squirrel_id] of region_entry.ids ?? new LuaMap()) squirrel_ids.push(squirrel_id);

        for (const squirrel_id of squirrel_ids) {
          const record = storage_ops.get_squirrel_store().get(squirrel_id);
          if (record && !record.relocated) {
            // A vanished squirrel keeps its record here: remove_vanished_squirrels drops its loot first.
            const entity = target_ops.resolve_entity_reference(record.entity);
            if (entity) lifecycle.put_away(record, entity);
          }
        }
      }
    }
  }
}

/** Puts away the squirrels that are far from every player, and then adds some to the regions around the players. */
export function update(tick: uint32): void {
  const active_coords = active_region_coords();
  remove_distant_squirrels(active_coords);

  for (const coord of active_coords) {
    const surface = game.surfaces[coord.surface_index];
    if (surface) ensure_population_in_region(surface, coord.region_x, coord.region_y, tick);
  }
}

/** The squirrel leaves its loot behind and lives in the other region from now on. Returns nil when nothing moved. */
export function relocate(
  squirrel_id: uint32,
  region_x: int32,
  region_y: int32,
  tick?: uint32,
): { position: MapPosition; region_x: int32; region_y: int32 } | undefined {
  const [record, entity] = storage_ops.find_squirrel(squirrel_id);
  if (!(record && entity)) return undefined;

  const surface = entity.surface;
  const squirrel_force = record_ops.ensure_squirrel_force();
  const existing = count_region_squirrels(surface.index, region_x, region_y);
  const destination = eligible_spawn_position(surface, region_x, region_y, existing, squirrel_force);
  if (!destination) return undefined;

  carrying_ops.spill(record, surface, entity.position);

  record_ops.unindex_record(record);

  if (!entity.teleport(destination)) {
    record_ops.index_record(record);
    return undefined;
  }

  record.surface_index = surface.index;
  record.region_x = region_x;
  record.region_y = region_y;
  record.home_position = position_ops.clone(destination);
  record.relocated = true;
  flee.clear_squirrel_fear(record);
  record.state = "calm";
  const idle_entity = modes.begin(record, entity, "idle");
  record.action_due_tick = tick ?? game.tick;
  record.next_decision_tick = (tick ?? game.tick) + constants.squirrel_decision_interval;
  record.last_action_tick = tick ?? game.tick;
  record_ops.index_record(record);
  movement_ops.stop_entity(idle_entity);

  return { position: position_ops.clone(destination), region_x, region_y };
}
