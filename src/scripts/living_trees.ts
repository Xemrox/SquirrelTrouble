// The rule for living trees (see GLOSSARY.md). Prototype type "tree" alone does
// not answer it: nut saplings and the vanilla dead trunks have that type too.
// Leaf module: regions, habitat and squirrels can all require it.

import type { BoundingBox, LuaEntity, LuaSurface, uint32 } from "factorio:runtime";
import { dead_tree_entity_names, names } from "./constants";

/** The counts of a region or a region report that make up its forest mass. */
export type TreeCounts = {
  tree_count?: number;
  sapling_count?: number;
};

const not_living_names: string[] = [names.nut_sapling];
for (const name of dead_tree_entity_names) not_living_names.push(name);

const is_not_living_name = new LuaSet<string>();
for (const name of not_living_names) is_not_living_name.add(name);

export function is_living(entity: LuaEntity): boolean {
  return entity.type === "tree" && !is_not_living_name.has(entity.name);
}

export function count(surface: LuaSurface, area: BoundingBox): uint32 {
  return (
    surface.count_entities_filtered({ area, type: "tree" }) -
    surface.count_entities_filtered({ area, name: not_living_names })
  );
}

export function find(surface: LuaSurface, area: BoundingBox): LuaEntity[] {
  const trees: LuaEntity[] = [];
  for (const entity of surface.find_entities_filtered({ area, type: "tree" })) {
    if (is_living(entity)) trees.push(entity);
  }
  return trees;
}

/**
 * The forest mass of a region or a region report: its living trees, which include the nut trees, and its saplings.
 */
export function forest_mass(report: TreeCounts): number {
  return (report.tree_count ?? 0) + (report.sapling_count ?? 0);
}
