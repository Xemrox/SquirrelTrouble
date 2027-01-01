// What only the debug commands and tests use of the habitat. Gameplay code uses scripts/habitat/module.ts and must not
// import this file.

import type { BoundingBox, LuaEntity, LuaSurface, uint32 } from "factorio:runtime";
import type { TrackedTree } from "../storage";
import * as lifecycle from "./lifecycle";
import * as removal from "./removal";
import * as seeding from "./seeding";

export const register_sapling: (this: void, entity: LuaEntity | undefined, tick?: uint32) => TrackedTree | undefined =
  lifecycle.register_sapling;
export const register_harvested_nut_tree: (
  this: void,
  entity: LuaEntity | undefined,
  tick?: uint32,
) => TrackedTree | undefined = lifecycle.register_harvested_nut_tree;
export const force_mature_all_saplings: (this: void, surface_index?: uint32) => uint32 =
  lifecycle.force_mature_all_saplings;
export const force_recover_all_harvested_nut_trees: (this: void, surface_index?: uint32) => uint32 =
  lifecycle.force_recover_all_harvested_nut_trees;
/** What the event of a removed tree does. So a test can choose the tick. */
export const on_tree_removed: (
  this: void,
  tree: LuaEntity,
  mined: boolean,
  player_index: uint32 | undefined,
  tick: uint32,
) => void = removal.on_tree_removed;
export const seed_nut_trees_in_area: (
  this: void,
  surface: LuaSurface | undefined,
  area: BoundingBox,
  desired_count?: uint32,
  allow_sparse_patch?: boolean,
) => uint32 = seeding.seed_nut_trees_in_area;
