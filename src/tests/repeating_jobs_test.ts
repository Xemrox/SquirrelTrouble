// Behavioral tests for scripts/repeating_jobs.ts: which jobs of a list run in a tick, and in which order.
// runtime_test.ts checks the list of the mod.

import type { uint32 } from "factorio:runtime";
import { every, run_due, type Job } from "../scripts/repeating_jobs";

describe("repeating jobs", () => {
  /** What ran, in this order. */
  let calls: string[];

  before_each(() => {
    calls = [];
  });

  const job = (name: string, interval: uint32): Job =>
    every(interval, (tick) => {
      calls.push(`${name} ${tick}`);
    });

  it("run in the order of the list, whatever their intervals are", () => {
    run_due([job("slow", 30), job("always", 1), job("fast", 10)], 60);

    assert.same(["slow 60", "always 60", "fast 60"], calls);
  });

  it("run only in the multiples of their interval, also in tick 0", () => {
    const jobs = [job("a", 2), job("b", 3)];

    for (const tick of $range(0, 6)) run_due(jobs, tick);

    assert.same(["a 0", "b 0", "a 2", "b 3", "a 4", "a 6", "b 6"], calls);
  });
});
