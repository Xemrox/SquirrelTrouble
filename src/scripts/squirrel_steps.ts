// What happens when the engineer steps on a squirrel. The runtime and the debug commands both report steps.

import type { LuaPlayer, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "./constants";
import * as selection from "./selection/module";
import * as squirrels from "./squirrels/module";
import * as nearest from "./util/nearest";

/** A step of the player at the position scares the squirrel there, if there is one. It is not rough handling. */
export function step(player: LuaPlayer, surface: LuaSurface, position: MapPosition, tick: uint32): void {
  const [squirrel, distance_squared] = nearest.find(surface, position, constants.squirrel_step_trigger_radius, {
    name: constants.squirrel_entity_name_list,
  });
  // Without a squirrel, there is no distance.
  if (squirrel && (distance_squared ?? math.huge) <= constants.squirrel_step_trigger_radius ** 2) {
    squirrels.on_step(squirrel, tick, player);
    selection.squirrel.clear_player(player);
  }
}
