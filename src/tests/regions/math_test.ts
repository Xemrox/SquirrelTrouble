// Behavioral tests for scripts/regions/math.ts. These are pure helpers with no
// game/storage dependencies, so the functions are exercised directly. The band
// functions are the operational classifiers the region reports key off, so the
// exact threshold boundaries are pinned here.

import * as constants from "../../scripts/constants";
import * as math_ops from "../../scripts/regions/math";

describe("regions.math submodule", () => {
  it("clamps below, above and within the range", () => {
    assert.equal(0, math_ops.clamp(-5, 0, 100));
    assert.equal(100, math_ops.clamp(250, 0, 100));
    assert.equal(42, math_ops.clamp(42, 0, 100));
    assert.equal(0, math_ops.clamp(0, 0, 100));
    assert.equal(100, math_ops.clamp(100, 0, 100));
  });

  it("rounds to the nearest integer at the half boundary", () => {
    assert.equal(3, math_ops.round(2.5));
    assert.equal(2, math_ops.round(2.4));
    assert.equal(3, math_ops.round(2.6));
    assert.equal(0, math_ops.round(0));
  });

  it("rounds to a single decimal place", () => {
    assert.equal(2.5, math_ops.round_tenths(2.46));
    assert.equal(2.5, math_ops.round_tenths(2.54));
    assert.equal(0, math_ops.round_tenths(0.04));
    assert.equal(0.1, math_ops.round_tenths(0.05));
  });

  it("builds a stable string key from region coordinates", () => {
    assert.equal("3,7", math_ops.region_key(3, 7));
    assert.equal("-2,-4", math_ops.region_key(-2, -4));
  });

  it("averages a list and returns zero for an empty list", () => {
    assert.equal(0, math_ops.average([]));
    assert.equal(5, math_ops.average([5]));
    assert.equal(10, math_ops.average([0, 10, 20]));
  });

  it("classifies positive metrics at the exact band boundaries", () => {
    assert.equal("thriving", math_ops.positive_band(80));
    assert.equal("stable", math_ops.positive_band(79));
    assert.equal("stable", math_ops.positive_band(60));
    assert.equal("strained", math_ops.positive_band(59));
    assert.equal("strained", math_ops.positive_band(40));
    assert.equal("fragile", math_ops.positive_band(39));
    assert.equal("fragile", math_ops.positive_band(20));
    assert.equal("collapsed", math_ops.positive_band(19));
    assert.equal("collapsed", math_ops.positive_band(0));
  });

  it("classifies unrest at the exact band boundaries", () => {
    assert.equal("calm", math_ops.unrest_band(20));
    assert.equal("watchful", math_ops.unrest_band(21));
    assert.equal("watchful", math_ops.unrest_band(40));
    assert.equal("restless", math_ops.unrest_band(41));
    assert.equal("restless", math_ops.unrest_band(60));
    assert.equal("agitated", math_ops.unrest_band(61));
    assert.equal("agitated", math_ops.unrest_band(80));
    assert.equal("crisis", math_ops.unrest_band(81));
  });

  it("classifies habitat pressure at the exact band boundaries", () => {
    assert.equal("light", math_ops.pressure_band(20));
    assert.equal("rising", math_ops.pressure_band(21));
    assert.equal("rising", math_ops.pressure_band(40));
    assert.equal("disruptive", math_ops.pressure_band(41));
    assert.equal("disruptive", math_ops.pressure_band(60));
    assert.equal("severe", math_ops.pressure_band(61));
    assert.equal("severe", math_ops.pressure_band(80));
    assert.equal("collapse", math_ops.pressure_band(81));
  });

  it("orders cluster seed offsets by distance then dx then dy", () => {
    const offsets = math_ops.cluster_seed_offsets();
    const radius = constants.survey_cluster_seed_search_radius;
    const expected_count = (2 * radius + 1) * (2 * radius + 1);

    assert.equal(expected_count, offsets.length);
    // the origin offset (distance 0) sorts first
    assert.equal(0, offsets[0]!.dx);
    assert.equal(0, offsets[0]!.dy);
    assert.equal(0, offsets[0]!.distance_squared);

    for (const index of $range(1, offsets.length - 1)) {
      const previous = offsets[index - 1]!;
      const current = offsets[index]!;
      if (previous.distance_squared === current.distance_squared) {
        if (previous.dx === current.dx) {
          assert.is_true(previous.dy < current.dy);
        } else {
          assert.is_true(previous.dx < current.dx);
        }
      } else {
        assert.is_true(previous.distance_squared < current.distance_squared);
      }
    }
  });

  it("lists the eight neighbours of a region once", () => {
    const keys: string[] = [];
    for (const [dx, dy] of math_ops.CLUSTER_NEIGHBOR_OFFSETS) keys.push(math_ops.region_key(dx, dy));
    table.sort(keys);

    assert.same(["-1,-1", "-1,0", "-1,1", "0,-1", "0,1", "1,-1", "1,0", "1,1"], keys);
  });
});
