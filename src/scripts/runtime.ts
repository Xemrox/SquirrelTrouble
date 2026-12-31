// The order in which the packages get the events of the game, and what the game loop does.
//
// A new reaction needs a handler in its package, and the package in the list below. Importing a package registers nothing.

import type { OnTickEvent } from "factorio:runtime";
import * as constants from "./constants";
import * as debug from "./debug/module";
import { bind, handle, type Handlers } from "./event_binding";
import * as feeders from "./feeders/module";
import * as habitat from "./habitat/module";
import * as incidents from "./incidents/module";
import * as regions from "./regions/module";
import * as retaliation from "./retaliation/module";
import * as selection from "./selection/module";
import * as squirrel_kind from "./squirrel_kind";
import * as squirrel_steps from "./squirrel_steps";
import * as squirrels from "./squirrels/module";
import * as storage_lib from "./storage";
import * as surface_data from "./surface_data";

// The steps of on_init and on_configuration_changed stand here and not in the packages, because their order goes back and
// forth between the packages.

function on_init(): void {
  // All other steps need the stored tables.
  storage_lib.ensure();
  // After ensure(), because it goes through the stored overlays.
  selection.reset();
  // Before sync_registered(), which draws the nuts only of the feeders that have a record.
  feeders.rebuild_tracking();
  const nauvis = game.surfaces[constants.primary_surface_name];
  // Before the regions, which count the nut trees of the grove.
  if (nauvis) habitat.ensure_starting_grove(nauvis);
  feeders.sync_registered();
  // Last, because everything above can change a region.
  regions.refresh_active_regions(true);
  regions.process_queue(constants.region_refresh_batch_size, game.tick);
}

function on_configuration_changed(): void {
  // In the same order as in on_init, for the same reasons.
  storage_lib.ensure();
  selection.reset();
  feeders.rebuild_tracking();
  // Before the change of the variants, which draws the loot again.
  squirrels.forget_unknown_loot();
  squirrels.normalize_entity_variants();
  feeders.sync_registered();
  regions.refresh_active_regions(true);
}

function on_periodic_refresh(): void {
  storage_lib.ensure();
  habitat.resolve_pending_replacements(game.tick);
  habitat.recover_ready_harvested_nut_trees(game.tick);
  habitat.mature_ready_saplings(game.tick);
  squirrels.forget_expired_targets(game.tick);
  incidents.forget_expired_rough_handling(game.tick);
  incidents.forget_expired_incidents(game.tick);
  regions.forget_expired_events(game.tick);
  regions.refresh_active_regions(true);
}

function on_tick(event: OnTickEvent): void {
  // A save can lack the list until ensure() runs.
  const stored = storage as Partial<typeof storage> | undefined;
  if (stored && stored.pending_entity_replacements && stored.pending_entity_replacements.length > 0) {
    habitat.resolve_pending_replacements(event.tick);
  }

  regions.refresh_active_regions(false);
  regions.process_queue(constants.region_refresh_batch_size, event.tick);
  selection.refresh_locked_squirrel_selections(event.tick);

  if (event.tick % constants.feeder_visual_update_interval === 0) feeders.sync_registered();

  selection.refresh_overlays(event.tick);

  retaliation.process_feedback_expiry(event.tick);
  retaliation.process_waves(event.tick);

  squirrels.on_tick(event.tick);
}

/** The steps that go through several packages. */
const game_loop: Handlers = {
  on_init,
  on_configuration_changed,
  on_nth_tick: { interval: constants.region_update_interval, run: on_periodic_refresh },
  events: [handle([defines.events.on_tick], on_tick)],
};

export function register(): void {
  debug.install();

  // The handlers of one event run in this order.
  bind([
    game_loop,
    // Before the others, because it adds missing tables, which they need.
    storage_lib.handlers,
    surface_data.handlers,
    feeders.handlers,
    // Before the squirrels: in a new chunk, they count the trees, and the habitat adds nut trees.
    habitat.handlers,
    squirrels.handlers,
    squirrel_kind.handlers,
    squirrel_steps.handlers,
    selection.handlers,
    incidents.handlers,
  ]);
}
