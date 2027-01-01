// Behavioral tests for scripts/surface_data.ts. The game deletes and clears real surfaces that have a history, so its own
// events start the removal.

import type { LuaEntity, LuaSurface, uint32 } from "factorio:runtime";
import * as constants from "../scripts/constants";
import * as delayed_tasks from "../scripts/delayed_tasks";
import * as feeders from "../scripts/feeders/module";
import * as regions from "../scripts/regions/module";
import * as retaliation_debug from "../scripts/retaliation/debug";
import * as squirrels from "../scripts/squirrels/module";
import * as stash_ops from "../scripts/squirrels/stash";
import * as surface_data from "../scripts/surface_data";

const POSITION = { x: 5, y: 5 };
const MISSING_SURFACE_INDEX = 9999;
// No entity of the game has this unit number.
const MISSING_FEEDER_NUMBER = 999999999;
const DEATHS = 3;

/** The history that needs no entity, so it can also belong to a surface that does not exist. */
function add_history(surface_index: uint32): void {
  regions.note_squirrel_death(surface_index, POSITION, DEATHS);
  retaliation_debug.state(surface_index, 1).recent_incidents = [
    { incident_id: 1, tick: game.tick, severity: 5, kind: "death" },
  ];
  const chunks = new LuaSet<string>();
  chunks.add("0,0");
  storage.seeded_chunks.set(surface_index, chunks);
  const activities: LuaMap<string, { grief_until_tick: uint32 }> = new LuaMap();
  activities.set("0,0", { grief_until_tick: game.tick + 5000 });
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the tested code does not read the other fields
  storage.squirrel_region_activity.set(surface_index, activities as never);
  delayed_tasks.run_after(5000, "retaliation.wave", { surface_index, player_index: 1 });
  storage.squirrel_target_cooldowns.set(`${surface_index}:chest:5,5`, game.tick + 5000);
  storage.region_refresh_enqueued.set(`${surface_index}:0:0`, true);
  storage.region_refresh_queue.push({ surface_index, region_x: 0, region_y: 0 });
  const replacement_id = storage.next_entity_replacement_id;
  storage.next_entity_replacement_id = replacement_id + 1;
  storage.pending_entity_replacements.push({
    replacement_id,
    task_id: delayed_tasks.run_after(5, "habitat.replacement", { surface_index, replacement_id }),
    surface_index,
    position: { x: 10, y: 10 },
    name: constants.names.nut_tree_harvested,
    due_tick: game.tick + 5,
  });
  // An id for each surface, far above those of real trees.
  const tree_id = 100000 + surface_index;
  const mature_tick = game.tick + 5000;
  storage.saplings.set(tree_id, {
    surface_index,
    position: { x: 12, y: 10 },
    mature_tick,
    task_id: delayed_tasks.run_at(mature_tick, "habitat.sapling", { surface_index, tree_id }),
  });
  storage.harvested_nut_trees.set(tree_id, {
    surface_index,
    position: { x: 14, y: 10 },
    mature_tick,
    task_id: delayed_tasks.run_at(mature_tick, "habitat.harvested_nut_tree", { surface_index, tree_id }),
  });
}

function add_squirrel_with_loot(surface: LuaSurface): uint32 {
  const squirrel_id = squirrels.debug_spawn_squirrel(surface.index, POSITION)!;
  const record = storage.squirrels.get(squirrel_id)!;
  record.carrying = { name: "iron-plate", count: 3, quality: "normal" };
  assert.is_not_nil(stash_ops.ensure_stash(record, record.carrying, POSITION));
  return squirrel_id;
}

/** The event of the built entity creates the record. */
function add_stocked_feeder(surface: LuaSurface): LuaEntity {
  const feeder = surface.create_entity({
    name: constants.names.feeder,
    position: POSITION,
    force: "player",
    raise_built: true,
  })!;
  feeder.insert({ name: constants.names.nut, count: 5 });
  assert.is_not_nil(storage.feeders.get(feeder.unit_number!));
  return feeder;
}

/** The surface index of an entry, when it is a table that has one. A delayed task has it in its data. */
function surface_index_of(entry: unknown): unknown {
  if (type(entry) !== "table") return undefined;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- any field of a table can be read in Lua
  const { surface_index, data } = entry as { surface_index?: unknown; data?: unknown };
  return surface_index ?? surface_index_of(data);
}

function has_data(name: string, value: LuaTable<AnyNotNil, unknown>, surface_index: uint32): boolean {
  const own: unknown = value.get(surface_index);
  let found =
    (string.find(name, "^squirrel_")[0] !== undefined &&
      type(own) === "table" &&
      surface_index_of(own) === undefined) ||
    (name === "regions" && own !== undefined) ||
    (name === "seeded_chunks" && own !== undefined);
  for (const [key, entry] of value) {
    found ||=
      (typeof key === "string" && string.find(key, `^${surface_index}:`)[0] !== undefined) ||
      surface_index_of(entry) === surface_index;
  }
  return found;
}

/** Names every table that still has an entry of the surface. */
function tables_with_data(surface_index: uint32): string[] {
  const names: string[] = [];
  const tables: Record<string, unknown> = storage;
  for (const [name, value] of pairs(tables)) {
    if (type(value) === "table" && string.sub(name, 1, 2) !== "__") {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the line above checks it
      if (has_data(name, value as LuaTable<AnyNotNil, unknown>, surface_index)) names.push(name);
    }
  }
  table.sort(names);
  return names;
}

function noted_deaths(surface_index: uint32): uint32 {
  const surface_regions = storage.regions.get(surface_index);
  const region = surface_regions && surface_regions.get("0,0");
  return region ? region.squirrel_death_events!.length : 0;
}

describe("surface data", () => {
  let created_surfaces: LuaSurface[];

  function create_surface(name: string): LuaSurface {
    const surface = game.create_surface(name, { width: 64, height: 64 });
    created_surfaces.push(surface);
    surface.request_to_generate_chunks([0, 0], 1);
    surface.force_generate_chunk_requests();
    const tiles = [];
    for (const x of $range(-32, 31)) {
      for (const y of $range(-32, 31)) tiles.push({ name: "grass-1", position: { x, y } });
    }
    surface.set_tiles(tiles, true);
    for (const entity of surface.find_entities()) {
      if (entity.valid) entity.destroy();
    }
    return surface;
  }

  before_each(() => {
    created_surfaces = [];
  });

  after_each(() => {
    for (const surface of created_surfaces) {
      if (surface.valid) game.delete_surface(surface);
    }
    surface_data.remove(MISSING_SURFACE_INDEX);
  });

  it("does not pass the history of a deleted surface on to a new one", () => {
    async(1000);
    // No player is near, so the next update of the squirrels removes the squirrel on the kept surface.
    // Starting right after an update keeps it alive until the checks.
    after_ticks(constants.squirrel_update_interval - (game.tick % constants.squirrel_update_interval), () => {
      const deleted = create_surface("deleted");
      const kept = create_surface("kept");
      const index = deleted.index;
      const lost_id = add_squirrel_with_loot(deleted);
      const kept_id = add_squirrel_with_loot(kept);
      add_history(index);
      add_history(kept.index);
      game.delete_surface(deleted);

      after_ticks(2, () => {
        assert.is_false(deleted.valid);
        assert.same([], tables_with_data(index));
        assert.is_nil(storage.squirrels.get(lost_id));

        const new_surface = create_surface("new");
        assert.equal(index, new_surface.index);
        assert.equal(0, noted_deaths(index));

        assert.is_not_nil(storage.squirrels.get(kept_id));
        assert.is_true(noted_deaths(kept.index) > 0);
        assert.equal(5, retaliation_debug.state(kept.index, 1).total_severity);
        assert.is_not_nil(storage.seeded_chunks.get(kept.index));

        after_ticks(constants.squirrel_cleanup_interval + 100, () => {
          assert.equal(
            0,
            new_surface.count_entities_filtered({ name: ["item-on-ground", constants.names.nut_tree_harvested] }),
          );
          done();
        });
      });
    });
  });

  it("removes the history of a cleared surface", () => {
    async(100);
    const cleared = create_surface("cleared");
    add_squirrel_with_loot(cleared);
    add_history(cleared.index);
    cleared.clear();

    after_ticks(2, () => {
      assert.is_true(cleared.valid);
      assert.same([], tables_with_data(cleared.index));
      done();
    });
  });

  const ways_to_lose: { name: string; lose: (this: void, surface: LuaSurface) => void }[] = [
    { name: "deleted", lose: (surface) => game.delete_surface(surface) },
    { name: "cleared", lose: (surface) => surface.clear() },
  ];

  for (const { name, lose } of ways_to_lose) {
    it(`removes the feeders of a ${name} surface, and marks no region for them`, () => {
      async(200);
      const interval = constants.feeder_visual_update_interval;
      // Right after an update of the feeders, so that the next one cannot hide the records that the event left.
      after_ticks(interval - (game.tick % interval) + 1, () => {
        const lost = create_surface("lost");
        const kept = create_surface("kept");
        const { index } = lost;
        add_stocked_feeder(lost);
        const kept_number = add_stocked_feeder(kept).unit_number!;
        feeders.sync_registered();
        lose(lost);

        after_ticks(2, () => {
          assert.same([], tables_with_data(index));

          after_ticks(interval + 1, () => {
            assert.same([], tables_with_data(index));
            assert.equal(5, storage.feeders.get(kept_number)!.nut_count);
            assert.is_not_nil(storage.regions.get(kept.index));
            done();
          });
        });
      });
    });
  }

  it("removes the data of a surface that was deleted before this version", () => {
    const kept = create_surface("kept");
    add_history(kept.index);
    const kept_number = add_stocked_feeder(kept).unit_number!;
    const before = tables_with_data(kept.index);
    add_history(MISSING_SURFACE_INDEX);
    storage.feeders.set(MISSING_FEEDER_NUMBER, {
      surface_index: MISSING_SURFACE_INDEX,
      position: POSITION,
      nut_count: 5,
      stocked: true,
    });
    assert.is_true(tables_with_data(MISSING_SURFACE_INDEX).length >= 8);

    surface_data.remove_of_missing_surfaces();

    assert.same([], tables_with_data(MISSING_SURFACE_INDEX));
    assert.same(before, tables_with_data(kept.index));
    assert.is_not_nil(storage.feeders.get(kept_number));
    assert.is_true(noted_deaths(kept.index) > 0);
  });

  it("removes every squirrel of a surface, and keeps those of other surfaces", () => {
    const removed = create_surface("removed");
    const kept = create_surface("kept");
    const lost_ids: uint32[] = [];
    for (const _ of $range(1, 3)) lost_ids.push(add_squirrel_with_loot(removed));
    const kept_id = add_squirrel_with_loot(kept);

    surface_data.remove(removed.index);

    for (const lost_id of lost_ids) assert.is_nil(storage.squirrels.get(lost_id));
    assert.is_not_nil(storage.squirrels.get(kept_id));
  });

  it("handles a surface that is cleared before the storage of the mod exists", () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the handler reads only the surface index
    const handler = script.get_event_handler(defines.events.on_surface_cleared) as unknown as (
      this: void,
      event: { surface_index: uint32 },
    ) => void;
    const changeable: { regions?: object; squirrel_retaliation?: object } = storage;
    const { regions: regions_before, squirrel_retaliation: retaliation_before } = storage;
    remove_field(changeable, "regions");
    remove_field(changeable, "squirrel_retaliation");

    const [ok, message] = pcall(handler, { surface_index: MISSING_SURFACE_INDEX });

    changeable.regions = regions_before;
    changeable.squirrel_retaliation = retaliation_before;
    assert.is_true(ok, tostring(message));
  });

  it("lets the engineer stand on the surface while it is deleted", () => {
    async(1000);
    const player = game.players[1]!;
    const { physical_position: position, physical_surface: surface } = player;
    const deleted = create_surface("deleted");
    const index = deleted.index;
    add_squirrel_with_loot(deleted);
    player.teleport([0, 0], deleted);

    after_ticks(20, () => {
      game.delete_surface(deleted);
      after_ticks(700, () => {
        player.teleport(position, surface);
        assert.same([], tables_with_data(index));
        done();
      });
    });
  });
});
