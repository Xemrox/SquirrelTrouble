// Behavioral tests for scripts/squirrels/state.ts. Exercises the real region
// activity bookkeeping and the state-classification thresholds against live
// region reports so decomposition cannot silently change squirrel mood logic.

import type { LuaEntity, uint32 } from "factorio:runtime";
import { set_up, spawn_forest, surface, tear_down } from "tests.scene";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as state_ops from "../../scripts/squirrels/state";
import type { SquirrelState } from "../../scripts/storage";

const SURFACE_INDEX = 1;
const REGION_X = 41;
const REGION_Y = 41;
const ORIGIN = {
  x: REGION_X * constants.region_tile_span + 4,
  y: REGION_Y * constants.region_tile_span + 4,
};

function fell(felled: LuaEntity[]): void {
  for (const tree of felled) {
    regions.note_tree_loss(surface().index, tree.position, 1, game.tick);
    tree.destroy();
  }
}

describe("squirrels.state submodule", () => {
  before_each(() => {
    set_up(ORIGIN);
  });
  after_each(tear_down);

  it("lazily creates a region activity record with zeroed timers", () => {
    const activity = state_ops.get_region_activity(SURFACE_INDEX, REGION_X, REGION_Y);
    assert.equal(0, activity.last_theft_tick);
    assert.equal(0, activity.grief_until_tick);
    assert.equal(0, activity.last_spawn_tick);
  });

  it("returns the same mutable record on subsequent calls", () => {
    const first = state_ops.get_region_activity(SURFACE_INDEX, REGION_X, REGION_Y);
    first.last_theft_tick = 123;
    const second = state_ops.get_region_activity(SURFACE_INDEX, REGION_X, REGION_Y);
    assert.equal(123, second.last_theft_tick);
  });

  it("returns nil for a missing surface", () => {
    assert.is_nil(state_ops.region_report(9999, REGION_X, REGION_Y, 100, true));
  });

  const VALID_STATES: Record<SquirrelState, true> = {
    calm: true,
    curious: true,
    mischievous: true,
    agitated: true,
    grieving: true,
  };

  it("classifies a forced-recompute region into a valid state with a report", () => {
    const [state, report] = state_ops.squirrel_state_for_region(SURFACE_INDEX, REGION_X, REGION_Y, 100, true);
    assert.is_not_nil(report);
    assert.is_true(VALID_STATES[state]);
  });

  it("prioritizes grieving while the grief timer is in the future", () => {
    state_ops.get_region_activity(SURFACE_INDEX, REGION_X, REGION_Y).grief_until_tick = 500;

    const [state, report] = state_ops.squirrel_state_for_region(SURFACE_INDEX, REGION_X, REGION_Y, 100, true);
    assert.is_not_nil(report);
    assert.equal("grieving", state);
  });

  it("clears to a non-grieving state once the grief timer has passed", () => {
    state_ops.get_region_activity(SURFACE_INDEX, REGION_X, REGION_Y).grief_until_tick = 50;

    const [state] = state_ops.squirrel_state_for_region(SURFACE_INDEX, REGION_X, REGION_Y, 100, true);
    assert.not_equal("grieving", state);
  });
});

describe("squirrels.state of a damaged forest", () => {
  const BELT_ORIGIN = { x: 1360, y: 144 };

  before_each(() => {
    set_up(BELT_ORIGIN);
  });
  after_each(tear_down);

  it("tracks calm, curious, mischievous, agitated, and grieving state selection", () => {
    const trees = spawn_forest(18, BELT_ORIGIN);

    function current_state(): SquirrelState {
      return remote.call(
        constants.mod_name,
        "debug_squirrel_state_at_position",
        surface().index,
        BELT_ORIGIN.x,
        BELT_ORIGIN.y,
      );
    }

    assert.equal("calm", current_state());

    fell([trees[0]!]);
    assert.equal("curious", current_state());

    fell([trees[1]!, trees[2]!, trees[3]!]);
    assert.equal("mischievous", current_state());

    fell([trees[4]!, trees[5]!, trees[6]!, trees[7]!]);
    assert.equal("agitated", current_state());

    const squirrel_id: uint32 | undefined = remote.call(
      constants.mod_name,
      "debug_spawn_squirrel",
      surface().index,
      BELT_ORIGIN.x + 2,
      BELT_ORIGIN.y + 2,
    );

    assert.is_number(squirrel_id);
    assert.is_true(remote.call(constants.mod_name, "debug_kill_squirrel", squirrel_id));
    assert.equal("grieving", current_state());
  });
});
