import type { uint32 } from "factorio:runtime";
import { handle, type Handlers } from "./event_binding";
import * as squirrels from "./squirrels/module";
import * as storage_lib from "./storage";

function remove_data(is_gone: storage_lib.IsGone): void {
  // First, because this also cleans the counts of belts and stashes.
  squirrels.remove_records_by_surface(is_gone);
  storage_lib.drop_surfaces(is_gone);
}

/** A new surface can get the index of a deleted one, and would start with its history. */
export function remove(surface_index: uint32): void {
  remove_data((index) => index === surface_index);
}

export function remove_of_missing_surfaces(): void {
  remove_data((index) => game.surfaces[index] === undefined);
}

export const handlers: Handlers = {
  events: [
    handle([defines.events.on_surface_deleted, defines.events.on_surface_cleared], (event) => {
      remove(event.surface_index);
    }),
  ],
};
