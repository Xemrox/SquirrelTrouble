// Behavioral tests for scripts/regions/recompute.ts. These target the caching
// gate (region_needs_recompute / ensure_region_recomputed) and the time-windowed
// event pruning + pollution sampling that recompute_region performs against a
// real surface, and how saplings and feeders change the scores of a region.

import type { LuaEntity, MapPosition, uint32 } from "factorio:runtime";
import { set_up, spawn_forest, surface, tear_down } from "tests.scene";
import * as constants from "../../scripts/constants";
import type { RegionEventField } from "../../scripts/regions/events";
import type { RegionResultName } from "../../scripts/regions/factors";
import type { RegionReport } from "../../scripts/regions/module";
import * as regions from "../../scripts/regions/module";
import * as recompute from "../../scripts/regions/recompute";
import * as store from "../../scripts/regions/store";
import type { Region } from "../../scripts/storage";

const SURFACE_INDEX = 1;
const REGION_X = 40;
const REGION_Y = 40;
const ORIGIN = {
  x: REGION_X * constants.region_tile_span + 4,
  y: REGION_Y * constants.region_tile_span + 4,
};

const TICK = 8000;

function place_entity(name: string, position: MapPosition): LuaEntity {
  const entity = surface().create_entity({ name, position, force: game.forces.player });
  assert.is_not_nil(entity);
  return entity!;
}

function place_entities(name: string, count: uint32, dy: number): void {
  for (const index of $range(1, count)) place_entity(name, { x: ORIGIN.x + index * 4, y: ORIGIN.y + dy });
}

function insert_nuts(feeder: LuaEntity, count: uint32): uint32 {
  return feeder.get_inventory(defines.inventory.chest)!.insert({ name: constants.names.nut, count });
}

function place_stocked_feeders(count: uint32): void {
  place_entities(constants.names.feeder, count, 28);
  const feeders = surface().find_entities_filtered({
    area: store.region_area(REGION_X, REGION_Y),
    name: constants.names.feeder,
  });
  for (const feeder of feeders) insert_nuts(feeder, constants.stocked_feeder_threshold);
}

/** Calls a function with the center and the north-west corner of each chunk of the region. */
function for_each_chunk(use: (this: void, center: MapPosition, corner: { x: number; y: number }) => void): void {
  const area = store.region_area(REGION_X, REGION_Y);
  const size = constants.chunk_size;
  for (const x of $range(area.left_top.x, area.right_bottom.x - 1, size)) {
    for (const y of $range(area.left_top.y, area.right_bottom.y - 1, size)) {
      use({ x: x + size / 2, y: y + size / 2 }, { x, y });
    }
  }
}

/** Pollutes each of the chunks of the region with the same amount. */
function pollute_region(amount: number): void {
  for_each_chunk((center) => {
    surface().pollute(center, amount);
  });
}

type EventCounts = Partial<Record<RegionEventField, number>>;

/**
 * Calculates the region from what stands there now, without its history except for these events: the number of recent
 * events for each list of events.
 */
function calculate(events: EventCounts = {}): Region {
  storage.regions = new LuaMap();
  const region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y);
  for (const [list, count] of pairs(events)) region[list] = [{ tick: TICK, amount: count }];
  return recompute.recompute_region(surface(), REGION_X, REGION_Y, TICK);
}

type Directions = Partial<Record<RegionResultName, "up" | "down">>;

function assert_moved(before: Region, after: Region, directions: Directions): void {
  for (const [name, direction] of pairs(directions)) {
    const change = after[name] - before[name];
    const moved = direction === "up" ? change > 0 : change < 0;
    assert.is_true(moved, `${name} did not go ${direction}, it changed by ${change}`);
  }
}

function force_recompute_at_origin(): RegionReport {
  return remote.call<(surface_index: uint32, x: number, y: number) => RegionReport>(
    constants.mod_name,
    "force_recompute_at_position",
    surface().index,
    ORIGIN.x,
    ORIGIN.y,
  );
}

/** The bonus of the region for one stocked feeder. */
function bonus_for(feeder_name: string): number {
  storage.regions = new LuaMap();

  const feeder = place_entity(feeder_name, ORIGIN);
  insert_nuts(feeder, constants.stocked_feeder_threshold);

  const region = recompute.recompute_region(surface(), REGION_X, REGION_Y, 6000);
  const bonus = region.stocked_feeder_bonus;

  feeder.destroy();

  return bonus;
}

function assert_only_pressure_moved(before: Region, after: Region, direction: "up" | "down"): void {
  assert.equal(0, before.squirrel_unrest);
  assert.equal(0, after.squirrel_unrest);
  assert_moved(before, after, { habitat_pressure: direction });
}

describe("regions.recompute submodule", () => {
  before_each(() => {
    set_up(ORIGIN);
  });

  after_each(tear_down);

  it("requires recompute for a freshly created dirty region", () => {
    const region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y);
    assert.is_true(recompute.region_needs_recompute(region, 100));
  });

  it("requires recompute when last_updated_tick is unset or non-positive", () => {
    const region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y);
    region.dirty = false;
    region.last_updated_tick = 0;
    assert.is_true(recompute.region_needs_recompute(region, 100));
  });

  it("requires recompute for a region of an old save that lacks the update tick", () => {
    assert.is_true(recompute.region_needs_recompute({ dirty: false }, 100));
  });

  it("skips recompute inside the update interval and forces it once stale", () => {
    const region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y);
    region.dirty = false;
    region.last_updated_tick = 1000;

    // still fresh: just before the interval elapses
    assert.is_false(recompute.region_needs_recompute(region, 1000 + constants.region_update_interval - 1));
    // exactly at the interval it goes stale
    assert.is_true(recompute.region_needs_recompute(region, 1000 + constants.region_update_interval));
  });

  it("recomputes and clears the dirty flag, stamping the update tick", () => {
    const region = recompute.recompute_region(surface(), REGION_X, REGION_Y, 5000);
    assert.is_false(region.dirty);
    assert.equal(5000, region.last_updated_tick);
    assert.equal("string", type(region.forest_health_band));
  });

  it("ensure_region_recomputed returns the cached region without recomputing when fresh", () => {
    const first = recompute.recompute_region(surface(), REGION_X, REGION_Y, 5000);
    first.tree_count = 999;

    // a tick within the interval keeps the (stale-but-fresh) cached values
    const cached = recompute.ensure_region_recomputed(surface(), REGION_X, REGION_Y, 5001);
    assert.equal(999, cached.tree_count);
    assert.equal(5000, cached.last_updated_tick);
  });

  it("ensure_region_recomputed recomputes when the cache is stale", () => {
    const first = recompute.recompute_region(surface(), REGION_X, REGION_Y, 5000);
    first.tree_count = 999;

    const refreshed = recompute.ensure_region_recomputed(
      surface(),
      REGION_X,
      REGION_Y,
      5000 + constants.region_update_interval,
    );
    // the empty region has no real trees, so the recompute overwrites the poke
    assert.equal(0, refreshed.tree_count);
    assert.equal(5000 + constants.region_update_interval, refreshed.last_updated_tick);
  });

  it("drops tree-loss events older than the recent window during recompute", () => {
    const region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y);
    const window = constants.recent_tree_loss_window;
    const now = window + 10000;

    // one event inside the window, one far outside it
    region.tree_loss_events = [
      { tick: now - (window - 1), amount: 2 },
      { tick: now - (window + 1), amount: 5 },
    ];

    recompute.recompute_region(surface(), REGION_X, REGION_Y, now);

    assert.equal(1, region.tree_loss_events.length);
    assert.equal(2, region.recent_tree_loss);
  });

  it("credits a stocked steel feeder more region health than a stocked wooden feeder", () => {
    const wooden_bonus = bonus_for(constants.names.feeder);
    const steel_bonus = bonus_for(constants.names.steel_feeder);

    assert.equal(constants.stocked_feeder_bonus_by_name[constants.names.feeder], wooden_bonus);
    assert.equal(constants.stocked_feeder_bonus_by_name[constants.names.steel_feeder], steel_bonus);
    assert.is_true(steel_bonus > wooden_bonus);
  });

  it("keeps a stocked feeder out of forest health while still calming squirrels", () => {
    const without_feeder = recompute.recompute_region(surface(), REGION_X, REGION_Y, 6000);
    const baseline_health = without_feeder.forest_health;
    const baseline_unrest = without_feeder.squirrel_unrest;
    const baseline_trust = without_feeder.squirrel_trust;
    const baseline_pressure = without_feeder.habitat_pressure;

    insert_nuts(place_entity(constants.names.steel_feeder, ORIGIN), constants.stocked_feeder_threshold);

    storage.regions = new LuaMap();
    const with_feeder = recompute.recompute_region(surface(), REGION_X, REGION_Y, 6000);

    assert.equal(1, with_feeder.stocked_feeders);
    assert.is_true(with_feeder.stocked_feeder_bonus > 0);
    // a feeder is a diversion tool, not forest cover
    assert.equal(baseline_health, with_feeder.forest_health);
    // but it still changes how the squirrels read the region
    assert.is_true(with_feeder.squirrel_unrest < baseline_unrest);
    assert.is_true(with_feeder.squirrel_trust > baseline_trust);
    assert.is_true(with_feeder.habitat_pressure < baseline_pressure);
  });

  it("leaves an understocked steel feeder without any tier credit", () => {
    insert_nuts(place_entity(constants.names.steel_feeder, ORIGIN), constants.stocked_feeder_threshold - 1);

    const region = recompute.recompute_region(surface(), REGION_X, REGION_Y, 6000);

    assert.equal(0, region.stocked_feeder_bonus);
  });

  it("names squirrel deaths, rough handling and relocations as main factors", () => {
    const drivers_by_event = {
      squirrel_death_events: "squirrel-deaths",
      rough_handling_events: "rough-handling",
      relocation_events: "relocations",
    } as const;

    for (const [event_list, driver] of pairs(drivers_by_event)) {
      storage.regions = new LuaMap();
      const quiet = recompute.recompute_region(surface(), REGION_X, REGION_Y, 8000);
      const before = table.concat(quiet.drivers, " ");
      assert.is_nil(string.find(before, driver, 1, true)[0]);

      quiet[event_list][0] = { tick: 8000, amount: 1 };
      const { drivers } = recompute.recompute_region(surface(), REGION_X, REGION_Y, 8001);
      const after = table.concat(drivers, " ");
      assert.is_not_nil(string.find(after, driver, 1, true)[0]);
    }
  });

  it("ties squirrel trust to standing canopy rather than only to felling events", () => {
    const planted = spawn_forest(16, ORIGIN);

    assert.is_true(planted.length > 0);

    storage.regions = new LuaMap();
    const forested = recompute.recompute_region(surface(), REGION_X, REGION_Y, 7000);
    const forested_trust = forested.squirrel_trust;
    const forested_canopy = forested.canopy_score;

    assert.is_true(forested_canopy > 0);

    // remove the trees without raising a mined event, so no tree-loss penalty is recorded, and
    // recompute far enough ahead that any event would have decayed anyway
    for (const tree of planted) tree.destroy();

    storage.regions = new LuaMap();
    const bare = recompute.recompute_region(
      surface(),
      REGION_X,
      REGION_Y,
      7000 + constants.recent_tree_loss_window + 1,
    );

    assert.equal(0, bare.recent_tree_loss);
    assert.equal(0, bare.recent_tree_loss_penalty);
    assert.is_true(bare.canopy_score < forested_canopy);
    // no tree, no home: trust stays lower because the habitat is gone, not because of a recent event
    assert.is_true(bare.squirrel_trust < forested_trust);
  });

  it("caps the rolling pollution sample buffer at the configured limit", () => {
    const region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y);
    const limit = constants.pollution_sample_limit;

    for (const index of $range(1, limit + 5)) {
      region.dirty = true;
      recompute.recompute_region(surface(), REGION_X, REGION_Y, index * constants.region_update_interval);
    }

    assert.equal(limit, region.pollution_samples.length);
  });

  it("drops the oldest pollution sample, and keeps the order of the others", () => {
    const region = store.get_or_create(SURFACE_INDEX, REGION_X, REGION_Y);
    const expected: number[] = [];
    for (const sample of $range(1, constants.pollution_sample_limit)) {
      region.pollution_samples.push(sample);
      if (sample > 1) expected.push(sample);
    }
    expected.push(0);

    recompute.recompute_region(surface(), REGION_X, REGION_Y, TICK);

    assert.same(expected, region.pollution_samples);
  });

  it("keeps the pollution history when a region changes often in a short time", () => {
    surface().pollute(ORIGIN, 3000);
    const polluted = recompute.recompute_region(surface(), REGION_X, REGION_Y, 9000);
    const { pollution } = polluted;
    assert.is_true(pollution > 0);

    // for example, the engineer fells one tree after another
    surface().clear_pollution();
    let region = polluted;
    for (const tick of $range(9001, 9000 + constants.region_update_interval - 1, 20)) {
      region = recompute.recompute_region(surface(), REGION_X, REGION_Y, tick);
    }
    assert.equal(pollution, region.pollution);
    assert.equal(0, region.instant_pollution);

    region = recompute.recompute_region(surface(), REGION_X, REGION_Y, 9000 + constants.region_update_interval);
    assert.is_true(region.pollution < pollution);
  });

  it("reports saplings separately from mature canopy", () => {
    const before = force_recompute_at_origin();
    const sapling = surface().create_entity({
      name: constants.names.nut_sapling,
      position: ORIGIN,
      force: "neutral",
      raise_built: true,
    });
    const after = force_recompute_at_origin();

    assert.is_not_nil(sapling);
    assert.equal(1, after.sapling_count);
    assert.equal(0, after.nut_tree_count);
    assert.equal(before.tree_count, after.tree_count);
    assert.is_true(after.reforestation_bonus > before.reforestation_bonus);
    assert.is_true(after.forest_health > before.forest_health);
    assert.is_true(after.squirrel_trust > before.squirrel_trust);
    assert.is_true(after.habitat_pressure < before.habitat_pressure);
  });

  it("lets stocked feeders stabilize a deforested region", () => {
    const recovery_forest = spawn_forest(18, ORIGIN);
    for (const index of $range(0, 3)) {
      const tree = recovery_forest[index]!;
      regions.note_tree_loss(surface().index, tree.position, 1, game.tick);
      tree.destroy();
    }

    const without_feeder = force_recompute_at_origin();
    const feeder = place_entity(constants.names.feeder, { x: ORIGIN.x + 8, y: ORIGIN.y + 8 });
    insert_nuts(feeder, constants.stocked_feeder_threshold);

    const with_feeder = force_recompute_at_origin();

    assert.equal(1, with_feeder.stocked_feeders);
    assert.is_true(with_feeder.squirrel_unrest < without_feeder.squirrel_unrest);
    assert.is_true(with_feeder.squirrel_trust > without_feeder.squirrel_trust);
    assert.is_true(with_feeder.habitat_pressure < without_feeder.habitat_pressure);
  });

  it("counts a stocked steel feeder and lowers squirrel unrest", () => {
    spawn_forest(18, ORIGIN);
    const position = { x: ORIGIN.x + 28, y: ORIGIN.y + 4 };
    const steel_feeder = place_entity(constants.names.steel_feeder, position);
    const without_feeder = force_recompute_at_origin();

    assert.equal(2, steel_feeder.get_inventory(defines.inventory.chest)!.length);
    assert.equal(constants.stocked_feeder_threshold, insert_nuts(steel_feeder, constants.stocked_feeder_threshold));
    remote.call(constants.mod_name, "debug_sync_feeders", surface().index);

    const with_feeder = force_recompute_at_origin();
    const state = remote.call<(surface_index: uint32, x: number, y: number) => { name: string; nut_count: uint32 }>(
      constants.mod_name,
      "debug_get_feeder_state",
      surface().index,
      position.x,
      position.y,
    );

    assert.equal(constants.names.steel_feeder, state.name);
    assert.equal(constants.stocked_feeder_threshold, state.nut_count);
    assert.equal(1, with_feeder.feeder_count);
    assert.equal(1, with_feeder.stocked_feeders);
    assert.is_true(with_feeder.squirrel_unrest < without_feeder.squirrel_unrest);
  });

  it("measures the pollution of the whole region, and only of this region", () => {
    pollute_region(20);

    assert.equal(20, calculate().instant_pollution);
  });

  it("notices pollution in every chunk of the region", () => {
    for_each_chunk((center, { x, y }) => {
      surface().clear_pollution();
      surface().pollute(center, 20);
      assert.is_true(calculate().instant_pollution > 0, `no pollution noticed at ${x}, ${y}`);
    });
  });

  it("calculates a region and measures its pollution again when more than the interval has passed", () => {
    pollute_region(20);
    const { pollution } = recompute.ensure_region_recomputed(surface(), REGION_X, REGION_Y, TICK);
    surface().clear_pollution();

    const later = TICK + constants.region_update_interval + 1;
    const region = recompute.ensure_region_recomputed(surface(), REGION_X, REGION_Y, later);

    assert.equal(later, region.last_updated_tick);
    assert.is_true(region.pollution < pollution);
  });

  it("credits one nut tree, and charges one empty feeder, with the value for one", () => {
    place_entities(constants.names.nut_tree, 1, 24);
    place_entities(constants.names.feeder, 1, 28);

    const region = calculate();

    assert.equal(constants.nut_tree_bonus_per_tree, region.nut_tree_bonus);
    assert.equal(1, region.empty_feeders);
    assert.equal(constants.empty_feeder_penalty_per_feeder, region.empty_feeder_penalty);
  });

  it("gives each influence its exact weight in the four results", () => {
    spawn_forest(36, ORIGIN);
    place_entities(constants.names.nut_tree, 4, 24);
    place_stocked_feeders(1);
    place_entities(constants.names.nut_sapling, 6, 32);
    place_entities(constants.names.feeder, 1, 36);
    pollute_region(2);

    // Nothing here reaches its limit, so a change of any weight changes a result.
    const region = calculate({
      tree_loss_events: 3,
      squirrel_death_events: 1,
      rough_handling_events: 2,
      relocation_events: 1,
    });

    assert.equal(59, region.forest_health);
    assert.equal(36, region.squirrel_unrest);
    assert.equal(59, region.squirrel_trust);
    assert.equal(44, region.habitat_pressure);
  });

  describe("in a region with some trees", () => {
    before_each(() => {
      spawn_forest(18, ORIGIN);
    });

    it("more trees raise health and trust, and lower unrest and pressure", () => {
      const before = calculate();
      spawn_forest(18, { x: ORIGIN.x, y: ORIGIN.y + 12 });

      assert_moved(before, calculate(), {
        forest_health: "up",
        squirrel_trust: "up",
        squirrel_unrest: "down",
        habitat_pressure: "down",
      });
    });

    it("saplings raise health and trust, and lower unrest and pressure", () => {
      const before = calculate();
      place_entities(constants.names.nut_sapling, 6, 24);

      assert_moved(before, calculate(), {
        forest_health: "up",
        squirrel_trust: "up",
        squirrel_unrest: "down",
        habitat_pressure: "down",
      });
    });

    it("pollution lowers health and trust, and raises unrest and pressure", () => {
      const before = calculate();
      pollute_region(4);

      assert_moved(before, calculate(), {
        forest_health: "down",
        squirrel_trust: "down",
        squirrel_unrest: "up",
        habitat_pressure: "up",
      });
    });

    it("an empty feeder lowers trust, raises unrest and pressure, and leaves health as it is", () => {
      const before = calculate();
      place_entities(constants.names.feeder, 1, 28);
      const after = calculate();

      assert_moved(before, after, { squirrel_trust: "down", squirrel_unrest: "up", habitat_pressure: "up" });
      assert.equal(before.forest_health, after.forest_health);
    });

    it("rough handling lowers trust, and raises unrest and pressure", () => {
      assert_moved(calculate(), calculate({ rough_handling_events: 1 }), {
        squirrel_trust: "down",
        squirrel_unrest: "up",
        habitat_pressure: "up",
      });
    });
  });

  // Unrest is part of the pressure. Here it stays at 0, so only the direct effect on the pressure is left.
  describe("in a region with completely calm squirrels", () => {
    // Each number is just large enough for the largest effect.
    const CALMING_FEEDERS = math.ceil(
      constants.max_stocked_feeder_bonus / constants.stocked_feeder_bonus_by_name[constants.names.feeder]!,
    );
    const CALMING_RELOCATIONS = math.ceil(constants.max_relocation_bonus / constants.relocation_bonus_per_event);
    const ROUGH_HANDLINGS = math.ceil(
      constants.max_squirrel_rough_handling_penalty / constants.squirrel_rough_handling_penalty_per_event,
    );

    it("squirrel deaths and rough handling still raise the pressure", () => {
      place_stocked_feeders(CALMING_FEEDERS);
      const before = calculate({ relocation_events: CALMING_RELOCATIONS });

      const calm = { relocation_events: CALMING_RELOCATIONS };
      assert_only_pressure_moved(before, calculate({ ...calm, squirrel_death_events: 1 }), "up");
      assert_only_pressure_moved(before, calculate({ ...calm, rough_handling_events: ROUGH_HANDLINGS }), "up");
    });

    it("a relocation still lowers the pressure", () => {
      place_stocked_feeders(CALMING_FEEDERS);

      assert_only_pressure_moved(calculate(), calculate({ relocation_events: 1 }), "down");
    });

    it("a stocked feeder still lowers the pressure", () => {
      const before = calculate({ relocation_events: CALMING_RELOCATIONS });
      place_stocked_feeders(1);

      assert_only_pressure_moved(before, calculate({ relocation_events: CALMING_RELOCATIONS }), "down");
    });
  });
});
