// The places where the mod keeps the world active for a player: around the
// engineer and, in remote view, also around the map view. In remote view,
// LuaPlayer.position and .surface are those of the map view, and only
// physical_position and physical_surface tell where the engineer stands.

import type { LuaSurface, MapPosition, uint32 } from "factorio:runtime";

export interface ActivePlace {
  key: uint32 | string;
  surface: LuaSurface;
  position: MapPosition;
}

/**
 * Returns every active place of the connected players. The key of a place is stable for the player, so callers can
 * store what they last saw there.
 */
export function active(): ActivePlace[] {
  const places: ActivePlace[] = [];

  for (const player of game.connected_players) {
    places.push({
      key: player.index,
      surface: player.physical_surface,
      position: player.physical_position,
    });

    if (player.controller_type === defines.controllers.remote) {
      places.push({
        key: `${player.index}:view`,
        surface: player.surface,
        position: player.position,
      });
    }
  }

  return places;
}
