import type { LuaSurface, uint32 } from "factorio:runtime";
import { names } from "../constants";
import type { TaskHandler } from "../delayed_tasks";
import { handlers_of, of_type, type EntityKind } from "../entity_kinds";
import { handle, type Handlers } from "../event_binding";
import * as regions from "../regions/module";
import * as lifecycle from "./lifecycle";
import * as removal from "./removal";
import * as seeding from "./seeding";
import * as tutorials from "./tutorials";

// The functions themselves, so that a call through this module costs nothing more.
export const tasks: readonly TaskHandler[] = [
  lifecycle.grow_sapling,
  lifecycle.regrow_harvested_nut_tree,
  lifecycle.place_replacement,
];
export const schedule_old_trees: (this: void) => void = lifecycle.schedule_old_trees;
export const ensure_starting_grove: (this: void, surface: LuaSurface | undefined) => uint32 =
  seeding.ensure_starting_grove;

/** All entities of the type "tree", also saplings and dead trunks. The mod notes the loss of each living tree. */
export const kind: EntityKind = {
  matches: of_type(["tree"]),
  built(tree, event) {
    // The regions count the other trees themselves.
    if (tree.name === names.nut_sapling) {
      lifecycle.register_sapling(tree, game.tick);
      tutorials.maybe_show_sapling_hint(event.player_index);
    } else if (tree.name === names.nut_tree_harvested) {
      // Another mod placed it, because our own code raises no event. Its growth starts from the beginning.
      lifecycle.register_harvested_nut_tree(tree, game.tick);
      regions.mark_dirty(tree.surface.index, tree.position);
    }
  },
  removed(tree, event) {
    const mined =
      event.name === defines.events.on_player_mined_entity || event.name === defines.events.on_robot_mined_entity;
    removal.on_tree_removed(tree, mined, event.player_index, game.tick);
  },
  cloned(clone, event) {
    if (lifecycle.is_tracked_tree(clone)) lifecycle.register_cloned_tree(event.source, clone, event.tick);
  },
  moved(tree, event) {
    if (!lifecycle.is_tracked_tree(tree)) return;

    lifecycle.move_tracked_tree(tree, event.old_surface_index, event.old_position, event.tick);
    regions.mark_dirty(event.old_surface_index, event.old_position);
  },
};

export const handlers: Handlers = {
  events: [
    ...handlers_of(kind),
    handle([defines.events.on_chunk_generated], (event) => {
      seeding.seed_chunk(event.surface, event.position, event.area);
    }),
    handle([defines.events.on_research_finished], (event) => {
      tutorials.on_research_finished(event.research);
    }),
  ],
};
