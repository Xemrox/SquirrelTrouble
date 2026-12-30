// Behavioral tests for scripts/squirrels/lifecycle.ts. Real squirrels, stashes, and belts show how a squirrel
// enters the world, what each way out does with its loot, and that no way out leaves anything of it behind.

import type { LuaEntity, LuaInventory, MapPosition, uint32 } from "factorio:runtime";
import * as field from "tests.squirrels.field";
import * as constants from "../../scripts/constants";
import * as belt_ops from "../../scripts/squirrels/belt";
import * as carrying_ops from "../../scripts/squirrels/carrying";
import * as lifecycle from "../../scripts/squirrels/lifecycle";
import * as stash_ops from "../../scripts/squirrels/stash";
import type { RegionSquirrels, SquirrelRecord } from "../../scripts/storage";
import { surface } from "../scene";
import { entity_index, region_of } from "./records";

const NUT = constants.names.nut;
const REGION_X = 5;
const REGION_Y = -3;
const REGION_KEY = "5,-3";
const HOME = field.at(-10, 0);
// Far enough from the home that loot at one place does not count for the other.
const AWAY = field.at(10, 0);
// No surface has this index.
const MISSING_SURFACE_INDEX = 9999;

function spawn(position?: MapPosition): SquirrelRecord {
  const record = lifecycle.spawn(surface(), position ?? HOME, REGION_X, REGION_Y, field.TICK);
  assert.is_not_nil(record);
  return record!;
}

/** A squirrel that walked away from its home and carries nuts. */
function spawn_with_nuts(count: uint32): SquirrelRecord {
  const record = spawn();
  assert.is_true(record.entity.teleport(AWAY));
  carrying_ops.set_carrying(record, record.entity, NUT, count);
  return record;
}

/** Without a position, it counts the nuts in the whole field. */
function nuts_on_ground(position?: MapPosition): uint32 {
  let count = 0;
  const items = surface().find_entities_filtered({
    name: "item-on-ground",
    position: position ?? field.CENTER,
    radius: position ? 8 : 30,
  });
  for (const item of items) {
    if (item.stack.name === NUT) count += item.stack.count;
  }
  return count;
}

function stashes(): LuaEntity[] {
  return surface().find_entities_filtered({ name: constants.names.stash, position: field.CENTER, radius: 30 });
}

function inventory_of(stash: LuaEntity): LuaInventory {
  return stash.get_inventory(defines.inventory.chest)!;
}

function claim_stash(record: SquirrelRecord): LuaEntity {
  const stash = field.place(constants.names.stash, field.at(10, 4));
  stash_ops.set_record_stash(record, stash_ops.register_stash(stash, REGION_X, REGION_Y));
  return stash;
}

function region_entry(): RegionSquirrels {
  return storage.squirrel_region_index.get(surface().index)!.get(REGION_KEY)!;
}

describe("squirrels.lifecycle submodule", () => {
  before_each(field.set_up);
  after_each(field.tear_down);

  describe("spawn", () => {
    it("puts a squirrel of the squirrel force at the position", () => {
      const entity = spawn().entity;

      assert.equal(constants.names.squirrel, entity.name);
      assert.equal(constants.squirrel_force_name, entity.force.name);
      assert.equal(surface(), entity.surface);
      assert.same(HOME, { x: entity.position.x, y: entity.position.y });
    });

    it("returns the stored record with the given home, region, and tick", () => {
      const record = spawn();

      assert.equal(record, storage.squirrels.get(record.squirrel_id));
      assert.same(HOME, record.home_position);
      assert.equal(surface().index, record.surface_index);
      assert.equal(REGION_X, record.region_x);
      assert.equal(REGION_Y, record.region_y);
      assert.equal(field.TICK, record.next_decision_tick);
    });

    it("makes the squirrel known by its entity and its region", () => {
      const record = spawn();

      assert.same(entity_index(record.entity, record.squirrel_id), storage.squirrel_entity_index);
      assert.same(region_of(record), region_entry());
    });

    it("does not look for another position when something stands there", () => {
      field.place("wooden-chest", HOME);

      const entity = spawn(HOME).entity;

      assert.same(HOME, { x: entity.position.x, y: entity.position.y });
    });
  });

  describe("every way out", () => {
    const WAYS_OUT: Record<string, (this: void, record: SquirrelRecord) => void> = {
      put_away: (record) => {
        lifecycle.put_away(record, record.entity);
      },
      remove_killed: (record) => {
        lifecycle.remove_killed(record, record.entity);
      },
      remove_vanished: (record) => {
        record.entity.destroy();
        lifecycle.remove_vanished(record);
      },
      discard: lifecycle.discard,
    };

    for (const [name, leave] of pairs(WAYS_OUT)) {
      it(`removes only the records of its own squirrel: ${name}`, () => {
        const staying = spawn(field.at(0, 10));
        const leaving = spawn_with_nuts(4);
        claim_stash(leaving);

        leave(leaving);

        const only_staying = new LuaMap<uint32, SquirrelRecord>();
        only_staying.set(staying.squirrel_id, staying);
        assert.same(only_staying, storage.squirrels);
        assert.same(entity_index(staying.entity, staying.squirrel_id), storage.squirrel_entity_index);
        assert.same(region_of(staying), region_entry());
        assert.same({}, storage.squirrel_stash_target_counts);
        assert.is_true(staying.entity.valid);
      });

      it(`removes the picture of the loot: ${name}`, () => {
        const record = spawn_with_nuts(4);
        const picture = record.render_id!;
        const count = record.render_count_id!;
        assert.is_true(picture.valid && count.valid);

        leave(record);

        assert.is_false(picture.valid);
        assert.is_false(count.valid);
      });

      it(`ends the block of the belt under the squirrel: ${name}`, () => {
        const belt = field.place("transport-belt", AWAY);
        const record = spawn();
        belt_ops.begin_belt_ride(record, record.entity, belt, field.TICK);
        // The game shows the change of a belt only in the next tick, so the count stands for the block.
        const one_block = new LuaMap<string, uint32>();
        one_block.set(tostring(belt.unit_number), 1);
        assert.same(one_block, storage.squirrel_belt_block_counts);
        assert.same(region_of(record).ids, storage.squirrel_active_belt_riders);

        leave(record);

        assert.same({}, storage.squirrel_belt_block_counts);
        assert.same({}, storage.squirrel_active_belt_riders);
      });
    }
  });

  describe("put_away", () => {
    it("removes the squirrel and puts its loot into a new stash", () => {
      const record = spawn_with_nuts(4);
      const entity = record.entity;

      lifecycle.put_away(record, entity);

      assert.is_false(entity.valid);
      assert.equal(1, stashes().length);
      assert.equal(4, inventory_of(stashes()[0]!).get_item_count(NUT));
      assert.equal(0, nuts_on_ground());
    });

    it("drops at the squirrel what does not fit into the stash", () => {
      const record = spawn_with_nuts(8);
      const inventory = inventory_of(claim_stash(record));
      inventory.insert({ name: NUT, count: 100000 });
      const full = inventory.get_item_count(NUT);
      inventory.remove({ name: NUT, count: 3 });

      lifecycle.put_away(record, record.entity);

      assert.equal(full, inventory.get_item_count(NUT));
      assert.equal(5, nuts_on_ground(AWAY));
    });

    it("makes no stash for a squirrel without loot", () => {
      const record = spawn();
      const entity = record.entity;

      lifecycle.put_away(record, entity);

      assert.is_false(entity.valid);
      assert.same({}, stashes());
    });
  });

  describe("remove_killed", () => {
    it("drops the loot at the squirrel, not at its home or in its stash", () => {
      const record = spawn_with_nuts(4);
      const stash = claim_stash(record);

      lifecycle.remove_killed(record, record.entity);

      assert.equal(4, nuts_on_ground(AWAY));
      assert.equal(4, nuts_on_ground());
      assert.is_true(inventory_of(stash).is_empty());
    });

    it("leaves the entity to the game", () => {
      const record = spawn();

      lifecycle.remove_killed(record, record.entity);

      assert.is_true(record.entity.valid);
    });
  });

  describe("remove_vanished", () => {
    it("drops the loot at the home", () => {
      const record = spawn_with_nuts(4);
      record.entity.destroy();

      lifecycle.remove_vanished(record);

      assert.equal(4, nuts_on_ground(HOME));
      assert.equal(4, nuts_on_ground());
      assert.same({}, stashes());
    });

    it("gives up the loot when the surface is gone too", () => {
      const record = spawn_with_nuts(4);
      record.entity.destroy();
      record.surface_index = MISSING_SURFACE_INDEX;

      lifecycle.remove_vanished(record);

      assert.same({}, storage.squirrels);
      assert.equal(0, nuts_on_ground());
    });
  });

  describe("discard", () => {
    it("removes the squirrel together with its loot", () => {
      const record = spawn_with_nuts(4);
      const entity = record.entity;

      assert.is_true(lifecycle.discard(record));

      assert.is_false(entity.valid);
      assert.equal(0, nuts_on_ground());
      assert.same({}, stashes());
    });

    it("reports that a vanished squirrel had no entity, and removes its record", () => {
      const record = spawn_with_nuts(4);
      record.entity.destroy();

      assert.is_false(lifecycle.discard(record));

      assert.same({}, storage.squirrels);
      assert.equal(0, nuts_on_ground());
    });
  });
});
