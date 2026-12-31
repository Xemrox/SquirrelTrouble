import type { BoundingBox, ChunkPosition, LuaEntity, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as living_trees from "../living_trees";
import * as regions from "../regions/module";
import * as position_ops from "../util/position";
import * as world from "./world";

function get_seeded_chunks(surface_index: uint32): LuaSet<string> {
  const known = storage.seeded_chunks.get(surface_index);
  if (known) return known;

  const created = new LuaSet<string>();
  storage.seeded_chunks.set(surface_index, created);
  return created;
}

function collect_seed_candidates(surface: LuaSurface, area: BoundingBox): LuaEntity[] {
  const candidates: LuaEntity[] = [];

  for (const tree of living_trees.find(surface, area)) {
    if (tree.name !== constants.names.nut_tree && tree.name !== constants.names.nut_tree_harvested) {
      candidates.push(tree);
    }
  }

  table.sort(candidates, (left, right) => {
    if (left.position.y === right.position.y) return left.position.x < right.position.x;

    return left.position.y < right.position.y;
  });

  return candidates;
}

function select_spread_candidates(candidates: LuaEntity[], desired_count: uint32): LuaEntity[] {
  const selected: LuaEntity[] = [];
  // The numbers of the candidates count from 1.
  const used = new LuaSet<uint32>();

  if (desired_count <= 0) return selected;

  for (const selection_index of $range(1, desired_count)) {
    let candidate_index = math.floor((selection_index * (candidates.length + 1)) / (desired_count + 1));
    candidate_index = math.max(1, math.min(candidate_index, candidates.length));

    while (used.has(candidate_index) && candidate_index < candidates.length) candidate_index += 1;

    while (used.has(candidate_index) && candidate_index > 1) candidate_index -= 1;

    const candidate = used.has(candidate_index) ? undefined : candidates[candidate_index - 1];
    if (candidate) {
      used.add(candidate_index);
      selected.push(candidate);
    }
  }

  return selected;
}

function replace_with_nut_tree(tree: LuaEntity | undefined): LuaEntity | undefined {
  if (!(tree && tree.valid && tree.surface.valid)) return undefined;

  const surface = tree.surface;
  const position = position_ops.clone(tree.position);

  if (!tree.destroy()) return undefined;

  const created = world.create_neutral_entity(surface, constants.names.nut_tree, position, false);
  if (created && created.valid) regions.mark_dirty(surface.index, position);

  return created;
}

function top_up_starting_grove(surface: LuaSurface, spawn_position: MapPosition, remaining: uint32): uint32 {
  let created = 0;

  for (const attempt of $range(1, constants.starting_grove_fallback_attempts)) {
    if (remaining <= 0) break;

    const angle = (attempt / constants.starting_grove_fallback_attempts) * math.pi * 2;
    const radius = 18 + attempt * 4;
    const anchor = {
      x: spawn_position.x + math.cos(angle) * radius,
      y: spawn_position.y + math.sin(angle) * radius,
    };
    const position = surface.find_non_colliding_position(constants.names.nut_tree, anchor, 12, 0.5, true);

    if (position) {
      const entity = world.create_neutral_entity(surface, constants.names.nut_tree, position, false);
      if (entity && entity.valid) {
        created += 1;
        remaining -= 1;
        regions.mark_dirty(surface.index, position);
      }
    }
  }

  return created;
}

export function seed_nut_trees_in_area(
  surface: LuaSurface | undefined,
  area: BoundingBox,
  desired_count?: uint32,
  allow_sparse_patch?: boolean,
): uint32 {
  if (!world.is_supported_surface(surface)) return 0;

  const candidates = collect_seed_candidates(surface, area);
  if (candidates.length === 0) return 0;

  let target_count = desired_count;
  if (target_count === undefined) {
    if (candidates.length < constants.nut_tree_seed_min_regular_trees && !allow_sparse_patch) return 0;

    target_count = math.floor(candidates.length / constants.nut_trees_per_chunk_divisor);
    if (target_count < 1) target_count = 1;

    target_count = math.min(target_count, constants.max_nut_trees_per_chunk);
  }

  target_count = math.min(target_count, candidates.length);
  let created = 0;

  for (const tree of select_spread_candidates(candidates, target_count)) {
    if (replace_with_nut_tree(tree)) created += 1;
  }

  return created;
}

export function seed_chunk(surface: LuaSurface | undefined, chunk_position: ChunkPosition, area?: BoundingBox): uint32 {
  if (!world.is_supported_surface(surface)) return 0;

  const seeded_chunks = get_seeded_chunks(surface.index);
  const key = world.chunk_key(chunk_position);
  if (seeded_chunks.has(key)) return 0;

  seeded_chunks.add(key);
  return seed_nut_trees_in_area(surface, area ?? position_ops.chunk_area(chunk_position), undefined, false);
}

export function ensure_starting_grove(surface: LuaSurface | undefined): uint32 {
  if (!world.is_supported_surface(surface)) return 0;

  const player_force = game.forces["player"];
  if (!player_force) return 0;

  const spawn_position = player_force.get_spawn_position(surface);
  const area = {
    left_top: {
      x: spawn_position.x - constants.starting_grove_radius,
      y: spawn_position.y - constants.starting_grove_radius,
    },
    right_bottom: {
      x: spawn_position.x + constants.starting_grove_radius,
      y: spawn_position.y + constants.starting_grove_radius,
    },
  };
  const existing = surface.count_entities_filtered({
    area,
    name: constants.names.nut_tree,
  });

  if (existing >= constants.starting_grove_target) return 0;

  let created = seed_nut_trees_in_area(surface, area, constants.starting_grove_target - existing, true);
  const remaining = constants.starting_grove_target - existing - created;

  if (remaining > 0) created += top_up_starting_grove(surface, spawn_position, remaining);

  return created;
}
