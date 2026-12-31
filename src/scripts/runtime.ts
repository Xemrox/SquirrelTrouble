import type {
  CustomInputEvent,
  EventId,
  LuaEntity,
  LuaInventory,
  LuaPlayer,
  OnChunkGeneratedEvent,
  OnEntityClonedEvent,
  OnEntityDamagedEvent,
  OnPlayerChangedPositionEvent,
  OnResearchFinishedEvent,
  OnSelectedEntityChangedEvent,
  OnSurfaceClearedEvent,
  OnSurfaceDeletedEvent,
  OnTickEvent,
  PlayerIndex,
  ScriptRaisedTeleportedEvent,
} from "factorio:runtime";
import * as constants from "./constants";
import * as debug from "./debug/module";
import * as feeders from "./feeders/module";
import * as habitat from "./habitat/module";
import * as incidents from "./incidents/module";
import * as living_trees from "./living_trees";
import * as regions from "./regions/module";
import * as retaliation from "./retaliation/module";
import * as selection from "./selection/module";
import * as squirrel_steps from "./squirrel_steps";
import * as squirrels from "./squirrels/module";
import * as storage_lib from "./storage";
import * as surface_data from "./surface_data";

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

function on_selected_entity_changed(event: OnSelectedEntityChangedEvent): void {
  const player = game.get_player(event.player_index);
  if (!player) return;

  selection.update_for_player(player, event.tick);
}

function survey_region_for_player(player: LuaPlayer): void {
  selection.survey.run_for_player(player);
}

function player_index_from_actor(actor: LuaEntity | undefined): PlayerIndex | undefined {
  if (!(actor && actor.valid)) return undefined;

  if (actor.type === "character" && actor.player) return actor.player.index;

  return undefined;
}

function on_init(): void {
  storage_lib.ensure();
  selection.reset();
  feeders.rebuild_tracking();
  const nauvis = game.surfaces[constants.primary_surface_name];
  if (nauvis) habitat.ensure_starting_grove(nauvis);
  feeders.sync_registered();
  regions.refresh_active_regions(true);
  regions.process_queue(constants.region_refresh_batch_size, game.tick);
}

function on_configuration_changed(): void {
  storage_lib.ensure();
  selection.reset();
  feeders.rebuild_tracking();
  // Before the change of the variants, which draws the loot again.
  squirrels.forget_unknown_loot();
  squirrels.normalize_entity_variants();
  feeders.sync_registered();
  regions.refresh_active_regions(true);
}

function on_periodic_refresh(): void {
  storage_lib.ensure();
  habitat.resolve_pending_replacements(game.tick);
  habitat.recover_ready_harvested_nut_trees(game.tick);
  habitat.mature_ready_saplings(game.tick);
  squirrels.forget_expired_targets(game.tick);
  incidents.forget_expired_rough_handling(game.tick);
  incidents.forget_expired_incidents(game.tick);
  regions.forget_expired_events(game.tick);
  regions.refresh_active_regions(true);
}

function on_tick(event: OnTickEvent): void {
  // A save can lack the list until ensure() runs.
  const stored = storage as Partial<typeof storage> | undefined;
  if (stored && stored.pending_entity_replacements && stored.pending_entity_replacements.length > 0) {
    habitat.resolve_pending_replacements(event.tick);
  }

  regions.refresh_active_regions(false);
  regions.process_queue(constants.region_refresh_batch_size, event.tick);
  selection.refresh_locked_squirrel_selections(event.tick);

  if (event.tick % constants.feeder_visual_update_interval === 0) feeders.sync_registered();

  selection.refresh_overlays(event.tick);

  retaliation.process_feedback_expiry(event.tick);
  retaliation.process_waves(event.tick);

  squirrels.on_tick(event.tick);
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

function on_chunk_generated(event: OnChunkGeneratedEvent): void {
  storage_lib.ensure();
  habitat.seed_chunk(event.surface, event.position, event.area);
  squirrels.seed_chunk_population(event.surface, event.position, event.area, game.tick);
}

function on_surface_emptied(event: OnSurfaceDeletedEvent | OnSurfaceClearedEvent): void {
  storage_lib.ensure();
  surface_data.remove(event.surface_index);
}

function on_research_finished(event: OnResearchFinishedEvent): void {
  storage_lib.ensure();
  habitat.on_research_finished(event.research);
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

function on_player_changed_position(event: OnPlayerChangedPositionEvent): void {
  const player = game.get_player(event.player_index);
  if (!(player && player.valid)) return;

  // In remote view, position and surface are those of the map view.
  squirrel_steps.step(player, player.physical_surface, player.physical_position, event.tick);
}

function on_custom_input(event: CustomInputEvent): void {
  const player = game.get_player(event.player_index);
  if (!player) return;

  if (event.input_name === constants.names.survey_input) {
    survey_region_for_player(player);
  } else if (event.input_name === constants.names.relocation_input) {
    incidents.relocate_selected_squirrel(player, event.tick);
  }
}

function register_events<Event extends EntityCreatedEvent>(
  events: readonly EventId<Event>[],
  handler: (event: Event) => void,
): void {
  for (const event_id of events) script.on_event(event_id, handler);
}

export function register(): void {
  debug.install();

  script.on_init(on_init);
  script.on_event(defines.events.on_tick, on_tick);
  script.on_configuration_changed(on_configuration_changed);
  script.on_nth_tick(constants.region_update_interval, on_periodic_refresh);
  register_events(
    [
      defines.events.on_player_mined_entity,
      defines.events.on_robot_mined_entity,
      defines.events.on_entity_died,
      defines.events.script_raised_destroy,
    ],
    on_entity_removed,
  );
  script.on_event(defines.events.on_entity_damaged, on_squirrel_damaged, [
    { filter: "name", name: constants.names.squirrel },
    { filter: "name", name: constants.names.squirrel_sitting },
  ]);
  register_events(
    [
      defines.events.on_built_entity,
      defines.events.on_robot_built_entity,
      defines.events.script_raised_built,
      defines.events.script_raised_revive,
    ],
    on_entity_created,
  );
  script.on_event(defines.events.on_entity_cloned, on_entity_cloned, [
    { filter: "type", type: "transport-belt" },
    { filter: "type", type: "underground-belt" },
    { filter: "type", type: "splitter" },
    { filter: "name", name: constants.names.nut_sapling },
    { filter: "name", name: constants.names.nut_tree_harvested },
    { filter: "name", name: constants.names.feeder },
    { filter: "name", name: constants.names.steel_feeder },
    { filter: "name", name: constants.names.stash },
    { filter: "name", name: constants.names.squirrel },
    { filter: "name", name: constants.names.squirrel_panicked },
    { filter: "name", name: constants.names.squirrel_sitting },
  ]);
  script.on_event(defines.events.script_raised_teleported, on_entity_teleported, [
    { filter: "name", name: constants.names.nut_sapling },
    { filter: "name", name: constants.names.nut_tree_harvested },
    { filter: "name", name: constants.names.feeder },
    { filter: "name", name: constants.names.steel_feeder },
  ]);
  script.on_event(defines.events.on_chunk_generated, on_chunk_generated);
  script.on_event([defines.events.on_surface_deleted, defines.events.on_surface_cleared], on_surface_emptied);
  script.on_event(defines.events.on_player_changed_position, on_player_changed_position);
  script.on_event(defines.events.on_selected_entity_changed, on_selected_entity_changed);
  script.on_event(defines.events.on_research_finished, on_research_finished);
  script.on_event(constants.names.survey_input, on_custom_input);
  script.on_event(constants.names.relocation_input, on_custom_input);
}
