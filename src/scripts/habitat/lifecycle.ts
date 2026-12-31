// The trees that become nut trees: saplings, and picked nut trees. And the picked nut trees that take the place of mined ones.
//
// Each of them has a delayed task for its due tick. When a tree vanishes without an event, its task finds only the entry, and
// removes it.

import type { LuaEntity, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as delayed_tasks from "../delayed_tasks";
import * as regions from "../regions/module";
import type { PendingReplacement, TrackedTree } from "../storage";
import * as position_util from "../util/position";
import * as world from "./world";

/** A kind of tree that becomes a nut tree. */
interface GrowingKind {
  readonly name: string;
  readonly entries: "saplings" | "harvested_nut_trees";
  readonly next_id: "next_sapling_id" | "next_harvested_nut_tree_id";
  readonly task: "habitat.sapling" | "habitat.harvested_nut_tree";
  readonly growth_time: uint32;
}

const SAPLING: GrowingKind = {
  name: constants.names.nut_sapling,
  entries: "saplings",
  next_id: "next_sapling_id",
  task: "habitat.sapling",
  growth_time: constants.nut_sapling_growth_time,
};

const PICKED_NUT_TREE: GrowingKind = {
  name: constants.names.nut_tree_harvested,
  entries: "harvested_nut_trees",
  next_id: "next_harvested_nut_tree_id",
  task: "habitat.harvested_nut_tree",
  growth_time: constants.nut_tree_harvest_regrowth_time,
};

/** Creates the task that lets a tree grow. When that is overdue already, it grows at the next tick. */
function schedule_growth(
  kind: GrowingKind,
  tree_id: uint32,
  { surface_index, mature_tick }: Pick<TrackedTree, "surface_index" | "mature_tick">,
): uint32 {
  return delayed_tasks.run_at(delayed_tasks.not_too_early(mature_tick), kind.task, { surface_index, tree_id });
}

function remove_entry(kind: GrowingKind, tree_id: uint32, entry: TrackedTree): void {
  delayed_tasks.cancel(entry.task_id);
  storage[kind.entries].delete(tree_id);
}

function remove_entries_at(kind: GrowingKind, surface_index: uint32, position: MapPosition): void {
  for (const [tree_id, entry] of storage[kind.entries]) {
    if (entry.surface_index === surface_index && world.positions_equal(entry.position, position)) {
      remove_entry(kind, tree_id, entry);
    }
  }
}

/**
 * Another mod can move a group of trees one after the other. Then two trees share a place for a moment, and both
 * entries are still needed. The entity is a tree that gets a new entry.
 */
function remove_replaced_entries(kind: GrowingKind, entity: LuaEntity): void {
  for (const other of entity.surface.find_entities_filtered({ position: entity.position, name: entity.name })) {
    if (other !== entity && world.positions_equal(other.position, entity.position)) return;
  }

  remove_entries_at(kind, entity.surface.index, entity.position);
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

/** Removes the entry of the tree that stood there first, and returns it. */
function take_first_entry(kind: GrowingKind, surface_index: uint32, position: MapPosition): TrackedTree | undefined {
  const entries = storage[kind.entries];
  const tree_id = find_entry_id(entries, surface_index, position);
  const entry = tree_id !== undefined ? entries.get(tree_id) : undefined;
  if (tree_id !== undefined && entry) remove_entry(kind, tree_id, entry);
  return entry;
}

/** Returns nothing for an entity of another kind, and on a surface without squirrels. */
function register(kind: GrowingKind, entity: LuaEntity | undefined, mature_tick: uint32): TrackedTree | undefined {
  if (!(entity && entity.valid && entity.name === kind.name && world.is_supported_surface(entity.surface))) {
    return undefined;
  }

  remove_replaced_entries(kind, entity);
  const tree_id = storage[kind.next_id];
  storage[kind.next_id] = tree_id + 1;
  const surface_index = entity.surface.index;
  const entry: TrackedTree = {
    surface_index,
    position: position_util.clone(entity.position),
    mature_tick,
    task_id: schedule_growth(kind, tree_id, { surface_index, mature_tick }),
  };
  storage[kind.entries].set(tree_id, entry);
  return entry;
}

/** Puts a nut tree in the place of the tree. Returns false when the tree is gone, or when the game creates no nut tree. */
function grow(kind: GrowingKind, tree_id: uint32): boolean {
  const entry = storage[kind.entries].get(tree_id);
  if (!entry) return false;

  remove_entry(kind, tree_id, entry);
  const surface = game.surfaces[entry.surface_index];
  const tree = surface && world.find_named_entity(surface, kind.name, entry.position);
  if (!(surface && tree && tree.valid)) return false;

  const position = position_util.clone(tree.position);
  tree.destroy();
  const nut_tree = world.create_neutral_entity(surface, constants.names.nut_tree, position, false);
  if (!(nut_tree && nut_tree.valid)) return false;

  regions.mark_dirty(surface.index, position);
  return true;
}

/** Lets all trees of the kind grow at once, and returns how many did. */
function grow_all(kind: GrowingKind, surface_index: uint32 | undefined): uint32 {
  let grown = 0;
  for (const [tree_id, entry] of storage[kind.entries]) {
    if ((surface_index === undefined || entry.surface_index === surface_index) && grow(kind, tree_id)) grown += 1;
  }
  return grown;
}

export const grow_sapling = delayed_tasks.on_due("habitat.sapling", ({ tree_id }) => {
  grow(SAPLING, tree_id);
});

export const regrow_harvested_nut_tree = delayed_tasks.on_due("habitat.harvested_nut_tree", ({ tree_id }) => {
  grow(PICKED_NUT_TREE, tree_id);
});

export function register_sapling(entity: LuaEntity | undefined, tick?: uint32): TrackedTree | undefined {
  const sapling = register(SAPLING, entity, (tick ?? game.tick) + SAPLING.growth_time);
  if (sapling) regions.mark_dirty(sapling.surface_index, sapling.position);
  return sapling;
}

export function unregister_sapling(surface_index: uint32, position: MapPosition): void {
  take_first_entry(SAPLING, surface_index, position);
  regions.mark_dirty(surface_index, position);
}

export function force_mature_all_saplings(surface_index?: uint32): uint32 {
  return grow_all(SAPLING, surface_index);
}

export function register_harvested_nut_tree(entity: LuaEntity | undefined, tick?: uint32): TrackedTree | undefined {
  return register(PICKED_NUT_TREE, entity, (tick ?? game.tick) + PICKED_NUT_TREE.growth_time);
}

export function unregister_harvested_nut_tree(surface_index: uint32, position: MapPosition): void {
  take_first_entry(PICKED_NUT_TREE, surface_index, position);
}

export function force_recover_all_harvested_nut_trees(surface_index?: uint32): uint32 {
  return grow_all(PICKED_NUT_TREE, surface_index);
}

export function is_tracked_tree(entity: LuaEntity | undefined): boolean | undefined {
  return entity && entity.valid && (entity.name === SAPLING.name || entity.name === PICKED_NUT_TREE.name);
}

function kind_of(name: string): GrowingKind {
  return name === SAPLING.name ? SAPLING : PICKED_NUT_TREE;
}

/** Without known growth, the tree starts from the beginning. */
function register_with_growth(
  kind: GrowingKind,
  entity: LuaEntity,
  tick: uint32,
  known: TrackedTree | undefined,
): void {
  register(kind, entity, known ? known.mature_tick : tick + kind.growth_time);
  regions.mark_dirty(entity.surface.index, entity.position);
}

/**
 * For a sapling or harvested nut tree that another mod cloned. It keeps the growth of its source.
 * The source can be invalid.
 */
export function register_cloned_tree(source: LuaEntity, clone: LuaEntity, tick: uint32): void {
  const kind = kind_of(clone.name);
  const entries = storage[kind.entries];
  const source_id = source.valid ? find_entry_id(entries, source.surface.index, source.position) : undefined;
  const known = source_id !== undefined ? entries.get(source_id) : undefined;
  register_with_growth(kind, clone, tick, known);
}

/** For a sapling or harvested nut tree that another mod moved. It keeps its growth. */
export function move_tracked_tree(
  entity: LuaEntity,
  old_surface_index: uint32,
  old_position: MapPosition,
  tick: uint32,
): void {
  const kind = kind_of(entity.name);
  // The new entry gets a new task, which names the new surface.
  const known = take_first_entry(kind, old_surface_index, old_position);
  register_with_growth(kind, entity, tick, known);
}

/** Creates the task that places the entity. When that is overdue already, it runs at the next tick. */
function schedule_replacement(surface_index: uint32, replacement_id: uint32, due_tick: uint32): uint32 {
  const tick = delayed_tasks.not_too_early(due_tick);
  return delayed_tasks.run_at(tick, "habitat.replacement", { surface_index, replacement_id });
}

function next_replacement_id(): uint32 {
  const replacement_id = storage.next_entity_replacement_id;
  storage.next_entity_replacement_id = replacement_id + 1;
  return replacement_id;
}

/** Returns false when the game creates no entity. */
function place(surface: LuaSurface, { name, position }: PendingReplacement, tick: uint32): boolean {
  const entity = world.create_neutral_entity(surface, name, position, false);
  if (!(entity && entity.valid)) return false;

  regions.mark_dirty(surface.index, position);
  register_harvested_nut_tree(entity, tick);
  return true;
}

/** Puts a picked nut tree in the place of a mined one. When the game creates none, it tries again in each tick. */
export const place_replacement = delayed_tasks.on_due("habitat.replacement", ({ replacement_id }, tick) => {
  const replacements = storage.pending_entity_replacements;
  const index = replacements.findIndex((entry) => entry.replacement_id === replacement_id);
  const replacement = replacements[index];
  if (!replacement) return;

  const surface = game.surfaces[replacement.surface_index];
  if (surface && !place(surface, replacement, tick)) {
    replacement.task_id = schedule_replacement(replacement.surface_index, replacement_id, tick + 1);
  } else {
    replacements.splice(index, 1);
  }
});

export function harvest_nut_tree(entity: LuaEntity | undefined, tick?: uint32): boolean {
  if (!(
    entity &&
    entity.valid &&
    entity.name === constants.names.nut_tree &&
    world.is_supported_surface(entity.surface)
  )) {
    return false;
  }

  const surface_index = entity.surface.index;
  const replacement_id = next_replacement_id();
  const due_tick = (tick ?? game.tick) + 1;
  storage.pending_entity_replacements.push({
    replacement_id,
    task_id: schedule_replacement(surface_index, replacement_id, due_tick),
    surface_index,
    position: position_util.clone(entity.position),
    name: constants.names.nut_tree_harvested,
    due_tick,
  });
  regions.mark_dirty(surface_index, entity.position);

  return true;
}

/**
 * For the migration: saves from before 2026-12-31 have no tasks. Each growing tree and each replacement gets one, with its old
 * due tick.
 */
export function schedule_old_trees(): void {
  for (const kind of [SAPLING, PICKED_NUT_TREE]) {
    for (const [tree_id, entry] of storage[kind.entries]) entry.task_id = schedule_growth(kind, tree_id, entry);
  }
  for (const replacement of storage.pending_entity_replacements) {
    const { surface_index, due_tick } = replacement;
    replacement.replacement_id = next_replacement_id();
    replacement.task_id = schedule_replacement(surface_index, replacement.replacement_id, due_tick);
  }
}
