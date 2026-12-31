// What happens when an entity is built, removed, cloned, moved or damaged. Several packages react to these events, and the
// kind of the entity decides which ones.

import type {
  LuaEntity,
  LuaInventory,
  OnEntityClonedEvent,
  OnEntityDamagedEvent,
  PlayerIndex,
  ScriptRaisedTeleportedEvent,
} from "factorio:runtime";
import * as constants from "./constants";
import { handle, handle_entities, type Handlers } from "./event_binding";
import * as feeders from "./feeders/module";
import * as habitat from "./habitat/module";
import * as incidents from "./incidents/module";
import * as living_trees from "./living_trees";
import * as regions from "./regions/module";
import * as selection from "./selection/module";
import * as squirrels from "./squirrels/module";

/** What the four events have in common when an entity appears. Only on_built_entity has a player. */
interface EntityCreatedEvent {
  readonly entity: LuaEntity;
  readonly player_index?: PlayerIndex;
}

/** What the four events have in common when an entity goes away. */
interface EntityRemovedEvent {
  readonly entity: LuaEntity;
  readonly name: defines.events;
  /** Only on_player_mined_entity has it. */
  readonly player_index?: PlayerIndex;
  /** Only on_entity_died has it. */
  readonly cause?: LuaEntity;
  /** The items that the player or the robot gets. Only the events for mining have it. */
  readonly buffer?: LuaInventory;
}

function player_index_from_actor(actor: LuaEntity | undefined): PlayerIndex | undefined {
  if (!(actor && actor.valid)) return undefined;

  if (actor.type === "character" && actor.player) return actor.player.index;

  return undefined;
}

function on_entity_removed(event: EntityRemovedEvent): void {
  squirrels.remove_placeholder_from_mined(event.buffer);

  const entity = event.entity as LuaEntity | undefined;
  if (!(entity && entity.valid)) return;

  if (entity.name === constants.names.nut_sapling) {
    habitat.unregister_sapling(entity.surface.index, entity.position);
    return;
  }

  if (squirrels.is_squirrel_entity(entity)) {
    selection.squirrel.clear_entity(entity);

    if (event.name === defines.events.on_entity_died) {
      const player_index = player_index_from_actor(event.cause);
      if (player_index !== undefined) {
        incidents.report_death(entity.surface, entity.position, game.get_player(player_index), game.tick);
      }
    }

    squirrels.on_squirrel_removed(entity, game.tick);
    return;
  }

  if (entity.name === constants.names.nut_tree) {
    if (event.name === defines.events.on_player_mined_entity || event.name === defines.events.on_robot_mined_entity) {
      habitat.harvest_nut_tree(entity, game.tick);

      if (event.player_index !== undefined) habitat.maybe_show_harvest_hint(event.player_index);

      return;
    }
  } else if (entity.name === constants.names.nut_tree_harvested) {
    habitat.unregister_harvested_nut_tree(entity.surface.index, entity.position);
  }

  if (living_trees.is_living(entity)) {
    regions.note_tree_loss(entity.surface.index, entity.position, 1, game.tick);
    habitat.maybe_show_deforestation_hint(event.player_index, entity.surface, entity.position, game.tick);
    return;
  }

  if (feeders.is_feeder_entity(entity)) {
    feeders.unregister(entity);
    return;
  }

  if (entity.name === constants.names.survey_station) {
    selection.survey.clear_entity(entity);
    regions.mark_dirty(entity.surface.index, entity.position);
  }
}

function on_entity_created(event: EntityCreatedEvent): void {
  const entity = event.entity as LuaEntity | undefined;
  if (!(entity && entity.valid)) return;

  if (entity.name === constants.names.nut_sapling) {
    habitat.register_sapling(entity, game.tick);

    if (event.player_index !== undefined) habitat.maybe_show_sapling_hint(event.player_index);
  } else if (feeders.is_feeder_entity(entity)) {
    feeders.register(entity);

    if (event.player_index !== undefined) {
      const player = game.get_player(event.player_index);
      if (player) player.print(["message.squirrel-madness-feeder-placed"]);
    }
  } else if (entity.name === constants.names.survey_station) {
    regions.mark_dirty(entity.surface.index, entity.position);

    if (event.player_index !== undefined) {
      const player = game.get_player(event.player_index);
      if (player) player.print(["message.squirrel-madness-survey-station-placed"]);
    }
  }
}

/** An entity that another mod cloned. No player built it, so no message appears. */
function on_entity_cloned(event: OnEntityClonedEvent): void {
  const clone = event.destination as LuaEntity | undefined;
  if (!(clone && clone.valid)) return;

  if (habitat.is_tracked_tree(clone)) {
    habitat.register_cloned_tree(event.source, clone, event.tick);
  } else if (feeders.is_feeder_entity(clone)) {
    feeders.register(clone);
  } else if (clone.name === constants.names.stash) {
    squirrels.register_cloned_stash(clone);
  } else if (squirrels.is_squirrel_entity(clone)) {
    // The population refills itself. Without raise_destroy, no incident, no grief and no loot follows.
    clone.destroy();
  } else if (squirrels.is_belt(clone)) {
    squirrels.remove_placeholder_from_clone(clone);
  }
}

/**
 * A sapling, harvested nut tree or feeder that another mod moved. The event filter leaves out squirrels and stashes:
 * their records hold the entity, so they stay valid.
 */
function on_entity_teleported(event: ScriptRaisedTeleportedEvent): void {
  const entity = event.entity as LuaEntity | undefined;
  if (!(entity && entity.valid)) return;

  if (habitat.is_tracked_tree(entity)) {
    habitat.move_tracked_tree(entity, event.old_surface_index, event.old_position, event.tick);
  } else {
    feeders.register(entity);
  }

  regions.mark_dirty(event.old_surface_index, event.old_position);
}

function on_squirrel_damaged(event: OnEntityDamagedEvent): void {
  const entity = event.entity;
  if (!squirrels.is_squirrel_entity(entity)) return;

  const player_index = player_index_from_actor(event.cause) ?? player_index_from_actor(event.source);
  if (player_index === undefined) return;

  const player = game.get_player(player_index);
  if (!player) return;

  if (event.final_health <= 0) return;

  incidents.report_rough_handling(entity, player, event.tick);
}

const { names } = constants;

export const handlers: Handlers = {
  events: [
    handle(
      [
        defines.events.on_player_mined_entity,
        defines.events.on_robot_mined_entity,
        defines.events.on_entity_died,
        defines.events.script_raised_destroy,
      ],
      on_entity_removed,
    ),
    handle_entities(
      [defines.events.on_entity_damaged],
      [
        { filter: "name", name: names.squirrel },
        { filter: "name", name: names.squirrel_sitting },
      ],
      on_squirrel_damaged,
    ),
    handle(
      [
        defines.events.on_built_entity,
        defines.events.on_robot_built_entity,
        defines.events.script_raised_built,
        defines.events.script_raised_revive,
      ],
      on_entity_created,
    ),
    handle_entities(
      [defines.events.on_entity_cloned],
      [
        { filter: "type", type: "transport-belt" },
        { filter: "type", type: "underground-belt" },
        { filter: "type", type: "splitter" },
        { filter: "name", name: names.nut_sapling },
        { filter: "name", name: names.nut_tree_harvested },
        { filter: "name", name: names.feeder },
        { filter: "name", name: names.steel_feeder },
        { filter: "name", name: names.stash },
        { filter: "name", name: names.squirrel },
        { filter: "name", name: names.squirrel_panicked },
        { filter: "name", name: names.squirrel_sitting },
      ],
      on_entity_cloned,
    ),
    handle_entities(
      [defines.events.script_raised_teleported],
      [
        { filter: "name", name: names.nut_sapling },
        { filter: "name", name: names.nut_tree_harvested },
        { filter: "name", name: names.feeder },
        { filter: "name", name: names.steel_feeder },
      ],
      on_entity_teleported,
    ),
  ],
};
