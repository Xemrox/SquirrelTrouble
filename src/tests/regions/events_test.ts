// Behavioral tests for scripts/regions/events.ts: which events a region remembers, and for how long they count.

import type { uint32 } from "factorio:runtime";
import { set_up, surface, tear_down } from "tests.scene";
import * as constants from "../../scripts/constants";
import * as events from "../../scripts/regions/events";
import * as store from "../../scripts/regions/store";
import type { Region, RegionEvent } from "../../scripts/storage";

const TICK = 900000;

const WINDOWS: Record<events.RegionEventField, uint32> = {
  tree_loss_events: constants.recent_tree_loss_window,
  squirrel_death_events: constants.squirrel_conflict_window,
  rough_handling_events: constants.squirrel_conflict_window,
  relocation_events: constants.squirrel_conflict_window,
};

function region(): Region {
  return store.get_or_create(surface().index, 40, 40);
}

describe("regions.events submodule", () => {
  before_each(() => {
    set_up();
  });

  after_each(tear_down);

  it("gives a region every list that it lacks, and keeps the others", () => {
    const kept = [{ tick: 1, amount: 1 }];
    const shape: Partial<Region> = { relocation_events: kept };

    events.ensure_lists(shape);

    assert.equal(kept, shape.relocation_events);
    assert.same([], shape.tree_loss_events);
    assert.same([], shape.squirrel_death_events);
    assert.same([], shape.rough_handling_events);
  });

  it("notes one event at the current tick unless the caller says otherwise", () => {
    events.note(region(), "tree_loss_events");
    events.note(region(), "tree_loss_events", 3, 12);

    assert.same(
      [
        { tick: game.tick, amount: 1 },
        { tick: 12, amount: 3 },
      ],
      region().tree_loss_events,
    );
  });

  it("adds up the events of one list that still count, and removes the others", () => {
    for (const [field, window] of pairs(WINDOWS)) {
      events.note(region(), field, 8, TICK - window - 1);
      events.note(region(), field, 2, TICK - window);
      events.note(region(), field, 1.26, TICK);

      assert.equal(3.3, events.recent_total(region(), field, TICK), field);
      assert.same(
        [
          { tick: TICK - window, amount: 2 },
          { tick: TICK, amount: 1.26 },
        ],
        region()[field],
        field,
      );
    }
  });

  it("forgets only the expired events of a list", () => {
    for (const [field, window] of pairs(WINDOWS)) {
      events.note(region(), field, 1, TICK - window - 1);
      events.note(region(), field, 1, TICK - window);
    }

    events.forget_expired(TICK);

    for (const [field, window] of pairs(WINDOWS)) {
      assert.same([{ tick: TICK - window, amount: 1 }], region()[field], field);
    }
  });

  it("adds nothing for an event without an amount", () => {
    const stored: Partial<RegionEvent>[] = region().tree_loss_events;
    stored.push({ tick: TICK });
    events.note(region(), "tree_loss_events", 2, TICK);

    assert.equal(2, events.recent_total(region(), "tree_loss_events", TICK));
  });

  it("forgets the expired events of a region from an old save that lacks a list", () => {
    const old_region: Partial<Region> = { relocation_events: [{ tick: 1, amount: 1 }] };
    store.get_surface_regions(surface().index).set("40,40", old_region);

    events.forget_expired(TICK);

    assert.same({ relocation_events: [] }, old_region);
  });
});
