// Behavioral tests for scripts/squirrels/intent.ts: how far a squirrel goes and looks in each
// state, and what it may do with a target.

import type { LuaEntity, uint32 } from "factorio:runtime";
import { fill_region_with_forest, set_up, spawn_forest, surface, tear_down, track_entity } from "../scene";
import * as field from "./field";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as intent from "../../scripts/squirrels/intent";
import type { SquirrelIntent, SquirrelState, SquirrelTargetType } from "../../scripts/storage";

/** What `debug_get_squirrel_target` returns, as far as these tests read it. */
type TargetReport = {
  state: SquirrelState;
  local_target?: { target_type: SquirrelTargetType } | undefined;
  local_intent?: SquirrelIntent | undefined;
  chosen_target?: { target_type: SquirrelTargetType } | undefined;
};

const BELT_ORIGIN = { x: 1360, y: 144 };
const CHEST_ORIGIN = { x: 1424, y: 144 };

function spawn_squirrel_at(x: number, y: number): uint32 {
  return remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, x, y)!;
}

function get_target(squirrel_id: uint32): TargetReport {
  return remote.call(constants.mod_name, "debug_get_squirrel_target", squirrel_id)!;
}

function place_belt(x: number, y: number): LuaEntity {
  const belt = track_entity(
    surface().create_entity({
      name: "transport-belt",
      position: { x, y },
      direction: defines.direction.east,
      force: "player",
    }),
  );
  assert.is_not_nil(belt);
  return belt!;
}

function put_plate(belt: LuaEntity): void {
  const line = belt.get_transport_line(defines.transport_line.left_line);
  assert.is_true(line.insert_at(0.25, { name: "iron-plate", count: 1 }));
}

describe("squirrels.intent", () => {
  before_each(() => {
    set_up(BELT_ORIGIN, CHEST_ORIGIN);
  });
  after_each(tear_down);

  it("lets calm squirrels inspect nearby belts in healthy forest-edge areas", () => {
    spawn_forest(18, BELT_ORIGIN);
    const squirrel_id = spawn_squirrel_at(BELT_ORIGIN.x + 6, BELT_ORIGIN.y);
    const belt = place_belt(BELT_ORIGIN.x + 8, BELT_ORIGIN.y);

    assert.is_number(squirrel_id);
    put_plate(belt);

    const target = get_target(squirrel_id);

    assert.equal("calm", target.state);
    assert.is_table(target.local_target);
    assert.equal("belt", target.local_target!.target_type);
    assert.equal("inspect", target.local_intent);
    assert.is_table(target.chosen_target);
    assert.equal("belt", target.chosen_target!.target_type);
  });

  it("lets curious squirrels inspect nearby belts once they have ranged to the forest edge", () => {
    const trees = spawn_forest(18, BELT_ORIGIN);
    const squirrel_id = spawn_squirrel_at(BELT_ORIGIN.x + 6, BELT_ORIGIN.y);
    const belt = place_belt(BELT_ORIGIN.x + 8, BELT_ORIGIN.y);

    assert.is_number(squirrel_id);
    put_plate(belt);

    regions.note_tree_loss(surface().index, trees[0]!.position, 1, game.tick);
    trees[0]!.destroy();

    const target = get_target(squirrel_id);

    assert.equal("curious", target.state);
    assert.is_table(target.local_target);
    assert.equal("belt", target.local_target!.target_type);
    assert.equal("inspect", target.local_intent);
    assert.is_table(target.chosen_target);
    assert.equal("belt", target.chosen_target!.target_type);
  });

  it("lets belts become steal targets before chest theft unlocks", () => {
    const coord = regions.position_to_region_coord(CHEST_ORIGIN);
    const trees = fill_region_with_forest(coord.x, coord.y, 8);
    const squirrel_id = spawn_squirrel_at(CHEST_ORIGIN.x, CHEST_ORIGIN.y);
    const belt = place_belt(CHEST_ORIGIN.x + 6, CHEST_ORIGIN.y);
    const chest = track_entity(
      surface().create_entity({
        name: "wooden-chest",
        position: { x: CHEST_ORIGIN.x + 8, y: CHEST_ORIGIN.y },
        force: "player",
      }),
    );
    const inventory = chest!.get_inventory(defines.inventory.chest)!;

    put_plate(belt);
    inventory.insert({ name: "iron-gear-wheel", count: 80 });

    let pressure = 0;
    for (const tree of trees) {
      regions.note_tree_loss(surface().index, tree.position, 1, game.tick);
      tree.destroy();
      pressure = regions.get_region_report_at_position(surface(), CHEST_ORIGIN, { fresh: true }).habitat_pressure;

      if (pressure >= constants.squirrel_mischief_pressure && pressure < constants.squirrel_chest_pressure_threshold) {
        break;
      }
    }

    assert.is_true(pressure >= constants.squirrel_mischief_pressure);
    assert.is_true(pressure < constants.squirrel_chest_pressure_threshold);
    assert.equal(
      "mischievous",
      remote.call(
        constants.mod_name,
        "debug_squirrel_state_at_position",
        surface().index,
        CHEST_ORIGIN.x,
        CHEST_ORIGIN.y,
      ),
    );

    const target = get_target(squirrel_id);

    assert.is_table(target.local_target);
    assert.equal("belt", target.local_target!.target_type);
    assert.equal("steal", target.local_intent);
    assert.equal("belt", target.chosen_target!.target_type);
  });
});

describe("squirrels.intent rules", () => {
  const MANY = constants.squirrel_chest_pressure_threshold;
  const FEW = MANY - 1;

  it("lets a squirrel go farther from home and look farther the more upset it is", () => {
    const expected: Record<SquirrelState, { wander: number; look: number }> = {
      calm: { wander: 6.5, look: 12 },
      curious: { wander: 12, look: 14 },
      mischievous: { wander: 24, look: 18 },
      agitated: { wander: 36, look: 22 },
      grieving: { wander: 42, look: 26 },
    };
    for (const [state, { wander, look }] of pairs(expected)) {
      assert.equal(wander, intent.state_wander_distance(state, undefined), state);
      assert.equal(look, intent.state_local_target_radius(state), state);
    }
  });

  it("adds up to 6 tiles to the wander distance under habitat pressure", () => {
    assert.equal(6.5 + 2, intent.state_wander_distance("calm", field.report(60)));
    assert.equal(6.5 + 6, intent.state_wander_distance("calm", field.report(210)));
  });

  const ROWS: [
    state: SquirrelState,
    target_type: SquirrelTargetType,
    pressure: number,
    theft_available: boolean,
    expected: SquirrelIntent | undefined,
  ][] = [
    ["calm", "feeder", 0, true, "feed"],
    ["grieving", "feeder", MANY, true, "feed"],
    ["calm", "belt", MANY, true, "inspect"],
    ["curious", "belt", MANY, true, "inspect"],
    ["calm", "chest", MANY, true, undefined],
    ["curious", "chest", MANY, true, undefined],
    ["agitated", "belt", 0, true, "steal"],
    ["grieving", "belt", 0, true, "steal"],
    ["mischievous", "chest", MANY, true, "steal"],
    ["grieving", "chest", MANY + 10, true, "steal"],
    ["grieving", "chest", FEW, true, undefined],
    ["grieving", "belt", MANY, false, "inspect"],
    ["grieving", "chest", MANY, false, undefined],
  ];
  for (const [state, target_type, pressure, theft_available, expected] of ROWS) {
    const waiting = theft_available ? "" : " while theft must wait";
    it(`answers ${expected ?? "nothing"} for a ${state} squirrel at a ${target_type} with pressure ${pressure}${waiting}`, () => {
      assert.equal(expected, intent.local_target_intent(state, field.report(pressure), target_type, theft_available));
    });
  }
});
