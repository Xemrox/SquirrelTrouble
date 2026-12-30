// Behavioral tests for scripts/squirrels/cooldowns.ts: how long squirrels leave a target alone,
// and how long a squirrel and its region wait after a theft.

import type { int32, LuaEntity, uint64 } from "factorio:runtime";
import * as constants from "../../scripts/constants";
import * as cooldowns from "../../scripts/squirrels/cooldowns";
import type { SquirrelRecord } from "../../scripts/storage";
import { set_up, tear_down } from "../scene";
import { record_with } from "./records";

const TICK = 100000;

function entity_with(unit_number: uint64): LuaEntity {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the key of a target needs only this field
  return { unit_number } as LuaEntity;
}

function squirrel_in_region(region_x: int32): SquirrelRecord {
  return record_with({ surface_index: 1, region_x, region_y: 7, last_action_tick: 0 });
}

describe("squirrels.cooldowns", () => {
  // These tests need no place, only the storage reset.
  before_each(() => {
    set_up();
  });
  after_each(tear_down);

  it("puts only the noted target on cooldown", () => {
    const first = entity_with(901);
    const second = entity_with(902);
    cooldowns.note_target_cooldown(first, TICK);

    assert.is_true(cooldowns.target_is_on_cooldown(first, TICK + constants.squirrel_target_cooldown - 1));
    assert.is_false(cooldowns.target_is_on_cooldown(first, TICK + constants.squirrel_target_cooldown));
    assert.is_falsy(cooldowns.target_is_on_cooldown(second, TICK));
  });

  it("forgets a target when its cooldown is over", () => {
    cooldowns.note_target_cooldown(entity_with(901), TICK);
    cooldowns.note_target_cooldown(entity_with(902), TICK + 1);

    cooldowns.forget_expired_targets(TICK + constants.squirrel_target_cooldown);

    const expected = new LuaMap<string, number>();
    expected.set("902", TICK + 1 + constants.squirrel_target_cooldown);
    assert.same(expected, storage.squirrel_target_cooldowns);
  });

  it("lets a squirrel steal again after its own cooldown", () => {
    const thief = squirrel_in_region(3);
    assert.is_true(cooldowns.theft_is_available(thief, TICK));

    cooldowns.note_theft(thief, TICK);

    assert.is_false(cooldowns.theft_is_available(thief, TICK + constants.squirrel_action_cooldown - 1));
    assert.is_true(cooldowns.theft_is_available(thief, TICK + constants.squirrel_action_cooldown));
  });

  it("lets the other squirrels of the region steal after the shorter region cooldown", () => {
    cooldowns.note_theft(squirrel_in_region(3), TICK);
    const neighbour = squirrel_in_region(3);

    assert.is_false(cooldowns.theft_is_available(neighbour, TICK + constants.squirrel_region_action_cooldown - 1));
    assert.is_true(cooldowns.theft_is_available(neighbour, TICK + constants.squirrel_region_action_cooldown));
  });

  it("does not make squirrels of other regions wait", () => {
    cooldowns.note_theft(squirrel_in_region(3), TICK);

    assert.is_true(cooldowns.theft_is_available(squirrel_in_region(4), TICK));
  });
});
