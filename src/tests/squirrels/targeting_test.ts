// Behavioral tests for scripts/squirrels/targeting.ts. In the first group, a squirrel in a
// forest searches for a target. In the second group, a squirrel in a forest picks a target by
// itself while the game runs. In the third group, it chooses among several real belts, chests,
// and feeders on an empty field.

import type { LuaEntity, MapPosition, uint32 } from "factorio:runtime";
import * as field from "tests.squirrels.field";
import * as theft_scene from "./theft_scene";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as cooldowns from "../../scripts/squirrels/cooldowns";
import * as targeting from "../../scripts/squirrels/targeting";
import type { SquirrelIntent, SquirrelRecord, SquirrelState, SquirrelTarget } from "../../scripts/storage";
import * as scene from "../scene";
import { record_with } from "./records";

const TICK = field.TICK;
const { at, place, place_filled } = field;
const surface = scene.surface;

/** What the debug command returns. */
interface FoundTargets {
  state: SquirrelState;
  local_target?: SquirrelTarget;
  local_intent?: SquirrelIntent;
  excursion_target?: SquirrelTarget;
  excursion_intent?: SquirrelIntent;
  chosen_target?: SquirrelTarget;
}

function spawn_squirrel(position: MapPosition): uint32 {
  return remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, position.x, position.y);
}

function create(name: string, position: MapPosition, direction?: defines.direction): LuaEntity | undefined {
  return scene.track_entity(surface().create_entity({ name, position, direction, force: game.forces.player }));
}

describe("squirrels.targeting search", () => {
  const BELT_ORIGIN = theft_scene.BELT_ORIGIN;

  before_each(() => {
    scene.set_up(BELT_ORIGIN);
  });
  after_each(scene.tear_down);

  it("makes stocked feeders outrank nearby calm belt sitting", () => {
    scene.spawn_forest(18, BELT_ORIGIN);
    const squirrel_id = spawn_squirrel({ x: BELT_ORIGIN.x + 6, y: BELT_ORIGIN.y });
    const belt = create("transport-belt", { x: BELT_ORIGIN.x + 8, y: BELT_ORIGIN.y }, defines.direction.east)!;
    const feeder = create(constants.names.feeder, { x: BELT_ORIGIN.x + 9, y: BELT_ORIGIN.y + 2 })!;

    assert.is_number(squirrel_id);
    assert.is_not_nil(belt);
    assert.is_not_nil(feeder);
    assert.is_true(
      belt.get_transport_line(defines.transport_line.left_line).insert_at(0.25, { name: "iron-plate", count: 1 }),
    );

    const inventory = feeder.get_inventory(defines.inventory.chest)!;
    assert.is_not_nil(inventory);
    assert.equal(
      constants.stocked_feeder_threshold,
      inventory.insert({ name: constants.names.nut, count: constants.stocked_feeder_threshold }),
    );

    const target: FoundTargets = remote.call(constants.mod_name, "debug_get_squirrel_target", squirrel_id);

    assert.equal("calm", target.state);
    assert.is_table(target.local_target);
    assert.equal("feeder", target.local_target!.target_type);
    assert.equal("feed", target.local_intent);
    assert.is_table(target.chosen_target);
    assert.equal("feeder", target.chosen_target!.target_type);
  });

  it("uses excursion targets when interesting belts are outside the squirrel's immediate local radius", () => {
    const trees = scene.spawn_forest(18, BELT_ORIGIN);
    const squirrel_id = spawn_squirrel(BELT_ORIGIN);
    const belt = create("transport-belt", { x: BELT_ORIGIN.x + 18, y: BELT_ORIGIN.y }, defines.direction.east)!;

    assert.is_number(squirrel_id);
    assert.is_not_nil(belt);
    assert.is_true(
      belt.get_transport_line(defines.transport_line.left_line).insert_at(0.25, { name: "iron-plate", count: 1 }),
    );

    const felled = trees[0]!;
    regions.note_tree_loss(surface().index, felled.position, 1, game.tick);
    felled.destroy();

    const target: FoundTargets = remote.call(constants.mod_name, "debug_get_squirrel_target", squirrel_id);

    assert.equal("curious", target.state);
    assert.is_nil(target.local_target);
    assert.is_table(target.excursion_target);
    assert.equal("belt", target.excursion_target!.target_type);
    assert.equal("inspect", target.excursion_intent);
    assert.is_table(target.chosen_target);
    assert.equal("belt", target.chosen_target!.target_type);
  });
});

function place_belt_with(item_name: string, position: MapPosition): LuaEntity {
  const belt = theft_scene.place("transport-belt", position);
  assert.is_true(
    belt.get_transport_line(defines.transport_line.left_line).insert_at(0.5, { name: item_name, count: 1 }),
  );
  return belt;
}

describe("squirrels.targeting in the game loop", () => {
  before_each(theft_scene.set_up);
  after_each(theft_scene.tear_down);

  it("sends a squirrel to science packs, not to stone bricks that are one tile closer", () => {
    scene.spawn_forest(18, theft_scene.BELT_ORIGIN);
    const [, record] = theft_scene.spawn_squirrel();
    // It decides at the next update, before other squirrels come and use the belts.
    record.next_decision_tick = game.tick;
    const start = record.entity.position;
    place_belt_with("stone-brick", { x: start.x, y: start.y - 3 });
    const science = place_belt_with("automation-science-pack", { x: start.x, y: start.y - 4 });

    async(2 * constants.squirrel_update_interval);
    on_tick(() => {
      if (record.mode !== "approach") return;

      assert.equal(science, record.target.entity);
      done();
    });
  });
});

function resident(): SquirrelRecord {
  const coord = regions.position_to_region_coord(field.CENTER);
  return record_with({
    surface_index: surface().index,
    region_x: coord.x,
    region_y: coord.y,
    home_position: at(0, 0),
    last_action_tick: TICK - constants.squirrel_action_cooldown,
  });
}

function belt_at(dx: number, dy: number, item_name?: string): LuaEntity {
  const belt = place("transport-belt", at(dx, dy));
  if (item_name !== undefined) {
    assert.is_true(
      belt.get_transport_line(defines.transport_line.left_line).insert_at(0.5, { name: item_name, count: 1 }),
    );
  }
  return belt;
}

function feeder_at(dx: number, dy: number, nuts: uint32): LuaEntity {
  const [feeder] = place_filled(constants.names.feeder, constants.names.nut, nuts, at(dx, dy));
  return feeder;
}

function local_target(
  record: SquirrelRecord,
  state: SquirrelState,
  pressure?: number,
): LuaMultiReturn<[target: SquirrelTarget | undefined, intent: SquirrelIntent | undefined]> {
  return targeting.find_local_target(record, state, field.report(pressure ?? 0), TICK, at(0, 0));
}

function local_entity(record: SquirrelRecord, state: SquirrelState, pressure?: number): LuaEntity | undefined {
  const [target] = local_target(record, state, pressure);
  return target && target.entity;
}

/** A calm squirrel without habitat pressure. */
function excursion_entity(record: SquirrelRecord): LuaEntity | undefined {
  const [target] = targeting.find_excursion_target(record, "calm", field.report(0), TICK, at(0, 0));
  return target && target.entity;
}

/** For an agitated thief of iron plates. */
function next_belt(record: SquirrelRecord, pressure: number, dx = 0): SquirrelTarget | undefined {
  return targeting.find_nearby_belt_target(
    record,
    "agitated",
    field.report(pressure),
    TICK,
    at(dx, 0),
    "iron-plate",
    "normal",
  );
}

// The squirrel stands at its home, the center of the field.
describe("squirrels.targeting search among several targets", () => {
  before_each(field.set_up);
  after_each(field.tear_down);

  const HIGH = constants.squirrel_chest_pressure_threshold;

  it("prefers the closest belt, then the next one while the first is on cooldown", () => {
    const far = belt_at(-6, 0);
    const near = belt_at(3, 0);
    assert.equal(near, local_entity(resident(), "calm"));

    cooldowns.note_target_cooldown(near, TICK);

    assert.equal(far, local_entity(resident(), "calm"));
  });

  for (const end_type of ["input", "output"] as const) {
    it(`sits on no underground belt, but takes items from it when it sits beside it: ${end_type}`, () => {
      const underground = surface().create_entity({
        name: "underground-belt",
        type: end_type,
        position: at(3, 0),
        force: "player",
      })!;
      const line = underground.get_transport_line(defines.transport_line.left_line);
      assert.is_true(line.insert_at_back({ name: "iron-plate", count: 1 }));

      assert.is_nil(local_entity(resident(), "calm"));
      assert.is_nil(local_entity(resident(), "agitated", HIGH));
      const [excursion] = targeting.find_excursion_target(resident(), "agitated", field.report(HIGH), TICK, at(0, 0));
      assert.is_nil(excursion);

      // The far end of the belt beside it, and the near end of the belt after that.
      assert.equal(underground, next_belt(resident(), HIGH, 1.52)!.entity);
      assert.is_nil(next_belt(resident(), HIGH, 1.48));
    });
  }

  it("does not look at a belt that a stocked feeder protects", () => {
    belt_at(3, 0);
    cooldowns.note_target_cooldown(feeder_at(-5, 0, constants.stocked_feeder_threshold), TICK);

    assert.is_nil(local_entity(resident(), "calm"));
  });

  it("looks in a circle around itself, and farther away only for an excursion", () => {
    const belt = belt_at(9, 9);
    const record = resident();

    assert.is_nil(local_entity(record, "calm"));
    const [target, intent] = targeting.find_excursion_target(record, "calm", field.report(0), TICK, at(0, 0));

    assert.equal(belt, target!.entity);
    assert.equal("inspect", intent);
  });

  it("leaves a target alone that is too far from its home", () => {
    belt_at(3, 0);
    const record = resident();
    // A calm squirrel goes at most 6.5 + 12 tiles from home.
    record.home_position = at(3 - 18.4, 0);
    assert.is_not_nil(local_entity(record, "calm"));

    record.home_position = at(3 - 18.6, 0);
    assert.is_nil(local_entity(record, "calm"));
    assert.is_nil(excursion_entity(record));
  });

  // One nut does not make the feeder stocked, so the feeder protects no belt here.
  it("goes to the closer one of a belt and a feeder, but on an excursion it prefers the feeder", () => {
    const belt = belt_at(-1, 0, "automation-science-pack");
    const far_feeder = feeder_at(-8, 8, 1);
    const record = resident();

    assert.equal(belt, local_entity(record, "calm"));
    assert.equal(far_feeder, excursion_entity(record));

    belt.destroy();
    belt_at(-10, -6, "automation-science-pack");
    const near_feeder = feeder_at(1, 0, 1);

    assert.equal(near_feeder, local_entity(record, "calm"));
  });

  it("prefers a farther feeder with a nut to an empty belt", () => {
    belt_at(-1, 0);
    const feeder = feeder_at(-8, 8, 1);

    assert.equal(feeder, local_entity(resident(), "calm"));
  });

  it("prefers a farther belt with any item to an empty belt", () => {
    belt_at(1, 0);
    const bricks = belt_at(-6, 0, "stone-brick");

    assert.equal(bricks, local_entity(resident(), "calm"));
  });

  it("prefers a farther chest with science packs to a belt with iron plates", () => {
    belt_at(1, 0, "iron-plate");
    const [chest] = place_filled("wooden-chest", "automation-science-pack", 5, at(-9, 0));

    assert.equal(chest, local_entity(resident(), "agitated", HIGH));
  });

  it("prefers a feeder to science packs on a belt, and accepts a longer way to it under habitat pressure", () => {
    const belt = belt_at(1, 0, "automation-science-pack");
    const feeder = feeder_at(-1, 0, 1);
    assert.equal(feeder, local_entity(resident(), "agitated"));

    feeder.destroy();
    const far_feeder = feeder_at(-9, -9, 1);
    assert.equal(belt, local_entity(resident(), "agitated"));
    assert.equal(far_feeder, local_entity(resident(), "agitated", HIGH));

    // A little habitat pressure does not make the longest way worth it.
    far_feeder.destroy();
    const farthest_feeder = feeder_at(-12, -12, 1);
    assert.equal(belt, local_entity(resident(), "agitated", 8));
    assert.equal(farthest_feeder, local_entity(resident(), "agitated", 80));
  });

  it("counts the bonus for the item that it stole last only once", () => {
    belt_at(3, 0, "copper-plate");
    const gears = belt_at(-3, 0, "iron-gear-wheel");
    const record = resident();
    record.last_loot_name = "copper-plate";

    assert.equal(gears, local_entity(record, "calm"));
  });

  it("prefers a farther belt with the item that it stole last", () => {
    belt_at(3, 0, "iron-plate");
    const copper = belt_at(-6, 0, "copper-plate");
    const record = resident();
    record.last_loot_name = "copper-plate";

    assert.equal(copper, local_entity(record, "calm"));
  });

  it("steals from a chest that holds something, and passes by an empty one", () => {
    place("wooden-chest", at(2, 0));
    const [chest] = place_filled("wooden-chest", "iron-plate", 5, at(-4, 0));

    const [target, intent] = local_target(resident(), "agitated", HIGH);

    assert.equal(chest, target!.entity);
    assert.equal("chest", target!.target_type);
    assert.equal(5, target!.count);
    assert.equal("steal", intent);
  });

  it("moves on to the closest belt near it that still has the item it steals", () => {
    belt_at(1, 0, "copper-plate");
    const near = belt_at(3, 0, "iron-plate");
    const far = belt_at(-6, 0, "iron-plate");
    belt_at(9, 0, "iron-plate");

    assert.equal(near, next_belt(resident(), HIGH)!.entity);
    cooldowns.note_target_cooldown(near, TICK);
    assert.equal(far, next_belt(resident(), HIGH)!.entity);
    cooldowns.note_target_cooldown(far, TICK);
    assert.is_nil(next_belt(resident(), HIGH));
  });

  it("moves on to the closest belt in every direction", () => {
    const near = belt_at(-3, 0, "iron-plate");
    belt_at(6, 0, "iron-plate");

    assert.equal(near, next_belt(resident(), HIGH)!.entity);
  });

  it("moves on to a splitter", () => {
    const splitter = place("splitter", at(3, 0));
    const line = splitter.get_transport_line(defines.transport_line.left_line);
    assert.is_true(line.insert_at_back({ name: "iron-plate", count: 1 }));

    assert.equal(splitter, next_belt(resident(), HIGH)!.entity);
  });

  it("remembers on which line of the next belt the item lies", () => {
    const belt = belt_at(3, 0);
    assert.is_true(belt.get_transport_line(2).insert_at(0.5, { name: "iron-plate", count: 1 }));

    const target = next_belt(resident(), HIGH)!;

    assert.equal(belt, target.entity);
    assert.equal(2, target.line_index);
  });

  it("steals from chests only within 40 tiles of its home, but from belts farther away", () => {
    const [chest] = place_filled("wooden-chest", "iron-plate", 5, at(-4, 0));
    const record = resident();
    record.home_position = at(-4 - 39, 0);
    assert.equal(chest, local_entity(record, "agitated", HIGH));

    record.home_position = at(-4 - 41, 0);
    assert.is_nil(local_entity(record, "agitated", HIGH));

    const belt = belt_at(-4, 2, "iron-plate");
    assert.equal(belt, local_entity(record, "agitated", HIGH));
  });

  it("moves on to no belt that is too far from its home", () => {
    belt_at(3, 0, "iron-plate");
    const record = resident();

    // An agitated squirrel goes at most 36 + 8 tiles from home for the next belt.
    record.home_position = at(3 - 43, 0);
    assert.is_not_nil(next_belt(record, 0));
    record.home_position = at(3 - 45, 0);
    assert.is_nil(next_belt(record, 0));
  });

  it("moves on to no belt that a stocked feeder protects", () => {
    belt_at(3, 0, "iron-plate");
    feeder_at(-5, 0, constants.stocked_feeder_threshold);

    assert.is_nil(next_belt(resident(), HIGH));
  });

  it("sits on a splitter", () => {
    const splitter = place("splitter", at(3, 0));

    assert.equal(splitter, local_entity(resident(), "calm"));
  });

  it("steals from a storage chest", () => {
    const [chest] = place_filled("storage-chest", "iron-plate", 5, at(-4, 0));

    assert.equal(chest, local_entity(resident(), "agitated", HIGH));
  });

  it("prefers a belt to a chest with the same item that is equally near", () => {
    const belt = belt_at(4, 0, "iron-plate");
    place_filled("wooden-chest", "iron-plate", 5, at(-4, 0));

    assert.equal(belt, local_entity(resident(), "agitated", HIGH));
  });

  it("passes by an empty belt while it wants to steal", () => {
    belt_at(3, 0);
    const thief = resident();
    assert.is_nil(local_entity(thief, "agitated"));

    thief.last_action_tick = TICK;
    const [target, intent] = local_target(thief, "agitated");
    assert.is_not_nil(target);
    assert.equal("inspect", intent);
  });

  it("prefers an empty belt to a belt with stone bricks that is much farther away", () => {
    const empty = belt_at(1, 0);
    belt_at(-22, 0, "stone-brick");
    const record = resident();
    record.last_action_tick = TICK;

    const [target] = targeting.find_excursion_target(record, "agitated", field.report(0), TICK, at(0, 0));

    assert.equal(empty, target!.entity);
  });

  it("finds nothing on a surface that is gone", () => {
    const record = resident();
    record.surface_index = 9999;

    assert.is_nil(local_entity(record, "calm"));
    assert.is_nil(next_belt(record, HIGH));
  });
});
