// Behavioral tests for scripts/squirrels/roam.ts. Exercises the deterministic
// roam/excursion distance math, the home-distance clamp, and the state-scaled
// idle pause so decomposition cannot silently change wandering behavior.

import type { MapPosition, uint32 } from "factorio:runtime";
import { position as position_math } from "math2d";
import * as field from "./field";
import * as constants from "../../scripts/constants";
import * as roam_ops from "../../scripts/squirrels/roam";
import type { SquirrelRecord, SquirrelState } from "../../scripts/storage";
import { record_with } from "./records";

const HOME = { x: 40, y: -25 };
const FAR_AWAY = 1000;
const STATES: SquirrelState[] = ["calm", "curious", "mischievous", "agitated", "grieving"];

function squirrel(squirrel_id: uint32, roam_step: uint32, state?: SquirrelState): SquirrelRecord {
  const record = record_with({ squirrel_id, roam_step, home_position: HOME });
  if (state !== undefined) record.state = state;
  return record;
}

type ValueOf = (squirrel_id: uint32, roam_step: uint32) => number;

/**
 * Calls check with the lowest and the highest value of each group: first of some steps in a row of one squirrel, for
 * many squirrels, then of some squirrels with neighbouring numbers that do the same step.
 */
function check_groups(
  value_of: ValueOf,
  check: (lowest: number, highest: number, group: string) => void,
  group_size: uint32 = 20,
): void {
  for (const fixed of $range(1, 200)) {
    const steps: number[] = [];
    const squirrels: number[] = [];
    for (const index of $range(1, group_size)) {
      steps.push(value_of(fixed, index));
      squirrels.push(value_of(index, fixed));
    }
    check(math.min(steps[0]!, ...steps), math.max(steps[0]!, ...steps), `steps of squirrel ${fixed}`);
    check(math.min(squirrels[0]!, ...squirrels), math.max(squirrels[0]!, ...squirrels), `squirrels in step ${fixed}`);
  }
}

/** Both short and long distances occur, and none is outside of the limits. */
function assert_varied_distances(distance_of: ValueOf, shortest: number, longest: number): void {
  const quarter = (longest - shortest) / 4;
  check_groups(distance_of, (lowest, highest, group) => {
    assert.is_true(lowest >= shortest && highest <= longest, `${group}: outside of the limits`);
    assert.is_true(lowest < shortest + quarter, `${group}: no short distance`);
    assert.is_true(highest > longest - quarter, `${group}: no long distance`);
  });
}

function roam_distance(squirrel_id: uint32, roam_step: uint32): number {
  return roam_ops.roam_step_distance(squirrel(squirrel_id, roam_step));
}

function excursion_distance(squirrel_id: uint32, roam_step: uint32): number {
  return roam_ops.excursion_step_distance(squirrel(squirrel_id, roam_step), "calm");
}

function calm_pause(squirrel_id: uint32, roam_step: uint32): number {
  return roam_ops.idle_pause_duration(squirrel(squirrel_id, roam_step, "calm"));
}

describe("squirrels.roam submodule", () => {
  it("keeps roam step distance within the configured band", () => {
    for (const id of $range(1, 25)) {
      const distance = roam_ops.roam_step_distance(record_with({ squirrel_id: id, roam_step: id * 3 }));
      assert.is_true(distance >= constants.squirrel_roam_step_min_distance);
      assert.is_true(distance <= constants.squirrel_roam_step_max_distance);
    }
  });

  it("is deterministic for the same squirrel id and roam step", () => {
    const a = roam_ops.roam_step_distance(record_with({ squirrel_id: 7, roam_step: 4 }));
    const b = roam_ops.roam_step_distance(record_with({ squirrel_id: 7, roam_step: 4 }));
    assert.equal(a, b);
  });

  it("pushes excursion distance further for more agitated states", () => {
    const record = record_with({ squirrel_id: 3, roam_step: 2 });
    const calm = roam_ops.excursion_step_distance(record, "calm");
    assert.equal(calm + 0.4, roam_ops.excursion_step_distance(record, "mischievous"));
    assert.equal(calm + 0.75, roam_ops.excursion_step_distance(record, "agitated"));
    assert.equal(calm + 1.25, roam_ops.excursion_step_distance(record, "grieving"));
  });

  it("clamps an unbounded destination back toward home", () => {
    const record = record_with({ squirrel_id: 9, roam_step: 5, home_position: { x: 0, y: 0 } });
    const allowed = 6;
    const destination = roam_ops.bounded_roam_destination(record, undefined, allowed, undefined, "calm");
    const home_distance = position_math.distance(destination, record.home_position);
    assert.is_true(home_distance <= allowed + 0.0001);
  });

  it("aims an excursion toward a preferred target direction", () => {
    const record = record_with({ squirrel_id: 2, roam_step: 1, home_position: { x: 0, y: 0 } });
    // A far preferred target to the east should bias the destination east of home.
    const destination = roam_ops.bounded_roam_destination(
      record,
      undefined,
      constants.squirrel_home_wander_distance,
      { x: 100, y: 0 },
      "calm",
    );
    assert.is_true(destination.x > 0);
  });

  it("scales the idle pause by mood, calmer squirrels resting longest", () => {
    const base = record_with({ squirrel_id: 4, roam_step: 6 });
    function pause(state: SquirrelState): uint32 {
      base.state = state;
      return roam_ops.idle_pause_duration(base);
    }
    assert.is_true(pause("calm") > pause("curious"));
    assert.is_true(pause("curious") > pause("mischievous"));
    assert.is_true(pause("mischievous") > pause("agitated"));
  });

  it("rests like a calm squirrel before its first state is known", () => {
    assert.equal(roam_ops.idle_pause_duration(squirrel(4, 6, "calm")), roam_ops.idle_pause_duration(squirrel(4, 6)));
  });

  it("rests like before its first step when an old save has not counted its steps", () => {
    const old_record = record_with({ squirrel_id: 4, state: "calm" });
    assert.equal(roam_ops.idle_pause_duration(squirrel(4, 0, "calm")), roam_ops.idle_pause_duration(old_record));
  });

  it("mixes short and long roam steps within the limits", () => {
    assert_varied_distances(
      roam_distance,
      constants.squirrel_roam_step_min_distance,
      constants.squirrel_roam_step_max_distance,
    );
  });

  it("mixes short and long excursion steps within the limits", () => {
    assert_varied_distances(
      excursion_distance,
      constants.squirrel_excursion_step_min_distance,
      constants.squirrel_excursion_step_max_distance,
    );
  });

  it("roams in all directions", () => {
    const axes: ("x" | "y")[] = ["x", "y"];
    for (const axis of axes) {
      check_groups(
        (squirrel_id, roam_step) => {
          const record = squirrel(squirrel_id, roam_step);
          const destination = roam_ops.bounded_roam_destination(record, undefined, FAR_AWAY, undefined, "calm");
          return (destination[axis] - HOME[axis]) / position_math.distance(destination, HOME);
        },
        (lowest, highest, group) => {
          assert.is_true(lowest < -0.5 && highest > 0.5, `${group}: only one direction on ${axis}`);
        },
      );
    }
  });

  it("walks roughly towards a target, sometimes left and sometimes right of the straight line", () => {
    const target = { x: HOME.x + 100, y: HOME.y };
    check_groups(
      (squirrel_id, roam_step) => {
        const record = squirrel(squirrel_id, roam_step);
        const destination = roam_ops.bounded_roam_destination(record, undefined, FAR_AWAY, target, "calm");
        const sideways = destination.y - HOME.y;
        assert.is_true(destination.x - HOME.x > math.abs(sideways), "not towards the target");
        return sideways;
      },
      (lowest, highest, group) => {
        assert.is_true(lowest < 0 && highest > 0, `${group}: always on the same side`);
      },
    );
  });

  it("varies the pause without leaving the limits", () => {
    const limit_ratio = constants.squirrel_idle_pause_max / constants.squirrel_idle_pause_min;
    check_groups(
      calm_pause,
      (shortest, longest, group) => {
        assert.is_true(shortest >= constants.squirrel_idle_pause_min, `${group}: pause too short`);
        assert.is_true(longest / shortest <= limit_ratio, `${group}: pauses too different`);
        assert.is_true(longest / shortest > (1 + limit_ratio) / 2, `${group}: pauses too similar`);
      },
      100,
    );
  });

  it("lets only an upset squirrel leave before the shortest normal pause ends", () => {
    for (const state of STATES) {
      const upset = state === "agitated" || state === "grieving";
      let shortest = math.huge;
      let longest = 0;
      for (const roam_step of $range(1, 400)) {
        const pause = roam_ops.idle_pause_duration(squirrel(1, roam_step, state));
        shortest = math.min(shortest, pause);
        longest = math.max(longest, pause);
      }
      assert.equal(upset, shortest < constants.squirrel_idle_pause_min, state);
      assert.equal(!upset, longest > constants.squirrel_idle_pause_max, state);
    }
  });

  describe("far from home", () => {
    before_each(field.set_up);
    after_each(field.tear_down);

    const SIDES: Record<string, MapPosition> = {
      east: { x: 20, y: 0 },
      west: { x: -20, y: 0 },
      south: { x: 0, y: 20 },
      north: { x: 0, y: -20 },
    };
    for (const [side, offset] of pairs(SIDES)) {
      it(`walks back to the ${side} edge of the area around its home`, () => {
        const home = field.CENTER;
        const limit = constants.squirrel_home_wander_distance;
        const record = field.spawn_squirrel(field.at(offset.x, offset.y), home);

        const destination = roam_ops.bounded_roam_destination(record, record.entity, limit, undefined, "calm");

        const edge = { x: home.x + (offset.x * limit) / 20, y: home.y + (offset.y * limit) / 20 };
        assert.is_true(math.abs(position_math.distance(destination, home) - limit) < 0.01);
        assert.is_true(position_math.distance(destination, edge) < limit / 2);
      });
    }
  });
});
