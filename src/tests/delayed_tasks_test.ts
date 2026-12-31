// Behavioral tests for scripts/delayed_tasks.ts: when tasks run, in which order, and what makes them go away. Most tests
// bind their own handlers. retaliation/module_test.ts and runtime_test.ts check the tasks of the mod.

import type { uint32 } from "factorio:runtime";
import * as delayed_tasks from "../scripts/delayed_tasks";
import * as runtime from "../scripts/runtime";
import * as storage_lib from "../scripts/storage";
import * as player_messages from "./player_messages";
import * as scene from "./scene";

const ORIGIN = { x: 2800, y: -2800 };

/** The type knows only the tasks of the mod. The tests use the data of a wave. */
const as_name = (name: string): "retaliation.wave" =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above
  name as "retaliation.wave";
const NOTE = as_name("test.note");
const OTHER = as_name("test.other");

/** The tests tell their tasks apart by the number of the player. */
const data = (player_index: uint32) => ({ surface_index: scene.surface().index, player_index });

const stored_ids = (): uint32[] => {
  const ids: uint32[] = [];
  for (const [id] of storage.delayed_tasks) ids.push(id);
  table.sort(ids);
  return ids;
};

describe("delayed tasks", () => {
  /** What ran, as `player_index@tick`. */
  let calls: string[];

  const note = delayed_tasks.on_due(NOTE, ({ player_index }, tick) => {
    calls.push(`${player_index}@${tick}`);
  });

  before_each(() => {
    scene.set_up(ORIGIN);
    calls = [];
    delayed_tasks.bind([note]);
  });

  after_each(() => {
    delayed_tasks.bind(runtime.tasks);
    scene.tear_down();
  });

  it("run once, at their tick and with their data", () => {
    const { tick } = game;
    delayed_tasks.run_at(tick + 5, NOTE, data(1));

    delayed_tasks.run_due(tick + 4);
    assert.same([], calls);
    delayed_tasks.run_due(tick + 5);
    delayed_tasks.run_due(tick + 6);

    assert.same([`1@${tick + 5}`], calls);
    assert.same([], stored_ids());
    assert.same([], storage.delayed_task_queue);
  });

  it("run after a delay", () => {
    const { tick } = game;
    delayed_tasks.run_after(3, NOTE, data(1));

    delayed_tasks.run_due(tick + 2);
    assert.same([], calls);
    delayed_tasks.run_due(tick + 3);

    assert.same([`1@${tick + 3}`], calls);
  });

  it("run in the game at exactly their tick", () => {
    async(20);
    const { tick } = game;
    delayed_tasks.run_after(1, NOTE, data(1));
    delayed_tasks.run_after(10, NOTE, data(2));

    after_ticks(12, () => {
      assert.same([`1@${tick + 1}`, `2@${tick + 10}`], calls);
      done();
    });
  });

  it("run at the next tick when they are overdue, the oldest first", () => {
    const { tick } = game;
    delayed_tasks.run_at(tick + 3, NOTE, data(3));
    delayed_tasks.run_at(tick + 1, NOTE, data(1));
    delayed_tasks.run_at(tick + 2, NOTE, data(2));

    delayed_tasks.run_due(tick + 1000);

    assert.same([`1@${tick + 1000}`, `2@${tick + 1000}`, `3@${tick + 1000}`], calls);
  });

  it("run in the order of their creation in the same tick, whatever their names are", () => {
    const other = delayed_tasks.on_due(OTHER, ({ player_index }) => {
      calls.push(`other ${player_index}`);
    });
    delayed_tasks.bind([other, note]);
    const due = game.tick + 5;
    delayed_tasks.run_at(due, NOTE, data(1));
    delayed_tasks.run_at(due, OTHER, data(2));
    delayed_tasks.run_at(due, NOTE, data(3));
    delayed_tasks.run_at(due, OTHER, data(4));

    delayed_tasks.run_due(due);

    assert.same([`1@${due}`, "other 2", `3@${due}`, "other 4"], calls);
  });

  const wrong_ticks: [name: string, offset: number][] = [
    ["the current tick", 0],
    ["a past tick", -1],
    ["a fractional tick", 1.5],
  ];
  for (const [name, offset] of wrong_ticks) {
    it(`cannot be created for ${name}`, () => {
      const by_tick = [delayed_tasks.run_at, game.tick + offset] as const;
      const by_delay = [delayed_tasks.run_after, offset] as const;

      for (const [create, when] of [by_tick, by_delay]) {
        const [ok, message] = pcall(create, when, NOTE, data(1));
        assert.is_false(ok);
        assert.is_not_nil(string.find(tostring(message), "test.note needs a whole tick after", 1, true)[0]);
      }
      assert.same([], stored_ids());
      assert.same([], storage.delayed_task_queue);
    });
  }

  it("get the next tick instead of one that has passed", () => {
    const { tick } = game;

    assert.equal(tick + 1, delayed_tasks.not_too_early(tick - 100));
    assert.equal(tick + 1, delayed_tasks.not_too_early(tick));
    assert.equal(tick + 1, delayed_tasks.not_too_early(tick + 1));
    assert.equal(tick + 2, delayed_tasks.not_too_early(tick + 2));
  });

  it("do not run after they were cancelled", () => {
    const { tick } = game;
    const cancelled = delayed_tasks.run_at(tick + 5, NOTE, data(1));
    delayed_tasks.run_at(tick + 5, NOTE, data(2));

    delayed_tasks.cancel(cancelled);
    delayed_tasks.run_due(tick + 5);

    assert.same([`2@${tick + 5}`], calls);
    assert.same([], storage.delayed_task_queue);
  });

  it("can be cancelled after they ran, without an effect on later ones", () => {
    const { tick } = game;
    const first = delayed_tasks.run_at(tick + 1, NOTE, data(1));
    delayed_tasks.run_due(tick + 1);
    const second = delayed_tasks.run_at(tick + 2, NOTE, data(2));

    delayed_tasks.cancel(first);

    assert.same([second], stored_ids());
  });

  it("can create the next task while they run, which waits for a later tick", () => {
    const { tick } = game;
    const again = delayed_tasks.on_due(NOTE, ({ player_index }, now) => {
      calls.push(`${player_index}@${now}`);
      // For the test, a later tick runs early. So this task is overdue at once, and must wait nevertheless.
      if (player_index < 3) delayed_tasks.run_after(1, NOTE, data(player_index + 1));
    });
    delayed_tasks.bind([again]);
    delayed_tasks.run_after(1, NOTE, data(1));

    delayed_tasks.run_due(tick + 10);
    assert.same([`1@${tick + 10}`], calls);
    delayed_tasks.run_due(tick + 11);
    delayed_tasks.run_due(tick + 12);
    delayed_tasks.run_due(tick + 13);

    assert.same([`1@${tick + 10}`, `2@${tick + 11}`, `3@${tick + 12}`], calls);
  });

  it("can cancel another task of the same tick while they run", () => {
    const due = game.tick + 5;
    let second = 0;
    const cancelling = delayed_tasks.on_due(OTHER, () => {
      delayed_tasks.cancel(second);
    });
    delayed_tasks.bind([note, cancelling]);
    delayed_tasks.run_at(due, OTHER, data(1));
    second = delayed_tasks.run_at(due, NOTE, data(2));
    delayed_tasks.run_at(due, NOTE, data(3));

    delayed_tasks.run_due(due);

    assert.same([`3@${due}`], calls);
  });

  it("are dropped with an entry in the log when their name has no handler", () => {
    const { tick } = game;
    const lines: string[] = [];
    delayed_tasks.run_at(tick + 1, OTHER, data(1));
    delayed_tasks.run_at(tick + 1, NOTE, data(2));

    const log_line = (line: string): void => {
      lines.push(line);
    };
    player_messages.with_global("log", log_line, () => {
      delayed_tasks.run_due(tick + 1);
    });

    assert.same(["Dropped the delayed task test.other, because it has no handler"], lines);
    assert.same([`2@${tick + 1}`], calls);
    assert.same([], stored_ids());
  });

  it("cannot have two handlers with the same name", () => {
    const [ok, message] = pcall(delayed_tasks.bind, [note, delayed_tasks.on_due(NOTE, () => {})]);

    assert.is_false(ok);
    assert.is_not_nil(string.find(tostring(message), "Two handlers for the delayed task test.note", 1, true)[0]);
  });

  it("let an error in a handler stop the game", () => {
    delayed_tasks.bind([
      delayed_tasks.on_due(NOTE, () => {
        error("broken handler");
      }),
    ]);
    delayed_tasks.run_after(1, NOTE, data(1));

    const [ok, message] = pcall(delayed_tasks.run_due, game.tick + 1);

    assert.is_false(ok);
    assert.is_not_nil(string.find(tostring(message), "broken handler", 1, true)[0]);
  });

  it("go away with their surface", () => {
    async(10);
    const { tick } = game;
    const deleted = game.create_surface("deleted-with-tasks");
    delayed_tasks.run_at(tick + 5, NOTE, { surface_index: deleted.index, player_index: 1 });
    const kept = delayed_tasks.run_at(tick + 5, NOTE, data(2));
    game.delete_surface(deleted);

    after_ticks(2, () => {
      assert.same([kept], stored_ids());
      after_ticks(4, () => {
        assert.same([`2@${tick + 5}`], calls);
        assert.same([], storage.delayed_task_queue);
        done();
      });
    });
  });

  describe("in a save from before them", () => {
    before_each(() => {
      const stored: Record<string, unknown> = storage;
      for (const name of ["delayed_tasks", "delayed_task_queue", "next_delayed_task_id"]) stored[name] = undefined;
    });

    after_each(storage_lib.ensure);

    it("change nothing in a tick", () => {
      delayed_tasks.run_due(game.tick);

      const stored: storage_lib.StorageBeforeEnsure = storage;
      assert.is_nil(stored.delayed_tasks);
      assert.is_nil(stored.delayed_task_queue);
    });

    it("have nothing to cancel", () => {
      delayed_tasks.cancel(1);

      const stored: storage_lib.StorageBeforeEnsure = storage;
      assert.is_nil(stored.delayed_tasks);
    });

    it("can be created", () => {
      const { tick } = game;
      delayed_tasks.run_at(tick + 1, NOTE, data(1));

      delayed_tasks.run_due(tick + 1);

      assert.same([`1@${tick + 1}`], calls);
    });
  });
});

describe("stored delayed tasks", () => {
  before_each(() => {
    scene.set_up(ORIGIN);
  });
  after_each(scene.tear_down);

  // A change that turns this test red needs a migration.
  it("keep their keys and shapes", () => {
    const { tick } = game;
    delayed_tasks.run_at(tick + 20, "retaliation.wave", data(1));
    delayed_tasks.run_at(tick + 10, "retaliation.wave", data(2));

    assert.same(
      { 1: { name: "retaliation.wave", data: data(1) }, 2: { name: "retaliation.wave", data: data(2) } },
      storage.delayed_tasks,
    );
    assert.same(
      [
        { tick: tick + 10, id: 2 },
        { tick: tick + 20, id: 1 },
      ],
      storage.delayed_task_queue,
    );
    assert.equal(3, storage.next_delayed_task_id);
  });
});
