// Behavioral tests for scripts/squirrels/debug.ts. Most tests call the debug
// functions of the squirrels package on real squirrels, belts and stashes.
// The rest replace a function of another module for one test, to control
// what the squirrel finds or to reach a failure that never happens otherwise.

import type { LuaEntity, LuaForce, LuaSurface, MapPosition, uint32 } from "factorio:runtime";
import * as constants from "../../scripts/constants";
import type { RegionReport } from "../../scripts/regions/module";
import type { SquirrelDebugReport, SquirrelDebugTarget, SquirrelTargetReport } from "../../scripts/squirrels/debug";
import * as item_choice from "../../scripts/squirrels/item_choice";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as population from "../../scripts/squirrels/population";
import * as state_ops from "../../scripts/squirrels/state";
import * as targeting from "../../scripts/squirrels/targeting";
import type { SquirrelSnapshot } from "../../scripts/squirrels/view";
import type { SquirrelIntent, SquirrelRecord, SquirrelState, SquirrelTarget } from "../../scripts/storage";
import * as scene from "../scene";

const ORIGIN: MapPosition = { x: -5200, y: 5200 };
const REGION_X = -82;
const REGION_Y = 81;
const BELT_POSITION: MapPosition = { x: -5189.5, y: 5200.5 };
// No surface has these indexes: one is below and one is above every real index.
const LOWER_SURFACE_INDEX = 0;
const OTHER_SURFACE_INDEX = 9999;
const TICK = 100000;
// A region without trees has a high habitat pressure once it is recomputed. Before that it is "calm".
const TREELESS_STATE = "mischievous";
const BELT_NAMES = ["transport-belt", "underground-belt", "splitter"];
const surface = scene.surface;

// Without `this: void`, a replacement gets its arguments shifted by one.
type FindTarget = (
  this: void,
  record: SquirrelRecord,
  state: SquirrelState,
  report: RegionReport | undefined,
  tick: uint32,
  origin_position: MapPosition,
) => LuaMultiReturn<[target: SquirrelTarget | undefined, intent: SquirrelIntent | undefined]>;
type ForceOnBelt = (
  this: void,
  surface_index: uint32,
  squirrel_id: uint32,
  position: MapPosition,
  tick?: uint32,
) => SquirrelSnapshot | undefined;

function create_entity(name: string, position: MapPosition, force = "player"): LuaEntity {
  const entity = surface().create_entity({ name, position, force, direction: defines.direction.east });
  assert.is_not_nil(entity);
  return entity!;
}

function create_belt(name = "transport-belt", items: { name: string; count: uint32 }[] = []): LuaEntity {
  const belt = create_entity(name, BELT_POSITION);
  items.forEach((stack, line_index) => {
    const line = line_index === 0 ? defines.transport_line.left_line : defines.transport_line.right_line;
    for (const slot of $range(1, stack.count)) {
      assert.is_true(belt.get_transport_line(line).insert_at((slot - 1) * 0.25, { name: stack.name, count: 1 }));
    }
  });
  return belt;
}

function belt_item_count(belt: LuaEntity, item_name: string): uint32 {
  let count = 0;
  for (const line_index of $range(1, belt.get_max_transport_line_index())) {
    count += belt.get_transport_line(line_index).get_item_count(item_name);
  }
  return count;
}

function record_of(squirrel_id: uint32 | undefined): SquirrelRecord {
  const record = storage.squirrels.get(squirrel_id!);
  assert.is_not_nil(record);
  return record!;
}

function spawn_squirrel(tick: uint32 = TICK): LuaMultiReturn<[squirrel_id: uint32, record: SquirrelRecord]> {
  const squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, ORIGIN, tick);
  const record = record_of(squirrel_id);
  return $multi(squirrel_id!, record);
}

function let_steal(record: SquirrelRecord): void {
  record.last_action_tick = -TICK;
  state_ops.get_region_activity(surface().index, REGION_X, REGION_Y).last_theft_tick = -TICK;
}

function assert_near(expected: number, actual: number): void {
  assert.is_true(math.abs(expected - actual) < 0.01, `expected ${expected}, got ${actual}`);
}

function position_of(entity: LuaEntity): MapPosition {
  return { x: entity.position.x, y: entity.position.y };
}

function squirrel_ids(report: SquirrelDebugReport): uint32[] {
  return report.squirrels.map((squirrel) => squirrel.squirrel_id);
}

function stash_ids(report: SquirrelDebugReport): uint32[] {
  return report.stashes.map((stash) => stash.stash_id);
}

function add_stash(surface_index: uint32, stash_id: uint32, offset: number): LuaEntity {
  const position = { x: ORIGIN.x + offset + 0.5, y: ORIGIN.y + 10.5 };
  const entity = create_entity(constants.names.stash, position, "neutral");
  const stashes = storage.squirrel_stashes.get(surface_index) ?? new LuaMap();
  storage.squirrel_stashes.set(surface_index, stashes);
  stashes.set(stash_id, { stash_id, entity, surface_index, region_x: 3, region_y: 4, position });
  return entity;
}

describe("squirrels.debug", () => {
  let restore_functions: ((this: void) => void)[] = [];

  /** Until the end of the test. */
  function replace_target_searches(find_local_target: FindTarget, find_excursion_target: FindTarget): void {
    const changeable: { find_local_target: FindTarget; find_excursion_target: FindTarget } = targeting;
    const real_local = changeable.find_local_target;
    const real_excursion = changeable.find_excursion_target;
    restore_functions.push(() => {
      changeable.find_local_target = real_local;
      changeable.find_excursion_target = real_excursion;
    });
    changeable.find_local_target = find_local_target;
    changeable.find_excursion_target = find_excursion_target;
  }

  function report_targets(
    local_target: SquirrelTarget | undefined,
    excursion_target: SquirrelTarget | undefined,
  ): SquirrelTargetReport | undefined {
    const [squirrel_id] = spawn_squirrel();
    replace_target_searches(
      () => $multi(local_target, local_target && "steal"),
      () => $multi(excursion_target, excursion_target && "inspect"),
    );
    return squirrels_debug.debug_target_for_squirrel(squirrel_id, TICK);
  }

  function log_ticks(): uint32[] {
    const ticks: uint32[] = [];
    const changeable: { run_jobs: (this: void, tick: uint32) => void } = squirrels_debug;
    const real_run_jobs = changeable.run_jobs;
    restore_functions.push(() => {
      changeable.run_jobs = real_run_jobs;
    });
    changeable.run_jobs = (tick) => {
      ticks.push(tick);
    };
    return ticks;
  }

  after_each(() => {
    for (const restore of restore_functions) restore();
    restore_functions = [];
  });

  before_each(() => {
    scene.set_up(ORIGIN);
  });
  after_each(scene.tear_down);

  describe("debug_spawn_squirrel", () => {
    it("spawns a recorded squirrel at a free position", () => {
      const squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, ORIGIN, TICK);

      const record = record_of(squirrel_id);
      assert.equal(constants.names.squirrel, record.entity.name);
      assert.equal(constants.squirrel_force_name, record.entity.force.name);
      assert.same(ORIGIN, position_of(record.entity));
      assert.same(ORIGIN, record.home_position);
      assert.equal(REGION_X, record.region_x);
      assert.equal(REGION_Y, record.region_y);
      assert.equal(TICK, record.next_decision_tick);
    });

    it("uses the current tick by default", () => {
      const squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, ORIGIN);

      assert.equal(game.tick, record_of(squirrel_id).next_decision_tick);
    });

    it("moves aside when the position is blocked", () => {
      create_entity("wooden-chest", { x: ORIGIN.x + 0.5, y: ORIGIN.y + 0.5 });
      const blocked = { x: ORIGIN.x + 0.5, y: ORIGIN.y + 0.5 };

      const squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, blocked, TICK);

      const entity = record_of(squirrel_id).entity;
      const dx = entity.position.x - blocked.x;
      const dy = entity.position.y - blocked.y;
      const distance = math.sqrt(dx * dx + dy * dy);
      assert.is_true(distance > 0.3 && distance < 2);
    });

    it("spawns nothing on a surface that does not exist", () => {
      assert.is_nil(squirrels_debug.debug_spawn_squirrel(OTHER_SURFACE_INDEX, ORIGIN, TICK));
      assert.same({}, storage.squirrels);
    });
  });

  describe("debug_clear_surface", () => {
    it("removes only the squirrels of the given surface", () => {
      const [first_id, first] = spawn_squirrel();
      const [second_id, second] = spawn_squirrel();
      const [lower_id, lower] = spawn_squirrel();
      lower.surface_index = LOWER_SURFACE_INDEX;
      const [other_id, other] = spawn_squirrel();
      other.surface_index = OTHER_SURFACE_INDEX;
      const first_entity = first.entity;
      const second_entity = second.entity;

      assert.equal(2, squirrels_debug.debug_clear_surface(surface().index));

      assert.is_false(first_entity.valid);
      assert.is_false(second_entity.valid);
      assert.is_nil(storage.squirrels.get(first_id));
      assert.is_nil(storage.squirrels.get(second_id));
      assert.is_true(record_of(lower_id).entity.valid);
      assert.is_true(record_of(other_id).entity.valid);
    });

    it("removes the squirrels of all surfaces when no surface is given", () => {
      spawn_squirrel();
      const [, other] = spawn_squirrel();
      other.surface_index = OTHER_SURFACE_INDEX;

      assert.equal(2, squirrels_debug.debug_clear_surface());
      assert.same({}, storage.squirrels);
    });

    it("removes the record of a vanished squirrel without counting it", () => {
      const [, record] = spawn_squirrel();
      record.entity.destroy();

      assert.equal(0, squirrels_debug.debug_clear_surface(surface().index));
      assert.same({}, storage.squirrels);
    });
  });

  describe("debug_force_belt_sit", () => {
    it("puts the squirrel on the belt to inspect it", () => {
      create_belt();
      const [squirrel_id, record] = spawn_squirrel();

      const snapshot = squirrels_debug.debug_force_belt_sit(surface().index, squirrel_id, BELT_POSITION, TICK)!;

      assert.equal(squirrel_id, snapshot.squirrel_id);
      assert.equal("blocking", snapshot.mode);
      assert.equal("inspect", snapshot.intent);
      assert.is_true(snapshot.belt_riding);
      assert.equal(constants.names.squirrel_sitting, snapshot.entity_name);
      // The game advances a new item by one tick.
      assert_near(BELT_POSITION.x - 0.35 + 0.03, snapshot.position.x);
      assert_near(BELT_POSITION.y - 0.234, snapshot.position.y);
      assert.equal(1, squirrels_debug.debug_blocked_place_count(surface().index, BELT_POSITION));
      assert.equal(TICK + constants.squirrel_belt_inspect_duration, record.blocking_until_tick);
    });

    it("uses the current tick by default", () => {
      create_belt();
      const [squirrel_id, record] = spawn_squirrel();

      squirrels_debug.debug_force_belt_sit(surface().index, squirrel_id, BELT_POSITION);

      assert.equal(game.tick + constants.squirrel_belt_inspect_duration, record.blocking_until_tick);
    });

    it("inspects the item that the squirrel stole last", () => {
      create_belt("transport-belt", [
        { name: "iron-plate", count: 1 },
        { name: "copper-plate", count: 1 },
      ]);

      for (const item_name of ["iron-plate", "copper-plate"]) {
        const [squirrel_id, record] = spawn_squirrel();
        record.last_loot_name = item_name;
        squirrels_debug.debug_force_belt_sit(surface().index, squirrel_id, BELT_POSITION, TICK);
        assert.equal(item_name, record.target!.item_name);
      }
    });
  });

  describe("debug_force_single_belt_grab", () => {
    it("takes the items from the belt and stays on it", () => {
      const belt = create_belt("transport-belt", [{ name: "iron-plate", count: 3 }]);
      const [squirrel_id, record] = spawn_squirrel();
      let_steal(record);

      const snapshot = squirrels_debug.debug_force_single_belt_grab(surface().index, squirrel_id, BELT_POSITION, TICK)!;

      assert.equal(squirrel_id, snapshot.squirrel_id);
      assert.same({ name: "iron-plate", count: 3 }, snapshot.carrying);
      assert.is_true(snapshot.render_sprite);
      assert.equal(0, belt_item_count(belt, "iron-plate"));
      assert.equal("blocking", snapshot.mode);
      assert.equal("steal", snapshot.intent);
      assert.is_true(snapshot.belt_riding);
      // On the item that lay the farthest from the end of the belt.
      assert_near(BELT_POSITION.x, snapshot.position.x);
      assert_near(BELT_POSITION.y - 0.234, snapshot.position.y);
      assert.equal(TICK, record.last_action_tick);
      assert.equal(TICK + constants.squirrel_belt_block_duration, record.blocking_until_tick);
    });

    it("uses the current tick by default", () => {
      create_belt("transport-belt", [{ name: "iron-plate", count: 3 }]);
      const [squirrel_id, record] = spawn_squirrel();
      let_steal(record);

      squirrels_debug.debug_force_single_belt_grab(surface().index, squirrel_id, BELT_POSITION);

      assert.equal(game.tick, record.last_action_tick);
    });

    it("takes the item that the squirrel stole last", () => {
      create_belt("transport-belt", [
        { name: "iron-plate", count: 1 },
        { name: "copper-plate", count: 1 },
      ]);

      for (const item_name of ["copper-plate", "iron-plate"]) {
        const [squirrel_id, record] = spawn_squirrel();
        let_steal(record);
        record.last_loot_name = item_name;
        const snapshot = squirrels_debug.debug_force_single_belt_grab(
          surface().index,
          squirrel_id,
          BELT_POSITION,
          TICK,
        )!;
        assert.equal(item_name, snapshot.carrying!.name);
      }
    });

    it("does nothing on an empty belt", () => {
      create_belt();
      const [squirrel_id, record] = spawn_squirrel();

      assert.is_nil(squirrels_debug.debug_force_single_belt_grab(surface().index, squirrel_id, BELT_POSITION, TICK));
      assert.equal("idle", record.mode);
      assert.equal(0, squirrels_debug.debug_blocked_place_count(surface().index, BELT_POSITION));
    });
  });

  const BELT_COMMANDS: { name: string; force_on_belt: ForceOnBelt }[] = [
    { name: "debug_force_belt_sit", force_on_belt: squirrels_debug.debug_force_belt_sit },
    { name: "debug_force_single_belt_grab", force_on_belt: squirrels_debug.debug_force_single_belt_grab },
  ];
  for (const { name, force_on_belt } of BELT_COMMANDS) {
    describe(`${name} on any belt`, () => {
      for (const belt_name of BELT_NAMES) {
        it(`works on this belt type: ${belt_name}`, () => {
          const belt = create_belt(belt_name, [{ name: "iron-plate", count: 2 }]);
          const [squirrel_id, record] = spawn_squirrel();
          let_steal(record);

          const snapshot = force_on_belt(surface().index, squirrel_id, belt.position, TICK)!;

          assert.is_true(snapshot.belt_riding);
          assert.equal(belt, record.target!.entity);
        });
      }

      it("returns nil without a surface, a squirrel or a belt", () => {
        create_belt("transport-belt", [{ name: "iron-plate", count: 1 }]);
        const beside = { x: BELT_POSITION.x, y: BELT_POSITION.y + 4 };
        create_entity("wooden-chest", beside);
        const [squirrel_id, record] = spawn_squirrel();
        let_steal(record);
        const index = surface().index;

        assert.is_nil(force_on_belt(OTHER_SURFACE_INDEX, squirrel_id, BELT_POSITION, TICK));
        assert.is_nil(force_on_belt(index, squirrel_id + 1, BELT_POSITION, TICK));
        assert.is_nil(force_on_belt(index, squirrel_id, beside, TICK));
        assert.equal("idle", record.mode);

        record.entity.destroy();
        assert.is_nil(force_on_belt(index, squirrel_id, BELT_POSITION, TICK));
      });
    });
  }

  describe("debug_blocked_place_count", () => {
    for (const belt_name of BELT_NAMES) {
      it(`counts the blocking squirrels on this belt type: ${belt_name}`, () => {
        const belt = create_belt(belt_name);
        assert.equal(0, squirrels_debug.debug_blocked_place_count(surface().index, belt.position));

        for (const expected of $range(1, 2)) {
          const [squirrel_id] = spawn_squirrel();
          squirrels_debug.debug_force_belt_sit(surface().index, squirrel_id, belt.position, TICK);
          assert.equal(expected, squirrels_debug.debug_blocked_place_count(surface().index, belt.position));
        }
      });
    }

    it("is zero without a surface or a belt", () => {
      create_entity("wooden-chest", BELT_POSITION);

      assert.equal(0, squirrels_debug.debug_blocked_place_count(OTHER_SURFACE_INDEX, BELT_POSITION));
      assert.equal(0, squirrels_debug.debug_blocked_place_count(surface().index, BELT_POSITION));
    });
  });

  describe("debug_report", () => {
    it("describes an idle squirrel", () => {
      const [squirrel_id, record] = spawn_squirrel();
      record.home_position = { x: ORIGIN.x + 7, y: ORIGIN.y - 5 };

      assert.same(
        {
          tick: TICK,
          stashes: [],
          squirrels: [
            {
              squirrel_id,
              entity_name: constants.names.squirrel,
              state: "calm",
              mode: "idle",
              region_x: REGION_X,
              region_y: REGION_Y,
              belt_riding: false,
              position: ORIGIN,
              home_position: { x: ORIGIN.x + 7, y: ORIGIN.y - 5 },
              last_action_tick: 0,
            },
          ],
        },
        squirrels_debug.debug_report(surface().index, TICK),
      );
    });

    it("describes a squirrel that carries stolen items on a belt", () => {
      create_belt("transport-belt", [{ name: "iron-plate", count: 3 }]);
      const [squirrel_id, record] = spawn_squirrel();
      let_steal(record);
      squirrels_debug.debug_force_single_belt_grab(surface().index, squirrel_id, BELT_POSITION, TICK);
      record.stash_id = 12;

      const squirrel = squirrels_debug.debug_report(surface().index, TICK).squirrels[0]!;

      assert.equal(constants.names.squirrel_sitting, squirrel.entity_name);
      assert.equal("blocking", squirrel.mode);
      assert.equal("steal", squirrel.intent);
      assert.equal("iron-plate", squirrel.carrying);
      assert.equal(12, squirrel.stash_id);
      assert.is_true(squirrel.belt_riding);
      assert.equal(TICK, squirrel.last_action_tick);
    });

    it("describes a stash with its item count", () => {
      const entity = add_stash(surface().index, 8, 0);
      entity.insert({ name: "iron-plate", count: 3 });
      entity.insert({ name: "copper-plate", count: 2 });

      assert.same(
        [
          {
            stash_id: 8,
            region_x: 3,
            region_y: 4,
            position: { x: ORIGIN.x + 0.5, y: ORIGIN.y + 10.5 },
            item_count: 5,
          },
        ],
        squirrels_debug.debug_report(surface().index, TICK).stashes,
      );
    });

    it("covers one surface, or all surfaces when none is given", () => {
      const [first_id] = spawn_squirrel();
      const [second_id, second] = spawn_squirrel();
      second.surface_index = OTHER_SURFACE_INDEX;
      const [third_id, third] = spawn_squirrel();
      third.surface_index = LOWER_SURFACE_INDEX;
      add_stash(surface().index, 1, 0);
      add_stash(OTHER_SURFACE_INDEX, 2, 4);
      add_stash(LOWER_SURFACE_INDEX, 3, 8);

      const own = squirrels_debug.debug_report(surface().index);
      assert.same([first_id], squirrel_ids(own));
      assert.same([1], stash_ids(own));
      const all = squirrels_debug.debug_report();
      assert.same([first_id, second_id, third_id], squirrel_ids(all));
      assert.same([1, 2, 3], stash_ids(all));
      assert.equal(game.tick, all.tick);
    });

    it("lists squirrels and stashes by id", () => {
      const [, record] = spawn_squirrel();
      storage.squirrels = new LuaMap();
      // Factorio visits ids above 1024 in the order they were added.
      let offset = 0;
      for (const id of [5004, 5003, 5002, 5001]) {
        offset += 3;
        storage.squirrels.set(id, record);
        add_stash(surface().index, id, offset);
      }

      const report = squirrels_debug.debug_report(surface().index);
      assert.same([5001, 5002, 5003, 5004], squirrel_ids(report));
      assert.same([5001, 5002, 5003, 5004], stash_ids(report));
    });

    it("leaves out squirrels and stashes that vanished", () => {
      const [, record] = spawn_squirrel();
      record.entity.destroy();
      add_stash(surface().index, 1, 0).destroy();

      assert.same({ squirrels: [], stashes: [], tick: TICK }, squirrels_debug.debug_report(surface().index, TICK));
    });

    it("works before any stash storage exists", () => {
      const stored: Record<string, unknown> = storage;
      stored["squirrel_stashes"] = undefined;

      assert.same([], squirrels_debug.debug_report(surface().index).stashes);
    });
  });

  describe("debug_state_for_position", () => {
    it("recomputes the region first", () => {
      assert.equal(TREELESS_STATE, squirrels_debug.debug_state_for_position(surface().index, ORIGIN, TICK));
    });

    it("tells the state of the region at the position", () => {
      state_ops.get_region_activity(surface().index, REGION_X, REGION_Y).grief_until_tick = TICK + 1;
      const next_region = { x: ORIGIN.x + constants.region_tile_span, y: ORIGIN.y };

      assert.equal("grieving", squirrels_debug.debug_state_for_position(surface().index, ORIGIN, TICK));
      assert.not_equal("grieving", squirrels_debug.debug_state_for_position(surface().index, next_region, TICK));
    });

    it("tells the state at the given tick, or at the current tick", () => {
      const activity = state_ops.get_region_activity(surface().index, REGION_X, REGION_Y);
      activity.grief_until_tick = game.tick + 100;

      assert.equal("grieving", squirrels_debug.debug_state_for_position(surface().index, ORIGIN));
      assert.equal(TREELESS_STATE, squirrels_debug.debug_state_for_position(surface().index, ORIGIN, game.tick + 100));
    });
  });

  describe("debug_item_desirability", () => {
    it("scores an item, and gives zero for an unknown one", () => {
      assert.equal(35, squirrels_debug.debug_item_desirability("iron-plate"));
      assert.equal(0, squirrels_debug.debug_item_desirability("no-such-item"));
    });
  });

  describe("debug_target_for_squirrel", () => {
    const LOCAL_REPORT: SquirrelDebugTarget = {
      target_type: "belt",
      item_name: "coal",
      count: 2,
      position: { x: 1, y: 2 },
    };
    const EXCURSION_REPORT: SquirrelDebugTarget = {
      target_type: "chest",
      item_name: "wood",
      count: 3,
      position: { x: 3, y: 4 },
    };
    // The debug command does not read the entity of a target.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see the line above
    const LOCAL_TARGET = { ...LOCAL_REPORT, line_index: 2 } as SquirrelTarget;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see the first target
    const EXCURSION_TARGET = { ...EXCURSION_REPORT, line_index: 1 } as SquirrelTarget;

    it("prefers the nearby target over the excursion target", () => {
      assert.same(
        {
          state: TREELESS_STATE,
          local_target: LOCAL_REPORT,
          local_intent: "steal",
          excursion_target: EXCURSION_REPORT,
          excursion_intent: "inspect",
          chosen_target: LOCAL_REPORT,
        },
        report_targets(LOCAL_TARGET, EXCURSION_TARGET),
      );
    });

    it("chooses the excursion target when nothing is nearby", () => {
      assert.same(
        {
          state: TREELESS_STATE,
          excursion_target: EXCURSION_REPORT,
          excursion_intent: "inspect",
          chosen_target: EXCURSION_REPORT,
        },
        report_targets(undefined, EXCURSION_TARGET),
      );
    });

    it("reports only the state when there is no target", () => {
      assert.same({ state: TREELESS_STATE }, report_targets(undefined, undefined));
    });

    it("finds a real belt near the squirrel in the recomputed region state", () => {
      create_belt("transport-belt", [{ name: "automation-science-pack", count: 1 }]);
      const [squirrel_id] = spawn_squirrel();

      const result = squirrels_debug.debug_target_for_squirrel(squirrel_id, TICK)!;

      const expected: SquirrelDebugTarget = {
        target_type: "belt",
        item_name: "automation-science-pack",
        count: 1,
        position: BELT_POSITION,
      };
      assert.equal(TREELESS_STATE, result.state);
      assert.same(expected, result.local_target);
      assert.same(expected, result.excursion_target);
      assert.same(expected, result.chosen_target);
    });

    it("uses the given tick, or the current tick", () => {
      const [squirrel_id] = spawn_squirrel();
      const activity = state_ops.get_region_activity(surface().index, REGION_X, REGION_Y);
      activity.grief_until_tick = game.tick + 100;

      assert.equal("grieving", squirrels_debug.debug_target_for_squirrel(squirrel_id)!.state);
      assert.equal(TREELESS_STATE, squirrels_debug.debug_target_for_squirrel(squirrel_id, game.tick + 100)!.state);
    });

    it("returns nil for an unknown or vanished squirrel", () => {
      const [squirrel_id, record] = spawn_squirrel();
      assert.is_nil(squirrels_debug.debug_target_for_squirrel(squirrel_id + 1, TICK));

      record.entity.destroy();
      assert.is_nil(squirrels_debug.debug_target_for_squirrel(squirrel_id, TICK));
    });
  });

  describe("debug_advance_runtime", () => {
    it("runs each tick after the start and reports all surfaces", () => {
      const ticks = log_ticks();
      spawn_squirrel();
      const [, other] = spawn_squirrel();
      other.surface_index = OTHER_SURFACE_INDEX;

      const report = squirrels_debug.debug_advance_runtime(3, TICK);

      assert.same([TICK + 1, TICK + 2, TICK + 3], ticks);
      assert.equal(TICK + 3, report.tick);
      assert.equal(2, report.squirrels.length);
    });

    it("starts at the current tick by default", () => {
      const ticks = log_ticks();

      squirrels_debug.debug_advance_runtime(1);

      assert.same([game.tick + 1], ticks);
    });
  });

  describe("a debug command that finds nothing", () => {
    it("spawns nothing when there is no free position", () => {
      const changeable: {
        spawn_position_near_anchor: (
          this: void,
          surface: LuaSurface,
          anchor: MapPosition,
          radius: number | undefined,
          force: LuaForce,
        ) => MapPosition | undefined;
      } = population;
      const real_search = changeable.spawn_position_near_anchor;
      restore_functions.push(() => {
        changeable.spawn_position_near_anchor = real_search;
      });
      changeable.spawn_position_near_anchor = () => undefined;

      assert.is_nil(squirrels_debug.debug_spawn_squirrel(surface().index, ORIGIN, TICK));
      assert.same({}, storage.squirrels);
    });

    it("leaves the squirrel alone when the belt offers no target", () => {
      create_belt();
      const [squirrel_id, record] = spawn_squirrel();
      const changeable: { choose_belt_item: (this: void, entity: LuaEntity) => SquirrelTarget | undefined } =
        item_choice;
      const real_choice = changeable.choose_belt_item;
      restore_functions.push(() => {
        changeable.choose_belt_item = real_choice;
      });
      changeable.choose_belt_item = () => undefined;

      assert.is_nil(squirrels_debug.debug_force_belt_sit(surface().index, squirrel_id, BELT_POSITION, TICK));
      assert.is_nil(record.intent);
      assert.same(ORIGIN, position_of(record.entity));
    });
  });

  describe("a console command with false as the surface", () => {
    it("reports and removes the squirrels and stashes of all surfaces", () => {
      const [first_id] = spawn_squirrel();
      const [second_id, second] = spawn_squirrel();
      second.surface_index = OTHER_SURFACE_INDEX;
      const name = constants.mod_name;

      const report = remote.call(name, "debug_get_squirrel_report", false);
      assert.same(
        [first_id, second_id],
        report.squirrels.map((squirrel) => squirrel.squirrel_id),
      );
      assert.equal(2, remote.call(name, "debug_clear_surface_squirrels", false));
      assert.same({}, storage.squirrels);
    });
  });
});
