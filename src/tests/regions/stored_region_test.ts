// The regions as they are in a save: every key, the form of each value, and lists that start at 1 in Lua. A change that
// turns this test red needs a migration. The test uses only the interface of the package, and reads the storage as data.

import { set_up, surface, tear_down } from "tests.scene";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";

const SPAN = constants.region_tile_span;
// The center of the region 23,23.
const ORIGIN = { x: 23.5 * SPAN, y: 23.5 * SPAN };
const TICK = 900000;
const LATER = TICK + constants.region_update_interval;

function build(name: string, dx: number, dy: number, nuts = 0): void {
  const entity = surface().create_entity({
    name,
    position: { x: ORIGIN.x + dx, y: ORIGIN.y + dy },
    force: game.forces.player,
  });
  assert.is_not_nil(entity);
  if (nuts > 0) entity!.insert({ name: constants.names.nut, count: nuts });
}

/** A region of which only the place is known. */
function new_region(region_x: number, region_y: number): Record<string, unknown> {
  return {
    surface_index: surface().index,
    region_x,
    region_y,
    last_updated_tick: 0,
    dirty: true,
    tree_count: 0,
    sapling_count: 0,
    nut_tree_count: 0,
    harvested_nut_tree_count: 0,
    feeder_count: 0,
    stocked_feeders: 0,
    empty_feeders: 0,
    recent_tree_loss: 0,
    recent_squirrel_deaths: 0,
    recent_rough_handling: 0,
    recent_relocations: 0,
    pollution: 0,
    instant_pollution: 0,
    canopy_score: 0,
    nut_tree_bonus: 0,
    stocked_feeder_bonus: 0,
    reforestation_bonus: 0,
    relocation_bonus: 0,
    empty_feeder_penalty: 0,
    recent_tree_loss_penalty: 0,
    squirrel_death_penalty: 0,
    rough_handling_penalty: 0,
    rolling_pollution_penalty: 0,
    forest_health: 0,
    forest_health_band: "collapsed",
    squirrel_unrest: 0,
    squirrel_unrest_band: "calm",
    squirrel_trust: 0,
    squirrel_trust_band: "collapsed",
    habitat_pressure: 0,
    habitat_pressure_band: "light",
    drivers: [],
    pollution_samples: [],
    tree_loss_events: [],
    squirrel_death_events: [],
    rough_handling_events: [],
    relocation_events: [],
  };
}

describe("stored regions", () => {
  before_each(() => {
    set_up(ORIGIN);
  });

  after_each(tear_down);

  it("keep the keys, shapes and first indexes of a region with all its data", () => {
    const { index } = surface();
    build("tree-01", -20, -20);
    build("tree-01", -12, -20);
    build("tree-01", -4, -20);
    build(constants.names.nut_tree, -20, 0);
    build(constants.names.nut_tree_harvested, -12, 0);
    build(constants.names.nut_sapling, -4, 0);
    build(constants.names.nut_sapling, 4, 0);
    build(constants.names.feeder, -20, 12, constants.stocked_feeder_threshold);
    build(constants.names.feeder, -12, 12);

    // These no longer count at LATER. So the others move to the start of their lists.
    regions.note_tree_loss(index, ORIGIN, 5, LATER - constants.recent_tree_loss_window - 1);
    regions.note_squirrel_death(index, ORIGIN, 5, LATER - constants.squirrel_conflict_window - 1);
    regions.note_tree_loss(index, ORIGIN, 2, TICK - 2);
    regions.note_tree_loss(index, ORIGIN, undefined, TICK - 1);
    regions.note_squirrel_death(index, ORIGIN, 1, TICK - 3);
    regions.note_rough_handling(index, ORIGIN, 1, TICK - 4);
    regions.note_rough_handling(index, ORIGIN, 0.5, TICK - 5);
    regions.note_successful_relocation(index, ORIGIN, 1, TICK - 6);

    // Two of the five places of a sample are in this chunk, so each sample is 2/5 of its pollution.
    surface().pollute(ORIGIN, 5);
    regions.get_region_report_by_coord(surface(), 23, 23, { fresh: true, tick: TICK });
    surface().pollute(ORIGIN, 5);
    regions.get_region_report_by_coord(surface(), 23, 23, { fresh: true, tick: LATER });

    const region = {
      surface_index: index,
      region_x: 23,
      region_y: 23,
      last_updated_tick: LATER,
      dirty: false,
      tree_count: 5,
      sapling_count: 2,
      nut_tree_count: 1,
      harvested_nut_tree_count: 1,
      feeder_count: 2,
      stocked_feeders: 1,
      empty_feeders: 1,
      recent_tree_loss: 3,
      recent_squirrel_deaths: 1,
      recent_rough_handling: 1.5,
      recent_relocations: 1,
      pollution: 3,
      instant_pollution: 4,
      canopy_score: 7,
      nut_tree_bonus: 8,
      stocked_feeder_bonus: 12,
      reforestation_bonus: 4,
      relocation_bonus: 10,
      empty_feeder_penalty: 6,
      recent_tree_loss_penalty: 18,
      squirrel_death_penalty: 16,
      rough_handling_penalty: 9,
      rolling_pollution_penalty: 11,
      forest_health: 0,
      forest_health_band: "collapsed",
      squirrel_unrest: 48,
      squirrel_unrest_band: "restless",
      squirrel_trust: 39,
      squirrel_trust_band: "fragile",
      habitat_pressure: 88,
      habitat_pressure_band: "collapse",
      drivers: [
        "stocked-feeders",
        "recovering-grove",
        "relocations",
        "empty-feeders",
        "recent-tree-loss",
        "squirrel-deaths",
        "rough-handling",
        "rolling-pollution",
      ],
      last_pollution_sample_tick: LATER,
      pollution_samples: [2, 4],
      tree_loss_events: [
        { tick: TICK - 2, amount: 2 },
        { tick: TICK - 1, amount: 1 },
      ],
      squirrel_death_events: [{ tick: TICK - 3, amount: 1 }],
      rough_handling_events: [
        { tick: TICK - 4, amount: 1 },
        { tick: TICK - 5, amount: 0.5 },
      ],
      relocation_events: [{ tick: TICK - 6, amount: 1 }],
    };
    assert.same({ [index]: { "23,23": region } }, storage.regions);
  });

  it("keep the keys, shapes and first indexes of a new region", () => {
    regions.get_region_report_by_coord(surface(), -24, 23);

    assert.same({ [surface().index]: { "-24,23": new_region(-24, 23) } }, storage.regions);
  });

  it("get the fields that a region from an old save lacks, and keep the others", () => {
    const { index } = surface();
    const old_regions = new LuaMap<string, object>();
    old_regions.set("-24,23", {
      tree_count: 12,
      forest_health_band: "stable",
      dirty: false,
      tree_loss_events: [{ tick: 7, amount: 2 }],
    });
    storage.regions.set(index, old_regions);

    regions.get_region_report_by_coord(surface(), -24, 23);

    const region = new_region(-24, 23);
    region.tree_count = 12;
    region.forest_health_band = "stable";
    region.dirty = false;
    region.tree_loss_events = [{ tick: 7, amount: 2 }];
    assert.same({ [index]: { "-24,23": region } }, storage.regions);
  });
});
