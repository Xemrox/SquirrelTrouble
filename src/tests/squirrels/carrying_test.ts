// Behavioral tests for scripts/squirrels/carrying.ts. Real squirrels, stashes, and items on the
// ground show what happens to the loot.

import type { LuaInventory, TileWrite, uint32 } from "factorio:runtime";
import * as field from "./field";
import * as constants from "../../scripts/constants";
import * as carrying from "../../scripts/squirrels/carrying";
import * as stash_ops from "../../scripts/squirrels/stash";
import type { SquirrelRecord } from "../../scripts/storage";
import { record_with } from "./records";

const at = field.at;
const surface = field.surface;

// No surface has this index, so a squirrel there can have no stash.
const MISSING_SURFACE_INDEX = 9999;

function spawn_squirrel(): SquirrelRecord {
  return field.spawn_squirrel(field.CENTER, field.CENTER);
}

/** A stash of the squirrel with room for only some more nuts. */
function almost_full_stash(record: SquirrelRecord, room: uint32): LuaInventory {
  const stash = field.place(constants.names.stash, at(4, 0));
  stash_ops.set_record_stash(record, stash_ops.register_stash(stash, record.region_x, record.region_y));
  const inventory = stash.get_inventory(defines.inventory.chest)!;
  inventory.insert({ name: constants.names.nut, count: 100000 });
  assert.equal(room, inventory.remove({ name: constants.names.nut, count: room }));
  return inventory;
}

function nuts_on_ground(): uint32 {
  let count = 0;
  const items = surface().find_entities_filtered({ name: "item-on-ground", position: field.CENTER, radius: 8 });
  for (const item of items) {
    const stack = (item as typeof item & { stack: { name: string; count: uint32 } }).stack;
    if (stack.name === constants.names.nut) count += stack.count;
  }
  return count;
}

describe("squirrels.carrying submodule", () => {
  before_each(field.set_up);
  after_each(field.tear_down);

  it("stores carried loot and refreshes the render", () => {
    const record = spawn_squirrel();
    carrying.set_carrying(record, record.entity, constants.names.nut, 3);

    assert.equal(constants.names.nut, record.carrying!.name);
    assert.equal(3, record.carrying!.count);
    assert.equal(constants.names.nut, record.last_loot_name);
    assert.is_true(record.render_id!.valid);
    assert.equal("3", record.render_count_id!.text);
  });

  it("accumulates count when carrying more of the same item", () => {
    const record = record_with({});
    carrying.set_carrying(record, undefined, constants.names.nut, 3);
    carrying.set_carrying(record, undefined, constants.names.nut, 4);

    assert.equal(7, record.carrying!.count);
  });

  it("replaces the loot when the squirrel takes another item", () => {
    const record = record_with({});
    carrying.set_carrying(record, undefined, constants.names.nut, 3);
    carrying.set_carrying(record, undefined, "wood", 2);

    assert.same({ name: "wood", count: 2 }, record.carrying);
  });

  it("reports carried count only for the matching item", () => {
    const record = record_with({ carrying: { name: constants.names.nut, count: 5 } });

    assert.equal(5, carrying.carrying_count(record, constants.names.nut));
    assert.equal(0, carrying.carrying_count(record, "wood"));
  });

  it("derives remaining capacity from the item stack size and caps at zero", () => {
    const record = record_with({});
    const stack = carrying.carrying_stack_size(constants.names.nut);

    assert.is_true(stack >= 1);
    assert.equal(stack, carrying.carrying_remaining_capacity(record, constants.names.nut));

    carrying.set_carrying(record, undefined, constants.names.nut, stack + 5);
    assert.equal(0, carrying.carrying_remaining_capacity(record, constants.names.nut));
  });

  it("treats an empty squirrel as already deposited", () => {
    const record = spawn_squirrel();

    assert.is_true(carrying.deposit(record, record.entity));
    const area = { left_top: at(-9, -9), right_bottom: at(9, 9) };
    assert.equal(0, surface().count_entities_filtered({ area, name: constants.names.stash }));
  });

  it("deposits carried loot into the stash and clears it", () => {
    const record = spawn_squirrel();
    carrying.set_carrying(record, record.entity, constants.names.nut, 4);

    const ok = carrying.deposit(record, record.entity);

    assert.is_true(ok);
    assert.is_nil(record.carrying);
    assert.is_nil(record.render_id);
    const stash = storage.squirrel_stashes.get(surface().index)!.get(record.stash_id!)!.entity;
    assert.equal(4, stash.get_inventory(defines.inventory.chest)!.get_item_count(constants.names.nut));
  });

  it("keeps the part of the loot that does not fit into the stash", () => {
    const record = spawn_squirrel();
    const inventory = almost_full_stash(record, 3);
    const before = inventory.get_item_count(constants.names.nut);
    carrying.set_carrying(record, record.entity, constants.names.nut, 8);

    const ok = carrying.deposit(record, record.entity);

    assert.is_false(ok);
    assert.equal(before + 3, inventory.get_item_count(constants.names.nut));
    assert.equal(5, record.carrying!.count);
    assert.equal("5", record.render_count_id!.text);
  });

  it("spills the part of the loot that does not fit into the stash", () => {
    const record = spawn_squirrel();
    almost_full_stash(record, 3);
    carrying.set_carrying(record, record.entity, constants.names.nut, 8);

    carrying.deposit_or_spill(record, record.entity);

    assert.equal(5, nuts_on_ground());
    assert.is_nil(record.carrying);
  });

  it("keeps carried loot when no stash is available", () => {
    // A stash cannot stand on water, and the search for a place ends before the water does.
    const radius = constants.squirrel_stash_search_radius + 2;
    const water: TileWrite[] = [];
    const before: TileWrite[] = [];
    for (const dx of $range(-radius, radius)) {
      for (const dy of $range(-radius, radius)) {
        const position = at(dx, dy);
        water.push({ name: "water", position });
        before.push({ name: surface().get_tile(math.floor(position.x), math.floor(position.y)).name, position });
      }
    }
    surface().set_tiles(water, true);
    const record = spawn_squirrel();
    record.carrying = { name: constants.names.nut, count: 4 };

    const ok = carrying.deposit(record, record.entity);
    surface().set_tiles(before, true);

    assert.is_false(ok);
    assert.equal(4, record.carrying.count);
  });

  it("spills no loot onto a belt", () => {
    const belts = [];
    for (const dx of $range(-1, 1)) {
      for (const dy of $range(-1, 1)) belts.push(field.place("transport-belt", at(dx, dy)));
    }
    const record = spawn_squirrel();
    carrying.set_carrying(record, record.entity, constants.names.nut, 4);

    carrying.spill(record, surface(), field.CENTER);

    assert.equal(4, nuts_on_ground());
    for (const belt of belts) assert.equal(0, belt.get_item_count(constants.names.nut));
  });

  it("forgets loot from a mod that the player removed, and keeps all other loot", () => {
    const with_gone_item = spawn_squirrel();
    carrying.set_carrying(with_gone_item, with_gone_item.entity, constants.names.nut, 4, "normal");
    with_gone_item.carrying!.name = "item-of-a-removed-mod";
    const with_nuts = spawn_squirrel();
    carrying.set_carrying(with_nuts, with_nuts.entity, constants.names.nut, 3, "normal");
    const without_quality = spawn_squirrel();
    carrying.set_carrying(without_quality, without_quality.entity, constants.names.nut, 2);
    const without_loot = spawn_squirrel();

    carrying.forget_unknown_loot();

    assert.is_nil(with_gone_item.carrying);
    assert.is_nil(with_gone_item.render_id);
    assert.is_nil(with_gone_item.render_count_id);
    assert.same({ name: constants.names.nut, count: 3, quality: "normal" }, with_nuts.carrying);
    assert.is_true(with_nuts.render_id!.valid);
    assert.same({ name: constants.names.nut, count: 2 }, without_quality.carrying);
    assert.is_nil(without_loot.carrying);
  });

  it("makes loot normal when the player removed the mod with its quality", () => {
    const record = spawn_squirrel();
    carrying.set_carrying(record, record.entity, constants.names.nut, 4, "normal");
    record.carrying!.quality = "quality-of-a-removed-mod";

    carrying.forget_unknown_loot();
    carrying.spill(record, surface(), field.CENTER);

    assert.equal(4, nuts_on_ground());
  });

  it("spills carried loot on the ground when no stash is available", () => {
    const record = spawn_squirrel();
    record.surface_index = MISSING_SURFACE_INDEX;
    carrying.set_carrying(record, record.entity, constants.names.nut, 4);

    carrying.deposit_or_spill(record, record.entity);

    assert.equal(4, nuts_on_ground());
    assert.is_nil(record.carrying);
    assert.is_nil(record.render_id);
  });
});
