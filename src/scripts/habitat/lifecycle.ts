import type { LuaEntity, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as regions from "../regions/module";
import type { PendingReplacement, StorageBeforeEnsure, TrackedTree } from "../storage";
import * as position_util from "../util/position";
import * as world from "./world";

function remove_tracked_entries(
  entries: LuaMap<uint32, TrackedTree>,
  surface_index: uint32,
  position: MapPosition,
): void {
  for (const [entry_id, entry] of entries) {
    if (entry.surface_index === surface_index && world.positions_equal(entry.position, position)) {
      entries.delete(entry_id);
    }
  }
}

/**
 * Another mod can move a group of trees one after the other. Then two trees share a place for a moment, and both
 * entries are still needed. The entity is a tree that gets a new entry.
 */
function remove_replaced_entries(entries: LuaMap<uint32, TrackedTree>, entity: LuaEntity): void {
  for (const other of entity.surface.find_entities_filtered({ position: entity.position, name: entity.name })) {
    if (other !== entity && world.positions_equal(other.position, entity.position)) return;
  }

  remove_tracked_entries(entries, entity.surface.index, entity.position);
}

/** When two trees share the place, this is the entry of the one that stood there first. */
function find_entry_id(
  entries: LuaMap<uint32, TrackedTree>,
  surface_index: uint32,
  position: MapPosition,
): uint32 | undefined {
  let first_id: uint32 | undefined;
  for (const [entry_id, entry] of entries) {
    if (
      entry.surface_index === surface_index &&
      world.positions_equal(entry.position, position) &&
      (first_id === undefined || entry_id < first_id)
    ) {
      first_id = entry_id;
    }
  }

  return first_id;
}

function remove_first_entry(entries: LuaMap<uint32, TrackedTree>, surface_index: uint32, position: MapPosition): void {
  const entry_id = find_entry_id(entries, surface_index, position);
  if (entry_id !== undefined) entries.delete(entry_id);
}

function register_tracked_entry(
  entries: LuaMap<uint32, TrackedTree>,
  next_id_key: "next_sapling_id" | "next_harvested_nut_tree_id",
  surface_index: uint32,
  position: MapPosition,
  mature_tick: uint32,
): TrackedTree {
  const entry_id = storage[next_id_key];
  storage[next_id_key] = entry_id + 1;
  const entry: TrackedTree = {
    surface_index,
    position: position_util.clone(position),
    mature_tick,
  };
  entries.set(entry_id, entry);
  return entry;
}

function mature_tracked_entries(
  entries: LuaMap<uint32, TrackedTree>,
  current_tick: uint32,
  surface_index: uint32 | undefined,
  current_name: string,
  next_name: string,
): uint32 {
  let matured = 0;

  for (const [entry_id, entry] of entries) {
    if (entry.mature_tick <= current_tick && (surface_index === undefined || entry.surface_index === surface_index)) {
      const surface = game.surfaces[entry.surface_index];
      if (surface) {
        const entity = world.find_named_entity(surface, current_name, entry.position);
        if (entity && entity.valid) {
          const position = position_util.clone(entity.position);
          entity.destroy();

          const replacement = world.create_neutral_entity(surface, next_name, position, false);
          if (replacement && replacement.valid) {
            matured += 1;
            regions.mark_dirty(surface.index, position);
          }
        }
      }

      entries.delete(entry_id);
    }
  }

  return matured;
}

function schedule_entity_replacement(
  surface_index: uint32,
  position: MapPosition,
  name: string,
  due_tick: uint32,
): void {
  storage.pending_entity_replacements.push({
    surface_index,
    position: position_util.clone(position),
    name,
    due_tick,
  });
}

export function resolve_pending_replacements(current_tick: uint32, surface_index?: uint32): uint32 {
  // An old save can lack the list until ensure() runs.
  const stored: StorageBeforeEnsure = storage;
  const replacements = stored.pending_entity_replacements;
  if (!replacements || replacements.length === 0) return 0;

  // Without the replacements that are done, the end of the list is empty.
  const kept: (PendingReplacement | undefined)[] = replacements;
  let write_index = 0;
  let created = 0;

  for (const replacement of replacements) {
    if (
      replacement.due_tick <= current_tick &&
      (surface_index === undefined || replacement.surface_index === surface_index)
    ) {
      const surface = game.surfaces[replacement.surface_index];
      if (surface) {
        const entity = world.create_neutral_entity(surface, replacement.name, replacement.position, false);
        if (entity && entity.valid) {
          created += 1;
          regions.mark_dirty(surface.index, replacement.position);

          if (replacement.name === constants.names.nut_tree_harvested) {
            register_harvested_nut_tree(entity, current_tick);
          }
        } else {
          kept[write_index] = replacement;
          write_index += 1;
        }
      }
    } else {
      kept[write_index] = replacement;
      write_index += 1;
    }
  }

  for (const index of $range(write_index, replacements.length - 1)) kept[index] = undefined;

  return created;
}

export function register_sapling(entity: LuaEntity | undefined, tick?: uint32): TrackedTree | undefined {
  if (!(
    entity &&
    entity.valid &&
    entity.name === constants.names.nut_sapling &&
    world.is_supported_surface(entity.surface)
  )) {
    return undefined;
  }

  remove_replaced_entries(storage.saplings, entity);
  const sapling = register_tracked_entry(
    storage.saplings,
    "next_sapling_id",
    entity.surface.index,
    entity.position,
    (tick ?? game.tick) + constants.nut_sapling_growth_time,
  );
  regions.mark_dirty(entity.surface.index, entity.position);

  return sapling;
}

export function unregister_sapling(surface_index: uint32, position: MapPosition): void {
  remove_first_entry(storage.saplings, surface_index, position);
  regions.mark_dirty(surface_index, position);
}

export function mature_ready_saplings(current_tick: uint32, surface_index?: uint32): uint32 {
  return mature_tracked_entries(
    storage.saplings,
    current_tick,
    surface_index,
    constants.names.nut_sapling,
    constants.names.nut_tree,
  );
}

export function force_mature_all_saplings(current_tick: uint32, surface_index?: uint32): uint32 {
  for (const [, sapling] of storage.saplings) {
    if (surface_index === undefined || sapling.surface_index === surface_index) sapling.mature_tick = current_tick;
  }

  return mature_ready_saplings(current_tick, surface_index);
}

export function register_harvested_nut_tree(entity: LuaEntity | undefined, tick?: uint32): TrackedTree | undefined {
  if (!(
    entity &&
    entity.valid &&
    entity.name === constants.names.nut_tree_harvested &&
    world.is_supported_surface(entity.surface)
  )) {
    return undefined;
  }

  remove_replaced_entries(storage.harvested_nut_trees, entity);
  return register_tracked_entry(
    storage.harvested_nut_trees,
    "next_harvested_nut_tree_id",
    entity.surface.index,
    entity.position,
    (tick ?? game.tick) + constants.nut_tree_harvest_regrowth_time,
  );
}

export function unregister_harvested_nut_tree(surface_index: uint32, position: MapPosition): void {
  remove_first_entry(storage.harvested_nut_trees, surface_index, position);
}

export function recover_ready_harvested_nut_trees(current_tick: uint32, surface_index?: uint32): uint32 {
  return mature_tracked_entries(
    storage.harvested_nut_trees,
    current_tick,
    surface_index,
    constants.names.nut_tree_harvested,
    constants.names.nut_tree,
  );
}

export function force_recover_all_harvested_nut_trees(current_tick: uint32, surface_index?: uint32): uint32 {
  for (const [, harvested_tree] of storage.harvested_nut_trees) {
    if (surface_index === undefined || harvested_tree.surface_index === surface_index) {
      harvested_tree.mature_tick = current_tick;
    }
  }

  return recover_ready_harvested_nut_trees(current_tick, surface_index);
}

export function is_tracked_tree(entity: LuaEntity | undefined): boolean | undefined {
  return (
    entity &&
    entity.valid &&
    (entity.name === constants.names.nut_sapling || entity.name === constants.names.nut_tree_harvested)
  );
}

function entries_for(name: string): LuaMap<uint32, TrackedTree> {
  if (name === constants.names.nut_sapling) return storage.saplings;

  return storage.harvested_nut_trees;
}

/** Without known growth, the tree starts from the beginning. */
function register_with_growth(entity: LuaEntity, tick: uint32, known: TrackedTree | undefined): void {
  const register = entity.name === constants.names.nut_sapling ? register_sapling : register_harvested_nut_tree;
  const entry = register(entity, tick);
  if (entry && known) entry.mature_tick = known.mature_tick;
  regions.mark_dirty(entity.surface.index, entity.position);
}

/**
 * For a sapling or harvested nut tree that another mod cloned. It keeps the growth of its source.
 * The source can be invalid.
 */
export function register_cloned_tree(source: LuaEntity, clone: LuaEntity, tick: uint32): void {
  const entries = entries_for(clone.name);
  const source_id = source.valid ? find_entry_id(entries, source.surface.index, source.position) : undefined;
  const known = source_id !== undefined ? entries.get(source_id) : undefined;
  register_with_growth(clone, tick, known);
}

/** For a sapling or harvested nut tree that another mod moved. It keeps its growth. */
export function move_tracked_tree(
  entity: LuaEntity,
  old_surface_index: uint32,
  old_position: MapPosition,
  tick: uint32,
): void {
  const entries = entries_for(entity.name);
  const old_id = find_entry_id(entries, old_surface_index, old_position);
  const known = old_id !== undefined ? entries.get(old_id) : undefined;
  if (old_id !== undefined) entries.delete(old_id);
  register_with_growth(entity, tick, known);
}

export function harvest_nut_tree(entity: LuaEntity | undefined, tick?: uint32): boolean {
  if (!(
    entity &&
    entity.valid &&
    entity.name === constants.names.nut_tree &&
    world.is_supported_surface(entity.surface)
  )) {
    return false;
  }

  schedule_entity_replacement(
    entity.surface.index,
    entity.position,
    constants.names.nut_tree_harvested,
    (tick ?? game.tick) + 1,
  );
  regions.mark_dirty(entity.surface.index, entity.position);

  return true;
}
