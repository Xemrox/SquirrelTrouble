import type { ChunkPosition, int32, LuaEntity, LuaSurface, MapPosition } from "factorio:runtime";
import * as constants from "../constants";

// Joins texts and numbers with `..`. A template such as `${x},` also calls tostring() for each number.
declare const concat: LuaConcat<int32 | string, int32 | string, string>;

export function positions_equal(left: MapPosition, right: MapPosition): boolean {
  return left.x === right.x && left.y === right.y;
}

export function chunk_key(chunk_position: ChunkPosition): string {
  return concat(chunk_position.x, concat(",", chunk_position.y));
}

export function is_supported_surface(surface: LuaSurface | undefined): surface is LuaSurface {
  return surface !== undefined && surface.valid && surface.name === constants.primary_surface_name;
}

export function create_neutral_entity(
  surface: LuaSurface,
  name: string,
  position: MapPosition,
  raise_built: boolean,
): LuaEntity | undefined {
  return surface.create_entity({
    name,
    position,
    force: "neutral",
    raise_built,
    create_build_effect_smoke: false,
    spawn_decorations: false,
  });
}

export function find_named_entity(surface: LuaSurface, name: string, position: MapPosition): LuaEntity | undefined {
  const matches = surface.find_entities_filtered({
    position,
    name,
    limit: 1,
  });

  return matches[0];
}
