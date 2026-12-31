// The incidents that the biters remember, and the waves with which they take revenge.

import type { Command, LuaEntity, LuaForce, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import * as delayed_tasks from "../delayed_tasks";
import type {
  Incident,
  LaunchedWave,
  PendingWave,
  RetaliationIncident,
  RetaliationState,
  RetaliationWave,
  RevengeSource,
  StorageBeforeEnsure,
} from "../storage";
import * as nearest from "../util/nearest";
import * as position_util from "../util/position";

/** An incident that calls for revenge. */
export type SevereIncident = Incident & { severity: number };

export type Escalation = { retaliation_level: number; revenge_source?: RevengeSource | undefined };

function get_squirrel_retaliation(): typeof storage.squirrel_retaliation {
  const stored: StorageBeforeEnsure = storage;
  stored.squirrel_retaliation ??= new LuaMap();
  return stored.squirrel_retaliation;
}

function retaliation_state_key(surface_index: uint32, player_index: uint32): string {
  return `${surface_index}:${player_index}`;
}

function get_state(surface_index: uint32, player_index: uint32): RetaliationState {
  const retaliation = get_squirrel_retaliation();
  const key = retaliation_state_key(surface_index, player_index);
  const known = retaliation.get(key);
  if (known) return known;

  const created: RetaliationState = { surface_index, player_index, recent_incidents: [], total_severity: 0 };
  retaliation.set(key, created);
  return created;
}

/** Creates the task that launches the wave of an incident. When that is overdue already, it launches at the next tick. */
function schedule_wave({ surface_index, player_index }: RetaliationState, incident_tick: uint32): uint32 {
  const due_tick = delayed_tasks.not_too_early(incident_tick + constants.retaliation_wave_delay);
  return delayed_tasks.run_at(due_tick, "retaliation.wave", { surface_index, player_index });
}

function drop_pending_wave(retaliation: RetaliationState): void {
  if (retaliation.pending_wave) delayed_tasks.cancel(retaliation.pending_wave.task_id);
  retaliation.pending_wave = undefined;
}

function prune_state(retaliation: RetaliationState, tick: uint32): void {
  const cutoff_tick = tick - constants.retaliation_window;
  // Without the incidents that no longer count, the end of the list is empty.
  const { recent_incidents } = retaliation;
  const kept: (RetaliationIncident | undefined)[] = recent_incidents;
  let total_severity = 0;
  let write_index = 0;

  for (const incident of recent_incidents) {
    if (incident.tick >= cutoff_tick) {
      kept[write_index] = incident;
      write_index += 1;
      total_severity += incident.severity;
    }
  }

  for (const index of $range(write_index, kept.length - 1)) kept[index] = undefined;

  retaliation.total_severity = total_severity;

  if (retaliation.pending_wave && retaliation.pending_wave.tick < cutoff_tick) drop_pending_wave(retaliation);

  if (retaliation.last_wave && retaliation.last_wave.tick < cutoff_tick) retaliation.last_wave = undefined;
}

function find_revenge_spawner(surface: LuaSurface, position: MapPosition): LuaEntity | undefined {
  const [spawner] = nearest.find(surface, position, constants.retaliation_spawner_search_radius, {
    type: "unit-spawner",
    force: "enemy",
  });
  return spawner;
}

/**
 * For tests and the debug remote. Gets or creates the retaliation entry for surface_index and player_index, prunes
 * incidents older than the retaliation window and returns the live entry. Callers must not write to it.
 */
export function state(surface_index: uint32, player_index: uint32): RetaliationState {
  const found = get_state(surface_index, player_index);
  prune_state(found, game.tick);
  return found;
}

export function escalate(incident: SevereIncident): Escalation {
  const surface = game.surfaces[incident.surface_index];
  const retaliation = get_state(incident.surface_index, incident.player_index);
  prune_state(retaliation, incident.tick);
  const { severity } = incident;
  retaliation.recent_incidents.push({
    incident_id: incident.incident_id,
    tick: incident.tick,
    severity,
    kind: incident.kind,
  });
  retaliation.total_severity += severity;

  const spawner = surface && find_revenge_spawner(surface, incident.position);
  // The new wave replaces it, and the delay starts again.
  drop_pending_wave(retaliation);
  retaliation.pending_wave = {
    task_id: schedule_wave(retaliation, incident.tick),
    incident_id: incident.incident_id,
    trigger: incident.kind,
    tick: incident.tick,
    severity,
    retaliation_level: retaliation.total_severity,
    target_position: position_util.clone(incident.position),
    source_position: position_util.clone(spawner ? spawner.position : incident.position),
  };

  return {
    retaliation_level: retaliation.total_severity,
    revenge_source: spawner && { name: spawner.name, position: position_util.clone(spawner.position) },
  };
}

function retaliation_wave_unit_name(
  enemy_force: LuaForce | undefined,
  surface: LuaSurface | undefined,
  retaliation_level: number | undefined,
): string {
  let evolution = 0;
  const level = retaliation_level ?? 0;

  if (enemy_force && enemy_force.valid && surface && surface.valid) {
    evolution = enemy_force.get_evolution_factor(surface);
  }

  if (evolution >= 0.7 || level >= 7) return "big-biter";

  if (evolution >= 0.3 || level >= 4) return "medium-biter";

  return "small-biter";
}

function retaliation_wave_member_count(wave: RetaliationWave): number {
  const count = wave.severity + math.floor(wave.retaliation_level / 2);

  return math.max(1, math.min(constants.retaliation_wave_max_members, count));
}

function resolve_retaliation_spawner(surface: LuaSurface, wave: RetaliationWave): LuaEntity | undefined {
  return find_revenge_spawner(surface, wave.source_position);
}

function create_retaliation_command(target_position: MapPosition): Command {
  return {
    type: defines.command.attack_area,
    destination: target_position,
    radius: constants.retaliation_wave_attack_radius,
    distraction: defines.distraction.by_enemy,
  };
}

/** The angle is the direction from the nest, in radians. */
function find_wave_spawn_position(
  surface: LuaSurface,
  spawner: LuaEntity,
  unit_name: string,
  angle: number,
): MapPosition | undefined {
  const anchor = {
    x: spawner.position.x + math.cos(angle) * constants.retaliation_wave_spawn_radius,
    y: spawner.position.y + math.sin(angle) * constants.retaliation_wave_spawn_radius,
  };
  return (
    surface.find_non_colliding_position(unit_name, anchor, constants.retaliation_wave_spawn_search_radius, 0.5, true) ??
    surface.find_non_colliding_position(
      unit_name,
      spawner.position,
      constants.retaliation_wave_spawn_search_radius,
      0.5,
      true,
    )
  );
}

/**
 * Returns the biter on its way to the target, or undefined when there is no place for it. The angle is the direction from
 * the nest, in radians.
 */
function spawn_wave_member(
  surface: LuaSurface,
  spawner: LuaEntity,
  unit_name: string,
  angle: number,
  target_position: MapPosition,
): LuaEntity | undefined {
  const spawn_position = find_wave_spawn_position(surface, spawner, unit_name, angle);
  if (!spawn_position) return undefined;

  const unit = surface.create_entity({
    name: unit_name,
    position: spawn_position,
    force: "enemy",
    source: spawner,
    target: target_position,
    create_build_effect_smoke: false,
    raise_built: false,
  });

  if (unit && unit.valid && unit.commandable) {
    unit.commandable.set_command(create_retaliation_command(target_position));
    return unit;
  } else if (unit && unit.valid) {
    unit.destroy();
  }

  return undefined;
}

function launch_retaliation_wave(retaliation: RetaliationState, wave: PendingWave, tick: uint32): void {
  const surface = game.surfaces[retaliation.surface_index];
  const target_position = wave.target_position;
  const spawner = surface && resolve_retaliation_spawner(surface, wave);

  const launched_wave: LaunchedWave = {
    incident_id: wave.incident_id,
    trigger: wave.trigger,
    tick: wave.tick,
    launched_tick: tick,
    severity: wave.severity,
    retaliation_level: wave.retaliation_level,
    target_position: position_util.clone(target_position),
    source_position: position_util.clone(spawner ? spawner.position : wave.source_position),
    unit_count: 0,
    unit_positions: [],
    status: "no-source",
  };

  if (!(surface && spawner && spawner.valid)) {
    retaliation.pending_wave = undefined;
    retaliation.last_wave = launched_wave;
    return;
  }

  const enemy_force = game.forces["enemy"];
  const unit_name = retaliation_wave_unit_name(enemy_force, surface, wave.retaliation_level);
  const member_count = retaliation_wave_member_count(wave);
  launched_wave.unit_name = unit_name;
  launched_wave.status = "no-units";

  for (const index of $range(1, member_count)) {
    const angle = ((index - 1) / member_count) * math.pi * 2;
    const unit = spawn_wave_member(surface, spawner, unit_name, angle, target_position);
    if (unit) {
      launched_wave.unit_count += 1;
      launched_wave.unit_positions.push(position_util.clone(unit.position));
    }
  }

  if (launched_wave.unit_count > 0) launched_wave.status = "launched";

  retaliation.pending_wave = undefined;
  retaliation.last_wave = launched_wave;
}

/** Launches the pending wave of a player on a surface, when there still is one. */
export const launch_wave = delayed_tasks.on_due("retaliation.wave", ({ surface_index, player_index }, tick) => {
  const retaliation = get_squirrel_retaliation().get(retaliation_state_key(surface_index, player_index));
  if (!retaliation) return;

  // A wave that is much too late does not start any more.
  prune_state(retaliation, tick);
  if (retaliation.pending_wave) launch_retaliation_wave(retaliation, retaliation.pending_wave, tick);
});

/** Removes the incidents and waves that no longer count, also of players whose retaliation nobody reads. */
export function forget_expired(tick: uint32): void {
  for (const [, retaliation] of get_squirrel_retaliation()) prune_state(retaliation, tick);
}

/** For the migration: saves from before 2026-12-31 have no tasks. Each pending wave gets one, with its old due tick. */
export function schedule_old_waves(): void {
  for (const [, retaliation] of get_squirrel_retaliation()) {
    const wave = retaliation.pending_wave;
    if (wave) wave.task_id = schedule_wave(retaliation, wave.tick);
  }
}
