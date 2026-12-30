// Behavioral tests for scripts/regions/store.ts. Geometry helpers are pure, but
// get_surface_regions / get_or_create / default_region read and write
// storage.regions, so storage.regions is reset around each test. These exercise
// the region-shape defaults and the get_or_create caching that the recompute and
// module layers depend on.

import { set_up, tear_down } from "tests.scene";
import * as constants from "../../scripts/constants";
import * as store from "../../scripts/regions/store";

const SURFACE_INDEX = 1;
const SPAN = constants.region_tile_span;

describe("regions.store submodule", () => {
  before_each(() => {
    set_up();
  });

  after_each(tear_down);

  it("maps tile positions to region coordinates with floor on negatives", () => {
    assert.same({ x: 0, y: 0 }, store.position_to_region_coord({ x: 0, y: 0 }));
    assert.same({ x: 1, y: 2 }, store.position_to_region_coord({ x: SPAN, y: SPAN * 2 }));
    // a position one tile inside the span still maps to region 0
    assert.same({ x: 0, y: 0 }, store.position_to_region_coord({ x: SPAN - 1, y: SPAN - 1 }));
    // negatives floor toward minus infinity, not toward zero
    assert.same({ x: -1, y: -1 }, store.position_to_region_coord({ x: -1, y: -1 }));
  });

  it("computes the tile bounding box for a region", () => {
    const area = store.region_area(2, 3);
    assert.equal(2 * SPAN, area.left_top.x);
    assert.equal(3 * SPAN, area.left_top.y);
    assert.equal(2 * SPAN + SPAN, area.right_bottom.x);
    assert.equal(3 * SPAN + SPAN, area.right_bottom.y);
  });

  it("detects circle intersection inside, on the edge and outside a region", () => {
    // region 0 covers tiles [0, SPAN). A circle centered well inside intersects.
    assert.is_true(store.region_intersects_circle(0, 0, { x: SPAN / 2, y: SPAN / 2 }, 1));
    // a point just left of region 0 with a radius reaching its edge intersects
    assert.is_true(store.region_intersects_circle(0, 0, { x: -2, y: SPAN / 2 }, 2));
    // a far-away small circle does not intersect
    assert.is_falsy(store.region_intersects_circle(0, 0, { x: -100, y: -100 }, 5));
  });

  it("derives the cluster weight from the forest mass with a minimum-weight floor", () => {
    const region = { tree_count: 4, sapling_count: 3 };
    assert.equal(7, store.region_cluster_weight(region));

    const empty = { tree_count: 0, sapling_count: 0 };
    // weight floors at 1 even with no forest mass
    assert.equal(1, store.region_cluster_weight(empty));
  });

  it("treats a region as a cluster candidate only at the minimum tree count", () => {
    const threshold = constants.survey_cluster_min_tree_count;
    assert.is_falsy(store.region_is_cluster_candidate({ tree_count: threshold - 1, sapling_count: 0 }));
    assert.is_true(store.region_is_cluster_candidate({ tree_count: threshold, sapling_count: 0 }));
    // saplings count toward forest mass for candidacy
    assert.is_true(store.region_is_cluster_candidate({ tree_count: 0, sapling_count: threshold }));
  });

  it("fills in missing region fields with stable defaults", () => {
    const region = store.ensure_region_shape({}, SURFACE_INDEX, 5, 6);

    assert.equal(SURFACE_INDEX, region.surface_index);
    assert.equal(5, region.region_x);
    assert.equal(6, region.region_y);
    assert.equal(0, region.forest_health);
    assert.equal(0, region.tree_count);
    assert.equal("collapsed", region.forest_health_band);
    assert.equal("calm", region.squirrel_unrest_band);
    assert.equal("light", region.habitat_pressure_band);
    // a fresh region without an explicit dirty flag defaults to dirty
    assert.is_true(region.dirty);
    assert.same([], region.tree_loss_events);
    assert.same([], region.drivers);
  });

  it("preserves an explicit non-dirty flag through ensure_region_shape", () => {
    const region = store.ensure_region_shape({ dirty: false }, SURFACE_INDEX, 0, 0);
    assert.is_false(region.dirty);
  });

  it("keeps the place that a region already has", () => {
    const place = { surface_index: 2, region_x: 3, region_y: 4 };

    const region = store.ensure_region_shape(place, SURFACE_INDEX, 5, 6);

    assert.equal(2, region.surface_index);
    assert.equal(3, region.region_x);
    assert.equal(4, region.region_y);
  });

  it("creates and then caches the same region table for repeated coordinates", () => {
    const first = store.get_or_create(SURFACE_INDEX, 9, 9);
    first.tree_count = 17;

    const second = store.get_or_create(SURFACE_INDEX, 9, 9);

    assert.equal(first, second);
    assert.equal(17, second.tree_count);
    // a different coordinate yields a distinct table
    assert.not_equal(first, store.get_or_create(SURFACE_INDEX, 9, 10));
  });

  it("lazily initializes the per-surface region table", () => {
    assert.is_nil(storage.regions.get(SURFACE_INDEX));
    const surface_regions = store.get_surface_regions(SURFACE_INDEX);
    assert.is_not_nil(surface_regions);
    assert.equal(surface_regions, storage.regions.get(SURFACE_INDEX));
  });
});
