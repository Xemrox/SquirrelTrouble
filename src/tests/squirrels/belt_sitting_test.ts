// Behavioral tests for belt sitting in real game ticks: a squirrel on a belt blocks its place for items, and the belt
// keeps moving.

import type { LuaEntity, LuaTransportBeltControlBehavior, MapPosition, uint32 } from "factorio:runtime";
import * as cooldowns from "../../scripts/squirrels/cooldowns";
import * as item_choice from "../../scripts/squirrels/item_choice";
import * as field from "./field";
import * as constants from "../../scripts/constants";
import * as belt_theft from "../../scripts/squirrels/belt_theft";
import * as flee from "../../scripts/squirrels/flee";
import * as lifecycle from "../../scripts/squirrels/lifecycle";
import * as target_ops from "../../scripts/squirrels/target";
import type { SquirrelIntent, SquirrelRecord } from "../../scripts/storage";

const at = field.at;
const surface = field.surface;
const PLACEHOLDER = constants.names.belt_placeholder;

function place_eastward(name: string, dx: number, type?: "input" | "output"): LuaEntity {
  const entity = surface().create_entity({
    name,
    type,
    position: at(dx, 0),
    direction: defines.direction.east,
    force: "player",
  });
  assert.is_not_nil(entity);
  return entity!;
}

function place_belts(length: uint32): LuaEntity[] {
  const belts: LuaEntity[] = [];
  for (const index of $range(0, length - 1)) belts.push(place_eastward("transport-belt", index));
  return belts;
}

/** Fills every place. The items at the end of the last belt cannot move, so the whole belt stands still. */
function pack(belts: LuaEntity[], left: string, right: string): void {
  for (const belt of belts) {
    for (const [line_index, name] of ipairs([left, right])) {
      for (const place of $range(0, 3)) {
        assert.is_true(belt.get_transport_line(line_index).insert_at(place * 0.25, { name, count: 1 }));
      }
    }
  }
}

function count_on(belts: LuaEntity[], name: string): uint32 {
  let count = 0;
  for (const belt of belts) {
    for (const line_index of $range(1, 2)) count += belt.get_transport_line(line_index).get_item_count(name);
  }
  return count;
}

function items_on_ground(): LuaEntity[] {
  return surface().find_entities_filtered({ type: "item-entity", position: field.CENTER, radius: 20 });
}

function count_on_ground(name: string): uint32 {
  let count = 0;
  for (const { stack } of items_on_ground()) {
    if (stack.name === name) count += stack.count;
  }
  return count;
}

function sit_down(belt: LuaEntity, intent: SquirrelIntent, item_name?: string, line_index: uint32 = 1): SquirrelRecord {
  const record = field.spawn_squirrel(at(0, 3), at(-6, 0));
  record.intent = intent;
  record.last_action_tick = -100000;
  const target = target_ops.serialize_target(belt, "belt", item_name, 1)!;
  target.line_index = line_index;
  record.target = target;
  belt_theft.start_belt_block(record, record.entity, belt, game.tick);
  return record;
}

function can_put_item_under(record: SquirrelRecord): boolean {
  const ride = record.belt_ride!;
  return ride.belt.entity.get_transport_line(ride.line_index).can_insert_at(ride.remaining);
}

describe("belt sitting", () => {
  let player_position: MapPosition;

  // The player is near, so that the game loop does not remove the squirrel.
  before_each(() => {
    field.set_up();
    const player = game.players[1]!;
    player_position = player.position;
    player.teleport(at(-14, 0), surface());
  });

  after_each(() => {
    field.tear_down();
    game.players[1]!.teleport(player_position, surface());
  });

  it("lets nothing put an item where the squirrel sits, while the squirrel moves with the belt", () => {
    const belts = place_belts(6);
    const record = sit_down(belts[0]!, "inspect");
    const start_x = record.entity.position.x;

    async(120);
    on_tick(() => {
      assert.is_false(can_put_item_under(record));
      if (record.entity.position.x > start_x + 3) done();
    });
  });

  it("lets a circuit network count the squirrels on a belt", () => {
    const belt = place_belts(6)[0]!;
    const combinator = field.place("constant-combinator", at(1, 3));
    const red = defines.wire_connector_id.circuit_red;
    const belt_connector = belt.get_wire_connector(red, true);
    assert.is_true(belt_connector.connect_to(combinator.get_wire_connector(red, true)));
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a belt has this kind of behavior
    const behavior = belt.get_or_create_control_behavior() as LuaTransportBeltControlBehavior;
    behavior.read_contents = true;
    behavior.read_contents_mode = defines.control_behavior.transport_belt.content_read_mode.entire_belt_hold;
    sit_down(belt, "inspect", undefined, 1);
    sit_down(belt, "inspect", undefined, 2);

    async(60);
    after_ticks(10, () => {
      assert.equal(2, combinator.get_signal({ type: "item", name: PLACEHOLDER }, red));
      done();
    });
  });

  it("does not stop the items on the belt", () => {
    const belts = place_belts(6);
    assert.is_true(belts[0]!.get_transport_line(1).insert_at_back({ name: "iron-plate", count: 1 }));
    sit_down(belts[0]!, "inspect", undefined, 2);

    async(240);
    after_ticks(220, () => {
      assert.equal(1, count_on([belts[5]!], "iron-plate"));
      done();
    });
  });

  it("prefers a free place, so a calm squirrel takes nothing", () => {
    const belts = place_belts(3);
    pack(belts, "iron-plate", "copper-plate");
    belts[1]!.get_transport_line(2).clear();

    const record = sit_down(belts[1]!, "inspect", "iron-plate", 1);

    assert.equal(2, record.belt_ride!.line_index);
    assert.is_nil(record.carrying);
    assert.is_false(can_put_item_under(record));
  });

  it("lets a calm squirrel take only the item in its place from a packed belt, and drop it beside the belt", () => {
    const belts = place_belts(3);
    pack(belts, "iron-plate", "copper-plate");
    const record = sit_down(belts[1]!, "inspect", "copper-plate", 2);
    const place = record.entity.position;

    assert.same({ name: "copper-plate", count: 1, quality: "normal" }, record.carrying);
    assert.equal(11, count_on(belts, "copper-plate"));
    assert.equal(12, count_on(belts, "iron-plate"));
    assert.is_true(cooldowns.theft_is_available(record, game.tick));
    assert.is_nil(record.last_loot_name);

    async(400);
    after_ticks(60, () => {
      // The belt is backed up, so the squirrel stays where it is, like the items.
      assert.same(place, record.entity.position);
      assert.is_false(can_put_item_under(record));
    });
    on_tick(() => {
      if (record.belt_ride) return;

      assert.equal("roam", record.mode);
      assert.is_nil(record.carrying);
      assert.equal(1, count_on_ground("copper-plate"));
      const stashes = { name: constants.names.stash, position: field.CENTER, radius: 60 };
      assert.equal(0, surface().count_entities_filtered(stashes));
      done();
    });
  });

  const EXITS: Record<string, (record: SquirrelRecord) => void> = {
    flees: (record) => {
      flee.start_flee(record, record.entity, game.tick, at(0, 8));
      assert.equal("flee", record.mode);
    },
    "is put away because no player is near": (record) => {
      lifecycle.put_away(record, record.entity);
    },
    "is killed": (record) => {
      lifecycle.remove_killed(record, record.entity);
    },
    vanishes: (record) => {
      record.home_position = at(-40, 0);
      record.entity.destroy();
      lifecycle.remove_vanished(record);
    },
  };
  for (const [name, leave] of pairs(EXITS)) {
    it(`drops the item from its place beside the belt when a calm squirrel ${name}`, () => {
      const belts = place_belts(3);
      pack(belts, "iron-plate", "copper-plate");
      const record = sit_down(belts[1]!, "inspect", "copper-plate", 2);
      assert.is_table(record.carrying);

      leave(record);

      assert.is_nil(record.carrying);
      assert.equal(1, count_on_ground("copper-plate"));
      assert.equal(0, count_on(belts, PLACEHOLDER));
    });
  }

  it("takes the item from its place away with a calm squirrel that is discarded", () => {
    const belts = place_belts(3);
    pack(belts, "iron-plate", "copper-plate");
    const record = sit_down(belts[1]!, "inspect", "copper-plate", 2);

    assert.is_true(lifecycle.discard(record));

    assert.equal(0, items_on_ground().length);
    assert.equal(0, count_on(belts, PLACEHOLDER));
  });

  it("drops a used item as it was", () => {
    const belts = place_belts(3);
    pack(belts, "firearm-magazine", "firearm-magazine");
    for (const { stack } of belts[1]!.get_transport_line(1).get_detailed_contents()) {
      stack.ammo = 3;
      stack.health = 0.5;
    }
    const record = sit_down(belts[1]!, "inspect", "firearm-magazine", 1);

    lifecycle.remove_killed(record, record.entity);

    const dropped = items_on_ground();
    assert.equal(1, dropped.length);
    const { stack } = dropped[0]!;
    assert.equal(3, stack.ammo);
    assert.is_true(math.abs(stack.health - 0.5) < 0.01);
  });

  it("drops a used tool with its durability", () => {
    const belts = place_belts(3);
    pack(belts, "repair-pack", "repair-pack");
    for (const { stack } of belts[1]!.get_transport_line(1).get_detailed_contents()) stack.durability = 20;
    const record = sit_down(belts[1]!, "inspect", "repair-pack", 1);

    lifecycle.remove_killed(record, record.entity);

    const dropped = items_on_ground();
    assert.equal(1, dropped.length);
    assert.equal(20, dropped[0]!.stack.durability);
  });

  it("leaves an item with extra data on the belt, and then blocks nothing", () => {
    const belts = place_belts(3);
    pack(belts, "modular-armor", "modular-armor");
    for (const line_index of $range(1, 2)) {
      for (const { stack } of belts[1]!.get_transport_line(line_index).get_detailed_contents()) {
        assert.is_not_nil(stack.item);
      }
    }

    const record = sit_down(belts[1]!, "inspect", "modular-armor", 1);

    assert.is_nil(record.carrying);
    assert.is_nil(record.belt_ride!.placeholder_id);
    assert.equal(24, count_on(belts, "modular-armor"));
  });

  it("takes no item from a full belt that robots come to mine", () => {
    const belts = place_belts(3);
    pack(belts, "iron-plate", "iron-plate");
    belts[1]!.order_deconstruction("player");

    const record = sit_down(belts[1]!, "inspect", "iron-plate", 1);

    assert.is_nil(record.carrying);
    assert.equal(24, count_on(belts, "iron-plate"));
  });

  for (const [label, next_belt] of pairs({
    "a tunnel": { name: "underground-belt", dx: 1 },
    "a loader": { name: "loader", dx: 1.5 },
  })) {
    it(`lets a thief take an item at the end of a belt before ${label} without a placeholder`, () => {
      const belts = place_belts(1);
      place_eastward(next_belt.name, next_belt.dx, "input");
      belts[0]!.get_transport_line(1).insert_at(0, { name: "iron-plate", count: 1 });

      const record = sit_down(belts[0]!, "steal", "iron-plate", 1);

      assert.equal("iron-plate", record.carrying!.name);
      assert.is_nil(record.belt_ride!.placeholder_id);
      assert.equal(belts[0], record.belt_ride!.belt.entity);
      assert.equal(0, count_on(belts, PLACEHOLDER));
    });
  }

  it("does not let a squirrel want the place of another squirrel", () => {
    const belt = place_belts(1)[0]!;
    sit_down(belt, "inspect");

    assert.is_nil(item_choice.choose_belt_item(belt));
  });

  it("lets a thief sit down on the item that it wants", () => {
    const belts = place_belts(3);
    pack(belts, "iron-plate", "iron-plate");
    const line = belts[0]!.get_transport_line(2);
    line.get_detailed_contents()[2]!.stack.set_stack({ name: "copper-plate", count: 1 });
    const item_place = line.get_line_item_position(line.get_detailed_contents()[2]!.position);

    const record = sit_down(belts[0]!, "steal", "copper-plate", 2);

    assert.same({ name: "copper-plate", count: 1, quality: "normal" }, record.carrying);
    assert.equal(0, count_on(belts, "copper-plate"));
    assert.equal(23, count_on(belts, "iron-plate"));
    assert.same(item_place, record.entity.position);
    assert.is_false(can_put_item_under(record));
    assert.is_false(cooldowns.theft_is_available(record, game.tick));
  });

  it("hops off at the end of the belt at once", () => {
    const belts = place_belts(2);
    const record = sit_down(belts[0]!, "inspect");

    async(120);
    on_tick(() => {
      if (record.belt_ride) return;

      assert.equal("roam", record.mode);
      assert.is_true(record.entity.position.x > at(1, 0).x);
      done();
    });
  });
});
