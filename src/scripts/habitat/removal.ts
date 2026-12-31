// What it means for the forest when a tree goes away.

import type { LuaEntity, uint32 } from "factorio:runtime";
import { names } from "../constants";
import * as living_trees from "../living_trees";
import * as regions from "../regions/module";
import * as lifecycle from "./lifecycle";
import * as tutorials from "./tutorials";

/**
 * For every entity of the type "tree", also saplings and dead trunks. `mined` means by the engineer or a robot: a death or
 * a removal by another mod is not mined.
 */
export function on_tree_removed(tree: LuaEntity, mined: boolean, player_index: uint32 | undefined, tick: uint32): void {
  const { name, position, surface } = tree;

  if (name === names.nut_sapling) {
    lifecycle.unregister_sapling(surface.index, position);
    return;
  }

  // Only a nut tree can be harvested, and only on a surface with squirrels. Elsewhere, mining it is a tree loss.
  if (mined && lifecycle.harvest_nut_tree(tree, tick)) {
    tutorials.maybe_show_harvest_hint(player_index);
    return;
  }

  if (name === names.nut_tree_harvested) lifecycle.unregister_harvested_nut_tree(surface.index, position);

  if (!living_trees.is_living(tree)) return;

  // The hint reads the losses of the region, so this one must be noted before.
  regions.note_tree_loss(surface.index, position, 1, tick);
  tutorials.maybe_show_deforestation_hint(player_index, surface, position, tick);
}
