// The order in which the packages get the events of the game, and the list of all repeating jobs.
//
// A new reaction needs a handler in its package, and the package in the list at the end. Repeated work needs a job in
// `jobs`, and work for a fixed moment a handler in `tasks`. Importing a package registers nothing.

import type { OnTickEvent } from "factorio:runtime";
import * as constants from "./constants";
import * as debug from "./debug/module";
import * as delayed_tasks from "./delayed_tasks";
import { bind, handle, type Handlers } from "./event_binding";
import * as feeders from "./feeders/module";
import * as habitat from "./habitat/module";
import * as incidents from "./incidents/module";
import * as regions from "./regions/module";
import { every, run_due, type Job } from "./repeating_jobs";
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

/**
 * All repeated work of the mod. In a tick, the jobs that are due run in this order. Each job calls its function through the
 * module, so that a test can replace the function.
 */
export const jobs: readonly Job[] = [
  // Before the regions, because a tree that comes back marks its region.
  every(1, (tick) => {
    habitat.resolve_pending_replacements(tick);
  }),
  // Before the queue, because it queues the regions around a player who moved.
  every(1, () => {
    regions.refresh_active_regions(false);
  }),
  every(1, (tick) => {
    regions.process_queue(constants.region_refresh_batch_size, tick);
  }),
  // In every tick, because each player has an own time for the next refresh.
  every(1, (tick) => {
    selection.refresh_locked_squirrel_selections(tick);
  }),
  // Before the overlays, because a feeder can mark its region as changed.
  every(constants.feeder_visual_update_interval, () => {
    feeders.sync_registered();
  }),
  every(constants.survey_overlay_refresh_interval, (tick) => {
    selection.refresh_overlays(tick);
  }),
  every(1, (tick) => {
    retaliation.process_feedback_expiry(tick);
  }),
  // In an old save, this can run before the job that adds the missing tables.
  every(1, (tick) => {
    delayed_tasks.run_due(tick);
  }),
  // The package has the reasons for their order.
  ...squirrels.jobs,

  // The cleanup, and the growth of trees. First the missing tables of an old save, which the others need.
  every(constants.cleanup_interval, () => {
    storage_lib.ensure();
  }),
  // The first job of the list has usually done this already.
  every(constants.cleanup_interval, (tick) => {
    habitat.resolve_pending_replacements(tick);
  }),
  every(constants.cleanup_interval, (tick) => {
    habitat.recover_ready_harvested_nut_trees(tick);
  }),
  every(constants.cleanup_interval, (tick) => {
    habitat.mature_ready_saplings(tick);
  }),
  every(constants.cleanup_interval, (tick) => {
    squirrels.forget_expired_targets(tick);
  }),
  every(constants.cleanup_interval, (tick) => {
    incidents.forget_expired_rough_handling(tick);
  }),
  every(constants.cleanup_interval, (tick) => {
    incidents.forget_expired_incidents(tick);
  }),
  every(constants.cleanup_interval, (tick) => {
    retaliation.forget_expired(tick);
  }),
  every(constants.cleanup_interval, (tick) => {
    regions.forget_expired_events(tick);
  }),
  // Last, after everything that can mark a region.
  every(constants.cleanup_interval, () => {
    regions.refresh_active_regions(true);
  }),
];

/** The handlers of all delayed tasks. Their order does not count. */
export const tasks: readonly delayed_tasks.TaskHandler[] = [...retaliation.tasks];

function on_tick(event: OnTickEvent): void {
  run_due(jobs, event.tick);
}

/** The steps that go through several packages. */
const game_loop: Handlers = {
  on_init,
  on_configuration_changed,
  events: [handle([defines.events.on_tick], on_tick)],
};

export function register(): void {
  debug.install();
  delayed_tasks.bind(tasks);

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
