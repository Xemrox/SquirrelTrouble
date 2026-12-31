// Behavioral tests for scripts/surface_data.ts. The game deletes and clears real surfaces that have a history, so its own
// events start the removal.

import type { LuaSurface, uint32 } from "factorio:runtime";
import * as constants from "../scripts/constants";
import * as regions from "../scripts/regions/module";
import * as retaliation from "../scripts/retaliation/module";
import * as squirrels from "../scripts/squirrels/module";
import * as stash_ops from "../scripts/squirrels/stash";
import * as surface_data from "../scripts/surface_data";

const POSITION = { x: 5, y: 5 };
const MISSING_SURFACE_INDEX = 9999;
const DEATHS = 3;

/** The history that needs no entity, so it can also belong to a surface that does not exist. */
function add_history(surface_index: uint32): void {
  regions.note_squirrel_death(surface_index, POSITION, DEATHS);
  retaliation.state(surface_index, 1).recent_incidents = [
    { incident_id: 1, tick: game.tick, severity: 5, kind: "death" },
  ];
  const chunks = new LuaSet<string>();
  chunks.add("0,0");
  storage.seeded_chunks.set(surface_index, chunks);
  const activities: LuaMap<string, { grief_until_tick: uint32 }> = new LuaMap();
  activities.set("0,0", { grief_until_tick: game.tick + 5000 });
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the tested code does not read the other fields
  storage.squirrel_region_activity.set(surface_index, activities as never);
  storage.squirrel_target_cooldowns.set(`${surface_index}:chest:5,5`, game.tick + 5000);
  storage.region_refresh_enqueued.set(`${surface_index}:0:0`, true);
  storage.region_refresh_queue.push({ surface_index, region_x: 0, region_y: 0 });
  storage.pending_entity_replacements.push({
    surface_index,
    position: { x: 10, y: 10 },
    name: constants.names.nut_tree_harvested,
    due_tick: game.tick + 5,
  });
}

function add_squirrel_with_loot(surface: LuaSurface): uint32 {
  const squirrel_id = squirrels.debug_spawn_squirrel(surface.index, POSITION)!;
  const record = storage.squirrels.get(squirrel_id)!;
  record.carrying = { name: "iron-plate", count: 3, quality: "normal" };
  assert.is_not_nil(stash_ops.ensure_stash(record, record.carrying, POSITION));
  return squirrel_id;
}

/** The surface index of an entry, when it is a table that has one. */
function surface_index_of(entry: unknown): unknown {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- any field of a table can be read in Lua
  return type(entry) === "table" ? (entry as { surface_index?: unknown }).surface_index : undefined;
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
        assert.equal(5, storage.squirrel_retaliation.get(`${kept.index}:1`)!.total_severity);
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

  it("removes the data of a surface that was deleted before this version", () => {
    const kept = create_surface("kept");
    add_history(kept.index);
    const before = tables_with_data(kept.index);
    add_history(MISSING_SURFACE_INDEX);
    assert.is_true(tables_with_data(MISSING_SURFACE_INDEX).length >= 7);

    surface_data.remove_of_missing_surfaces();

    assert.same([], tables_with_data(MISSING_SURFACE_INDEX));
    assert.same(before, tables_with_data(kept.index));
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
