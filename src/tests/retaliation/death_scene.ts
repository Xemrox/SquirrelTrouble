// The scene of the retaliation tests: a place where a squirrel died, and nests around it.

import type { LuaEntity, LuaPlayer, MapPosition, uint32 } from "factorio:runtime";
import * as scene from "../scene";
import * as constants from "../../scripts/constants";
import * as retaliation from "../../scripts/retaliation/module";
import type { Incident, RetaliationState } from "../../scripts/storage";
import type { SevereIncident } from "../../scripts/retaliation/waves";

export const ORIGIN: MapPosition = { x: 2400, y: 2400 };

export function player(): LuaPlayer {
  return game.players[1]!;
}

export function clear_chart_tags(): void {
  for (const tag of player().force.find_chart_tags(scene.surface())) {
    if (tag.valid) tag.destroy();
  }
}

export function build_nest(position: MapPosition): LuaEntity {
  const nest = scene.track_entity(scene.surface().create_entity({ name: "biter-spawner", position, force: "enemy" }));
  assert.is_not_nil(nest);
  return nest!;
}

export function from_origin(dx: number, dy: number): MapPosition {
  return { x: ORIGIN.x + dx, y: ORIGIN.y + dy };
}

/** The death of a squirrel at ORIGIN in this tick, except for the given values. */
export function new_incident(values?: Partial<Incident>): SevereIncident {
  return {
    incident_id: 1,
    surface_index: scene.surface().index,
    player_index: player().index,
    kind: "death",
    tick: game.tick,
    region_x: 37,
    region_y: 37,
    position: ORIGIN,
    marker_position: ORIGIN,
    severity: constants.retaliation_death_severity,
    message_key: "message.squirrel-madness-squirrel-killed-warning",
    ...values,
  };
}

export function expire_feedback(tick_offset?: number): uint32 {
  return retaliation.process_feedback_expiry(game.tick + constants.retaliation_feedback_duration + (tick_offset ?? 0));
}

/** Runs the delayed tasks that are due in the tick, and returns how many waves started. */
export function process_waves(tick: uint32): { launched: uint32 } {
  return remote.call(constants.mod_name, "debug_process_retaliation_waves", tick);
}

export function launched_wave_units(state: RetaliationState | undefined): LuaEntity[] {
  const units: LuaEntity[] = [];
  const wave = state && state.last_wave;
  if (!wave) return units;

  const search_radius = constants.retaliation_wave_spawn_search_radius + constants.retaliation_wave_spawn_radius + 4;
  const source = wave.source_position;
  const entities = scene.surface().find_entities_filtered({
    area: [
      [source.x - search_radius, source.y - search_radius],
      [source.x + search_radius, source.y + search_radius],
    ],
    force: "enemy",
    type: "unit",
  });
  for (const entity of entities) {
    if (entity.valid && entity.commandable && entity.commandable.has_command) {
      const command = entity.commandable.command;
      if (
        command &&
        command.type === defines.command.attack_area &&
        command.destination.x === wave.target_position.x &&
        command.destination.y === wave.target_position.y
      ) {
        units.push(entity);
      }
    }
  }

  return units;
}

export function set_up(): void {
  scene.set_up(ORIGIN);
  clear_chart_tags();
}

export function tear_down(): void {
  // Also removes the pins of relocations.
  expire_feedback();
  clear_chart_tags();
  scene.tear_down();
}
