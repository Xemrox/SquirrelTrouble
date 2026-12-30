// Behavioral tests for scripts/squirrels/storage.ts. Each accessor must work
// on a save without its table, keep what is already stored, and put new
// entries into storage, so that they are saved with the game.

import type { uint32 } from "factorio:runtime";
import { set_up, surface, tear_down, track_entity } from "tests.scene";
import * as storage_ops from "../../scripts/squirrels/storage";
import { record_with } from "./records";

type Tables = LuaMap<string | uint32, unknown>;

/** The storage without its types, because these tests remove keys and store any content. */
function stored(): Record<string, unknown> {
  return storage;
}

// accessor -> key in storage
const STORES: Record<string, [key: string, get_store: () => object]> = {
  get_squirrel_store: ["squirrels", storage_ops.get_squirrel_store],
  get_entity_squirrel_index: ["squirrel_entity_index", storage_ops.get_entity_squirrel_index],
  get_stash_target_counts: ["squirrel_stash_target_counts", storage_ops.get_stash_target_counts],
  get_target_cooldowns: ["squirrel_target_cooldowns", storage_ops.get_target_cooldowns],
  get_active_belt_riders: ["squirrel_active_belt_riders", storage_ops.get_active_belt_riders],
  get_belt_block_counts: ["squirrel_belt_block_counts", storage_ops.get_belt_block_counts],
};

const SURFACE_STORES: Record<string, [key: string, get_store: (surface_index: uint32) => object]> = {
  get_surface_stashes: ["squirrel_stashes", storage_ops.get_surface_stashes],
  get_surface_region_activity: ["squirrel_region_activity", storage_ops.get_surface_region_activity],
  get_surface_region_index: ["squirrel_region_index", storage_ops.get_surface_region_index],
  get_surface_stashes_by_region: ["squirrel_stashes_by_region", storage_ops.get_surface_stashes_by_region],
};

const ID_COUNTERS: Record<string, [key: string, next_id: () => uint32]> = {
  next_squirrel_id: ["next_squirrel_id", storage_ops.next_squirrel_id],
  next_stash_id: ["next_squirrel_stash_id", storage_ops.next_stash_id],
};

/** Stores a text where the types want something else, because the accessors do not look at the content. */
function put(store: object, key: string | uint32): void {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each store is a table
  (store as Tables).set(key, "kept");
}

function table_of(key: string | uint32, value: unknown): Tables {
  const result: Tables = new LuaMap();
  result.set(key, value);
  return result;
}

describe("squirrels.storage submodule", () => {
  before_each(() => {
    set_up();
    for (const [, [key]] of pairs(STORES)) stored()[key] = undefined;
    for (const [, [key]] of pairs(SURFACE_STORES)) stored()[key] = undefined;
    for (const [, [key]] of pairs(ID_COUNTERS)) stored()[key] = undefined;
  });
  after_each(tear_down);

  for (const [, [key, get_store]] of pairs(STORES)) {
    it(`creates storage.${key} once and keeps its content`, () => {
      const store = get_store();
      assert.same({}, store);
      put(store, 7);

      assert.same(table_of(7, "kept"), get_store());
      assert.same(table_of(7, "kept"), stored()[key]);
    });
  }

  for (const [, [key, get_store]] of pairs(SURFACE_STORES)) {
    it(`creates storage.${key} for each surface and keeps its content`, () => {
      const first = get_store(1);
      assert.same({}, first);
      put(first, "3,4");
      assert.same({}, get_store(2));

      assert.same(table_of("3,4", "kept"), get_store(1));
      assert.same([table_of("3,4", "kept"), {}], stored()[key]);
    });
  }

  for (const [, [key, next_id]] of pairs(ID_COUNTERS)) {
    it(`counts up storage.${key} from 1 and goes on from a stored value`, () => {
      assert.equal(1, next_id());
      assert.equal(2, next_id());

      stored()[key] = 41;
      assert.equal(41, next_id());
      assert.equal(42, next_id());
    });
  }

  it("creates an empty squirrel entry for a region and keeps its content", () => {
    const entry = storage_ops.get_region_squirrel_entry(1, 3, -4);
    assert.same({ ids: {}, count: 0 }, entry);
    entry.ids.set(9, true);
    entry.count = 1;

    const expected = { ids: table_of(9, true), count: 1 };
    assert.same(expected, storage_ops.get_region_squirrel_entry(1, 3, -4));
    assert.same({ ids: {}, count: 0 }, storage_ops.get_region_squirrel_entry(1, 3, 4));
    assert.same(expected, storage.squirrel_region_index.get(1)!.get("3,-4"));
  });

  it("creates an empty stash entry for a region and keeps its content", () => {
    const entry = storage_ops.get_region_stash_entry(1, 3, -4);
    assert.same({ ids: {} }, entry);
    entry.ids.set(9, true);

    const expected = { ids: table_of(9, true) };
    assert.same(expected, storage_ops.get_region_stash_entry(1, 3, -4));
    assert.same({ ids: {} }, storage_ops.get_region_stash_entry(1, 3, 4));
    assert.same(expected, storage.squirrel_stashes_by_region.get(1)!.get("3,-4"));
  });

  it("reads the coordinates back from a region key", () => {
    assert.equal("12,-7", storage_ops.region_key(12, -7));

    const [region_x, region_y] = storage_ops.parse_region_key("12,-7");
    assert.equal(12, region_x);
    assert.equal(-7, region_y);
  });

  it("finds the record of a squirrel, and its entity while that is valid", () => {
    const entity = track_entity(surface().create_entity({ name: "wooden-chest", position: { x: 0, y: 0 } }))!;
    const record = record_with({ entity });
    storage_ops.get_squirrel_store().set(7, record);

    const [found_record, found_entity] = storage_ops.find_squirrel(7);
    assert.equal(record, found_record);
    assert.equal(entity, found_entity);

    entity.destroy();
    const [record_without_entity, no_entity] = storage_ops.find_squirrel(7);
    assert.equal(record, record_without_entity);
    assert.is_nil(no_entity);
  });

  it("finds no squirrel without an id or with an unknown one", () => {
    const [without_id] = storage_ops.find_squirrel(undefined);
    assert.is_nil(without_id);
    const [unknown] = storage_ops.find_squirrel(8);
    assert.is_nil(unknown);
  });

  it("reads no coordinates from a text that is not a region key", () => {
    for (const key of ["", "12", "12,", "x12,7", "12,7x", "1:12:7"]) {
      const [region_x, region_y] = storage_ops.parse_region_key(key);
      assert.is_nil(region_x);
      assert.is_nil(region_y);
    }
    const [region_x] = storage_ops.parse_region_key(undefined);
    assert.is_nil(region_x);
  });
});
