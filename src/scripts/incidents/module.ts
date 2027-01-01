import type { CustomInputEvent, LuaEntity, LuaPlayer, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import type { Handlers } from "../event_binding";
import * as regions from "../regions/module";
import * as relocation from "../relocation";
import * as retaliation from "../retaliation/module";
import * as selection from "../selection/module";
import * as squirrels from "../squirrels/module";
import type { Incident, IncidentKind } from "../storage";
import * as position_util from "../util/position";
import * as technologies from "../util/technologies";

/** The message key, and what only one kind of incident has. */
type KindValues = Partial<Incident> & Pick<Incident, "message_key">;

function next_squirrel_incident_id(): uint32 {
  const incident_id = storage.next_squirrel_incident_id;
  storage.next_squirrel_incident_id = incident_id + 1;
  return incident_id;
}

function record<Values extends KindValues>(
  kind: IncidentKind,
  surface: LuaSurface,
  position: MapPosition,
  player: LuaPlayer,
  tick: uint32,
  values: Values,
): Incident & Values {
  const incident_id = next_squirrel_incident_id();
  const coord = regions.position_to_region_coord(position);
  const incident: Incident & Values = {
    incident_id,
    surface_index: surface.index,
    player_index: player.index,
    kind,
    tick,
    region_x: coord.x,
    region_y: coord.y,
    position: position_util.clone(position),
    marker_position: position_util.clone(position),
    ...values,
  };

  storage.squirrel_incidents.set(incident_id, incident);
  return incident;
}

/**
 * Names the squirrel, because its entity changes with the variant. A squirrel without a record has no id, but keeps its
 * entity.
 */
function rough_handling_key(entity: LuaEntity, player_index: uint32): string {
  const squirrel_id = squirrels.squirrel_id_for_entity(entity);
  if (squirrel_id !== undefined) return `squirrel:${squirrel_id}:${player_index}`;

  // The game gives each squirrel a unit number.
  return `entity:${tostring(entity.unit_number)}:${player_index}`;
}

/**
 * Returns true when the player handled the squirrel roughly inside the cooldown window. Otherwise starts a new window and
 * returns false.
 */
function rough_handling_on_cooldown(entity: LuaEntity, player_index: uint32, tick: uint32): boolean {
  const { squirrel_damage_attribution } = storage;
  const cooldown_key = rough_handling_key(entity, player_index);
  const last_tick = squirrel_damage_attribution.get(cooldown_key) ?? 0;
  if (tick < last_tick + constants.squirrel_damage_attribution_cooldown) return true;

  squirrel_damage_attribution.set(cooldown_key, tick);
  return false;
}

/** For the debug commands and tests: the incidents of one surface or of all, the oldest first. */
export function list(surface_index?: uint32): Incident[] {
  const incidents: Incident[] = [];
  for (const [, incident] of storage.squirrel_incidents) {
    if (surface_index === undefined || incident.surface_index === surface_index) incidents.push(incident);
  }

  table.sort(incidents, (left, right) => left.incident_id < right.incident_id);

  return incidents;
}

/** Only the debug commands read old incidents. The retaliation keeps its own list. */
export function forget_expired_incidents(tick: uint32): void {
  const { squirrel_incidents } = storage;
  for (const [incident_id, incident] of squirrel_incidents) {
    if (incident.tick < tick - constants.retaliation_window) squirrel_incidents.delete(incident_id);
  }
}

/** Removes the cooldown windows that are over. */
export function forget_expired_rough_handling(tick: uint32): void {
  const { squirrel_damage_attribution } = storage;
  for (const [cooldown_key, last_tick] of squirrel_damage_attribution) {
    if (tick >= last_tick + constants.squirrel_damage_attribution_cooldown) {
      squirrel_damage_attribution.delete(cooldown_key);
    }
  }
}

/**
 * A kill by the player at the position. The region remembers it, and it calls for revenge. A kill without a player is no
 * incident, so nobody reports it.
 */
export function report_death(surface: LuaSurface, position: MapPosition, player: LuaPlayer, tick: uint32): Incident {
  regions.note_squirrel_death(surface.index, position, 1, tick);

  const incident = record("death", surface, position, player, tick, {
    message_key: "message.squirrel-madness-squirrel-killed-warning",
    severity: constants.retaliation_death_severity,
  });
  const escalation = retaliation.escalate(incident);
  incident.retaliation_level = escalation.retaliation_level;
  incident.revenge_source = escalation.revenge_source;
  if (incident.revenge_source) incident.marker_position = incident.revenge_source.position;

  retaliation.notify(surface, player.force, player.index, incident);
  return incident;
}

/**
 * The squirrel reacts to the hurt, and the incident is where it is after that. Returns undefined when the player hurt
 * the same squirrel shortly before.
 */
export function report_rough_handling(
  squirrel: LuaEntity | undefined,
  player: LuaPlayer,
  tick: uint32,
): Incident | undefined {
  if (!(squirrel && squirrels.is_squirrel_entity(squirrel))) return undefined;
  if (rough_handling_on_cooldown(squirrel, player.index, tick)) return undefined;

  regions.note_rough_handling(squirrel.surface.index, squirrel.position, 1, tick);
  const active_entity = squirrels.on_hurt(squirrel, tick, player);
  selection.clear_squirrel_of_player(player);

  const { surface } = active_entity;
  const incident = record("rough-handling", surface, active_entity.position, player, tick, {
    message_key: "message.squirrel-madness-squirrel-harmed-warning",
    severity: constants.retaliation_step_severity,
  });
  retaliation.notify(surface, player.force, player.index, incident);
  return incident;
}

/**
 * Moves the squirrel to the best destination region and tells the player the result. The regions of the origin and of
 * the destination remember it. Returns undefined when nothing moved: without the player or the squirrel, or when no
 * region takes the squirrel.
 */
export function relocate(
  squirrel_id: uint32 | undefined,
  player: LuaPlayer | undefined,
  tick: uint32,
): Incident | undefined {
  if (squirrel_id === undefined) return undefined;

  const squirrel = squirrels.entity_for_squirrel_id(squirrel_id);
  if (!(squirrel && player && player.valid)) return undefined;

  const { surface } = squirrel;
  const origin = position_util.clone(squirrel.position);
  const [destination, candidates] = relocation.find_destination(surface, origin, tick);
  const result =
    destination && squirrels.relocate_squirrel(squirrel_id, destination.region_x, destination.region_y, tick);
  if (!(destination && result)) {
    player.print(["message.squirrel-madness-relocation-no-destination"]);
    return undefined;
  }

  regions.note_successful_relocation(surface.index, origin, 1, tick, result.position);

  const incident = record("relocation", surface, origin, player, tick, {
    message_key: "message.squirrel-madness-relocation-success",
    destination_region_x: destination.region_x,
    destination_region_y: destination.region_y,
    destination_position: position_util.clone(result.position),
    destination_forest_health: destination.forest_health,
    destination_squirrel_trust: destination.squirrel_trust,
    destination_habitat_pressure: destination.habitat_pressure,
    destination_tree_mass: destination.tree_mass,
    destination_score: destination.score,
  });

  retaliation.notify_relocation(player, squirrel_id, incident);
  player.print([incident.message_key, destination.region_x, destination.region_y]);
  player.print([
    "message.squirrel-madness-relocation-success-detail",
    destination.forest_health,
    destination.squirrel_trust,
    destination.habitat_pressure,
    destination.tree_mass,
    candidates.length,
  ]);

  return incident;
}

export function relocate_selected_squirrel(player: LuaPlayer, tick: uint32): Incident | undefined {
  if (!technologies.force_has_technology(player.force, constants.technologies.wildlife_relocation)) {
    player.print(["message.squirrel-madness-relocation-required"]);
    return undefined;
  }

  const squirrel_id = squirrels.squirrel_id_for_entity(selection.selected_squirrel(player));
  if (!squirrels.entity_for_squirrel_id(squirrel_id)) {
    player.print(["message.squirrel-madness-relocation-no-selection"]);
    return undefined;
  }

  return relocate(squirrel_id, player, tick);
}

function on_relocation_input(event: CustomInputEvent): void {
  const player = game.get_player(event.player_index);
  if (player) relocate_selected_squirrel(player, event.tick);
}

export const handlers: Handlers = {
  inputs: { [constants.names.relocation_input]: on_relocation_input },
};
