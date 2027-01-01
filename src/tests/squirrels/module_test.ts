// Behavioral tests for scripts/squirrels/module.ts: the jobs that go through all squirrels.
// decisions_test.ts covers what a single squirrel does.

import type { LuaEntity, LuaPlayer, MapPosition } from "factorio:runtime";
import type { SquirrelDebugReport } from "../../scripts/squirrels/debug";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as squirrels from "../../scripts/squirrels/module";
import * as belt_ops from "../../scripts/squirrels/belt";
import * as decisions from "../../scripts/squirrels/decisions";
import * as lifecycle from "../../scripts/squirrels/lifecycle";
import * as population_ops from "../../scripts/squirrels/population";
import * as modes from "../../scripts/squirrels/modes";
import * as stash from "../../scripts/squirrels/stash";
import type { SquirrelRecord } from "../../scripts/storage";
import * as noted_calls from "../noted_calls";
import * as scene from "../scene";
import { change_mode } from "./records";
import * as theft_scene from "./theft_scene";

const BELT_ORIGIN = theft_scene.BELT_ORIGIN;
/** The mod looks for vanished squirrels in this tick. */
const CLEANUP_TICK = constants.squirrel_cleanup_interval * 1000;
const spawn_forest = scene.spawn_forest;
const surface = scene.surface;

function player(): LuaPlayer {
  return game.players[1]!;
}

function squirrel_report(): SquirrelDebugReport {
  return remote.call(constants.mod_name, "debug_get_squirrel_report", surface().index);
}

function advance_runtime(duration: number): SquirrelDebugReport {
  return remote.call(constants.mod_name, "debug_advance_squirrel_runtime", duration);
}

describe("squirrels.module game loop", () => {
  before_each(theft_scene.set_up);
  after_each(theft_scene.tear_down);

  it("updates a fleeing squirrel in every tick, and an idle one only at the update interval", () => {
    const tick = theft_scene.TICK - 1;
    const [, fleeing] = theft_scene.spawn_squirrel();
    const [, idle] = theft_scene.spawn_squirrel();
    change_mode(fleeing, "flee");
    fleeing.fear_until_tick = tick + 100;
    fleeing.fear_position = BELT_ORIGIN;
    fleeing.action_due_tick = tick;
    idle.next_decision_tick = tick;

    squirrels_debug.run_jobs(tick);

    assert.is_not_nil(fleeing.destination);
    assert.is_true(fleeing.action_due_tick > tick);
    assert.equal("idle", idle.mode);

    squirrels_debug.run_jobs(tick + 1);

    assert.not_equal("idle", idle.mode);
  });

  it("refills active squirrel populations gradually instead of spawning a full region burst", () => {
    spawn_forest(18, BELT_ORIGIN);
    player().teleport(BELT_ORIGIN, surface());
    remote.call(constants.mod_name, "force_recompute_at_position", surface().index, BELT_ORIGIN.x, BELT_ORIGIN.y);

    squirrels_debug.run_jobs(constants.squirrel_update_interval);
    const first = squirrel_report();

    squirrels_debug.run_jobs(constants.squirrel_update_interval * 2);
    const second = squirrel_report();

    assert.equal(1, first.squirrels.length);
    assert.is_true(second.squirrels.length >= 2);
  });

  it("keeps spawned squirrels present across multiple runtime updates", () => {
    spawn_forest(24, BELT_ORIGIN);
    remote.call(constants.mod_name, "debug_force_region_squirrels", surface().index, BELT_ORIGIN.x, BELT_ORIGIN.y);
    player().teleport(BELT_ORIGIN, surface());

    const before = squirrel_report();
    const before_ids = new LuaSet<number>();

    for (const squirrel of before.squirrels) before_ids.add(squirrel.squirrel_id);

    const after = advance_runtime(constants.squirrel_move_timeout + constants.squirrel_decision_interval + 180);

    assert.is_true(before.squirrels.length >= 2);
    assert.is_true(after.squirrels.length >= before.squirrels.length);

    for (const squirrel of after.squirrels) before_ids.delete(squirrel.squirrel_id);

    assert.equal(0, table_size(before_ids));
  });

  it("removes squirrels outside the active player region set", () => {
    spawn_forest(24, BELT_ORIGIN);
    player().teleport(BELT_ORIGIN, surface());
    remote.call(constants.mod_name, "debug_force_region_squirrels", surface().index, BELT_ORIGIN.x, BELT_ORIGIN.y);

    const before = squirrel_report();

    player().teleport({ x: 0, y: 0 }, surface());

    const after = advance_runtime(constants.squirrel_update_interval);

    assert.is_true(before.squirrels.length >= 2);
    assert.equal(0, after.squirrels.length);
  });

  it("removes an empty stash that no squirrel uses at the update interval", () => {
    const coord = regions.position_to_region_coord(BELT_ORIGIN);
    const empty = scene.track_entity(
      surface().create_entity({ name: constants.names.stash, position: BELT_ORIGIN, force: "neutral" }),
    )!;
    stash.register_stash(empty, coord.x, coord.y);

    squirrels_debug.run_jobs(theft_scene.TICK - 1);
    assert.is_true(empty.valid);

    squirrels_debug.run_jobs(theft_scene.TICK);
    assert.is_false(empty.valid);
  });

  it("throttles the invalid-squirrel safety sweep instead of scanning every tick", () => {
    spawn_forest(18, BELT_ORIGIN);
    player().teleport(BELT_ORIGIN, surface());

    const squirrel_id: number = remote.call(
      constants.mod_name,
      "debug_spawn_squirrel",
      surface().index,
      BELT_ORIGIN.x,
      BELT_ORIGIN.y,
    )!;
    const report = squirrel_report();
    const entity = surface().find_entities_filtered({
      position: report.squirrels[0]!.position,
      name: constants.names.squirrel,
      limit: 1,
    })[0];

    assert.is_number(squirrel_id);
    assert.is_not_nil(entity);

    entity!.destroy();

    assert.is_not_nil(storage.squirrels.get(squirrel_id));
    squirrels_debug.debug_advance_runtime(constants.squirrel_cleanup_interval - 1, CLEANUP_TICK);
    assert.is_not_nil(storage.squirrels.get(squirrel_id));

    squirrels_debug.debug_advance_runtime(1, CLEANUP_TICK + constants.squirrel_cleanup_interval - 1);

    assert.is_nil(storage.squirrels.get(squirrel_id));
  });

  it("removes every vanished squirrel in one sweep, and keeps the others", () => {
    const tick = CLEANUP_TICK;
    const vanished: number[] = [];
    const kept: number[] = [];
    for (const index of $range(1, 8)) {
      const [squirrel_id, record] = theft_scene.spawn_squirrel();
      record.next_decision_tick = tick + 100;
      if (index % 4 === 0) {
        kept.push(squirrel_id);
      } else {
        vanished.push(squirrel_id);
        record.entity.destroy();
      }
    }

    squirrels_debug.run_jobs(tick);

    for (const squirrel_id of vanished) assert.is_nil(storage.squirrels.get(squirrel_id));
    for (const squirrel_id of kept) assert.is_not_nil(squirrels.entity_for_squirrel_id(squirrel_id));
  });
});

describe("squirrels.module order of the jobs", () => {
  let noted: noted_calls.NotedCalls;

  before_each(() => {
    theft_scene.set_up();
    // One squirrel for the updates, and a vanished one.
    theft_scene.spawn_squirrel();
    const [, vanished] = theft_scene.spawn_squirrel();
    vanished.entity.destroy();

    noted = noted_calls.create();
    noted.replace("advance_active_belt_riders", belt_ops, "advance_active_belt_riders");
    noted.replace("remove_vanished", lifecycle, "remove_vanished");
    noted.replace("update_fleeing_squirrel", decisions, "update_fleeing_squirrel");
    noted.replace("population update", population_ops, "update");
    noted.replace("cleanup_empty_stashes", stash, "cleanup_empty_stashes");
    noted.replace("update_squirrel", decisions, "update_squirrel");
  });
  after_each(() => {
    noted.restore();
    theft_scene.tear_down();
  });

  it("runs all jobs in their order in a tick in which all of them are due", () => {
    squirrels_debug.run_jobs(600);

    assert.same(
      [
        "advance_active_belt_riders 600",
        "remove_vanished",
        "update_fleeing_squirrel 600",
        "population update 600",
        "cleanup_empty_stashes",
        "update_squirrel 600",
      ],
      noted.calls,
    );
  });

  it("runs only the belt riders and the fleeing squirrels in every tick", () => {
    squirrels_debug.run_jobs(601);

    assert.same(["advance_active_belt_riders 601", "update_fleeing_squirrel 601"], noted.calls);
  });
});

describe("squirrels.module reaction to pain", () => {
  before_each(theft_scene.set_up);
  after_each(theft_scene.tear_down);

  it("returns the new entity of a squirrel that gets up from a belt", () => {
    const [squirrel_id, record] = theft_scene.spawn_squirrel();
    theft_scene.place("transport-belt", theft_scene.BELT_POSITION);
    squirrels_debug.debug_force_belt_sit(surface().index, squirrel_id, theft_scene.BELT_POSITION, theft_scene.TICK);
    const sitting = record.entity;
    assert.equal(constants.names.squirrel_sitting, sitting.name);

    const current = squirrels.on_hurt(sitting, theft_scene.TICK, player());

    assert.is_false(sitting.valid);
    assert.is_true(current.valid);
    assert.equal(record.entity, current);
    assert.equal(constants.names.squirrel, current.name);
    assert.equal("flee", record.mode);
  });

  it("returns the same entity for a squirrel without a record", () => {
    const stranger = theft_scene.place(constants.names.squirrel, BELT_ORIGIN);

    assert.equal(stranger, squirrels.on_hurt(stranger, theft_scene.TICK, player()));
    assert.is_true(stranger.valid);
  });
});

describe("squirrel death", () => {
  before_each(() => {
    scene.set_up(BELT_ORIGIN);
  });
  after_each(scene.tear_down);

  it("leaves a dedicated squirrel corpse behind when a squirrel dies", () => {
    assert.is_not_nil(prototypes.entity[constants.names.squirrel_corpse]);

    const squirrel = surface().create_entity({
      name: constants.names.squirrel,
      position: BELT_ORIGIN,
      force: "player",
    });

    assert.is_not_nil(squirrel);
    assert.is_true(squirrel!.die("player"));

    const corpses = surface().find_entities_filtered({
      name: constants.names.squirrel_corpse,
      position: BELT_ORIGIN,
      radius: 2,
    });

    assert.equal(1, corpses.length);
  });
});

function beside_belt(dx: number, dy: number): MapPosition {
  return { x: BELT_ORIGIN.x + dx, y: BELT_ORIGIN.y + dy };
}

/** A stash with something in it, so that it stays also when no squirrel wants it. */
function place_stash(position: MapPosition): LuaEntity {
  const entity = theft_scene.place(constants.names.stash, position);
  entity.insert({ name: "copper-plate", count: 1 });
  const coord = regions.position_to_region_coord(position);
  stash.register_stash(entity, coord.x, coord.y);
  return entity;
}

/** A squirrel that brings three iron plates to the stash. */
function send_to(target: LuaEntity): SquirrelRecord {
  const [, record] = theft_scene.spawn_squirrel();
  record.carrying = { name: "iron-plate", count: 3, quality: "normal" };
  modes.start_retreat(record, record.entity, game.tick);
  assert.equal(target, record.target!.entity);
  return record;
}

function move(entity: LuaEntity, position: MapPosition): void {
  assert.is_true(entity.teleport(position, undefined, true));
}

/** Waits until the squirrel has no loot any more. */
function expect_loot_in(record: SquirrelRecord, target: LuaEntity): void {
  async(1200);
  on_tick(() => {
    if (record.carrying) return undefined;

    assert.equal(3, target.get_item_count("iron-plate"));
    done();
    return false;
  });
}

describe("squirrels.module with a stash that another mod moves", () => {
  before_each(theft_scene.set_up);
  after_each(theft_scene.tear_down);

  it("lets a squirrel on its way bring its loot to the new place in its region", () => {
    const moved = place_stash(beside_belt(10.5, 0.5));
    const record = send_to(moved);

    move(moved, beside_belt(10.5, 20.5));

    assert.same(moved.position, record.destination);
    expect_loot_in(record, moved);
  });

  for (const [direction, destination] of pairs({ east: beside_belt(60.5, 0.5), south: beside_belt(10.5, 60.5) })) {
    it(`lets a squirrel on its way bring its loot to another stash when its stash leaves the region: ${direction}`, () => {
      const moved = place_stash(beside_belt(10.5, 0.5));
      const other = place_stash(beside_belt(-5.5, 10.5));
      const record = send_to(moved);

      move(moved, destination);

      assert.equal(other, record.target!.entity);
      assert.same(other.position, record.destination);
      expect_loot_in(record, other);
    });
  }

  it("lets a squirrel on its way start a stash when its only stash leaves the region", () => {
    const moved = place_stash(beside_belt(10.5, 0.5));
    const record = send_to(moved);

    move(moved, theft_scene.CHEST_ORIGIN);

    const started = record.target!.entity;
    assert.not_equal(moved, started);
    expect_loot_in(record, started);
  });

  it("does not disturb the squirrels that do something else", () => {
    const moved = place_stash(beside_belt(10.5, 0.5));
    const fleeing = send_to(moved);
    change_mode(fleeing, "flee");
    const other = place_stash(beside_belt(-5.5, 10.5));
    stash.set_record_stash(fleeing, 1);
    const elsewhere = send_to(moved);
    stash.set_record_stash(elsewhere, 2);
    modes.start_retreat(elsewhere, elsewhere.entity, game.tick);
    assert.equal(other, elsewhere.target!.entity);
    // A new walk would set the time again.
    elsewhere.action_due_tick = 1;

    move(moved, beside_belt(10.5, 20.5));

    assert.equal("flee", fleeing.mode);
    assert.equal(1, elsewhere.action_due_tick);
  });
});
