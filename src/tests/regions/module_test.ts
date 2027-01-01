// Behavioral tests for scripts/regions/module.ts, the public regions API hub.
// Covers the event-recording helpers (note_tree_loss / note_squirrel_death /
// note_rough_handling / note_successful_relocation), mark_dirty, serialization
// field mapping, and the two report functions (cached by default, fresh on
// request). These public entry points are what the rest of the mod calls, so
// their direct contract is pinned here.

import type { uint32 } from "factorio:runtime";
import { set_up, surface, tear_down } from "../scene";
import * as constants from "../../scripts/constants";
import * as regions_debug from "../../scripts/regions/debug";
import type { RegionEventField } from "../../scripts/regions/events";
import * as regions from "../../scripts/regions/module";
import * as store from "../../scripts/regions/store";
import type { Region } from "../../scripts/storage";

const SPAN = constants.region_tile_span;
const REGION_X = 30;
const REGION_Y = 30;
const POSITION = { x: REGION_X * SPAN + 8, y: REGION_Y * SPAN + 8 };

function surface_index(): uint32 {
  return surface().index;
}

describe("regions.module public API", () => {
  before_each(() => {
    set_up(POSITION);
  });

  after_each(tear_down);

  it("maps a position to a region coordinate", () => {
    assert.same({ x: REGION_X, y: REGION_Y }, regions.position_to_region_coord(POSITION));
  });

  it("records a tree-loss event and marks the region dirty", () => {
    const region = regions.note_tree_loss(surface_index(), POSITION, 3, 7000);

    assert.equal(1, region.tree_loss_events.length);
    assert.equal(3, region.tree_loss_events[0]!.amount);
    assert.equal(7000, region.tree_loss_events[0]!.tick);
    assert.is_true(region.dirty);
  });

  it("defaults the loss amount to one when omitted", () => {
    const region = regions.note_tree_loss(surface_index(), POSITION, undefined, 7000);
    assert.equal(1, region.tree_loss_events[0]!.amount);
  });

  it("routes the conflict-event helpers to their distinct event buckets", () => {
    regions.note_squirrel_death(surface_index(), POSITION, 1, 100);
    regions.note_rough_handling(surface_index(), POSITION, 1, 100);
    regions.note_successful_relocation(surface_index(), POSITION, 1, 100);

    const region = regions_debug.get_raw_region_at_position(surface(), POSITION);
    assert.equal(1, region.squirrel_death_events.length);
    assert.equal(1, region.rough_handling_events.length);
    assert.equal(1, region.relocation_events.length);
    // the buckets are independent: a death event does not land in tree-loss
    assert.equal(0, region.tree_loss_events.length);
  });

  it("counts a conflict event without an amount once", () => {
    regions.note_rough_handling(surface_index(), POSITION, undefined, 50);

    const report = regions.get_region_report_at_position(surface(), POSITION, { fresh: true, tick: 60 });

    assert.equal(1, report.recent_rough_handling);
  });

  it("marks a region dirty without recording any event", () => {
    const region = store.get_or_create(surface_index(), REGION_X, REGION_Y);
    region.dirty = false;

    const marked = regions.mark_dirty(surface_index(), POSITION);
    assert.is_true(marked.dirty);
    assert.equal(0, marked.tree_loss_events.length);
  });

  it("serializes a region into a flat report with the documented field mapping", () => {
    const region = store.get_or_create(surface_index(), REGION_X, REGION_Y);
    region.forest_health = 73;
    region.pollution = 4.2;
    region.last_updated_tick = 9999;

    const report = regions.get_region_report_by_coord(surface(), REGION_X, REGION_Y);

    assert.equal(REGION_X, report.region_x);
    assert.equal(73, report.forest_health);
    // the serialized report renames region.pollution to rolling_pollution
    assert.equal(4.2, report.rolling_pollution);
    assert.equal(9999, report.last_updated_tick);
    // window constants are surfaced for the UI
    assert.equal(constants.recent_tree_loss_window, report.recent_tree_loss_window_ticks);
    assert.equal(constants.squirrel_conflict_window, report.recent_conflict_window_ticks);
  });

  it("returns the cached report by coordinate by default", () => {
    const region = store.get_or_create(surface_index(), REGION_X, REGION_Y);
    region.dirty = true;
    region.forest_health = 55;
    region.last_updated_tick = 4000;

    const report = regions.get_region_report_by_coord(surface(), REGION_X, REGION_Y);

    assert.equal(55, report.forest_health);
    assert.equal(4000, report.last_updated_tick);
    // the dirty region stays dirty: the read did not recompute it
    const { dirty } = store.get_or_create(surface_index(), REGION_X, REGION_Y);
    assert.is_true(dirty);
  });

  it("returns the cached report by position by default", () => {
    regions.note_tree_loss(surface_index(), POSITION, 1, 50);

    const report = regions.get_region_report_at_position(surface(), POSITION);

    // never recomputed: no update tick and the tree loss is not counted yet
    assert.equal(0, report.recent_tree_loss);
    const { dirty } = store.get_or_create(surface_index(), REGION_X, REGION_Y);
    assert.is_true(dirty);
  });

  it("recomputes a dirty region by position when asked for a fresh report", () => {
    regions.note_tree_loss(surface_index(), POSITION, 1, 50);

    const report = regions.get_region_report_at_position(surface(), POSITION, { fresh: true, tick: 60 });

    // recompute stamps the tick, counts the loss and clears dirty
    assert.equal(60, report.last_updated_tick);
    assert.equal(1, report.recent_tree_loss);
    const { dirty } = store.get_or_create(surface_index(), REGION_X, REGION_Y);
    assert.is_false(dirty);
  });

  it("recomputes a dirty region by coordinate when asked for a fresh report", () => {
    regions.note_tree_loss(surface_index(), POSITION, 1, 50);

    const report = regions.get_region_report_by_coord(surface(), REGION_X, REGION_Y, { fresh: true, tick: 60 });

    assert.equal(60, report.last_updated_tick);
    assert.equal(1, report.recent_tree_loss);
  });

  it("keeps a clean region on a fresh read", () => {
    const first = regions.get_region_report_by_coord(surface(), REGION_X, REGION_Y, { fresh: true, tick: 100 });
    const second = regions.get_region_report_by_coord(surface(), REGION_X, REGION_Y, { fresh: true, tick: 101 });

    assert.equal(100, first.last_updated_tick);
    assert.equal(100, second.last_updated_tick);
  });
});

describe("regions.module forgets expired events", () => {
  const EVENT_TICK = 7000;
  const EVENT_KINDS: { list: RegionEventField; note: typeof regions.note_tree_loss; window: uint32 }[] = [
    { list: "tree_loss_events", note: regions.note_tree_loss, window: constants.recent_tree_loss_window },
    { list: "squirrel_death_events", note: regions.note_squirrel_death, window: constants.squirrel_conflict_window },
    { list: "rough_handling_events", note: regions.note_rough_handling, window: constants.squirrel_conflict_window },
    { list: "relocation_events", note: regions.note_successful_relocation, window: constants.squirrel_conflict_window },
  ];

  before_each(() => {
    set_up(POSITION);
  });

  after_each(tear_down);

  it("right after the last tick of their time window", () => {
    for (const kind of EVENT_KINDS) {
      const region = kind.note(surface_index(), POSITION, 1, EVENT_TICK);

      regions.forget_expired_events(EVENT_TICK + kind.window);
      assert.equal(1, region[kind.list].length, kind.list);

      regions.forget_expired_events(EVENT_TICK + kind.window + 1);
      assert.equal(0, region[kind.list].length, kind.list);
    }
  });

  it("also in a region from an old save that lacks one of the lists", () => {
    for (const missing of EVENT_KINDS) {
      for (const kind of EVENT_KINDS) kind.note(surface_index(), POSITION, 1, EVENT_TICK);
      const region: Partial<Region> = regions_debug.get_raw_region_at_position(surface(), POSITION);
      remove_field(region, missing.list);

      const longest_window = math.max(constants.recent_tree_loss_window, constants.squirrel_conflict_window);
      regions.forget_expired_events(EVENT_TICK + longest_window + 1);

      for (const kind of EVENT_KINDS) {
        if (kind !== missing) assert.equal(0, region[kind.list]!.length, `${kind.list} without ${missing.list}`);
      }
    }
  });
});
