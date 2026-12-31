// Behavioral tests for scripts/storage.ts: the central storage setup that on_init and on_configuration_changed run, and
// the cleanup after a surface is deleted. The tests write raw tables, as a save holds them, also with keys that the type
// of the storage does not have. After each test, the storage is the same as before.

import type { uint32 } from "factorio:runtime";
import * as storage_lib from "../scripts/storage";

type Raw = Record<string, unknown>;

// No surface of the game has these indexes.
const KEPT_SURFACE_INDEX = 9998;
const GONE_SURFACE_INDEX = 9999;

/** Replaces everything in the storage. */
function store(entries: Raw): void {
  const stored: Raw = storage;
  for (const [key] of pairs(stored)) stored[key] = undefined;
  for (const [key, value] of pairs(entries)) stored[key] = value;
}

/** Puts back what the storage held, after each test of the `describe` that calls this. */
function restore_storage(): void {
  let saved: Raw;

  before_each(() => {
    saved = {};
    for (const [key, value] of pairs<Raw>(storage)) saved[key] = value;
  });

  after_each(() => {
    store(saved);
  });
}

const is_gone = (surface_index: uint32): boolean => surface_index === GONE_SURFACE_INDEX;

describe("storage setup", () => {
  restore_storage();
  let stored: Raw;

  before_each(() => {
    stored = storage;
  });

  it("sets up the squirrel selection locks table", () => {
    stored.squirrel_selection_locks = undefined;

    storage_lib.ensure();

    assert.same({}, stored.squirrel_selection_locks);
  });

  it("keeps existing squirrel selection locks", () => {
    stored.squirrel_selection_locks = { 1: 42 };

    storage_lib.ensure();

    assert.same({ 1: 42 }, stored.squirrel_selection_locks);
  });

  it("does not set up the squirrel region targets key", () => {
    stored.squirrel_region_targets = undefined;

    storage_lib.ensure();

    assert.is_nil(stored.squirrel_region_targets);
  });

  it("clears the squirrel region targets table that old saves keep", () => {
    stored.squirrel_region_targets = { 1: { target: 42 } };

    storage_lib.ensure();

    assert.is_nil(stored.squirrel_region_targets);
  });

  it("clears the squirrel step feedback that old saves keep", () => {
    stored.squirrel_step_feedback = { player_index: 1, tick: 42 };

    storage_lib.ensure();

    assert.is_nil(stored.squirrel_step_feedback);
  });

  it("clears the ignored squirrel removals that old saves keep", () => {
    stored.squirrel_ignored_removals = { 42: true };

    storage_lib.ensure();

    assert.is_nil(stored.squirrel_ignored_removals);
  });

  for (const name of ["pending_entity_replacements", "region_refresh_queue"]) {
    describe(`with the list ${name}`, () => {
      it("drops only the entries of a deleted surface, and keeps the order of the others", () => {
        const first = { surface_index: KEPT_SURFACE_INDEX, region_x: 1 };
        const second = { surface_index: KEPT_SURFACE_INDEX, region_x: 2 };
        const third = { surface_index: KEPT_SURFACE_INDEX, region_x: 3 };
        const gone = { surface_index: GONE_SURFACE_INDEX };
        stored[name] = [gone, first, gone, second, third, gone];

        storage_lib.drop_surfaces(is_gone);

        assert.same([first, second, third], stored[name]);
      });
    });
  }
});

/** What a new game stores. */
const new_game = (): Raw => ({
  regions: {},
  seeded_chunks: {},
  saplings: {},
  harvested_nut_trees: {},
  pending_entity_replacements: {},
  force_tutorials: {},
  feeders: {},
  squirrels: {},
  squirrel_stashes: {},
  squirrel_region_activity: {},
  squirrel_target_cooldowns: {},
  squirrel_region_index: {},
  squirrel_entity_index: {},
  squirrel_stashes_by_region: {},
  squirrel_stash_target_counts: {},
  squirrel_damage_attribution: {},
  squirrel_incidents: {},
  squirrel_retaliation: {},
  squirrel_retaliation_feedback: {},
  region_refresh_queue: {},
  region_refresh_enqueued: {},
  player_region_centers: {},
  survey_station_overlays: {},
  feeder_selection_overlays: {},
  squirrel_selection_overlays: {},
  squirrel_selection_locks: {},
  squirrel_active_belt_riders: {},
  delayed_tasks: {},
  delayed_task_queue: {},
  version: 8,
  last_refresh_tick: 0,
  next_sapling_id: 1,
  next_harvested_nut_tree_id: 1,
  next_entity_replacement_id: 1,
  next_squirrel_id: 1,
  next_squirrel_stash_id: 1,
  next_squirrel_incident_id: 1,
  next_squirrel_feedback_id: 1,
  next_delayed_task_id: 1,
});

const position = { x: 3.5, y: -7.5 };

/**
 * A save of the last Lua version, as raw data, with the keys that came later. The game objects in it are left out. All of it
 * is on one surface.
 */
const save_of_lua_version = (surface_index: uint32): Raw => ({
  regions: {
    [surface_index]: {
      "0,-1": {
        surface_index,
        region_x: 0,
        region_y: -1,
        tree_count: 12,
        forest_health: 61.5,
        forest_health_band: "stable",
        dirty: false,
        pollution_samples: [0, 1.5],
        tree_loss_events: [{ tick: 40, amount: 2 }],
        drivers: ["dense-canopy"],
      },
    },
  },
  seeded_chunks: { [surface_index]: { "0,-1": true, "5,12": true } },
  saplings: { 3: { surface_index, position, mature_tick: 900 }, 7: { surface_index, position, mature_tick: 901 } },
  harvested_nut_trees: { 2: { surface_index, position, mature_tick: 902 } },
  pending_entity_replacements: [{ surface_index, position, name: "nut-tree-harvested", due_tick: 903 }],
  force_tutorials: { 1: { sapling_hint: true } },
  feeders: { 501: { surface_index, position, nut_count: 4, stocked: true } },
  squirrels: {
    4: { squirrel_id: 4, surface_index, region_x: 0, region_y: -1, state: "calm", mode: "idle", stash_id: 6 },
  },
  squirrel_stashes: { [surface_index]: { 6: { stash_id: 6, surface_index, region_x: 0, region_y: -1, position } } },
  squirrel_region_activity: {
    [surface_index]: { "0,-1": { last_theft_tick: 0, grief_until_tick: 70, last_spawn_tick: 5 } },
  },
  squirrel_target_cooldowns: { "502": 800, [`${surface_index}:wooden-chest:35:-75`]: 801 },
  squirrel_region_index: { [surface_index]: { "0,-1": { ids: { 4: true }, count: 1 } } },
  squirrel_entity_index: { 503: 4 },
  squirrel_stashes_by_region: { [surface_index]: { "0,-1": { ids: { 6: true } } } },
  squirrel_stash_target_counts: { 6: 1 },
  squirrel_damage_attribution: { "503:1": 60 },
  squirrel_incidents: { 9: { incident_id: 9, surface_index, player_index: 1, kind: "rough-handling", tick: 60 } },
  squirrel_retaliation: {
    [`${surface_index}:1`]: { surface_index, player_index: 1, recent_incidents: [], total_severity: 0 },
  },
  squirrel_retaliation_feedback: [
    { kind: "death-site-pin", surface_index, player_index: 1, incident_id: 8, expires_tick: 99 },
  ],
  region_refresh_queue: [{ surface_index, region_x: 0, region_y: -1 }],
  region_refresh_enqueued: { [`${surface_index}:0:-1`]: true },
  player_region_centers: { 1: { surface_index, x: 0, y: -1 }, "1:view": { surface_index, x: 4, y: 4 } },
  survey_station_overlays: { 1: { surface_index, render_ids: [21, 22], content: { state: { powered: false } } } },
  feeder_selection_overlays: { 2: { surface_index, render_ids: [], content: { state: { stocked: true } } } },
  squirrel_selection_overlays: { 3: { surface_index, render_ids: [23], content: { state: { state: "calm" } } } },
  squirrel_selection_locks: { 3: { squirrel_id: 4, surface_index, expires_tick: 65, next_refresh_tick: 61 } },
  squirrel_active_belt_riders: { 4: true },
  // Added after the Lua version.
  delayed_tasks: { 5: { name: "retaliation.wave", data: { surface_index, player_index: 1 } } },
  delayed_task_queue: [{ tick: 904, id: 5 }],
  // Different from the first values, and 0 is a value, too.
  version: 7,
  last_refresh_tick: 60,
  next_sapling_id: 8,
  next_harvested_nut_tree_id: 3,
  next_entity_replacement_id: 12,
  next_squirrel_id: 0,
  next_squirrel_stash_id: 7,
  next_squirrel_incident_id: 10,
  next_squirrel_feedback_id: 11,
  next_delayed_task_id: 6,
});

const REMOVED_KEYS = {
  squirrel_region_targets: { 1: { target: 42 } },
  survey_station_panels: { 1: true },
  squirrel_selection_panels: {},
  squirrel_step_feedback: { player_index: 1, tick: 42 },
  squirrel_ignored_removals: { 42: true },
  squirrel_belt_block_counts: { "504": 1 },
  squirrel_last_cleanup_tick: 30,
};

const is_table = (value: unknown): value is Raw => type(value) === "table";

function check_plain(value: unknown, path: string): void {
  if (!is_table(value)) return;
  assert.is_nil(getmetatable(value), path);
  for (const [key, inner] of pairs(value)) check_plain(inner, `${path}.${key}`);
}

describe("storage of a save", () => {
  restore_storage();

  it("has a first value for each key in a new game", () => {
    store({});

    storage_lib.ensure();

    assert.same(new_game(), storage);
  });

  it("keeps everything that the Lua version stored, and drops the keys that older versions stored", () => {
    store({ ...save_of_lua_version(1), ...REMOVED_KEYS });

    storage_lib.ensure();

    assert.same(save_of_lua_version(1), storage);
  });

  it("gets the first value of a missing key, and keeps the others", () => {
    for (const [key, first_value] of pairs(new_game())) {
      const lacking: Raw = { ...save_of_lua_version(1), ...REMOVED_KEYS };
      lacking[key] = undefined;
      store(lacking);

      storage_lib.ensure();

      assert.same({ ...save_of_lua_version(1), [key]: first_value }, storage, key);
    }
  });

  it("loses the data of a deleted surface, except what other modules remove", () => {
    store(save_of_lua_version(GONE_SURFACE_INDEX));

    // Every surface is gone, so an entry disappears also when the function takes another number, such as a squirrel id, for a surface.
    storage_lib.drop_surfaces(() => true);

    assert.same(
      {
        ...save_of_lua_version(GONE_SURFACE_INDEX),
        regions: {},
        seeded_chunks: {},
        saplings: {},
        harvested_nut_trees: {},
        pending_entity_replacements: {},
        feeders: {},
        squirrel_stashes: {},
        squirrel_region_activity: {},
        squirrel_target_cooldowns: { "502": 800 },
        squirrel_region_index: {},
        squirrel_stashes_by_region: {},
        squirrel_retaliation: {},
        region_refresh_queue: {},
        region_refresh_enqueued: {},
        delayed_tasks: {},
      },
      storage,
    );
  });

  it("keeps the data of all other surfaces", () => {
    store(save_of_lua_version(KEPT_SURFACE_INDEX));

    storage_lib.drop_surfaces(is_gone);

    assert.same(save_of_lua_version(KEPT_SURFACE_INDEX), storage);
  });

  it("loses each of many entries of a deleted surface", () => {
    const regions: Raw = {};
    const enqueued: Raw = {};
    const kept: Raw = {};
    for (let index = 1; index <= 100; index++) {
      regions[index] = {};
      enqueued[`${GONE_SURFACE_INDEX}:${index}:0`] = true;
      // The first number is another surface.
      enqueued[`${GONE_SURFACE_INDEX}${index}:0:0`] = true;
      kept[`${GONE_SURFACE_INDEX}${index}:0:0`] = true;
    }
    store({ ...new_game(), regions, region_refresh_enqueued: enqueued });

    storage_lib.drop_surfaces((surface_index) => surface_index <= 99 || is_gone(surface_index));

    assert.same({ ...new_game(), regions: { 100: {} }, region_refresh_enqueued: kept }, storage);
  });

  it("consists of plain tables without a metatable", () => {
    store({});

    storage_lib.ensure();
    check_plain(storage, "storage");

    storage_lib.drop_surfaces(is_gone);
    check_plain(storage, "storage");
  });
});
