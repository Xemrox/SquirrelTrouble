import type { int32, LuaEntity, LuaRemote, LuaSurface, PlayerIndex, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as delayed_tasks from "../delayed_tasks";
import * as feeders from "../feeders/module";
import * as habitat_debug from "../habitat/debug";
import * as habitat from "../habitat/module";
import * as incidents from "../incidents/module";
import * as regions_debug from "../regions/debug";
import * as regions from "../regions/module";
import * as relocation from "../relocation";
import * as retaliation from "../retaliation/module";
import * as selection from "../selection/module";
import * as squirrel_steps from "../squirrel_steps";
import * as squirrels from "../squirrels/module";
import * as storage_lib from "../storage";
import type { LaunchedWave, RetaliationFeedback } from "../storage";

/** What the game accepts as an interface. The type calls the results void, but the caller gets them. */
type Commands = Parameters<LuaRemote["add_interface"]>[1];

function find_squirrel(surface: LuaSurface, x: number, y: number): LuaEntity | undefined {
  return surface.find_entities_filtered({
    position: { x, y },
    name: constants.squirrel_entity_name_list,
    limit: 1,
  })[0];
}

/** Runs all delayed tasks that are due in the tick, and counts the waves that biters started. */
function launch_waves(tick: uint32): { launched: uint32 } {
  const earlier = new LuaSet<LaunchedWave>();
  for (const [, { last_wave }] of storage.squirrel_retaliation) {
    if (last_wave) earlier.add(last_wave);
  }

  delayed_tasks.run_due(tick);

  let launched = 0;
  for (const [, { last_wave }] of storage.squirrel_retaliation) {
    if (last_wave && !earlier.has(last_wave) && last_wave.status === "launched") launched += 1;
  }
  return { launched };
}

/** Runs all delayed tasks that are due in the tick, and the cleanup of the retaliation. Returns how many entries remain. */
function expire_feedback(tick: uint32): uint32 {
  delayed_tasks.run_due(tick);
  retaliation.forget_expired(tick);
  return retaliation.storage_feedback().length;
}

function create_commands() {
  return {
    get_region_at_position(surface_index: uint32, x: number, y: number) {
      const surface = game.surfaces[surface_index];
      if (!surface) return undefined;

      return regions.get_region_report_at_position(surface, { x, y }, { fresh: true });
    },
    debug_resolve_survey(surface_index: uint32, x: number, y: number, selected_x?: number, selected_y?: number) {
      const surface = game.surfaces[surface_index];
      if (!surface) return undefined;

      let selected_entity: LuaEntity | undefined;
      if (selected_x !== undefined && selected_y !== undefined) {
        selected_entity = surface.find_entity(constants.names.survey_station, { x: selected_x, y: selected_y });
      }

      const result = selection.survey.resolve_request(game.forces.player, surface, { x, y }, selected_entity);
      return {
        mode: result.mode,
        source: result.source,
        anchor_position: { x: result.anchor_position.x, y: result.anchor_position.y },
        station_powered: selection.survey.is_powered_station(result.station) ?? false,
      };
    },
    debug_get_survey_station_state(surface_index: uint32, x: number, y: number) {
      const surface = game.surfaces[surface_index];
      if (!surface) return undefined;

      const station = surface.find_entity(constants.names.survey_station, { x, y });
      if (!station) return undefined;

      return { energy: station.energy, powered: selection.survey.is_powered_station(station) };
    },
    debug_get_survey_cluster(surface_index: uint32, x: number, y: number) {
      const surface = game.surfaces[surface_index];
      if (!surface) return undefined;

      return regions.get_forest_cluster_report_at_position(surface, { x, y }, game.tick);
    },
    debug_show_survey_overlay(player_index: PlayerIndex, surface_index: uint32, x: number, y: number) {
      const player = game.get_player(player_index);
      const surface = game.surfaces[surface_index];
      if (!(player && surface)) return undefined;

      const station = surface.find_entity(constants.names.survey_station, { x, y });
      if (!station) return undefined;

      return selection.survey.show(player, station, game.tick);
    },
    debug_get_survey_overlay_state(player_index: uint32) {
      return selection.survey.state(player_index);
    },
    debug_get_survey_panel_state(player_index: uint32) {
      return selection.survey.state(player_index);
    },
    debug_clear_survey_overlay(player_index: uint32) {
      return selection.survey.clear(player_index);
    },
    debug_show_squirrel_overlay(player_index: PlayerIndex, surface_index: uint32, x: number, y: number) {
      const player = game.get_player(player_index);
      const surface = game.surfaces[surface_index];
      if (!(player && surface)) return undefined;

      const squirrel = find_squirrel(surface, x, y);
      if (!squirrel) return undefined;

      if (!constants.debug_squirrel_selection_overlay) return undefined;

      return selection.squirrel.show(player, squirrel, game.tick);
    },
    debug_show_squirrel_panel(player_index: PlayerIndex, surface_index: uint32, x: number, y: number) {
      const player = game.get_player(player_index);
      const surface = game.surfaces[surface_index];
      if (!(player && surface)) return undefined;

      const squirrel = find_squirrel(surface, x, y);
      if (!squirrel) return undefined;

      return selection.squirrel.show(player, squirrel, game.tick);
    },
    debug_get_squirrel_panel_state(player_index: uint32) {
      return selection.squirrel.state(player_index);
    },
    debug_get_squirrel_overlay_state(player_index: uint32) {
      const state = selection.squirrel.state(player_index);
      return state && state.render_count > 0 ? state : undefined;
    },
    debug_clear_squirrel_overlay(player_index: uint32) {
      return selection.squirrel.clear(player_index);
    },
    debug_sync_feeders(surface_index?: uint32) {
      feeders.rebuild_tracking(surface_index);
      return feeders.sync_registered(surface_index);
    },
    debug_get_feeder_state(surface_index: uint32, x: number, y: number) {
      return feeders.overlay_state(surface_index, { x, y });
    },
    debug_show_feeder_overlay(player_index: PlayerIndex, surface_index: uint32, x: number, y: number) {
      const player = game.get_player(player_index);
      const surface = game.surfaces[surface_index];
      if (!(player && surface)) return undefined;

      const feeder = surface.find_entities_filtered({
        position: { x, y },
        name: constants.feeder_entity_names,
        limit: 1,
      })[0];
      if (!feeder) return undefined;

      return selection.feeder.show(player, feeder, game.tick);
    },
    debug_get_feeder_overlay_state(player_index: uint32) {
      return selection.feeder.state(player_index);
    },
    debug_clear_feeder_overlay(player_index: uint32) {
      return selection.feeder.clear(player_index);
    },
    force_recompute_at_position(surface_index: uint32, x: number, y: number) {
      const surface = game.surfaces[surface_index];
      if (!surface) return undefined;

      return regions_debug.force_recompute_at_position(surface, { x, y }, game.tick);
    },
    get_region_by_coord(surface_index: uint32, region_x: int32, region_y: int32) {
      const surface = game.surfaces[surface_index];
      if (!surface) return undefined;

      return regions.get_region_report_by_coord(surface, region_x, region_y, { fresh: true });
    },
    debug_enqueue_active_regions(force?: boolean) {
      return regions.refresh_active_regions(force !== false);
    },
    debug_process_region_refresh_queue(limit?: uint32) {
      return regions.process_queue(limit, game.tick);
    },
    seed_nut_trees_in_area(
      surface_index: uint32,
      left: number,
      top: number,
      right: number,
      bottom: number,
      desired_count?: uint32,
    ) {
      const surface = game.surfaces[surface_index];
      if (!surface) return 0;

      return habitat_debug.seed_nut_trees_in_area(
        surface,
        { left_top: { x: left, y: top }, right_bottom: { x: right, y: bottom } },
        desired_count,
        true,
      );
    },
    debug_seed_squirrel_chunk(surface_index: uint32, chunk_x: int32, chunk_y: int32) {
      const surface = game.surfaces[surface_index];
      if (!surface) return 0;

      return squirrels.seed_chunk_population(surface, { x: chunk_x, y: chunk_y }, undefined, game.tick);
    },
    ensure_starting_grove(surface_index: uint32) {
      const surface = game.surfaces[surface_index];
      if (!surface) return 0;

      return habitat.ensure_starting_grove(surface);
    },
    force_mature_all_saplings(surface_index?: uint32) {
      return habitat_debug.force_mature_all_saplings(surface_index);
    },
    force_recover_all_harvested_nut_trees(surface_index?: uint32) {
      return habitat_debug.force_recover_all_harvested_nut_trees(surface_index);
    },
    debug_spawn_squirrel(surface_index: uint32, x: number, y: number) {
      return squirrels.debug_spawn_squirrel(surface_index, { x, y }, game.tick);
    },
    debug_find_relocation_destination(surface_index: uint32, x: number, y: number) {
      const surface = game.surfaces[surface_index];
      if (!surface) return undefined;

      const [best, candidates] = relocation.find_destination(surface, { x, y }, game.tick);
      return { best, candidates };
    },
    debug_relocate_squirrel(squirrel_id: uint32, player_index: PlayerIndex | false = false) {
      const player = player_index !== false ? game.get_player(player_index) : undefined;
      return incidents.relocate(squirrel_id, player, game.tick);
    },
    debug_kill_squirrel(squirrel_id: uint32) {
      const entity = squirrels.entity_for_squirrel_id(squirrel_id);
      if (!entity) return false;

      // Like a real kill without a player: the removal handler starts grief, and the region notes no death.
      return entity.die(game.forces.player);
    },
    debug_clear_surface_squirrels(surface_index?: uint32 | false) {
      return squirrels.debug_clear_surface(surface_index);
    },
    debug_get_squirrel_report(surface_index?: uint32 | false) {
      return squirrels.debug_report(surface_index, game.tick);
    },
    debug_get_squirrel_target(squirrel_id: uint32) {
      return squirrels.debug_target_for_squirrel(squirrel_id, game.tick);
    },
    debug_get_blocked_place_count(surface_index: uint32, x: number, y: number) {
      return squirrels.debug_blocked_place_count(surface_index, { x, y });
    },
    debug_get_squirrel_snapshot(squirrel_id: uint32) {
      return squirrels.snapshot(squirrel_id);
    },
    debug_force_region_squirrels(surface_index: uint32, x: number, y: number) {
      const surface = game.surfaces[surface_index];
      if (!surface) return 0;

      const coord = regions.position_to_region_coord({ x, y });
      return squirrels.ensure_population_in_region(surface, coord.x, coord.y, game.tick, true);
    },
    debug_squirrel_state_at_position(surface_index: uint32, x: number, y: number) {
      return squirrels.debug_state_for_position(surface_index, { x, y }, game.tick);
    },
    debug_squirrel_item_desirability(item_name: string) {
      return squirrels.debug_item_desirability(item_name);
    },
    debug_force_belt_sit(surface_index: uint32, squirrel_id: uint32, x: number, y: number) {
      return squirrels.debug_force_belt_sit(surface_index, squirrel_id, { x, y }, game.tick);
    },
    debug_force_single_belt_grab(surface_index: uint32, squirrel_id: uint32, x: number, y: number) {
      return squirrels.debug_force_single_belt_grab(surface_index, squirrel_id, { x, y }, game.tick);
    },
    debug_advance_squirrel_runtime(duration: uint32) {
      return squirrels.debug_advance_runtime(duration, game.tick);
    },
    debug_cleanup_empty_stashes(surface_index?: uint32) {
      return squirrels.cleanup_empty_stashes(surface_index);
    },
    debug_handle_player_step(player_index: PlayerIndex, x: number, y: number, tick?: uint32) {
      const player = game.get_player(player_index);
      if (player && player.valid) squirrel_steps.step(player, player.surface, { x, y }, tick ?? game.tick);
    },
    debug_get_squirrel_incidents(surface_index?: uint32) {
      return incidents.list(surface_index);
    },
    debug_get_retaliation_state(surface_index: uint32, player_index: uint32) {
      return retaliation.state(surface_index, player_index);
    },
    debug_get_retaliation_feedback(player_index: uint32 | false = false) {
      const entries: RetaliationFeedback[] = [];

      for (const entry of retaliation.storage_feedback()) {
        if (player_index === false || entry.player_index === player_index) {
          entries.push({
            kind: entry.kind,
            player_index: entry.player_index,
            incident_id: entry.incident_id,
            expires_tick: entry.expires_tick,
            entity_unit_number: entry.entity_unit_number,
          });
        }
      }

      return entries;
    },
    debug_refresh_player_selection(player_index: PlayerIndex, tick?: uint32) {
      const player = game.get_player(player_index);
      if (!(player && player.valid)) return undefined;

      const restored = selection.squirrel.refresh(player, tick ?? game.tick);
      selection.update_for_player(player, tick ?? game.tick);

      const selected = player.selected ?? restored;
      if (selected && selected.valid) {
        return { name: selected.name, unit_number: selected.unit_number, surface_index: selected.surface.index };
      }

      const lock = selection.squirrel.lock_state(player_index);
      if (!lock) return undefined;

      const locked = squirrels.entity_for_squirrel_id(lock.squirrel_id);
      return {
        name: locked ? locked.name : constants.names.squirrel,
        unit_number: lock.squirrel_unit_number,
        surface_index: lock.surface_index,
        via_lock: true,
      };
    },
    debug_get_squirrel_selection_lock(player_index: uint32) {
      return selection.squirrel.lock_state(player_index);
    },
    debug_refresh_locked_squirrel_selections(tick?: uint32) {
      selection.refresh_locked_squirrel_selections(tick ?? game.tick);
      return true;
    },
    debug_process_retaliation_feedback_expiry(tick?: uint32) {
      return expire_feedback(tick ?? game.tick);
    },
    debug_process_retaliation_waves(tick?: uint32) {
      return launch_waves(tick ?? game.tick);
    },
  } satisfies Commands;
}

/** For the runtime tests, whose calls get the types of the results from here. */
export type DebugCommands = ReturnType<typeof create_commands>;

export function install(): void {
  if (remote.interfaces[constants.mod_name]) return;

  const remote_interface: Commands = {};
  for (const [name, command] of pairs<Commands>(create_commands())) {
    remote_interface[name] = (...args: unknown[]) => {
      storage_lib.ensure();
      return command(...args);
    };
  }
  remote.add_interface(constants.mod_name, remote_interface);
}
