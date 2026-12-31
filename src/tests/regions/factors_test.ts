// Behavioral tests for scripts/regions/factors.ts. The factors and their
// thresholds are written out here, because the reports, the survey and the
// saved regions depend on them.

import * as factors from "../../scripts/regions/factors";
import type { Region } from "../../scripts/storage";

const SUMMED = [
  "tree_count",
  "sapling_count",
  "nut_tree_count",
  "harvested_nut_tree_count",
  "feeder_count",
  "stocked_feeders",
  "empty_feeders",
  "recent_tree_loss",
  "recent_squirrel_deaths",
  "recent_rough_handling",
  "recent_relocations",
] as const;

const AVERAGED = [
  "canopy_score",
  "nut_tree_bonus",
  "stocked_feeder_bonus",
  "reforestation_bonus",
  "relocation_bonus",
  "empty_feeder_penalty",
  "recent_tree_loss_penalty",
  "squirrel_death_penalty",
  "rough_handling_penalty",
  "rolling_pollution_penalty",
  "forest_health",
  "squirrel_unrest",
  "squirrel_trust",
  "habitat_pressure",
] as const;

const DRIVERS: { field: factors.RegionFactorName; driver: string; at: number }[] = [
  { field: "canopy_score", driver: "dense-canopy", at: 60 },
  { field: "stocked_feeder_bonus", driver: "stocked-feeders", at: 10 },
  { field: "reforestation_bonus", driver: "recovering-grove", at: 4 },
  { field: "relocation_bonus", driver: "relocations", at: 10 },
  { field: "empty_feeder_penalty", driver: "empty-feeders", at: 6 },
  { field: "recent_tree_loss_penalty", driver: "recent-tree-loss", at: 10 },
  { field: "squirrel_death_penalty", driver: "squirrel-deaths", at: 10 },
  { field: "rough_handling_penalty", driver: "rough-handling", at: 6 },
  { field: "rolling_pollution_penalty", driver: "rolling-pollution", at: 10 },
];

/** A region in which every measured value is the same. */
function region_with(value: number): Region {
  const region: Partial<Region> = { pollution: value, instant_pollution: value };
  for (const name of SUMMED) region[name] = value;
  for (const name of AVERAGED) region[name] = value;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in has only the values that the test needs
  return region as Region;
}

describe("regions.factors submodule", () => {
  it("fills an empty region with zeros and the bands of zero", () => {
    const expected = region_with(0);
    expected.forest_health_band = "collapsed";
    expected.squirrel_unrest_band = "calm";
    expected.squirrel_trust_band = "collapsed";
    expected.habitat_pressure_band = "light";

    const region: Partial<Region> = {};
    factors.apply_defaults(region);

    assert.same(expected, region);
  });

  it("keeps the values and bands that a region already has", () => {
    const region: Partial<Region> = { tree_count: 12, forest_health: 85, forest_health_band: "thriving" };

    factors.apply_defaults(region);

    assert.equal(12, region.tree_count);
    assert.equal(85, region.forest_health);
    assert.equal("thriving", region.forest_health_band);
    assert.equal(0, region.sapling_count);
  });

  it("sets the band of each result from its value", () => {
    const report: factors.RegionResults = {
      forest_health: 85,
      squirrel_unrest: 85,
      squirrel_trust: 45,
      habitat_pressure: 45,
    };

    factors.set_bands(report);

    assert.equal("thriving", report.forest_health_band);
    assert.equal("crisis", report.squirrel_unrest_band);
    assert.equal("strained", report.squirrel_trust_band);
    assert.equal("disruptive", report.habitat_pressure_band);
  });

  it("copies every factor, result and band to a report", () => {
    const region = region_with(7);
    region.forest_health_band = "fragile";
    region.squirrel_unrest_band = "watchful";
    region.squirrel_trust_band = "stable";
    region.habitat_pressure_band = "severe";
    region.region_x = 3;

    // The report calls the pollution of a region its rolling pollution.
    const expected: Partial<Region & factors.RegionReportBase> = region_with(7);
    remove_field(expected, "pollution");
    expected.rolling_pollution = 7;
    expected.forest_health_band = "fragile";
    expected.squirrel_unrest_band = "watchful";
    expected.squirrel_trust_band = "stable";
    expected.habitat_pressure_band = "severe";

    const report: Partial<factors.RegionReportBase> = {};
    factors.copy_to_report(region, report);

    assert.same(expected, report);
  });

  it("names a driver from its threshold on", () => {
    for (const { field, driver, at } of DRIVERS) {
      const region = region_with(0);
      region[field] = at - 1;
      assert.same([], factors.drivers(region));

      region[field] = at;
      assert.same([driver], factors.drivers(region));
    }
  });

  it("names all drivers in a fixed order", () => {
    const expected = DRIVERS.map(({ driver }) => driver);

    assert.same(expected, factors.drivers(region_with(100)));
  });

  it("adds the counts of a cluster and averages the rest by weight", () => {
    const light = region_with(10);
    const heavy = region_with(20.24);

    const report: Partial<factors.RegionReportBase> = {};
    factors.combine([light, heavy], (region) => (region === light ? 1 : 3), report);

    // The sum is 30.24, and the weighted average is 17.68.
    const expected: Partial<factors.RegionReportBase> = { rolling_pollution: 17.7, instant_pollution: 17.7 };
    for (const name of SUMMED) expected[name] = 30.2;
    for (const name of AVERAGED) expected[name] = 18;
    expected.forest_health_band = "collapsed";
    expected.squirrel_unrest_band = "calm";
    expected.squirrel_trust_band = "collapsed";
    expected.habitat_pressure_band = "light";
    assert.same(expected, report);
  });
});
