// The three views of the selection together: survey station, feeder and squirrel.

import type { LuaPlayer, uint32 } from "factorio:runtime";
import * as feeder from "./feeder";
import type { SelectionView } from "./lifecycle";
import * as squirrel from "./squirrel";
import * as survey from "./survey";

export const views: readonly SelectionView[] = [survey, feeder, squirrel];

/** Shows what the player has selected, and removes what belongs to an older selection. */
export function update_for_player(player: LuaPlayer | undefined, tick: uint32): void {
  if (!(player && player.valid)) return;

  squirrel.refresh(player, tick);

  for (const view of views) {
    const entity = view.current(player);
    if (entity) view.show(player, entity, tick);
    else view.clear(player.index);
  }
}
