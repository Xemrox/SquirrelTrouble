// Work that repeats at a fixed interval. scripts/runtime.ts has the one list of all jobs, and its order counts.
//
// Jobs are not saved, so a changed interval needs no migration.

import type { uint32 } from "factorio:runtime";

export interface Job {
  /** In ticks. The job runs in each tick that is a multiple of it. */
  readonly interval: uint32;
  readonly run: (this: void, tick: uint32) => void;
}

/** With the interval 1, the job runs in every tick. */
export function every(interval: uint32, run: (this: void, tick: uint32) => void): Job {
  return { interval, run };
}

/** Runs the jobs that are due in the tick, in the order of the list. */
export function run_due(jobs: readonly Job[], tick: uint32): void {
  for (const { interval, run } of jobs) {
    if (tick % interval === 0) run(tick);
  }
}
