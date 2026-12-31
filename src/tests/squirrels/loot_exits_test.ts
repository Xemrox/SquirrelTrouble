// Stolen loot must survive every way a squirrel leaves its place in the real world: it is killed, relocated, removed
// because no player is near, or it vanishes without an event.

import type {
  ChunkPosition,
  LuaEntity,
  LuaItemStack,
  LuaPlayer,
  LuaSurface,
  MapPosition,
  TileWrite,
  uint32,
} from "factorio:runtime";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as belt_theft from "../../scripts/squirrels/belt_theft";
import * as squirrels from "../../scripts/squirrels/module";
import * as target_ops from "../../scripts/squirrels/target";
import * as scene from "../scene";

const ORIGIN = { x: 3400, y: 3400 };
const ITEM = "automation-science-pack";
// The game loop looks for vanished squirrels once in each cleanup interval.
const GAME_LOOP_TICKS = constants.squirrel_cleanup_interval + constants.squirrel_update_interval;
const surface = scene.surface;

function player(): LuaPlayer {
  return game.players[1]!;
}

function count_on_ground(position: MapPosition): uint32 {
  let total = 0;
  for (const item of surface().find_entities_filtered({ name: "item-on-ground", position, radius: 8 })) {
    const stack = (item as typeof item & { stack: LuaItemStack }).stack;
    if (stack.name === ITEM) total += stack.count;
  }
  return total;
}

function carry_loot(squirrel_id: uint32): void {
  storage.squirrels.get(squirrel_id)!.carrying = { name: ITEM, count: 4 };
}

describe("stolen loot", () => {
  let player_position: MapPosition;
  let squirrel_id: uint32;
  let squirrel_entity: LuaEntity;

  before_each(() => {
    player_position = player().position;
    scene.set_up(ORIGIN);

    squirrel_id = squirrels.debug_spawn_squirrel(surface().index, ORIGIN, game.tick)!;
    squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id)!;
    assert.is_not_nil(squirrel_entity);
    carry_loot(squirrel_id);
  });

  after_each(() => {
    // A relocated squirrel can be outside of the place.
    squirrels.debug_clear_surface(surface().index);
    scene.tear_down();
    player().teleport(player_position, surface());
  });

  it("drops at the squirrel when the squirrel is killed", () => {
    const position = squirrel_entity.position;
    assert.is_true(squirrel_entity.die(game.forces["enemy"]));

    assert.equal(4, count_on_ground(position));
  });

  it("drops where the squirrel was when it is relocated", () => {
    const position = squirrel_entity.position;
    const coord = regions.position_to_region_coord(ORIGIN);

    assert.is_table(squirrels.relocate_squirrel(squirrel_id, coord.x + 1, coord.y, game.tick));
    assert.equal(4, count_on_ground(position));
    assert.is_nil(squirrels.snapshot(squirrel_id)!.carrying);
  });

  it("goes into a stash when the squirrel is removed because no player is near", () => {
    player().teleport({ x: 0, y: 0 }, surface());
    squirrels.debug_advance_runtime(constants.squirrel_update_interval);
    assert.is_nil(squirrels.snapshot(squirrel_id));

    let stashed = 0;
    for (const stash of surface().find_entities_filtered({
      position: ORIGIN,
      radius: 40,
      name: constants.names.stash,
    })) {
      stashed += stash.get_inventory(defines.inventory.chest)!.get_item_count(ITEM);
    }
    assert.equal(4, stashed);
  });

  it("spills when the squirrel vanishes without a removal event", () => {
    // The game loop removes squirrels that are not near a player.
    player().teleport(ORIGIN, surface());
    const home = storage.squirrels.get(squirrel_id)!.home_position;

    // destroy() raises no event, so nothing has spilled the loot yet.
    storage.squirrel_last_cleanup_tick = game.tick;
    squirrel_entity.destroy();
    assert.equal(0, count_on_ground(home));

    squirrels.debug_advance_runtime(constants.squirrel_cleanup_interval);

    assert.is_nil(storage.squirrels.get(squirrel_id));
    assert.equal(4, count_on_ground(home));
  });

  it("spills when the squirrel vanishes and the player then leaves", () => {
    const home = storage.squirrels.get(squirrel_id)!.home_position;
    // The next search for vanished squirrels comes after the player has left.
    storage.squirrel_last_cleanup_tick = game.tick;
    squirrel_entity.destroy();
    player().teleport({ x: 0, y: 0 }, surface());

    async(GAME_LOOP_TICKS + 60);
    after_ticks(GAME_LOOP_TICKS, () => {
      assert.is_nil(storage.squirrels.get(squirrel_id));
      assert.equal(4, count_on_ground(home));
      done();
    });
  });

  describe("when chunks are deleted under the squirrel", () => {
    let island: LuaSurface;
    const FAR_CHUNK = { x: 28, y: 28 };

    function generate(chunk: ChunkPosition): void {
      island.request_to_generate_chunks({ x: chunk.x * 32 + 16, y: chunk.y * 32 + 16 }, 0);
      island.force_generate_chunk_requests();
      const tiles: TileWrite[] = [];
      for (const x of $range(chunk.x * 32, chunk.x * 32 + 31)) {
        for (const y of $range(chunk.y * 32, chunk.y * 32 + 31)) {
          tiles.push({ name: "grass-1", position: { x, y } });
        }
      }
      island.set_tiles(tiles, true);
    }

    before_each(() => {
      island = game.create_surface(`squirrel-chunk-test-${game.tick}`, { width: 2000, height: 2000 });
    });

    after_each(() => {
      game.delete_surface(island);
    });

    /** Deletes all chunks except the kept one, and calls check after the search for vanished squirrels. */
    function delete_chunks(
      kept_chunk: ChunkPosition | undefined,
      check: (items: LuaEntity[]) => void,
      prepare?: (squirrel_id: uint32) => void,
    ): void {
      async(GAME_LOOP_TICKS + 60);
      generate({ x: 0, y: 0 });
      const id = squirrels.debug_spawn_squirrel(island.index, { x: 5, y: 5 }, game.tick)!;
      carry_loot(id);
      if (prepare) prepare(id);
      storage.squirrel_last_cleanup_tick = game.tick;
      if (kept_chunk) generate(kept_chunk);
      for (const chunk of island.get_chunks()) {
        if (!(kept_chunk && chunk.x === kept_chunk.x && chunk.y === kept_chunk.y)) {
          island.delete_chunk({ x: chunk.x, y: chunk.y });
        }
      }

      after_ticks(GAME_LOOP_TICKS, () => {
        assert.is_false(island.is_chunk_generated({ x: 0, y: 0 }));
        assert.is_nil(storage.squirrels.get(id));
        check(island.find_entities_filtered({ name: "item-on-ground" }));
        done();
      });
    }

    it("drops on the nearest ground close by", () => {
      delete_chunks({ x: 1, y: 1 }, (items) => {
        assert.equal(4, items.length);
        for (const item of items) assert.is_true(item.position.x >= 32 && item.position.x < 40);
      });
    });

    it("is given up when the nearest ground is far away", () => {
      delete_chunks(FAR_CHUNK, (items) => {
        assert.equal(0, items.length);
      });
    });

    it("is given up with its squirrel that sits on a belt", () => {
      delete_chunks(
        undefined,
        (items) => {
          assert.equal(0, items.length);
          assert.same({}, storage.squirrel_active_belt_riders);
        },
        (id) => {
          const belt = island.create_entity({ name: "transport-belt", position: { x: 5, y: 5 }, force: "player" })!;
          const record = storage.squirrels.get(id)!;
          record.target = target_ops.serialize_target(belt, "belt", undefined, 1);
          belt_theft.start_belt_block(record, record.entity, belt, game.tick);
          assert.is_number(record.belt_ride!.placeholder_id);
        },
      );
    });

    // Without the limited search, the game freezes here.
    it("is given up when no chunk is left", () => {
      delete_chunks(undefined, (items) => {
        assert.equal(0, items.length);
      });
    });
  });

  it("is given up with its squirrel when the surface is deleted", () => {
    const doomed_surface = game.create_surface(`squirrel-loot-test-${game.tick}`);
    doomed_surface.request_to_generate_chunks({ x: 0, y: 0 }, 1);
    doomed_surface.force_generate_chunk_requests();
    const doomed_id = squirrels.debug_spawn_squirrel(doomed_surface.index, { x: 0, y: 0 }, game.tick);
    assert.is_not_nil(doomed_id);
    carry_loot(doomed_id!);
    storage.squirrel_last_cleanup_tick = game.tick;
    // The surface lives until the end of this tick. Without its entity, the squirrel cannot stash the loot before that.
    squirrels.entity_for_squirrel_id(doomed_id)!.destroy();
    game.delete_surface(doomed_surface);

    async(GAME_LOOP_TICKS + 60);
    after_ticks(GAME_LOOP_TICKS, () => {
      assert.is_false(doomed_surface.valid);
      assert.is_nil(storage.squirrels.get(doomed_id!));
      done();
    });
  });
});
