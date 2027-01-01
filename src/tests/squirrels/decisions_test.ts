// Behavioral tests for scripts/squirrels/decisions.ts: what a squirrel does when it is idle, when it arrives, and when its
// time is over. The tests of the other files cover the actions in detail.

import type { LuaEntity, MapPosition, uint32 } from "factorio:runtime";
import { position as position_math } from "math2d";
import * as field from "./field";
import * as constants from "../../scripts/constants";
import * as cooldowns from "../../scripts/squirrels/cooldowns";
import * as decisions from "../../scripts/squirrels/decisions";
import * as excursion from "../../scripts/squirrels/excursion";
import * as flee from "../../scripts/squirrels/flee";
import * as modes from "../../scripts/squirrels/modes";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as movement_ops from "../../scripts/squirrels/movement";
import * as position_ops from "../../scripts/squirrels/position";
import * as stash_ops from "../../scripts/squirrels/stash";
import * as target_ops from "../../scripts/squirrels/target";
import type {
  SquirrelInAnyMode,
  SquirrelIntent,
  SquirrelMode,
  SquirrelRecord,
  SquirrelTargetType,
} from "../../scripts/storage";
import { change_mode } from "./records";
import * as theft_scene from "./theft_scene";

const HOME = field.at(-6, 0);
const TICK = field.TICK;
const at = field.at;
const LEFT_LINE = defines.transport_line.left_line;

function spawn_squirrel(): SquirrelRecord {
  return field.spawn_squirrel(at(0, 0), HOME);
}

function place_belt(position: MapPosition): LuaEntity {
  const belt = field.place("transport-belt", position);
  for (const index of $range(1, 3)) {
    assert.is_true(belt.get_transport_line(LEFT_LINE).insert_at(index * 0.25, { name: "iron-plate", count: 1 }));
  }
  return belt;
}

function update(record: SquirrelRecord, tick?: uint32): void {
  decisions.update_squirrel(record, record.entity, tick ?? TICK);
}

function assert_went_home(record: SquirrelRecord): void {
  assert.equal("roam", record.mode);
  assert.is_nil(record.target);
  assert.same(HOME, record.destination);
}

function decide(record: SquirrelRecord): void {
  decisions.process_idle_decision(record, record.entity, TICK);
}

describe("squirrels.decisions of an idle squirrel", () => {
  before_each(() => {
    field.set_up();
    field.set_habitat_pressure(0);
  });
  after_each(field.tear_down);

  it("lets it flee while its fear lasts, even with loot", () => {
    const record = spawn_squirrel();
    record.fear_until_tick = TICK + 1;
    record.fear_position = at(3, 0);
    record.carrying = { name: "iron-plate", count: 1 };

    decide(record);

    assert.equal("flee", record.mode);
    assert.is_true(record.destination!.x < at(0, 0).x);
  });

  it("lets it retreat with its loot, even when a target is near", () => {
    place_belt(at(3, 0));
    const record = spawn_squirrel();
    record.carrying = { name: "iron-plate", count: 1 };

    decide(record);

    assert.equal("retreat", record.mode);
  });

  it("lets it approach a target near the place where it stands, not near its home", () => {
    const belt = place_belt(at(8, 0));
    const record = field.spawn_squirrel(at(6, 0), at(-9, 0));
    record.state = "agitated";

    decide(record);

    assert.equal("calm", record.state);
    assert.equal("approach", record.mode);
    assert.equal("inspect", record.intent);
    assert.equal(belt, record.target!.entity);
  });

  it("lets it roam without a focus when there is no target", () => {
    const record = spawn_squirrel();

    decide(record);

    assert.equal("roam", record.mode);
    assert.is_not_nil(record.destination);
    assert.is_nil(record.excursion_target);
    assert.is_nil(record.excursion_intent);
  });
});

function walk(record: SquirrelRecord, mode: SquirrelMode, destination: MapPosition): void {
  const changeable: SquirrelInAnyMode = record;
  changeable.mode = mode;
  changeable.destination = destination;
  changeable.arrival_distance = 0.8;
  changeable.action_due_tick = TICK + 100;
  movement_ops.move_entity(record.entity, destination);
}

function approach(target_type: SquirrelTargetType, entity: LuaEntity, intent: SquirrelIntent): SquirrelRecord {
  const record = spawn_squirrel();
  walk(record, "approach", entity.position);
  const changeable: SquirrelInAnyMode = record;
  changeable.intent = intent;
  changeable.target = target_ops.serialize_target(entity, target_type, "iron-plate", 3);
  return record;
}

function arrive(record: SquirrelRecord): void {
  assert.is_true(record.entity.teleport(record.destination!));
  update(record);
}

describe("squirrels.decisions of a squirrel that waits or walks", () => {
  before_each(() => {
    field.set_up();
    field.set_habitat_pressure(0);
  });
  after_each(field.tear_down);

  it("lets an idle squirrel wait until its next decision", () => {
    const record = spawn_squirrel();
    record.next_decision_tick = TICK;

    update(record, TICK - 1);
    assert.equal("idle", record.mode);

    update(record, TICK);
    assert.equal("roam", record.mode);
  });

  it("lets a roaming squirrel rest at its destination", () => {
    const record = spawn_squirrel();
    walk(record, "roam", at(3, 0));

    update(record);
    assert.equal("roam", record.mode);

    arrive(record);
    assert.equal("idle", record.mode);
  });

  it("lets a roaming squirrel rest when its time is over", () => {
    const record = spawn_squirrel();
    walk(record, "roam", at(3, 0));

    update(record, TICK + 99);
    assert.equal("roam", record.mode);

    update(record, TICK + 100);
    assert.equal("idle", record.mode);
  });

  it("lets a squirrel sit down when it arrives at a belt", () => {
    const belt = place_belt(at(3, 0));
    const record = approach("belt", belt, "inspect");

    update(record);
    assert.equal("approach", record.mode);

    arrive(record);
    assert.equal("blocking", record.mode);
    assert.equal("inspect", record.intent);
    assert.equal(belt, record.belt_ride!.belt.entity);
  });

  it("lets a squirrel give up a target that it does not reach in time", () => {
    const [chest, inventory] = field.place_filled("wooden-chest", "iron-plate", 5, at(3, 0));
    const record = approach("chest", chest, "steal");

    update(record, TICK + 99);
    assert.equal("approach", record.mode);
    assert.is_false(cooldowns.target_is_on_cooldown(chest, TICK + 99) ?? false);

    update(record, TICK + 100);
    assert_went_home(record);
    assert.is_nil(record.carrying);
    assert.equal(5, inventory.get_item_count("iron-plate"));
    assert.is_true(cooldowns.target_is_on_cooldown(chest, TICK + 100));
  });

  it("lets a squirrel with loot retreat when it does not reach the next belt, or when that belt is gone", () => {
    for (const is_gone of [false, true]) {
      const belt = place_belt(at(3, 0));
      const record = approach("belt", belt, "steal");
      record.carrying = { name: "iron-plate", count: 1, quality: "normal" };
      if (is_gone) belt.destroy();

      update(record, TICK + 100);

      assert.equal("retreat", record.mode);
      assert.equal(1, record.carrying.count);
      if (belt.valid) belt.destroy();
    }
  });

  it("lets a squirrel act at the edge of a large target", () => {
    const record = approach("chest", field.place("storage-tank", at(5, 0)), "inspect");
    record.arrival_distance = 1.6;

    assert.is_true(record.entity.teleport(at(1.5, 0)));
    update(record);
    assert.equal("approach", record.mode);

    assert.is_true(record.entity.teleport(at(2.5, 0)));
    update(record);
    assert.equal("inspect", record.mode);
  });

  it("lets a squirrel visit the feeder when it arrives there", () => {
    const [feeder] = field.place_filled(constants.names.feeder, constants.names.nut, 5, at(3, 0));
    const record = approach("feeder", feeder, "feed");

    arrive(record);

    assert.equal("blocking", record.mode);
    assert.equal("feed", record.intent);
    assert.equal(feeder, record.target!.entity);
  });

  it("lets a squirrel steal when it arrives at a chest", () => {
    const [chest, inventory] = field.place_filled("wooden-chest", "iron-plate", 5, at(3, 0));
    const record = approach("chest", chest, "steal");

    arrive(record);

    assert.equal("retreat", record.mode);
    assert.equal(3, record.carrying!.count);
    assert.equal(2, inventory.get_item_count("iron-plate"));
  });

  it("lets a squirrel look at a chest for one second when it does not steal", () => {
    const [chest, inventory] = field.place_filled("wooden-chest", "iron-plate", 5, at(3, 0));
    const record = approach("chest", chest, "inspect");

    arrive(record);
    assert.equal("inspect", record.mode);
    assert.is_nil(record.destination);
    assert.is_nil(record.arrival_distance);
    assert.equal(defines.command.stop, record.entity.commandable!.command!.type);

    update(record, TICK + 59);
    assert.equal("inspect", record.mode);

    update(record, TICK + 60);
    assert.equal("idle", record.mode);
    assert.equal(5, inventory.get_item_count("iron-plate"));
  });

  it("sends a squirrel home when its target is gone", () => {
    const belt = place_belt(at(3, 0));
    const record = approach("belt", belt, "inspect");
    belt.destroy();

    arrive(record);

    assert_went_home(record);
  });

  it("sends a squirrel home when its target came from a mod that the player removed", () => {
    const belt = place_belt(at(3, 0));
    const record = approach("belt", belt, "inspect");
    record.target!.name = "belt-of-a-removed-mod";
    belt.destroy();

    arrive(record);

    assert_went_home(record);
  });

  it("sends a squirrel home from a target that it can do nothing with", () => {
    const stash = field.place(constants.names.stash, at(3, 0));
    const record = approach("stash", stash, "steal");

    arrive(record);

    assert_went_home(record);
  });
});

function sit_at(target_type: SquirrelTargetType, entity: LuaEntity, intent?: SquirrelIntent): SquirrelRecord {
  const record = spawn_squirrel();
  const changeable: SquirrelInAnyMode = record;
  changeable.mode = "blocking";
  changeable.intent = intent;
  changeable.target = target_ops.serialize_target(entity, target_type, "iron-plate", 1);
  changeable.feeder_nibbles_remaining = 1;
  changeable.blocking_until_tick = TICK + 500;
  changeable.action_due_tick = TICK;
  return record;
}

function assert_steals_with_intent(intent?: SquirrelIntent): void {
  const record = sit_at("belt", place_belt(at(0, 0)), intent);

  update(record);

  assert.equal(3, record.carrying!.count);
}

describe("squirrels.decisions of a squirrel at its target", () => {
  before_each(() => {
    field.set_up();
    field.set_habitat_pressure(0);
  });
  after_each(field.tear_down);

  it("lets it do nothing until its next action is due", () => {
    const record = sit_at("belt", place_belt(at(0, 0)), "steal");

    update(record, TICK - 1);

    assert.equal("blocking", record.mode);
    assert.is_nil(record.carrying);
  });

  it("ends its inspection of a belt", () => {
    const belt = place_belt(at(0, 0));
    const record = sit_at("belt", belt, "inspect");

    update(record);

    assert_went_home(record);
    assert.is_nil(record.carrying);
    assert.is_true(cooldowns.target_is_on_cooldown(belt, TICK));
  });

  it("lets it eat at a feeder", () => {
    const [feeder, inventory] = field.place_filled(constants.names.feeder, constants.names.nut, 5, at(1, 0));
    const record = sit_at("feeder", feeder, "feed");

    update(record);

    assert.equal(4, inventory.get_item_count(constants.names.nut));
    assert_went_home(record);
  });

  it("lets it steal from a belt", () => {
    assert_steals_with_intent("steal");
  });

  it("lets it steal from a belt when it has no intent", () => {
    assert_steals_with_intent(undefined);
  });
});

function spawn_walker(start: [dx: number, dy: number]): SquirrelRecord {
  const record = field.spawn_squirrel(at(start[0], start[1]), HOME);
  // No player is near, and the game loop would remove an ordinary squirrel.
  record.relocated = true;
  record.last_action_tick = -constants.squirrel_action_cooldown;
  return record;
}

/** Waits until the squirrel ends its walk, and checks that it is there without a detour. */
function expect_arrival(
  record: SquirrelRecord,
  walking_mode: SquirrelMode,
  target: LuaEntity,
  on_arrival: (this: void) => void,
): void {
  async(400);
  const latest_tick = record.action_due_tick - constants.squirrel_move_timeout + constants.squirrel_update_interval * 2;
  on_tick(() => {
    if (record.mode !== walking_mode) {
      assert.is_true(position_ops.distance_to_edge(record.entity, target) < 1.7);
      on_arrival();
      done();
    }
    assert.is_true(game.tick <= latest_tick, "the squirrel does not arrive");
  });
}

// The game itself moves the squirrel, and the game loop of the mod updates it.
describe("squirrels.decisions of a squirrel that walks in the game", () => {
  before_each(field.set_up);
  after_each(field.tear_down);

  const STARTS: Record<string, [dx: number, dy: number]> = { east: [8, 0.3], north: [1.2, -8], southwest: [-6, 6] };

  for (const [name, start] of pairs(STARTS)) {
    it(`steals from a chest when it gets there from the ${name}`, () => {
      const [chest, inventory] = field.place_filled("wooden-chest", "iron-plate", 5, at(0, 0));
      const record = spawn_walker(start);
      const target = target_ops.serialize_target(chest, "chest", "iron-plate", 3)!;
      modes.start_target_run(record, record.entity, target, "steal", game.tick);

      expect_arrival(record, "approach", chest, () => {
        assert.equal("retreat", record.mode);
        assert.equal(3, record.carrying!.count);
        assert.equal(2, inventory.get_item_count("iron-plate"));
      });
    });

    it(`eats at a feeder when it gets there from the ${name}`, () => {
      const [feeder] = field.place_filled(constants.names.feeder, constants.names.nut, 5, at(0, 0));
      const record = spawn_walker(start);
      const target = target_ops.serialize_target(feeder, "feeder", constants.names.nut, 1)!;
      modes.start_target_run(record, record.entity, target, "feed", game.tick);

      expect_arrival(record, "approach", feeder, () => {
        assert.equal("blocking", record.mode);
        assert.equal("feed", record.intent);
      });
    });

    it(`sits down on a belt when it gets there from the ${name}`, () => {
      const belt = place_belt(at(0, 0));
      const record = spawn_walker(start);
      const target = target_ops.serialize_target(belt, "belt", "iron-plate", 1)!;
      modes.start_target_run(record, record.entity, target, "inspect", game.tick);

      expect_arrival(record, "approach", belt, () => {
        assert.equal("blocking", record.mode);
        assert.equal(belt, record.belt_ride!.belt.entity);
      });
    });

    it(`puts its loot into a stash when it gets there from the ${name}`, () => {
      const stash = field.place(constants.names.stash, at(0, 0));
      const record = spawn_walker(start);
      stash_ops.register_stash(stash, record.region_x, record.region_y);
      record.carrying = { name: "iron-plate", count: 3, quality: "normal" };
      modes.start_retreat(record, record.entity, game.tick);
      assert.equal(stash, record.target!.entity);

      expect_arrival(record, "retreat", stash, () => {
        assert.is_nil(record.carrying);
        assert.equal(3, stash.get_inventory(defines.inventory.chest)!.get_item_count("iron-plate"));
      });
    });
  }
});

function retreat(): SquirrelRecord {
  const record = spawn_squirrel();
  record.carrying = { name: "iron-plate", count: 3 };
  modes.start_retreat(record, record.entity, TICK - 1);
  return record;
}

function stashed_plates(stash: LuaEntity): uint32 {
  return stash.get_inventory(defines.inventory.chest)!.get_item_count("iron-plate");
}

function plates_on_ground(position: MapPosition): uint32 {
  let total = 0;
  for (const item of field.surface().find_entities_filtered({ name: "item-on-ground", position, radius: 2 })) {
    if (item.stack.name === "iron-plate") total += item.stack.count;
  }
  return total;
}

describe("squirrels.decisions of a squirrel that retreats", () => {
  before_each(field.set_up);
  after_each(field.tear_down);

  it("sends it home after it has put its loot into the stash", () => {
    const record = retreat();
    const stash = record.target!.entity;
    assert.is_true(record.entity.teleport(record.destination!));

    update(record);

    assert.is_nil(record.carrying);
    assert.equal(3, stash.get_inventory(defines.inventory.chest)!.get_item_count("iron-plate"));
    assert_went_home(record);
  });

  it("lets it drop its loot when its time is over far away from the stash", () => {
    const record = retreat();
    const stash = record.target!.entity;

    update(record, record.action_due_tick - 1);
    assert.equal("retreat", record.mode);
    assert.equal(3, record.carrying!.count);

    update(record, record.action_due_tick);

    assert.equal(0, stashed_plates(stash));
    assert.is_nil(record.carrying);
    assert.equal(3, plates_on_ground(at(0, 0)));
    assert_went_home(record);
  });

  it("lets it use the stash from as far away as the game ends its walk", () => {
    const record = retreat();
    const stash = record.target!.entity;
    assert.is_true(record.entity.teleport({ x: stash.position.x + 1, y: stash.position.y }));

    update(record);

    assert.equal(3, stashed_plates(stash));
    assert_went_home(record);
  });

  it("lets it walk on to another stash when its stash is full", () => {
    const record = retreat();
    const full_stash = record.target!.entity;
    full_stash.get_inventory(defines.inventory.chest)!.insert({ name: "copper-plate", count: 10000 });
    const other_stash = field.place(constants.names.stash, at(8, 0));
    stash_ops.register_stash(other_stash, record.region_x, record.region_y);
    assert.is_true(record.entity.teleport(record.destination!));

    update(record);

    assert.equal("retreat", record.mode);
    assert.equal(3, record.carrying!.count);
    assert.equal(0, stashed_plates(other_stash));
    assert.same(other_stash.position, record.destination);
  });

  it("lets it bring the rest to another stash when its stash has room for only a part", () => {
    const record = retreat();
    const stash = record.target!.entity;
    const inventory = stash.get_inventory(defines.inventory.chest)!;
    inventory.insert({ name: "iron-plate", count: 10000 });
    assert.equal(1, inventory.remove({ name: "iron-plate", count: 1 }));
    const other_stash = field.place(constants.names.stash, at(8, 0));
    stash_ops.register_stash(other_stash, record.region_x, record.region_y);
    assert.is_true(record.entity.teleport(record.destination!));

    update(record);
    assert.equal(2, record.carrying!.count);
    decisions.process_idle_decision(record, record.entity, record.next_decision_tick);

    assert.equal("retreat", record.mode);
    assert.same(other_stash.position, record.destination);
  });

  it("lets it rest with its loot when no stash can take it", () => {
    const record = retreat();
    assert.is_true(record.entity.teleport(record.destination!));
    // There is no stash on a surface that does not exist.
    record.surface_index = 9999;

    update(record);

    assert.equal("idle", record.mode);
    assert.equal(3, record.carrying!.count);
  });
});

describe("squirrels.decisions of a fleeing squirrel", () => {
  let record: SquirrelRecord;

  before_each(() => {
    field.set_up();
    field.set_habitat_pressure(0);
  });
  after_each(field.tear_down);

  function spawn_fleeing_squirrel(): void {
    record = spawn_squirrel();
    record.fear_until_tick = TICK + 1000;
    record.fear_position = at(-5, 0);
    flee.start_flee(record, record.entity, TICK, record.fear_position);
    // Only the tests of the due tick wait for it.
    record.action_due_tick = TICK + 500;
  }

  /** With each step of its flight, the squirrel counts one more. */
  function takes_step(tick: uint32): boolean {
    const steps = record.roam_step!;
    decisions.update_fleeing_squirrel(record, record.entity, tick);
    assert.equal("flee", record.mode);
    return record.roam_step === steps + 1;
  }

  it("lets it decide again as soon as its fear is over", () => {
    spawn_fleeing_squirrel();
    record.fear_until_tick = TICK + 2;

    assert.is_false(takes_step(TICK + 1));

    decisions.update_fleeing_squirrel(record, record.entity, TICK + 2);
    assert.equal("roam", record.mode);
  });

  it("lets it take the next step when it arrives", () => {
    spawn_fleeing_squirrel();
    assert.is_false(takes_step(TICK + 1));
    assert.is_true(position_math.distance(record.entity.position, record.destination!) > 1);

    assert.is_true(record.entity.teleport(record.destination!));
    assert.is_true(takes_step(TICK + 1));
  });

  it("lets it take the next step when the step is due", () => {
    spawn_fleeing_squirrel();
    record.action_due_tick = TICK + 5;

    assert.is_false(takes_step(TICK + 4));
    assert.is_true(takes_step(TICK + 5));
  });

  it("lets it take the next step when it makes no progress", () => {
    spawn_fleeing_squirrel();

    assert.is_false(takes_step(TICK + constants.squirrel_flee_no_progress_ticks - 1));
    assert.is_true(takes_step(TICK + constants.squirrel_flee_no_progress_ticks));
  });

  it("leaves it to the update of the flight", () => {
    spawn_fleeing_squirrel();
    record.action_due_tick = TICK;
    const steps = record.roam_step;

    update(record);

    assert.equal("flee", record.mode);
    assert.equal(steps, record.roam_step);
  });

  it("does not touch a squirrel that does not flee", () => {
    spawn_fleeing_squirrel();
    change_mode(record, "roam");
    record.action_due_tick = TICK;
    const destination = record.destination;

    decisions.update_fleeing_squirrel(record, record.entity, TICK + 100);

    assert.equal("roam", record.mode);
    assert.equal(destination, record.destination);
  });
});

describe("squirrels.decisions in the game loop", () => {
  const LOOP_TICK = theft_scene.TICK;

  before_each(theft_scene.set_up);
  after_each(theft_scene.tear_down);

  // The belt is outside the local search radius of a calm or curious squirrel, but close enough for an excursion.
  it("makes an idle squirrel roam towards a belt that it sees from far away", () => {
    const [, record] = theft_scene.spawn_squirrel();
    const home = record.home_position;
    const belt = theft_scene.place("transport-belt", { x: home.x + 16, y: home.y });
    assert.is_true(belt.get_transport_line(LEFT_LINE).insert_at(0.5, { name: "iron-plate", count: 1 }));
    change_mode(record, "idle");
    record.next_decision_tick = LOOP_TICK;

    squirrels_debug.run_jobs(LOOP_TICK);

    assert.equal("roam", record.mode);
    assert.is_not_nil(record.excursion_target);
    assert.equal(belt, record.excursion_target!.entity);
    assert.equal("iron-plate", record.excursion_target!.item_name);
    assert.equal("inspect", record.excursion_intent);
    assert.is_true(record.destination!.x > home.x);
  });

  it("makes a roaming squirrel approach the belt that it set out for", () => {
    const [, record] = theft_scene.spawn_squirrel();
    const { x, y } = theft_scene.BELT_ORIGIN;
    const belt = theft_scene.place("transport-belt", { x: x + 8, y });
    assert.is_true(record.entity.teleport({ x: belt.position.x + 1, y: belt.position.y }));
    assert.is_true(belt.get_transport_line(LEFT_LINE).insert_at(0.5, { name: "iron-plate", count: 1 }));
    change_mode(record, "roam");
    record.action_due_tick = LOOP_TICK + 1;
    excursion.set_excursion_focus(record, target_ops.serialize_target(belt, "belt", "iron-plate", 1), "inspect");

    squirrels_debug.run_jobs(LOOP_TICK);

    assert.equal("approach", record.mode);
    assert.equal("inspect", record.intent);
    assert.equal(belt, record.target!.entity);
    assert.is_true(record.action_due_tick > LOOP_TICK + constants.squirrel_move_timeout);
    assert.is_nil(record.excursion_target);
  });
});
