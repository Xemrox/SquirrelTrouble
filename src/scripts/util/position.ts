import type { ChunkPosition, MapPosition } from "factorio:runtime";
import { chunk_size } from "scripts.constants";

export type Area = {
  left_top: MapPosition;
  right_bottom: MapPosition;
};

export function clone(position: MapPosition): MapPosition;
export function clone(position: MapPosition | undefined): MapPosition | undefined;
export function clone(position: MapPosition | undefined): MapPosition | undefined {
  if (!position) return undefined;
  return { x: position.x, y: position.y };
}

export function square_around(position: MapPosition, radius: number): Area {
  return {
    left_top: { x: position.x - radius, y: position.y - radius },
    right_bottom: { x: position.x + radius, y: position.y + radius },
  };
}

/**
 * Tries the origin and then places on growing rings around it, half a tile apart, and returns the first place that
 * is accepted.
 */
export function first_in_rings(
  origin: MapPosition,
  max_radius: number,
  accept: (position: MapPosition) => boolean,
): MapPosition | undefined {
  const center = clone(origin);
  if (accept(center)) return center;

  for (let radius = 0.5; radius <= max_radius; radius += 0.5) {
    const samples = math.max(8, math.floor((radius * math.pi * 2) / 0.5));

    for (let sample = 1; sample <= samples; sample++) {
      const angle = (sample / samples) * math.pi * 2;
      const position = { x: origin.x + math.cos(angle) * radius, y: origin.y + math.sin(angle) * radius };
      if (accept(position)) return position;
    }
  }

  return undefined;
}

export function chunk_area(chunk_position: ChunkPosition): Area {
  const left = chunk_position.x * chunk_size;
  const top = chunk_position.y * chunk_size;
  return {
    left_top: { x: left, y: top },
    right_bottom: { x: left + chunk_size, y: top + chunk_size },
  };
}
