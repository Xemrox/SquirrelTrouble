// The order in which the regions are refreshed, as it is in a save: a list that starts at 1 in Lua, and that loses its
// first entry with each step. The test uses only the interface of the package, and reads the storage as data.

import type { MapPosition } from "factorio:runtime";
import { set_up, surface, tear_down } from "../scene";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";

const SPAN = constants.region_tile_span;
const REGION = 30;
const BATCH = constants.region_refresh_batch_size;

// The distances from the region of a player, from the nearest to the farthest. At the same distance, west comes before
// east, and then north before south.
const AROUND = [
  [0, 0],
  [-1, 0],
  [0, -1],
  [0, 1],
  [1, 0],
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
  [-2, 0],
  [0, -2],
  [0, 2],
  [2, 0],
  [-2, -1],
  [-2, 1],
  [-1, -2],
  [-1, 2],
  [1, -2],
  [1, 2],
  [2, -1],
  [2, 1],
  [-2, -2],
  [-2, 2],
  [2, -2],
  [2, 2],
] as const;

function player() {
  return game.players[1]!;
}

/** A position in the region that is this many regions away from the region 30,30. */
function position_at(dx: number, dy: number): MapPosition {
  return { x: (REGION + dx) * SPAN + 8, y: (REGION + dy) * SPAN + 8 };
}

const HERE = position_at(0, 0);

function entry(dx: number, dy: number): { surface_index: number; region_x: number; region_y: number } {
  return { surface_index: surface().index, region_x: REGION + dx, region_y: REGION + dy };
}

/** The entries of the queue for these places, in this order. */
function entries(places: readonly (readonly [number, number])[]): ReturnType<typeof entry>[] {
  const list: ReturnType<typeof entry>[] = [];
  for (const [dx, dy] of places) list.push(entry(dx, dy));
  return list;
}

function assert_queue(expected: ReturnType<typeof entry>[]): void {
  assert.same(expected, storage.region_refresh_queue);
  const keys = new LuaMap<string, true>();
  for (const { surface_index, region_x, region_y } of expected)
    keys.set(`${surface_index}:${region_x}:${region_y}`, true);
  assert.same(keys, storage.region_refresh_enqueued);
}

/** The mod itself also refreshes when a player moves. */
function forget_refreshes(): void {
  storage.regions = new LuaMap();
  storage.region_refresh_queue = [];
  storage.region_refresh_enqueued = new LuaMap();
  storage.player_region_centers = new LuaMap();
  storage.last_refresh_tick = 0;
}

describe("order of the region refresh", () => {
  before_each(() => {
    set_up(HERE);
    player().teleport(HERE, surface());
    forget_refreshes();
  });

  after_each(() => {
    tear_down();
    player().teleport({ x: 0, y: 0 }, surface());
  });

  it("queues all regions around a player from the nearest to the farthest", () => {
    assert.equal(AROUND.length, regions.refresh_active_regions(false));

    assert_queue(entries(AROUND));
    assert.same({ [1]: { surface_index: surface().index, x: REGION, y: REGION } }, storage.player_region_centers);
    assert.equal(game.tick, storage.last_refresh_tick);
  });

  it("calculates one batch from the front of the queue, and keeps the order of the others", () => {
    regions.refresh_active_regions(true);
    const { tick } = game;

    for (const batch of $range(1, 3)) {
      assert.same({ processed: BATCH, queued: AROUND.length - batch * BATCH }, regions.process_queue(undefined, tick));

      const waiting: (readonly [number, number])[] = [];
      for (const [index, place] of ipairs(AROUND)) {
        if (index > batch * BATCH) waiting.push(place);
        const report = regions.get_region_report_at_position(surface(), position_at(place[0], place[1]));
        assert.equal(index > batch * BATCH ? 0 : tick, report.last_updated_tick);
      }
      assert_queue(entries(waiting));
    }
  });

  it("queues the regions around the engineer before those around the map view, and each region once", () => {
    const engineer = player().character!;
    player().set_controller({
      type: defines.controllers.remote,
      surface: surface(),
      position: position_at(3, 0),
    });
    forget_refreshes();
    const queued = regions.refresh_active_regions(false);
    const centers = storage.player_region_centers;
    player().set_controller({ type: defines.controllers.character, character: engineer });

    const expected = entries(AROUND);
    // The two areas have the regions with dx 1 and 2 in common.
    for (const [dx, dy] of AROUND) {
      if (dx + 3 > 2) expected.push(entry(dx + 3, dy));
    }
    assert.equal(40, queued);
    assert_queue(expected);
    assert.same(
      {
        [1]: { surface_index: surface().index, x: REGION, y: REGION },
        "1:view": { surface_index: surface().index, x: REGION + 3, y: REGION },
      },
      centers,
    );
  });

  it("forgets the place of a map view that is closed", () => {
    storage.player_region_centers.set("1:view", { surface_index: surface().index, x: 5, y: 6 });
    storage.player_region_centers.set(99, { surface_index: surface().index, x: 7, y: 8 });

    regions.refresh_active_regions(false);

    assert.same({ [1]: { surface_index: surface().index, x: REGION, y: REGION } }, storage.player_region_centers);
  });

  it("adds changed regions at the end, in the order of the changes", () => {
    const { index } = surface();
    const { tick } = game;

    regions.mark_dirty(index, position_at(2, 2));
    regions.note_tree_loss(index, position_at(0, 1), 1, tick);
    regions.note_successful_relocation(index, position_at(-1, 0), 1, tick, position_at(1, 1));
    // It waits already, so it keeps its place.
    regions.note_squirrel_death(index, position_at(2, 2), 1, tick);
    regions.note_rough_handling(index, position_at(0, 0), 1, tick);
    const changed = [
      [2, 2],
      [0, 1],
      [-1, 0],
      [1, 1],
      [0, 0],
    ] as const;
    assert_queue(entries(changed));

    assert.equal(AROUND.length - changed.length, regions.refresh_active_regions(true));
    const expected = entries(changed);
    for (const [dx, dy] of AROUND) {
      const is_waiting = changed.some(([x, y]) => x === dx && y === dy);
      if (!is_waiting) expected.push(entry(dx, dy));
    }
    assert_queue(expected);
  });

  it("keeps the order for regions of an old save that lack fields, and leaves out the ones that are up to date", () => {
    const { tick } = game;
    const old_regions = new LuaMap<string, object>();
    // Without the field dirty, a region counts as changed.
    old_regions.set(`${REGION},${REGION}`, { tree_count: 12, last_updated_tick: tick });
    old_regions.set(`${REGION - 1},${REGION}`, { dirty: false, last_updated_tick: tick });
    old_regions.set(`${REGION},${REGION - 1}`, { dirty: false });
    old_regions.set(`${REGION},${REGION + 1}`, {
      dirty: false,
      last_updated_tick: tick - constants.region_update_interval + 1,
    });
    old_regions.set(`${REGION + 1},${REGION}`, {
      dirty: false,
      last_updated_tick: tick - constants.region_update_interval,
    });
    storage.regions.set(surface().index, old_regions);

    regions.refresh_active_regions(false);

    const expected = entries(AROUND);
    // The regions -1,0 and 0,1.
    table.remove(expected, 4);
    table.remove(expected, 2);
    assert_queue(expected);

    assert.equal(expected.length, regions.process_queue(100, tick).processed);
    assert_queue([]);
    const report = regions.get_region_report_at_position(surface(), HERE);
    assert.equal(tick, report.last_updated_tick);
    assert.equal(0, report.tree_count);
  });

  it("creates the tables of the queue in a save that lacks them", () => {
    const stored: Partial<typeof storage> = storage;
    remove_field(stored, "region_refresh_queue");
    remove_field(stored, "region_refresh_enqueued");
    remove_field(stored, "player_region_centers");

    assert.same({ processed: 0, queued: 0 }, regions.process_queue(1, game.tick));
    assert.equal(AROUND.length, regions.refresh_active_regions(false));
    assert_queue(entries(AROUND));
  });

  it("skips the regions of a surface that is gone, without counting them", () => {
    const gone = { surface_index: 60000, region_x: 1, region_y: 2 };
    regions.mark_dirty(surface().index, HERE);
    table.insert(storage.region_refresh_queue, 1, gone);
    storage.region_refresh_enqueued.set("60000:1:2", true);

    assert.same({ processed: 1, queued: 0 }, regions.process_queue(1, game.tick));
    assert_queue([]);
  });

  it("queues nothing for a player who stays, except when it is forced", () => {
    regions.refresh_active_regions(false);
    storage.region_refresh_queue = [];
    storage.region_refresh_enqueued = new LuaMap();
    storage.last_refresh_tick = 0;

    assert.equal(0, regions.refresh_active_regions(false));
    assert_queue([]);
    assert.equal(0, storage.last_refresh_tick);

    assert.equal(AROUND.length, regions.refresh_active_regions(true));
    assert_queue(entries(AROUND));
    assert.equal(game.tick, storage.last_refresh_tick);
  });

  it("remembers a forced refresh that queues nothing", () => {
    regions.refresh_active_regions(true);
    regions.process_queue(100, game.tick);
    storage.last_refresh_tick = 0;

    assert.equal(0, regions.refresh_active_regions(true));
    assert.equal(game.tick, storage.last_refresh_tick);
  });
});
