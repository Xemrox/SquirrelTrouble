import type { LuaEntity, MapPosition, PlayerIndex, uint32 } from "factorio:runtime";
import { position as position_math } from "math2d";
import * as player_places from "../util/player_places";
import * as position_util from "../util/position";

// Joins the numbers with `..`. A template such as `${x}:` also calls tostring() for each number.
declare const concat: LuaConcat<number | string, number | string, string>;

export const clone: (this: void, position: MapPosition) => MapPosition = position_util.clone;

export function round_key(position: MapPosition): string {
  return concat(math.floor(position.x * 10 + 0.5), concat(":", math.floor(position.y * 10 + 0.5)));
}

export function nearest_player_distance_squared(surface_index: uint32, position: MapPosition): number | undefined {
  let nearest: number | undefined;

  for (const place of player_places.active()) {
    if (place.surface.index === surface_index) {
      const distance = position_math.distance_squared(place.position, position);
      if (nearest === undefined || distance < nearest) nearest = distance;
    }
  }

  return nearest;
}

export function player_position_for_index(
  surface_index: uint32,
  player_index: uint32 | undefined,
): MapPosition | undefined {
  if (player_index === undefined) return undefined;

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the storage holds the index as a plain number
  const player = game.get_player(player_index as PlayerIndex);
  if (!(player && player.valid && player.physical_surface.index === surface_index)) return undefined;

  return clone(player.physical_position);
}

export function position_respects_player_buffer(
  surface_index: uint32,
  position: MapPosition,
  minimum_distance: number | undefined,
): boolean {
  if (minimum_distance === undefined) return true;

  const nearest = nearest_player_distance_squared(surface_index, position);
  if (nearest === undefined) return true;

  return nearest >= minimum_distance * minimum_distance;
}

export function with_offset(origin: MapPosition, angle: number, distance: number): MapPosition {
  return {
    x: origin.x + math.cos(angle) * distance,
    y: origin.y + math.sin(angle) * distance,
  };
}

export function reached_position(entity: LuaEntity, position: MapPosition, max_distance?: number): boolean {
  return position_math.distance_squared(entity.position, position) <= (max_distance ?? 1.4) ** 2;
}

/** The distance to the edge of the target, so that it means the same for a chest and for a large container. */
export function distance_to_edge(entity: LuaEntity, target: LuaEntity): number {
  const position = entity.position;
  const box = target.bounding_box;
  const dx = math.max(box.left_top.x - position.x, 0, position.x - box.right_bottom.x);
  const dy = math.max(box.left_top.y - position.y, 0, position.y - box.right_bottom.y);
  return math.sqrt(dx * dx + dy * dy);
}
