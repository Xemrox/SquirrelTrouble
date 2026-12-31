// Behavioral tests for scripts/util/due_queue.ts.

import type { uint32 } from "factorio:runtime";
import * as due_queue from "../../scripts/util/due_queue";
import type { QueueEntry } from "../../scripts/util/due_queue";

/** The ids count up from 1, in the order of the ticks. */
function queue_of(...ticks: uint32[]): QueueEntry[] {
  const queue: QueueEntry[] = [];
  for (const [id, tick] of ipairs(ticks)) due_queue.add(queue, { tick, id });
  return queue;
}

/** Every order of the values. */
function orders_of(values: uint32[]): uint32[][] {
  if (values.length <= 1) return [values];
  return values.flatMap((value, index) =>
    orders_of(values.filter((_, other) => other !== index)).map((rest) => [value, ...rest]),
  );
}

describe("util.due_queue submodule", () => {
  it("has nothing to take when it is empty", () => {
    assert.same([], due_queue.take_due([], 100));
  });

  it("takes only what is due in the tick or before it, and keeps the rest", () => {
    const queue = queue_of(12, 10, 11);

    assert.same([], due_queue.take_due(queue, 9));
    assert.same([2, 3], due_queue.take_due(queue, 11));
    assert.same([{ tick: 12, id: 1 }], queue);
    assert.same([1], due_queue.take_due(queue, 12));
    assert.same([], queue);
  });

  it("takes the entries of one tick by their ids, in whatever order they came", () => {
    for (const ids of orders_of([1, 2, 3, 4, 5])) {
      const queue: QueueEntry[] = [];
      for (const id of ids) due_queue.add(queue, { tick: 7, id });

      assert.same([1, 2, 3, 4, 5], due_queue.take_due(queue, 7), table.concat(ids, ","));
    }
  });

  it("takes the entries by their ticks, in whatever order they came", () => {
    for (const ticks of orders_of([1, 2, 3, 4, 5, 6])) {
      const queue = queue_of(...ticks);

      // One tick after the other, so that each step leaves a queue that is still right.
      const taken = [1, 2, 3, 4, 5, 6].flatMap((tick) => due_queue.take_due(queue, tick).map((id) => ticks[id - 1]!));

      assert.same([1, 2, 3, 4, 5, 6], taken, table.concat(ticks, ","));
    }
  });

  it("looks at only a few of many entries", () => {
    const queue: QueueEntry[] = [];
    let reads = 0;
    for (const id of $range(1, 1000)) {
      const entry = {};
      setmetatable(entry, {
        __index: (_: object, key: string) => {
          if (key === "tick") reads += 1;
          return id;
        },
      });
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the metatable gives it the fields
      due_queue.add(queue, entry as QueueEntry);
    }
    reads = 0;

    assert.same([1], due_queue.take_due(queue, 1));

    assert.is_true(reads < 100, `${reads} reads`);
  });
});
