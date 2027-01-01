// Behavioral tests for scripts/regions/debug.ts: the forced recompute
// (reached through the remote debug interface), and the raw region record and
// the chosen values of a region (called directly). Gameplay code reads regions
// only through the two report functions.

import { set_up, surface, tear_down } from "../scene";
import * as constants from "../../scripts/constants";
import * as regions_debug from "../../scripts/regions/debug";
import * as regions from "../../scripts/regions/module";
import * as store from "../../scripts/regions/store";
import type { Region } from "../../scripts/storage";

const SPAN = constants.region_tile_span;
const REGION_X = 31;
const REGION_Y = 30;
const POSITION = { x: REGION_X * SPAN + 8, y: REGION_Y * SPAN + 8 };

describe("regions debug interface", () => {
  before_each(() => {
    set_up(POSITION);
  });

  after_each(tear_down);

  it("returns the raw region record with its event lists", () => {
    regions.note_tree_loss(surface().index, POSITION, 2, 500);

    const region = regions_debug.get_raw_region_at_position(surface(), POSITION);

    assert.equal(REGION_X, region.region_x);
    assert.equal(1, region.tree_loss_events.length);
    assert.equal(2, region.tree_loss_events[0]!.amount);
    assert.is_true(region.dirty);
  });

  it("forces a recompute of a clean region", () => {
    const region = store.get_or_create(surface().index, REGION_X, REGION_Y);
    region.dirty = false;
    region.last_updated_tick = game.tick;
    region.forest_health = -1;

    const report = remote.call(
      constants.mod_name,
      "force_recompute_at_position",
      surface().index,
      POSITION.x,
      POSITION.y,
    )!;

    // a clean, current region would be skipped by a fresh read; the forced
    // recompute overwrites the planted value anyway
    assert.is_true(report.forest_health >= 0);
    assert.equal(game.tick, report.last_updated_tick);
  });

  it("replaces a region with the given values, which count as just calculated", () => {
    regions.note_tree_loss(surface().index, POSITION, 2, game.tick);

    regions_debug.set_region(surface().index, REGION_X, REGION_Y, { forest_health: 81 });

    const region = regions_debug.get_raw_region_at_position(surface(), POSITION);
    const expected = store.default_region(surface().index, REGION_X, REGION_Y);
    expected.forest_health = 81;
    expected.dirty = false;
    expected.last_updated_tick = game.tick;
    assert.same(expected, region);
  });

  it("refuses a value that no region has, and keeps the region", () => {
    regions.note_tree_loss(surface().index, POSITION, 2, 500);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a misspelled name
    const values = { forest_helth: 81 } as Partial<Region>;

    const [is_ok, message] = pcall(regions_debug.set_region, surface().index, REGION_X, REGION_Y, values);

    assert.is_false(is_ok);
    assert.is_true(tostring(message).includes("a region has no value forest_helth"));
    assert.equal(1, regions_debug.get_raw_region_at_position(surface(), POSITION).tree_loss_events.length);
  });
});
