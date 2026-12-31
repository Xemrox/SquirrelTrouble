// Public read views of a squirrel: the squirrel snapshot and the selection
// overlay state. The squirrels package exports both.

import type { int32, LuaEntity, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../constants";
import type { SquirrelIntent, SquirrelMode, SquirrelRecord, SquirrelState } from "../storage";
import * as intent_ops from "./intent";
import * as position_ops from "./position";
import * as record_ops from "./record";
import * as state_ops from "./state";
import * as storage_ops from "./storage";

export type CarriedItem = { name: string; count: uint32 };

export interface SquirrelSnapshot {
  squirrel_id: uint32;
  surface_index: uint32;
  region_x: int32;
  region_y: int32;
  entity_name: string;
  position: MapPosition;
  home_position: MapPosition;
  mode: SquirrelMode;
  intent?: SquirrelIntent | undefined;
  destination?: MapPosition | undefined;
  belt_riding: boolean;
  belt_pose_render: boolean;
  feared_player_index?: uint32 | undefined;
  fear_until_tick?: uint32 | undefined;
  fear_position?: MapPosition | undefined;
  /** Whether the item icon is there. */
  render_sprite: boolean;
  /** Whether the item count is there. */
  render_count: boolean;
  carrying?: CarriedItem | undefined;
}

export interface SquirrelOverlayState {
  squirrel_id: uint32;
  state: SquirrelState;
  radius: number;
  local_radius: number;
  belt_interest_radius: number;
  region_x: int32;
  region_y: int32;
  mode: SquirrelMode;
  habitat_pressure?: number | undefined;
  home_position: MapPosition;
}

function carried_item(record: SquirrelRecord): CarriedItem | undefined {
  if (!record.carrying) return undefined;

  return { name: record.carrying.name, count: record.carrying.count };
}

export function snapshot(squirrel_id: uint32): SquirrelSnapshot | undefined {
  const [record, entity] = storage_ops.find_squirrel(squirrel_id);
  if (!(record && entity)) return undefined;

  return {
    squirrel_id,
    surface_index: record.surface_index,
    region_x: record.region_x,
    region_y: record.region_y,
    entity_name: entity.name,
    position: position_ops.clone(entity.position),
    home_position: position_ops.clone(record.home_position),
    mode: record.mode,
    intent: record.intent,
    destination: record.destination && position_ops.clone(record.destination),
    belt_riding: record.belt_ride !== undefined,
    belt_pose_render: entity.name === constants.names.squirrel_sitting,
    feared_player_index: record.feared_player_index,
    fear_until_tick: record.fear_until_tick,
    fear_position: record.fear_position && position_ops.clone(record.fear_position),
    render_sprite: record.render_id !== undefined && record.render_id.valid,
    render_count: record.render_count_id !== undefined && record.render_count_id.valid,
    carrying: carried_item(record),
  };
}

export function selection_overlay_state(
  entity: LuaEntity | undefined,
  tick?: uint32,
): SquirrelOverlayState | undefined {
  const record = record_ops.for_entity(entity);
  if (!record) return undefined;

  const [state, report] = state_ops.squirrel_state_for_region(
    record.surface_index,
    record.region_x,
    record.region_y,
    tick ?? game.tick,
  );
  const local_radius = intent_ops.state_local_target_radius(state);
  if (local_radius === undefined) return undefined;

  const belt_interest_radius = intent_ops.state_wander_distance(state, report) + local_radius;

  return {
    squirrel_id: record.squirrel_id,
    state,
    radius: local_radius,
    local_radius,
    belt_interest_radius,
    region_x: record.region_x,
    region_y: record.region_y,
    mode: record.mode,
    habitat_pressure: report && report.habitat_pressure,
    home_position: position_ops.clone(record.home_position),
  };
}
