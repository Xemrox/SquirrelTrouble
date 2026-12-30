import type { EntitySearchFilters, LuaEntity, LuaSurface, MapPosition } from "factorio:runtime";
import { position as position_math } from "math2d";
import { square_around } from "./position";

/**
 * The nearest entity in the square around the position, and its squared distance. In a corner it can be further away
 * than the radius, so compare the distance when that matters. The filter must have no area: it gets the one of the
 * square.
 */
export function find(
  surface: LuaSurface,
  position: MapPosition,
  radius: number,
  filter: EntitySearchFilters,
): LuaMultiReturn<[nearest: LuaEntity | undefined, distance_squared: number | undefined]> {
  let nearest: LuaEntity | undefined;
  let nearest_distance: number | undefined;

  // typed-factorio declares the fields of a filter as readonly.
  const writable: { area?: EntitySearchFilters["area"] } = filter;
  writable.area = square_around(position, radius);
  for (const entity of surface.find_entities_filtered(filter)) {
    const distance = position_math.distance_squared(position, entity.position);
    if (nearest_distance === undefined || distance < nearest_distance) {
      nearest = entity;
      nearest_distance = distance;
    }
  }

  return $multi(nearest, nearest_distance);
}
