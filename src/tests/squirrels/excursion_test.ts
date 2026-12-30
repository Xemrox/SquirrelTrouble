// Behavioral tests for scripts/squirrels/excursion.ts. A real squirrel arrives at real belts,
// chests, and feeders on a roam: what it commits to, and when it gives up.

import type { LuaEntity, LuaInventory, uint32 } from "factorio:runtime";
import { at, CENTER, place, place_filled, set_habitat_pressure, tear_down, TICK } from "tests.squirrels.field";
import * as field from "tests.squirrels.field";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as cooldowns from "../../scripts/squirrels/cooldowns";
import * as excursion from "../../scripts/squirrels/excursion";
import * as target_ops from "../../scripts/squirrels/target";
import type { SquirrelIntent, SquirrelRecord, SquirrelTarget, SquirrelTargetType } from "../../scripts/storage";
import { surface } from "../scene";
import { change_mode, record_with } from "./records";

let squirrel: LuaEntity;

function set_up(): void {
  field.set_up();

  // Close enough to count as arrived.
  squirrel = surface().create_entity({ name: constants.names.squirrel, position: at(1.3, 0), force: "neutral" })!;
  assert.is_not_nil(squirrel);
}

function place_belt(item_name: string): LuaEntity {
  const belt = place("transport-belt");
  assert.is_true(
    belt.get_transport_line(defines.transport_line.left_line).insert_at(0.5, { name: item_name, count: 1 }),
  );
  return belt;
}

/** A squirrel that roams towards a target which it saw from far away. It may steal again from TICK on. */
function roaming_to(
  entity: LuaEntity,
  target_type: SquirrelTargetType,
  item_name: string,
  intent: SquirrelIntent,
): SquirrelRecord {
  const coord = regions.position_to_region_coord(CENTER);
  return record_with({
    squirrel_id: 10,
    surface_index: surface().index,
    region_x: coord.x,
    region_y: coord.y,
    mode: "roam",
    last_action_tick: TICK - constants.squirrel_action_cooldown,
    excursion_target: target_ops.serialize_target(entity, target_type, item_name, 1),
    excursion_intent: intent,
  });
}

function arrive(record: SquirrelRecord, tick: uint32): SquirrelTarget | undefined {
  const [target] = excursion.target_on_arrival(record, squirrel, tick);
  return target;
}

interface ExpectedExcursion {
  entity: LuaEntity;
  target_type: SquirrelTargetType;
  item_name: string;
  count: uint32;
  intent: SquirrelIntent;
  tick?: uint32;
}

function assert_commits(record: SquirrelRecord, expected: ExpectedExcursion): void {
  const [target, intent] = excursion.target_on_arrival(record, squirrel, expected.tick ?? TICK);

  assert.is_not_nil(target);
  assert.equal(expected.entity, target!.entity);
  assert.equal(expected.target_type, target!.target_type);
  assert.equal(expected.item_name, target!.item_name);
  assert.equal(expected.count, target!.count);
  assert.equal(expected.intent, intent);
}

function assert_gives_up(record: SquirrelRecord): void {
  assert.is_nil(arrive(record, TICK));

  assert.is_nil(record.excursion_target);
  assert.is_nil(record.excursion_intent);
}

describe("squirrels.excursion focus", () => {
  it("is a copy of the target", () => {
    const position = { x: 1, y: 2 };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the copy does not need the entity
    const target = {
      target_type: "belt",
      item_name: "iron-plate",
      count: 2,
      position,
      unit_number: 3,
      name: "transport-belt",
    } as SquirrelTarget;
    const record = record_with({});

    excursion.set_excursion_focus(record, target, "steal");

    assert.same(target, record.excursion_target);
    assert.equal("steal", record.excursion_intent);
    position.x = 9;
    assert.equal(1, record.excursion_target!.position.x);
  });

  it("goes away without a target", () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the focus goes away, whatever it has
    const old_target = { target_type: "belt" } as SquirrelTarget;
    const record = record_with({ excursion_target: old_target, excursion_intent: "steal" });

    excursion.set_excursion_focus(record, undefined, "inspect");

    assert.same({}, record);
  });
});

describe("squirrels.excursion arrival on a roam", () => {
  before_each(set_up);
  after_each(tear_down);

  it("commits to stealing what the belt carries now", () => {
    set_habitat_pressure(constants.squirrel_mischief_pressure);
    const belt = place_belt("iron-plate");
    const record = roaming_to(belt, "belt", "copper-plate", "steal");

    assert_commits(record, { entity: belt, target_type: "belt", item_name: "iron-plate", count: 1, intent: "steal" });
    assert.equal("mischievous", record.state);
  });

  it("only inspects the belt when it may not steal yet", () => {
    set_habitat_pressure(constants.squirrel_mischief_pressure);
    const belt = place_belt("iron-plate");
    const record = roaming_to(belt, "belt", "iron-plate", "steal");
    record.last_action_tick += 1;

    assert_commits(record, { entity: belt, target_type: "belt", item_name: "iron-plate", count: 1, intent: "inspect" });
  });

  it("commits to at most one stack from a chest", () => {
    set_habitat_pressure(constants.squirrel_chest_pressure_threshold);
    const stack_size = prototypes.item["iron-gear-wheel"]!.stack_size;
    const [chest] = place_filled("wooden-chest", "iron-gear-wheel", stack_size + 50);
    const record = roaming_to(chest, "chest", "iron-gear-wheel", "steal");

    assert_commits(record, {
      entity: chest,
      target_type: "chest",
      item_name: "iron-gear-wheel",
      count: stack_size,
      intent: "steal",
    });
  });

  // Iron and copper plates are equally desirable, so only the focus decides.
  it("prefers the item on the belt that it set out for", () => {
    set_habitat_pressure(constants.squirrel_mischief_pressure);
    const belt = place_belt("iron-plate");
    const right_line = belt.get_transport_line(defines.transport_line.right_line);
    assert.is_true(right_line.insert_at(0.5, { name: "copper-plate", count: 1 }));

    for (const item_name of ["iron-plate", "copper-plate"]) {
      assert_commits(roaming_to(belt, "belt", item_name, "steal"), {
        entity: belt,
        target_type: "belt",
        item_name,
        count: 1,
        intent: "steal",
      });
    }
  });

  it("prefers the item in the chest that it set out for", () => {
    set_habitat_pressure(constants.squirrel_chest_pressure_threshold);
    const [chest, inventory] = place_filled("wooden-chest", "iron-plate", 5);
    assert.equal(5, inventory.insert({ name: "copper-plate", count: 5 }));

    for (const item_name of ["iron-plate", "copper-plate"]) {
      assert_commits(roaming_to(chest, "chest", item_name, "steal"), {
        entity: chest,
        target_type: "chest",
        item_name,
        count: 5,
        intent: "steal",
      });
    }
  });

  it("steals from a chest although a stocked feeder is near", () => {
    set_habitat_pressure(constants.squirrel_chest_pressure_threshold);
    const [chest] = place_filled("wooden-chest", "iron-gear-wheel", 5);
    place_filled(constants.names.feeder, constants.names.nut, constants.stocked_feeder_threshold, at(-5, 0));
    const record = roaming_to(chest, "chest", "iron-gear-wheel", "steal");

    assert_commits(record, {
      entity: chest,
      target_type: "chest",
      item_name: "iron-gear-wheel",
      count: 5,
      intent: "steal",
    });
  });

  it("commits to eating one nut from a stocked feeder", () => {
    set_habitat_pressure(0);
    const [feeder] = place_filled(constants.names.feeder, constants.names.nut, constants.stocked_feeder_threshold);
    const record = roaming_to(feeder, "feeder", constants.names.nut, "feed");

    assert_commits(record, {
      entity: feeder,
      target_type: "feeder",
      item_name: constants.names.nut,
      count: 1,
      intent: "feed",
    });
    assert.equal("calm", record.state);
  });

  it("keeps its focus while it has not arrived yet", () => {
    set_habitat_pressure(constants.squirrel_mischief_pressure);
    const record = roaming_to(place_belt("iron-plate"), "belt", "iron-plate", "steal");
    const focus = record.excursion_target;
    assert.is_true(squirrel.teleport(at(1.5, 0)));

    assert.is_nil(arrive(record, TICK));

    assert.equal(focus, record.excursion_target);
    assert.equal("steal", record.excursion_intent);
  });

  it("does not commit when it does something other than roam", () => {
    set_habitat_pressure(constants.squirrel_mischief_pressure);
    const record = roaming_to(place_belt("iron-plate"), "belt", "iron-plate", "steal");
    change_mode(record, "retreat");

    assert.is_nil(arrive(record, TICK));
  });

  it("does not commit to a focus without an intent", () => {
    set_habitat_pressure(constants.squirrel_mischief_pressure);
    const record = roaming_to(place_belt("iron-plate"), "belt", "iron-plate", "steal");
    record.excursion_intent = undefined;

    assert.is_nil(arrive(record, TICK));
  });
});

function arrive_at_belt(): LuaMultiReturn<[belt: LuaEntity, record: SquirrelRecord, expected: ExpectedExcursion]> {
  set_habitat_pressure(constants.squirrel_mischief_pressure);
  const belt = place_belt("iron-plate");
  return $multi(belt, roaming_to(belt, "belt", "iron-plate", "steal"), {
    entity: belt,
    target_type: "belt",
    item_name: "iron-plate",
    count: 1,
    intent: "steal",
  });
}

function arrive_at_chest(): LuaMultiReturn<
  [inventory: LuaInventory, record: SquirrelRecord, expected: ExpectedExcursion]
> {
  set_habitat_pressure(constants.squirrel_chest_pressure_threshold);
  const [chest, inventory] = place_filled("wooden-chest", "iron-gear-wheel", 5);
  return $multi(inventory, roaming_to(chest, "chest", "iron-gear-wheel", "steal"), {
    entity: chest,
    target_type: "chest",
    item_name: "iron-gear-wheel",
    count: 5,
    intent: "steal",
  });
}

// Each test first commits, and then changes only the one condition that makes the squirrel give up.
describe("squirrels.excursion gives up on arrival", () => {
  before_each(set_up);
  after_each(tear_down);

  it("when the target is gone", () => {
    const [belt, record, expected] = arrive_at_belt();
    assert_commits(record, expected);

    belt.destroy();

    assert_gives_up(record);
  });

  it("while the target is on cooldown", () => {
    const [belt, record, expected] = arrive_at_belt();
    assert_commits(record, expected);

    cooldowns.note_target_cooldown(belt, TICK);
    expected.tick = TICK + constants.squirrel_target_cooldown;
    assert_commits(record, expected);

    assert_gives_up(record);
  });

  it("while the target is on cooldown, also before it arrives", () => {
    const [belt, record] = arrive_at_belt();
    assert.is_true(squirrel.teleport(at(1.5, 0)));
    assert.is_nil(arrive(record, TICK));
    assert.is_not_nil(record.excursion_target);

    cooldowns.note_target_cooldown(belt, TICK);

    assert_gives_up(record);
  });

  it("when the belt is empty", () => {
    const [belt, record, expected] = arrive_at_belt();
    assert_commits(record, expected);

    belt.get_transport_line(defines.transport_line.left_line).clear();

    assert_gives_up(record);
  });

  it("when the chest is empty", () => {
    const [inventory, record, expected] = arrive_at_chest();
    assert_commits(record, expected);

    inventory.clear();

    assert_gives_up(record);
  });

  it("when an old save sent it to steal from a forest stash", () => {
    set_habitat_pressure(constants.squirrel_chest_pressure_threshold);
    const [stash] = place_filled(constants.names.stash, "iron-gear-wheel", 5);

    assert_gives_up(roaming_to(stash, "chest", "iron-gear-wheel", "steal"));
  });

  it("when the feeder is empty", () => {
    set_habitat_pressure(0);
    const [feeder, inventory] = place_filled(constants.names.feeder, constants.names.nut, 1);
    const record = roaming_to(feeder, "feeder", constants.names.nut, "feed");
    assert_commits(record, {
      entity: feeder,
      target_type: "feeder",
      item_name: constants.names.nut,
      count: 1,
      intent: "feed",
    });

    inventory.clear();

    assert_gives_up(record);
  });

  it("when a stocked feeder protects the belt", () => {
    const [, record, expected] = arrive_at_belt();
    const almost_stocked = constants.stocked_feeder_threshold - 1;
    const [, inventory] = place_filled(constants.names.feeder, constants.names.nut, almost_stocked, at(-5, 0));
    assert_commits(record, expected);

    assert.equal(1, inventory.insert({ name: constants.names.nut, count: 1 }));

    assert_gives_up(record);
  });

  it("when the habitat pressure is too low to steal from the chest", () => {
    const [, record, expected] = arrive_at_chest();
    assert_commits(record, expected);

    set_habitat_pressure(constants.squirrel_chest_pressure_threshold - 1);

    assert_gives_up(record);
  });
});
