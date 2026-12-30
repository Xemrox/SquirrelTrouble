// Behavioral tests for scripts/squirrels/record.ts. Exercises the real record
// bookkeeping against live squirrel entities and storage: the squirrel store and
// the region and entity indexes must always agree.

import type { LuaEntity, LuaForce, uint32 } from "factorio:runtime";
import * as constants from "../../scripts/constants";
import * as carrying from "../../scripts/squirrels/carrying";
import * as record_ops from "../../scripts/squirrels/record";
import * as stash from "../../scripts/squirrels/stash";
import type { RegionSquirrels, SquirrelRecord } from "../../scripts/storage";
import { set_up, surface, tear_down } from "../scene";
import { entity_index, region_of } from "./records";

const ORIGIN = { x: 340, y: 340 };
const REGION_X = 5;
const REGION_Y = -3;
const REGION_KEY = "5,-3";
const SPAWN_TICK = 4321;

function region_entry(): RegionSquirrels | undefined {
  const index = storage.squirrel_region_index.get(surface().index);
  return index && index.get(REGION_KEY);
}

function create_record(entity: LuaEntity): SquirrelRecord | undefined {
  return record_ops.create_record(entity, ORIGIN, REGION_X, REGION_Y, SPAWN_TICK);
}

function oppose(from: LuaForce, to: LuaForce, peace: boolean): void {
  from.set_friend(to, !peace);
  from.set_cease_fire(to, !peace);
}

describe("squirrels.record submodule", () => {
  let entity_count: uint32;

  before_each(() => {
    entity_count = 0;
    set_up(ORIGIN);
  });
  after_each(tear_down);

  function new_entity(): LuaEntity {
    const entity = surface().create_entity({
      name: constants.names.squirrel,
      position: { x: ORIGIN.x + entity_count * 2, y: ORIGIN.y },
      force: game.forces[constants.squirrel_force_name] ?? game.forces["player"],
    });
    assert.is_not_nil(entity);
    entity_count += 1;
    return entity!;
  }

  function new_record(entity?: LuaEntity): SquirrelRecord {
    return create_record(entity ?? new_entity())!;
  }

  describe("create_record", () => {
    it("stores the record under its squirrel id", () => {
      const entity = new_entity();

      const record = new_record(entity);

      assert.equal(record, storage.squirrels.get(record.squirrel_id));
      assert.equal(entity, record.entity);
    });

    it("indexes the squirrel by its entity", () => {
      const entity = new_entity();

      const record = new_record(entity);

      assert.equal(record.squirrel_id, storage.squirrel_entity_index.get(entity.unit_number!));
    });

    it("counts every squirrel in its region", () => {
      const first = new_record();
      const second = new_record();

      assert.same(region_of(first, second), region_entry());
    });

    it("keeps its own copy of the home position", () => {
      const home = { x: 10, y: 20 };
      const record = record_ops.create_record(new_entity(), home, REGION_X, REGION_Y, SPAWN_TICK)!;

      home.x = 99;

      assert.same({ x: 10, y: 20 }, record.home_position);
    });

    it("notes the spawn tick for the region", () => {
      new_record();

      const activity = storage.squirrel_region_activity.get(surface().index)!.get(REGION_KEY)!;
      assert.equal(SPAWN_TICK, activity.last_spawn_tick);
    });

    it("stops the squirrel", () => {
      const entity = new_entity();
      entity.commandable!.set_command({ type: defines.command.go_to_location, destination: { x: 350, y: 350 } });

      new_record(entity);

      assert.equal(defines.command.stop, entity.commandable!.command!.type);
    });

    it("creates nothing for an invalid entity", () => {
      const entity = new_entity();
      entity.destroy();

      assert.is_nil(create_record(entity));
      assert.same({}, storage.squirrels);
    });
  });

  describe("unindex_record", () => {
    it("changes nothing without a record", () => {
      const staying = new_record();

      record_ops.index_record(undefined);
      record_ops.unindex_record(undefined);

      assert.same(region_of(staying), region_entry());
    });

    it("counts a squirrel out once when it leaves the index twice", () => {
      const leaving = new_record();
      const staying = new_record();

      record_ops.unindex_record(leaving);
      record_ops.unindex_record(leaving);

      assert.same(region_of(staying), region_entry());
    });
  });

  describe("remove_record", () => {
    it("drops the record", () => {
      const record = new_record();

      record_ops.remove_record(record.squirrel_id);

      assert.is_nil(storage.squirrels.get(record.squirrel_id));
    });

    it("drops the entity index entry", () => {
      const entity = new_entity();
      const record = new_record(entity);

      record_ops.remove_record(record.squirrel_id);

      assert.is_nil(storage.squirrel_entity_index.get(entity.unit_number!));
    });

    it("keeps counting the squirrels that stay in the region", () => {
      const leaving = new_record();
      const staying = new_record();

      record_ops.remove_record(leaving.squirrel_id);

      assert.same(region_of(staying), region_entry());
    });

    it("drops the region entry when the last squirrel leaves", () => {
      const record = new_record();
      assert.is_not_nil(region_entry());

      record_ops.remove_record(record.squirrel_id);

      assert.is_nil(region_entry());
    });

    it("releases the stash that the squirrel claimed", () => {
      const record = new_record();
      stash.set_record_stash(record, 7);
      assert.equal(1, storage.squirrel_stash_target_counts.get(7));

      record_ops.remove_record(record.squirrel_id);

      assert.is_nil(storage.squirrel_stash_target_counts.get(7));
    });

    it("removes the picture of the loot, also while the entity stays", () => {
      const record = new_record();
      carrying.set_carrying(record, record.entity, constants.names.nut, 3);
      const picture = record.render_id!;
      assert.is_true(picture.valid);

      record_ops.remove_record(record.squirrel_id);

      assert.is_true(record.entity.valid);
      assert.is_false(picture.valid);
    });

    it("leaves other squirrels alone when the id is unknown", () => {
      const record = new_record();

      record_ops.remove_record(record.squirrel_id + 1);

      assert.equal(record, storage.squirrels.get(record.squirrel_id));
      assert.equal(1, region_entry()!.count);
    });
  });

  describe("index_record", () => {
    it("counts a squirrel once when it is indexed twice", () => {
      const record = new_record();

      record_ops.index_record(record);

      assert.equal(1, region_entry()!.count);
    });
  });

  describe("replace_record_entity", () => {
    it("changes nothing without a record or a new entity", () => {
      const record = new_record();
      const entity = record.entity;

      assert.is_nil(record_ops.replace_record_entity(undefined, entity));
      assert.is_nil(record_ops.replace_record_entity(record, undefined));

      assert.equal(entity, record.entity);
      assert.equal(record.squirrel_id, storage.squirrel_entity_index.get(entity.unit_number!));
    });

    it("points the record and the entity index at the replacement", () => {
      const old_entity = new_entity();
      const record = new_record(old_entity);
      const replacement = new_entity();

      assert.equal(replacement, record_ops.replace_record_entity(record, replacement));

      assert.equal(replacement, record.entity);
      assert.equal(replacement.unit_number, record.entity_unit_number);
      assert.same(entity_index(replacement, record.squirrel_id), storage.squirrel_entity_index);
    });

    it("refuses an invalid replacement and keeps the old entity", () => {
      const old_entity = new_entity();
      const record = new_record(old_entity);
      const replacement = new_entity();
      replacement.destroy();

      assert.is_nil(record_ops.replace_record_entity(record, replacement));

      assert.equal(old_entity, record.entity);
      assert.equal(old_entity.unit_number, record.entity_unit_number);
      assert.same(entity_index(old_entity, record.squirrel_id), storage.squirrel_entity_index);
    });
  });

  describe("ensure_squirrel_force", () => {
    // Forces of other mods, with names before and after those of the game in the alphabet.
    const OTHER_MODS = ["bandits", "wildlife"];

    before_each(() => {
      for (const name of OTHER_MODS) game.create_force(name);
    });

    after_each(() => {
      for (const name of OTHER_MODS) game.merge_forces(name, "player");
    });

    it("is at peace with the biters and the neutral force, but not with players or other mods", () => {
      const at_peace: Record<string, boolean> = {
        enemy: true,
        neutral: true,
        player: false,
        bandits: false,
        wildlife: false,
      };
      const squirrel_force = record_ops.ensure_squirrel_force();
      // The force stays in the game after a test, so start from the opposite of every relation.
      for (const [name, peace] of pairs(at_peace)) {
        const other = game.forces[name]!;
        oppose(squirrel_force, other, peace);
        oppose(other, squirrel_force, peace);
      }

      assert.equal(squirrel_force, record_ops.ensure_squirrel_force());

      for (const [name, peace] of pairs(at_peace)) {
        const other = game.forces[name]!;
        assert.equal(peace, squirrel_force.get_friend(other), name);
        assert.equal(peace, other.get_friend(squirrel_force), name);
        assert.equal(peace, squirrel_force.get_cease_fire(other), name);
        assert.equal(peace, other.get_cease_fire(squirrel_force), name);
      }
    });
  });
});
