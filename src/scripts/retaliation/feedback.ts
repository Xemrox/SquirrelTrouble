// What the players see of an incident: messages, pins on the map, and alerts. Pins and alerts go away after a while.

import type {
  LocalisedString,
  LuaCustomChartTag,
  LuaEntity,
  LuaForce,
  LuaPin,
  LuaPlayer,
  LuaSurface,
  MapPosition,
  PlayerIndex,
  SignalID,
  uint32,
} from "factorio:runtime";
import * as squirrels from "scripts.squirrels.module";
import * as constants from "../constants";
import type { RetaliationFeedback, RevengeSource } from "../storage";
import * as position_util from "../util/position";

// The Lua type check knows this type from scripts/incidents/module.lua, so it must not leave this file.
type Incident = NonNullable<ReturnType<typeof storage.squirrel_incidents.get>>;

const DEATH_SITE_TEXT = "Squirrel death site";
// The game removes an alert only when it gets the same icon and message again.
const ALERT_ICON: SignalID = { type: "item", name: constants.names.nut };

function get_squirrel_retaliation_feedback(): RetaliationFeedback[] {
  storage.squirrel_retaliation_feedback ??= [];
  return storage.squirrel_retaliation_feedback;
}

/** The caller adds what the removal of this kind of feedback needs. */
function remember(kind: RetaliationFeedback["kind"], player: LuaPlayer, incident: Incident): RetaliationFeedback {
  const entry: RetaliationFeedback = {
    kind,
    player_index: player.index,
    incident_id: incident.incident_id,
    expires_tick: game.tick + constants.retaliation_feedback_duration,
  };
  get_squirrel_retaliation_feedback().push(entry);
  return entry;
}

function player_by_index(player_index: uint32): LuaPlayer | undefined {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the number is the index of a player
  return game.get_player(player_index as PlayerIndex);
}

function connected_force_players(force: LuaForce): LuaPlayer[] {
  const players: LuaPlayer[] = [];

  for (const player of game.connected_players) {
    if (player.valid && player.force === force) players.push(player);
  }

  return players;
}

function resolve_revenge_source_entity(
  surface: LuaSurface | undefined,
  revenge_source: RevengeSource | undefined,
): LuaEntity | undefined {
  if (!(surface && surface.valid && revenge_source)) return undefined;

  const candidates = surface.find_entities_filtered({
    area: position_util.square_around(revenge_source.position, 1),
    type: "unit-spawner",
    force: "enemy",
  });

  for (const entity of candidates) {
    if (entity.valid) return entity;
  }

  return undefined;
}

function destroy_tag_by_number(tags: LuaCustomChartTag[], tag_number: uint32 | undefined): boolean {
  for (const candidate of tags) {
    if (candidate.valid && tag_number !== undefined && candidate.tag_number === tag_number) {
      candidate.destroy();
      return true;
    }
  }

  return false;
}

function destroy_tags_by_place(
  tags: LuaCustomChartTag[],
  position: MapPosition,
  expected_text: string | undefined,
): boolean {
  let destroyed = false;

  for (const candidate of tags) {
    if (candidate.valid) {
      const dx = candidate.position.x - position.x;
      const dy = candidate.position.y - position.y;
      const matches_position = dx * dx + dy * dy <= 1;
      const matches_text = expected_text === undefined || candidate.text === expected_text;
      if (matches_position && matches_text) {
        candidate.destroy();
        destroyed = true;
      }
    }
  }

  return destroyed;
}

function destroy_own_tag({ tag }: RetaliationFeedback): boolean {
  if (tag && tag.valid) {
    tag.destroy();
    return true;
  }

  return false;
}

/** How each kind goes away again. */
const REMOVE: Record<RetaliationFeedback["kind"], (this: void, entry: RetaliationFeedback, player: LuaPlayer) => void> =
  {
    // A relocation pin is a LuaPin, not a chart tag: a chart-tag search can only hit the player's own markers.
    "relocation-destination-pin": destroy_own_tag,

    "death-site-pin": (entry, player) => {
      const surface = entry.surface_index === undefined ? undefined : game.surfaces[entry.surface_index];
      if (destroy_own_tag(entry) || !surface) return;

      const tags = player.force.find_chart_tags(surface);
      if (!destroy_tag_by_number(tags, entry.tag_number) && entry.position) {
        destroy_tags_by_place(tags, entry.position, entry.text);
      }
    },

    "revenge-source-alert": (entry, player) => {
      if (entry.entity && entry.entity.valid) {
        player.remove_alert({
          entity: entry.entity,
          icon: ALERT_ICON,
          message: entry.message,
        });
      }
    },
  };

export function process_feedback_expiry(tick: uint32): uint32 {
  const feedback = get_squirrel_retaliation_feedback();
  // Without the entries that expired, the end of the list is empty.
  const kept: (RetaliationFeedback | undefined)[] = feedback;
  let write_index = 0;

  for (const read_index of $range(0, feedback.length - 1)) {
    const entry = feedback[read_index]!;
    if (tick >= entry.expires_tick) {
      const player = player_by_index(entry.player_index);
      if (player && player.valid) REMOVE[entry.kind](entry, player);
    } else {
      kept[write_index] = entry;
      write_index += 1;
    }
  }

  for (const index of $range(write_index, feedback.length - 1)) kept[index] = undefined;

  return feedback.length;
}

function chart_relocation_destination(force: LuaForce, incident: Incident): void {
  const surface = game.surfaces[incident.surface_index];
  const destination = incident.destination_position;
  if (!(surface && destination)) return;

  force.chart(surface, {
    left_top: { x: destination.x - 4, y: destination.y - 4 },
    right_bottom: { x: destination.x + 4, y: destination.y + 4 },
  });
}

/** Pins the squirrel, or its destination when the squirrel has no entity. */
function add_relocation_pin(
  player: LuaPlayer,
  squirrel_entity: LuaEntity | undefined,
  incident: Incident,
  label: string,
): LuaPin | undefined {
  if (squirrel_entity && squirrel_entity.valid) {
    return player.add_pin({
      entity: squirrel_entity,
      label,
      preview_distance: 256,
      always_visible: true,
    });
  }

  const surface = game.surfaces[incident.surface_index];
  if (surface && incident.destination_position) {
    return player.add_pin({
      surface,
      position: incident.destination_position,
      label,
      preview_distance: 256,
      always_visible: true,
    });
  }

  return undefined;
}

export function notify_relocation(
  player: LuaPlayer | undefined,
  squirrel_id: uint32 | undefined,
  incident: Incident | undefined,
): void {
  if (!(player && player.valid && incident && incident.kind === "relocation")) return;

  let label = "Relocated squirrel";
  if (incident.destination_region_x !== undefined && incident.destination_region_y !== undefined) {
    label = `${label} (${incident.destination_region_x}, ${incident.destination_region_y})`;
  }
  const squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id);

  chart_relocation_destination(player.force, incident);
  const tag = add_relocation_pin(player, squirrel_entity, incident, label);

  if (tag) {
    const entry = remember("relocation-destination-pin", player, incident);
    entry.surface_index = incident.surface_index;
    entry.tag = tag;
    entry.position = position_util.clone(incident.destination_position);
    entry.entity_unit_number = squirrel_entity && squirrel_entity.valid ? squirrel_entity.unit_number : undefined;
  }
}

function mark_death_site(
  surface: LuaSurface,
  force: LuaForce,
  incident: Incident,
  author: LuaPlayer | undefined,
): LuaCustomChartTag | undefined {
  const death_position = incident.position;
  force.chart(surface, {
    left_top: { x: death_position.x - 1, y: death_position.y - 1 },
    right_bottom: { x: death_position.x + 1, y: death_position.y + 1 },
  });
  return force.add_chart_tag(surface, {
    position: death_position,
    text: DEATH_SITE_TEXT,
    last_user: author,
  });
}

function remember_death_site(player: LuaPlayer, surface: LuaSurface, incident: Incident, tag: LuaCustomChartTag): void {
  const entry = remember("death-site-pin", player, incident);
  entry.surface_index = surface.index;
  entry.tag = tag;
  entry.tag_number = tag.valid ? tag.tag_number : undefined;
  entry.position = position_util.clone(incident.position);
  entry.text = DEATH_SITE_TEXT;
}

function alert_revenge_source(
  player: LuaPlayer,
  surface: LuaSurface,
  incident: Incident,
  message: LocalisedString,
): void {
  const spawner = resolve_revenge_source_entity(surface, incident.revenge_source);
  if (spawner && spawner.valid) {
    player.add_custom_alert(spawner, ALERT_ICON, message, true);

    const entry = remember("revenge-source-alert", player, incident);
    entry.entity = spawner;
    entry.entity_unit_number = spawner.unit_number;
    entry.message = message;
  }
}

export function notify(
  surface: LuaSurface,
  force: LuaForce,
  player_index: uint32 | undefined,
  incident: Incident,
): void {
  const players = connected_force_players(force);
  const direct_player = player_index === undefined ? undefined : player_by_index(player_index);
  let death_site_tag: LuaCustomChartTag | undefined;

  if (players.length === 0 && direct_player) players[0] = direct_player;

  if (incident.kind === "death") {
    death_site_tag = mark_death_site(surface, force, incident, direct_player ?? players[0]);
  }

  for (const player of players) {
    const message: LocalisedString =
      incident.kind === "death"
        ? [incident.message_key, incident.retaliation_level ?? incident.severity!]
        : [incident.message_key];

    if (incident.kind !== "rough-handling") player.print(message);

    if (death_site_tag) remember_death_site(player, surface, incident, death_site_tag);

    if (incident.revenge_source) alert_revenge_source(player, surface, incident, message);
  }
}

export function storage_feedback(): RetaliationFeedback[] {
  return get_squirrel_retaliation_feedback();
}
