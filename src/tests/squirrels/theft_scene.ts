// Two places of tests/scene.ts for the tests of theft and feeder visits. Some tests put a squirrel at its target and run
// one step. Others run real game ticks and count what was stolen.

import type { LuaEntity, LuaPlayer, MapPosition, uint32 } from "factorio:runtime";
import * as cooldowns from "../../scripts/squirrels/cooldowns";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import type { SquirrelInAnyMode, SquirrelMode, SquirrelRecord, SquirrelTarget } from "../../scripts/storage";
import type { Area } from "../../scripts/util/position";
import * as scene from "../scene";

const surface = scene.surface;
const track_entity = scene.track_entity;

export const BELT_ORIGIN: MapPosition = { x: 1360, y: 144 };
export const CHEST_ORIGIN: MapPosition = { x: 1424, y: 144 };
export const TICK: uint32 = constants.squirrel_update_interval * 10000;
export const BELT_POSITION: MapPosition = { x: BELT_ORIGIN.x + 8.5, y: BELT_ORIGIN.y + 0.5 };

let player_position: MapPosition;

function player(): LuaPlayer {
  return game.players[1]!;
}

export function square_area(origin: MapPosition, radius: number): Area {
  return {
    left_top: { x: origin.x - radius, y: origin.y - radius },
    right_bottom: { x: origin.x + radius, y: origin.y + radius },
  };
}

export function set_up(): void {
  scene.set_up(BELT_ORIGIN, CHEST_ORIGIN);
  player_position = player().position;
}

export function tear_down(): void {
  scene.tear_down();
  player().teleport(player_position, surface());
}

/** The player comes near, so that the game loop does not remove the squirrel. */
export function spawn_squirrel(): LuaMultiReturn<[squirrel_id: uint32, record: SquirrelRecord]> {
  player().teleport({ x: BELT_ORIGIN.x - 12, y: BELT_ORIGIN.y }, surface());
  const squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, BELT_ORIGIN, TICK)!;
  const record = storage.squirrels.get(squirrel_id);
  assert.is_not_nil(record);
  return $multi(squirrel_id, record!);
}

export function place(name: string, position: MapPosition): LuaEntity {
  const entity = track_entity(surface().create_entity({ name, position, force: "player" }));
  assert.is_not_nil(entity);
  return entity!;
}

/** Puts the squirrel at its target. With the next run_jobs it does the next step of the theft. */
export function start_theft(record: SquirrelRecord, mode: SquirrelMode, target: SquirrelTarget | undefined): void {
  const changeable: SquirrelInAnyMode = record;
  changeable.mode = mode;
  changeable.intent = "steal";
  changeable.target = target;
  if (mode === "approach" && target) {
    assert.is_true(record.entity.teleport({ x: target.position.x - 1, y: target.position.y }));
    changeable.destination = target.position;
    changeable.arrival_distance = 1;
  }
  changeable.action_due_tick = TICK;
  changeable.blocking_until_tick = TICK + constants.squirrel_belt_block_duration;
}

export function assert_went_home_without_theft(record: SquirrelRecord): void {
  assert.equal("roam", record.mode);
  assert.is_nil(record.target);
  assert.is_nil(record.carrying);
  assert.is_true(cooldowns.theft_is_available(record, TICK));
}

/** Builds belts to the east, and puts the items on them. `tear_down` of the scene removes the belts. */
export function create_belt_line(
  origin: MapPosition,
  length: uint32,
  item_name: string,
  item_count: uint32,
): LuaEntity[] {
  const belts: LuaEntity[] = [];

  for (const index of $range(0, length - 1)) {
    const belt = track_entity(
      surface().create_entity({
        name: "transport-belt",
        position: { x: origin.x + index, y: origin.y },
        direction: defines.direction.east,
        force: "player",
      }),
    );
    belts.push(belt!);
  }

  for (const index of $range(0, item_count - 1)) {
    const belt = belts[index % belts.length]!;
    const is_left = math.floor(index / belts.length) % 2 === 0;
    const line = is_left ? defines.transport_line.left_line : defines.transport_line.right_line;
    belt.get_transport_line(line).insert_at_back({ name: item_name, count: 1 });
  }

  return belts;
}

export function total_belt_item_count(belts: LuaEntity[], item_name: string): uint32 {
  let total = 0;

  for (const belt of belts) {
    for (const line_index of $range(1, 2)) {
      const line = belt.get_transport_line(line_index);
      if (line.valid) {
        for (const entry of line.get_contents()) {
          if (entry.name === item_name) total += entry.count;
        }
      }
    }
  }

  return total;
}

// Theft tests run in real game ticks, so squirrels decide, walk, arrive and steal through the same loop as in the game.
const THEFT_SCENARIO_TICKS = 60 * 60;

export function run_real_ticks(on_finished: (this: void) => void, each_tick?: (this: void) => void): void {
  async(THEFT_SCENARIO_TICKS + 60);
  if (each_tick) {
    on_tick(() => {
      each_tick();
    });
  }
  after_ticks(THEFT_SCENARIO_TICKS, () => {
    on_finished();
    done();
  });
}

export function fell_trees(trees: LuaEntity[], count: uint32): void {
  for (const index of $range(0, count - 1)) {
    const tree = trees[index]!;
    regions.note_tree_loss(surface().index, tree.position, 1, game.tick);
    tree.destroy();
  }
}

/** What squirrels hold of an item, in their arms and in their stashes. */
export function stolen_total(origin: MapPosition, item_name: string): uint32 {
  let total = 0;
  for (const [squirrel_id] of storage.squirrels) {
    const squirrel = squirrels_debug.snapshot(squirrel_id);
    if (squirrel && squirrel.carrying && squirrel.carrying.name === item_name) total += squirrel.carrying.count;
  }
  for (const stash of surface().find_entities_filtered({
    area: square_area(origin, 64),
    name: constants.names.stash,
  })) {
    total += stash.get_inventory(defines.inventory.chest)!.get_item_count(item_name);
  }
  return total;
}

/** Watches every theft in real game ticks and checks both cooldowns. */
export function expect_rate_limited_thefts(): void {
  const was_carrying = new LuaMap<uint32, boolean>();
  const last_theft = new LuaMap<string, uint32>();
  let thefts = 0;
  const too_early: string[] = [];
  let left_on_belt = 0;

  function note_theft(key: string, cooldown: uint32): void {
    const last_tick = last_theft.get(key);
    if (last_tick !== undefined && game.tick - last_tick < cooldown) {
      too_early.push(`${key} after ${game.tick - last_tick} ticks`);
    }
    last_theft.set(key, game.tick);
  }

  run_real_ticks(
    () => {
      assert.is_true(thefts >= 2);
      assert.same([], too_early);
      assert.equal(0, left_on_belt);
    },
    () => {
      for (const [squirrel_id] of storage.squirrels) {
        const squirrel = squirrels_debug.snapshot(squirrel_id);
        const carrying = squirrel !== undefined && squirrel.carrying !== undefined;
        if (squirrel && carrying && was_carrying.get(squirrel_id) !== true) {
          thefts += 1;
          note_theft(`squirrel ${squirrel_id}`, constants.squirrel_action_cooldown);
          note_theft(`region ${squirrel.region_x},${squirrel.region_y}`, constants.squirrel_region_action_cooldown);
        }
        was_carrying.set(squirrel_id, carrying);
        // A squirrel that gives up a theft must let go of the belt.
        if (squirrel && squirrel.mode === "roam" && squirrel.belt_riding) left_on_belt += 1;
      }
    },
  );
}

export function spawn_pressured_pair(origin: MapPosition): void {
  const trees = scene.spawn_forest(18, origin);
  remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, origin.x, origin.y);
  remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, origin.x + 2, origin.y + 2);
  player().teleport({ x: origin.x - 12, y: origin.y }, surface());
  fell_trees(trees, 8);
}
