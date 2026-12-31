import type { LuaEntity, LuaPlayer, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../scripts/constants";
import * as regions from "../scripts/regions/module";
import { set_up, spawn_forest, surface, tear_down } from "./scene";

type RegionReport = ReturnType<typeof regions.get_region_report_at_position>;

const POS = { x: 128, y: 128 };
const FOREST_ORIGIN = { x: 0, y: 0 };

function player(): LuaPlayer {
  return game.players[1]!;
}

function clear_inventory(): void {
  const inventory = player().get_main_inventory();
  if (inventory) inventory.clear();
}

function prepare(): void {
  set_up(FOREST_ORIGIN, POS);
  player().teleport({ x: 0, y: 0 }, surface());
  clear_inventory();
}

function restore(): void {
  tear_down();
  clear_inventory();
}

function force_recompute(position: MapPosition): RegionReport {
  return remote.call(constants.mod_name, "force_recompute_at_position", surface().index, position.x, position.y)!;
}

function get_region(position: MapPosition): RegionReport {
  return remote.call(constants.mod_name, "get_region_at_position", surface().index, position.x, position.y)!;
}

function enqueue_active_regions(): uint32 {
  return remote.call(constants.mod_name, "debug_enqueue_active_regions", true);
}

function process_queue(limit: uint32): { processed: uint32; queued: uint32 } {
  return remote.call(constants.mod_name, "debug_process_region_refresh_queue", limit);
}

describe("regions.position_to_region_coord", () => {
  it("groups tiles into 2x2 chunk regions", () => {
    assert.same({ x: 0, y: 0 }, regions.position_to_region_coord({ x: 0, y: 0 }));
    assert.same({ x: 0, y: 0 }, regions.position_to_region_coord({ x: 63, y: 63 }));
    assert.same({ x: 1, y: 0 }, regions.position_to_region_coord({ x: 64, y: 0 }));
    assert.same({ x: -1, y: -1 }, regions.position_to_region_coord({ x: -1, y: -1 }));
  });
});

describe("squirrel_madness remote interface", () => {
  before_each(prepare);
  after_each(restore);

  before_each(() => {
    const feeder = surface().create_entity({
      name: constants.names.feeder,
      position: POS,
      force: "player",
    });

    assert.is_not_nil(feeder);

    const inventory = feeder!.get_inventory(defines.inventory.chest);
    inventory!.insert({ name: constants.names.nut, count: constants.stocked_feeder_threshold });
  });

  it("reports stocked feeders after recomputing a region", () => {
    const report = force_recompute(POS);

    assert.is_table(report);
    assert.equal(1, report.feeder_count);
    assert.equal(1, report.stocked_feeders);
    assert.equal("strained", report.squirrel_trust_band);
    assert.is_number(report.stocked_feeder_bonus);
  });
});

describe("region ecology metrics", () => {
  let trees: LuaEntity[];

  before_each(prepare);
  after_each(restore);

  before_each(() => {
    trees = spawn_forest(18, FOREST_ORIGIN);
  });

  it("raises unrest and pressure after recent deforestation", () => {
    const before = force_recompute(FOREST_ORIGIN);

    for (const index of $range(0, 3)) {
      const tree = trees[index]!;
      regions.note_tree_loss(surface().index, tree.position, 1, game.tick);
      tree.destroy();
    }

    const after = get_region(FOREST_ORIGIN);

    assert.equal(4, after.recent_tree_loss);
    assert.is_true(after.tree_count < before.tree_count);
    assert.is_true(after.forest_health < before.forest_health);
    assert.is_true(after.squirrel_trust < before.squirrel_trust);
    assert.is_true(after.squirrel_unrest > before.squirrel_unrest);
    assert.is_true(after.habitat_pressure > before.habitat_pressure);
    assert.is_true(after.recent_tree_loss_penalty > 0);
  });

  it("tracks actual player mining as recent tree loss", () => {
    const tree = assert(trees[0]);

    player().teleport({ x: tree.position.x + 1, y: tree.position.y }, surface());

    assert.is_true(player().mine_entity(tree, true));

    const after = get_region(FOREST_ORIGIN);

    assert.equal(1, after.recent_tree_loss);
    assert.is_true(after.recent_tree_loss_penalty > 0);
    assert.is_true(after.squirrel_unrest > 0);
  });

  it("updates the region report through the tick queue when a player mines a nut sapling", () => {
    const sapling_position = { x: 40, y: 40 };
    const sapling = surface().create_entity({
      name: constants.names.nut_sapling,
      position: sapling_position,
      force: "neutral",
      raise_built: true,
    });
    assert.is_not_nil(sapling);

    player().teleport({ x: sapling_position.x + 1, y: sapling_position.y }, surface());
    // Record the player's region so the tick refresh does not re-queue the area.
    enqueue_active_regions();
    process_queue(25);
    const baseline = regions.get_region_report_at_position(surface(), sapling_position);

    assert.is_true(player().mine_entity(assert(sapling), true));
    const stale = regions.get_region_report_at_position(surface(), sapling_position);

    assert.equal(1, baseline.sapling_count);
    assert.equal(1, stale.sapling_count);

    async(60);
    after_ticks(2, () => {
      const refreshed = regions.get_region_report_at_position(surface(), sapling_position);
      assert.equal(0, refreshed.sapling_count);
      done();
    });
  });

  it("uses a rolling pollution average in exact reports", () => {
    surface().clear_pollution();

    // A region takes one pollution sample per pollution_sample_interval.
    let { tick } = game;
    function report_after_interval(): RegionReport {
      tick += constants.pollution_sample_interval;
      return regions.get_region_report_at_position(surface(), FOREST_ORIGIN, { fresh: true, tick });
    }

    const baseline = report_after_interval();
    surface().pollute(FOREST_ORIGIN, 30);
    const polluted = report_after_interval();
    surface().clear_pollution();
    const retained = report_after_interval();

    assert.equal(0, baseline.rolling_pollution);
    assert.is_true(polluted.rolling_pollution > 0);
    assert.is_true(polluted.rolling_pollution_penalty > 0);
    assert.equal(0, retained.instant_pollution);
    assert.is_true(retained.rolling_pollution > 0);
    assert.is_true(retained.forest_health < baseline.forest_health);
  });

  it("reuses clean region reports without recomputing every read", () => {
    const first = regions.get_region_report_at_position(surface(), FOREST_ORIGIN, { fresh: true, tick: 100 });
    const second = regions.get_region_report_at_position(surface(), FOREST_ORIGIN, { fresh: true, tick: 101 });

    assert.equal(100, first.last_updated_tick);
    assert.equal(100, second.last_updated_tick);
  });

  it("recomputes a region again after it is marked dirty", () => {
    const first = regions.get_region_report_at_position(surface(), FOREST_ORIGIN, { fresh: true, tick: 100 });

    regions.mark_dirty(surface().index, FOREST_ORIGIN);

    const second = regions.get_region_report_at_position(surface(), FOREST_ORIGIN, { fresh: true, tick: 101 });

    assert.equal(100, first.last_updated_tick);
    assert.equal(101, second.last_updated_tick);
  });

  it("batches active region refreshes instead of recomputing the full player area at once", () => {
    player().teleport(FOREST_ORIGIN, surface());

    const before = regions.get_region_report_at_position(surface(), FOREST_ORIGIN);
    const enqueued = enqueue_active_regions();
    const processed = process_queue(1);
    const after = regions.get_region_report_at_position(surface(), FOREST_ORIGIN);

    assert.equal(0, before.tree_count);
    assert.is_true(enqueued > 1);
    assert.equal(1, processed.processed);
    assert.is_true(processed.queued > 0);
    assert.is_true(after.tree_count > 0);
  });

  it("queues a dirty active region by itself without forcing all active regions immediately", () => {
    player().teleport(FOREST_ORIGIN, surface());
    enqueue_active_regions();
    process_queue(25);

    const baseline = regions.get_region_report_at_position(surface(), FOREST_ORIGIN);
    const tree = trees[0];

    assert.is_true(baseline.tree_count > 0);
    assert.is_not_nil(tree);

    tree!.destroy();
    regions.mark_dirty(surface().index, FOREST_ORIGIN);

    const stale = regions.get_region_report_at_position(surface(), FOREST_ORIGIN);
    const processed = process_queue(1);
    const refreshed = regions.get_region_report_at_position(surface(), FOREST_ORIGIN);

    assert.equal(baseline.tree_count, stale.tree_count);
    assert.equal(1, processed.processed);
    assert.equal(0, processed.queued);
    assert.equal(baseline.tree_count - 1, refreshed.tree_count);
  });
});
