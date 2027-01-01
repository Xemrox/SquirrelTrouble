// Behavioral tests for scripts/retaliation/waves.ts: which incidents count, from which nest the revenge comes, and
// which biters it sends.

import type { int32, TileWrite, uint32 } from "factorio:runtime";
import * as scene from "../scene";
import * as constants from "../../scripts/constants";
import * as retaliation_debug from "../../scripts/retaliation/debug";
import * as retaliation from "../../scripts/retaliation/module";
import type { LaunchedWave, RetaliationState } from "../../scripts/storage";
import * as death_scene from "./death_scene";
import {
  build_nest,
  from_origin,
  launched_wave_units,
  new_incident,
  ORIGIN,
  player,
  process_waves,
} from "./death_scene";

const { surface } = scene;

function current_state(): RetaliationState {
  return retaliation_debug.state(surface().index, player().index);
}

/** Reports one death for each severity, and returns the wave that answers the last one. */
function wave_after(...severities: number[]): LaunchedWave {
  for (const severity of severities) retaliation.escalate(new_incident({ severity }));
  process_waves(game.tick + constants.retaliation_wave_delay);
  const wave = current_state().last_wave;
  assert.is_not_nil(wave);
  return wave!;
}

describe("retaliation incidents", () => {
  before_each(death_scene.set_up);
  after_each(death_scene.tear_down);

  it("adds up the severity of all incidents within the time window", () => {
    const first = retaliation.escalate(new_incident({ severity: 2 }));
    const second = retaliation.escalate(new_incident({ severity: 3 }));

    assert.equal(2, first.retaliation_level);
    assert.equal(5, second.retaliation_level);
    assert.equal(5, current_state().total_severity);
  });

  it("forgets an incident after the time window, and not before", () => {
    const oldest_tick = game.tick - constants.retaliation_window;
    retaliation.escalate(new_incident({ incident_id: 1, tick: oldest_tick - 1 }));
    retaliation.escalate(new_incident({ incident_id: 2, tick: oldest_tick, severity: 2 }));

    const state = current_state();
    assert.equal(1, state.recent_incidents.length);
    assert.equal(2, state.recent_incidents[0]!.incident_id);
    assert.equal(2, state.total_severity);
  });

  it("still starts a late wave at the end of the time window", () => {
    build_nest(from_origin(18, 0));
    retaliation.escalate(new_incident());

    assert.equal(1, process_waves(game.tick + constants.retaliation_window).launched);
  });

  it("gives up a wave that did not start within the time window", () => {
    build_nest(from_origin(18, 0));
    retaliation.escalate(new_incident());

    assert.equal(0, process_waves(game.tick + constants.retaliation_window + 1).launched);
    assert.is_nil(current_state().pending_wave);
    assert.is_nil(current_state().last_wave);
  });

  it("forgets the last wave after the time window, and not before", () => {
    build_nest(from_origin(18, 0));
    wave_after(constants.retaliation_death_severity);

    retaliation.forget_expired(game.tick + constants.retaliation_window);
    assert.is_table(current_state().last_wave);

    retaliation.forget_expired(game.tick + constants.retaliation_window + 1);
    assert.is_nil(current_state().last_wave);
  });
});

describe("retaliation cleanup", () => {
  before_each(death_scene.set_up);
  after_each(death_scene.tear_down);

  it("forgets the old incidents and waves of all players, and keeps the recent ones", () => {
    const oldest_tick = game.tick - constants.retaliation_window;
    retaliation.escalate(new_incident({ player_index: 1, tick: oldest_tick - 1 }));
    retaliation.escalate(new_incident({ player_index: 2, tick: oldest_tick - 1 }));
    retaliation.escalate(new_incident({ player_index: 3, tick: oldest_tick, severity: 2 }));
    const kept_wave = retaliation_debug.state(surface().index, 3).pending_wave!;

    retaliation.forget_expired(game.tick);

    for (const player_index of [1, 2]) {
      const stored = storage.squirrel_retaliation.get(`${surface().index}:${player_index}`)!;
      assert.same([], stored.recent_incidents);
      assert.equal(0, stored.total_severity);
      assert.is_nil(stored.pending_wave);
    }
    const kept = storage.squirrel_retaliation.get(`${surface().index}:3`)!;
    assert.equal(2, kept.total_severity);
    assert.equal(kept_wave, kept.pending_wave);
    // Only the kept wave still has its task.
    assert.equal(1, table_size(storage.delayed_tasks));
    assert.is_true(storage.delayed_tasks.has(kept_wave.task_id));
  });
});

describe("retaliation tasks", () => {
  before_each(() => {
    death_scene.set_up();
    build_nest(from_origin(18, 0));
  });

  after_each(death_scene.tear_down);

  it("replace the task of the last death, so that only one is left", () => {
    retaliation.escalate(new_incident({ incident_id: 1 }));
    const first = current_state().pending_wave!.task_id;
    retaliation.escalate(new_incident({ incident_id: 2 }));

    const second = current_state().pending_wave!.task_id;
    assert.is_false(storage.delayed_tasks.has(first));
    assert.same(
      {
        [second]: { name: "retaliation.wave", data: { surface_index: surface().index, player_index: player().index } },
      },
      storage.delayed_tasks,
    );
  });

  it("do nothing when the retaliation or its wave is gone", () => {
    retaliation.escalate(new_incident({ player_index: 1 }));
    retaliation.escalate(new_incident({ player_index: 2 }));
    storage.squirrel_retaliation.delete(`${surface().index}:1`);
    const other = retaliation_debug.state(surface().index, 2);
    other.pending_wave = undefined;

    assert.equal(0, process_waves(game.tick + constants.retaliation_wave_delay).launched);

    assert.equal(1, table_size(storage.squirrel_retaliation));
    assert.is_nil(other.last_wave);
  });

  // The migration calls this. A runtime test cannot run the migration itself.
  it("launch the pending waves of an old save at their old due tick, and overdue ones at the next tick", () => {
    const { tick } = game;
    retaliation.escalate(new_incident({ player_index: 1, tick: tick - 100 }));
    retaliation.escalate(new_incident({ player_index: 2, tick: tick - constants.retaliation_wave_delay - 50 }));
    retaliation_debug.state(surface().index, 3);
    for (const [, { pending_wave }] of storage.squirrel_retaliation) {
      const old: { task_id?: uint32 } = pending_wave ?? {};
      remove_field(old, "task_id");
    }
    const stored: Record<string, unknown> = storage;
    for (const name of ["delayed_tasks", "delayed_task_queue", "next_delayed_task_id"]) stored[name] = undefined;

    retaliation.schedule_old_waves();

    const due = tick - 100 + constants.retaliation_wave_delay;
    assert.same(
      [
        { tick: tick + 1, id: retaliation_debug.state(surface().index, 2).pending_wave!.task_id },
        { tick: due, id: retaliation_debug.state(surface().index, 1).pending_wave!.task_id },
      ],
      storage.delayed_task_queue,
    );
    assert.equal(1, process_waves(due - 1).launched);
    assert.equal(1, process_waves(due).launched);
  });
});

describe("retaliation of several deaths", () => {
  const { retaliation_wave_delay } = constants;

  before_each(() => {
    death_scene.set_up();
    build_nest(from_origin(18, 0));
  });

  after_each(death_scene.tear_down);

  it("counts the deaths of each player on their own", () => {
    retaliation.escalate(new_incident({ severity: 2 }));
    const other = retaliation.escalate(new_incident({ severity: 3, player_index: 2 }));

    assert.equal(3, other.retaliation_level);
    assert.equal(2, current_state().total_severity);
    assert.equal(3, retaliation_debug.state(surface().index, 2).total_severity);
  });

  it("counts the deaths of each surface on their own, and sends the biters there", () => {
    const second = scene.create_second_surface(ORIGIN);
    const nest = second.create_entity({ name: "biter-spawner", position: ORIGIN, force: "enemy" })!;
    retaliation.escalate(new_incident({ severity: 2 }));
    const other = retaliation.escalate(new_incident({ severity: 3, surface_index: second.index }));

    assert.equal(3, other.retaliation_level);
    assert.same(nest.position, other.revenge_source!.position);
    assert.equal(2, current_state().total_severity);

    assert.equal(2, process_waves(game.tick + retaliation_wave_delay).launched);
    const wave = retaliation_debug.state(second.index, player().index).last_wave!;
    const units = second.find_entities_filtered({ type: "unit", force: "enemy" });
    assert.is_true(units.length >= wave.unit_count);
    assert.same(nest.position, wave.source_position);
  });

  it("starts the waves of all players in the same tick, but only those that are due", () => {
    const { tick } = game;
    retaliation.escalate(new_incident({ player_index: 1 }));
    retaliation.escalate(new_incident({ player_index: 2 }));
    retaliation.escalate(new_incident({ player_index: 3, tick: tick + 1 }));

    assert.equal(2, process_waves(tick + retaliation_wave_delay).launched);
    assert.is_table(retaliation_debug.state(surface().index, 3).pending_wave);
    assert.equal(1, process_waves(tick + retaliation_wave_delay + 1).launched);
  });

  it("sends one wave to the last death, three seconds after it", () => {
    const { tick } = game;
    const last_place = from_origin(-5, 4);
    retaliation.escalate(new_incident({ incident_id: 1, tick: tick - 100 }));
    retaliation.escalate(new_incident({ incident_id: 2, tick, position: last_place }));

    assert.equal(0, process_waves(tick - 100 + retaliation_wave_delay).launched);
    assert.equal(1, process_waves(tick + retaliation_wave_delay).launched);
    assert.equal(0, process_waves(tick + retaliation_wave_delay).launched);

    const state = current_state();
    assert.equal(2, state.last_wave!.incident_id);
    assert.same(last_place, state.last_wave!.target_position);
    assert.equal(state.last_wave!.unit_count, launched_wave_units(state).length);
  });

  it("gives up the wave of a surface that is gone", () => {
    retaliation.escalate(new_incident());
    const state = current_state();
    state.surface_index = 9999;

    assert.equal(0, process_waves(game.tick + retaliation_wave_delay).launched);
    assert.equal("no-source", state.last_wave!.status);
    assert.is_nil(state.pending_wave);
  });
});

describe("retaliation nests", () => {
  before_each(death_scene.set_up);
  after_each(death_scene.tear_down);

  const sides: [name: string, x: int32, y: int32][] = [
    ["west", -1, 0],
    ["east", 1, 0],
    ["north", 0, -1],
    ["south", 0, 1],
  ];
  for (const [name, x, y] of sides) {
    it(`finds a nest in the ${name} only within the search radius`, () => {
      const radius = constants.retaliation_spawner_search_radius;
      scene.set_up(ORIGIN, from_origin(x * radius, y * radius));

      build_nest(from_origin(x * (radius + 8), y * (radius + 8)));
      assert.is_nil(retaliation.escalate(new_incident()).revenge_source);

      const nest = build_nest(from_origin(x * (radius - 8), y * (radius - 8)));
      assert.same(nest.position, retaliation.escalate(new_incident()).revenge_source!.position);
    });
  }

  const directions: [name: string, x: int32][] = [
    ["west", -1],
    ["east", 1],
  ];
  for (const [name, x] of directions) {
    it(`chooses the nearest nest when it is in the ${name}`, () => {
      build_nest(from_origin(-x * 24, 0));
      const nearest = build_nest(from_origin(x * 12, 0));
      build_nest(from_origin(x * 24, 0));

      assert.same(nearest.position, retaliation.escalate(new_incident()).revenge_source!.position);
    });
  }

  it("sends the wave from the chosen nest, also when a nearer one appears before the start", () => {
    const chosen = build_nest(from_origin(18, 0));
    retaliation.escalate(new_incident());
    build_nest(from_origin(-10, 0));

    process_waves(game.tick + constants.retaliation_wave_delay);

    assert.same(chosen.position, current_state().last_wave!.source_position);
  });

  it("sends the wave from another nest when the chosen one is gone", () => {
    const chosen = build_nest(from_origin(18, 0));
    const other = build_nest(from_origin(-24, 0));
    retaliation.escalate(new_incident());
    chosen.destroy();

    assert.equal(1, process_waves(game.tick + constants.retaliation_wave_delay).launched);

    assert.same(other.position, current_state().last_wave!.source_position);
  });

  it("takes neither a worm nor a nest of another force", () => {
    build_nest(from_origin(-10, 0)).force = "neutral";
    scene.track_entity(
      surface().create_entity({ name: "small-worm-turret", position: from_origin(10, 0), force: "enemy" }),
    );
    assert.is_nil(retaliation.escalate(new_incident()).revenge_source);

    const nest = build_nest(from_origin(30, 0));

    assert.same(
      { name: "biter-spawner", position: nest.position },
      retaliation.escalate(new_incident()).revenge_source,
    );
  });

  it("finds no nest for an incident on a surface that is gone", () => {
    build_nest(from_origin(18, 0));

    const { retaliation_level, revenge_source } = retaliation.escalate(new_incident({ surface_index: 9999 }));

    assert.equal(constants.retaliation_death_severity, retaliation_level);
    assert.is_nil(revenge_source);
    const state = retaliation_debug.state(9999, player().index);
    assert.same(ORIGIN, state.pending_wave!.source_position);
    storage.squirrel_retaliation.delete(`9999:${player().index}`);
  });

  it("starts no wave without a nest, and does not try again", () => {
    retaliation.escalate(new_incident());

    assert.equal(0, process_waves(game.tick + constants.retaliation_wave_delay).launched);
    assert.equal("no-source", current_state().last_wave!.status);
    assert.is_nil(current_state().pending_wave);
  });
});

describe("retaliation biters", () => {
  const NEST = from_origin(18, 0);
  let evolution_before = 0;

  before_each(() => {
    death_scene.set_up();
    build_nest(NEST);
    evolution_before = game.forces.enemy!.get_evolution_factor(surface());
    game.forces.enemy!.set_evolution_factor(0, surface());
  });

  after_each(() => {
    game.forces.enemy!.set_evolution_factor(evolution_before, surface());
    death_scene.tear_down();
  });

  const units_by_level: [level: number, unit_name: string][] = [
    [3, "small-biter"],
    [4, "medium-biter"],
    [6, "medium-biter"],
    [7, "big-biter"],
    [9, "big-biter"],
  ];
  for (const [level, unit_name] of units_by_level) {
    it(`sends a ${unit_name} at retaliation level ${level}`, () => {
      const wave = wave_after(level - 1, 1);

      assert.equal(unit_name, wave.unit_name);
      assert.equal(unit_name, launched_wave_units(current_state())[0]!.name);
    });
  }

  const units_by_evolution: [evolution: number, unit_name: string][] = [
    [0.29, "small-biter"],
    [0.3, "medium-biter"],
    [0.69, "medium-biter"],
    [0.7, "big-biter"],
    [0.9, "big-biter"],
  ];
  for (const [evolution, unit_name] of units_by_evolution) {
    it(`sends a ${unit_name} at evolution ${evolution}`, () => {
      game.forces.enemy!.set_evolution_factor(evolution, surface());

      assert.equal(unit_name, wave_after(1).unit_name);
    });
  }

  const counts: [severities: number[], count: uint32][] = [
    [[0.5], 1],
    [[1], 1],
    [[1, 1], 2],
    [[2], 3],
    [[1, 1, 1], 2],
    [[3], 4],
    [[4, 1], 3],
    [[4], 6],
    [[5], 6],
  ];
  for (const [severities, count] of counts) {
    it(`sends ${count} after deaths with the severity ${table.concat(severities, ", ")}`, () => {
      assert.equal(count, wave_after(...severities).unit_count);
      assert.equal(count, launched_wave_units(current_state()).length);
    });
  }

  it("lets the biters attack enemies on their way", () => {
    wave_after(1);

    const command = launched_wave_units(current_state())[0]!.commandable!.command!;
    assert.is_true(
      command.type === defines.command.attack_area && command.distraction === defines.distraction.by_enemy,
    );
  });

  it("places the first biter in the east of the nest, and the next ones clockwise", () => {
    const { unit_positions } = wave_after(2);

    assert.equal(3, unit_positions.length);
    assert.is_true(unit_positions[0]!.x > NEST.x + 4);
    assert.is_true(unit_positions[1]!.x < NEST.x && unit_positions[1]!.y > NEST.y + 4);
    assert.is_true(unit_positions[2]!.x < NEST.x && unit_positions[2]!.y < NEST.y - 4);
  });

  it("starts on the other side of the nest when there is place only there", () => {
    const tiles: TileWrite[] = [];
    const names: TileWrite[] = [];
    const area = {
      left_top: { x: NEST.x - 40, y: NEST.y - 40 },
      right_bottom: { x: NEST.x + 40, y: NEST.y + 40 },
    };
    // The first biter of a wave wants to start in the east. This place is too far away from there, but not from the nest.
    const island = { x: NEST.x - 20, y: NEST.y };
    for (const { name, position } of surface().find_tiles_filtered({ area })) {
      names.push({ name, position });
      const is_island = math.abs(position.x - island.x) < 3 && math.abs(position.y - island.y) < 3;
      if (!is_island) tiles.push({ name: "water", position });
    }
    surface().set_tiles(tiles, false, false);

    const wave = wave_after(1);
    surface().set_tiles(names, false);

    assert.equal("launched", wave.status);
    assert.is_true(math.abs(wave.unit_positions[0]!.x - island.x) < 4);
    assert.is_true(math.abs(wave.unit_positions[0]!.y - island.y) < 4);
  });

  it("sends the biters that fit the evolution on the surface of the death", () => {
    const second = scene.create_second_surface(ORIGIN);
    second.create_entity({ name: "biter-spawner", position: NEST, force: "enemy" });
    const second_evolution_before = game.forces.enemy!.get_evolution_factor(second);
    game.forces.enemy!.set_evolution_factor(0.9, second);
    retaliation.escalate(new_incident({ severity: 1, surface_index: second.index }));
    const wave = wave_after(1);
    game.forces.enemy!.set_evolution_factor(second_evolution_before, second);

    assert.equal("small-biter", wave.unit_name);
    assert.equal("big-biter", retaliation_debug.state(second.index, player().index).last_wave!.unit_name);
  });

  it("sends more biters after a more severe incident", () => {
    const mild = wave_after(1);
    storage.squirrel_retaliation = new LuaMap();
    const severe = wave_after(3);

    assert.is_true(severe.unit_count > mild.unit_count);
  });

  it("sends more biters when there were incidents before", () => {
    const first = wave_after(1);
    storage.squirrel_retaliation = new LuaMap();
    const later = wave_after(2, 1);

    assert.is_true(later.unit_count > first.unit_count);
  });

  it("counts the severity of the incident more than that of earlier ones", () => {
    const mild_after_others = wave_after(4, 1);
    storage.squirrel_retaliation = new LuaMap();
    const severe = wave_after(3);

    assert.is_true(severe.unit_count > mild_after_others.unit_count);
  });

  it("sends the largest wave after a very severe incident, on all sides of the nest", () => {
    const wave = wave_after(constants.retaliation_wave_max_members * 2);
    assert.equal(constants.retaliation_wave_max_members, wave.unit_count);
    assert.equal(wave.unit_count, wave.unit_positions.length);

    // The middle of all biters is the nest when they stand on all sides of it.
    let sum_x = 0;
    let sum_y = 0;
    for (const position of wave.unit_positions) {
      const dx = position.x - NEST.x;
      const dy = position.y - NEST.y;
      const distance = math.sqrt(dx * dx + dy * dy);
      assert.is_true(math.abs(distance - constants.retaliation_wave_spawn_radius) < 2, `distance ${distance}`);
      sum_x += dx;
      sum_y += dy;
    }
    assert.is_true(math.abs(sum_x / wave.unit_count) < 1, "too far east or west");
    assert.is_true(math.abs(sum_y / wave.unit_count) < 1, "too far north or south");
  });

  it("starts no wave when there is no place for a biter around the nest", () => {
    const tiles: TileWrite[] = [];
    const names: TileWrite[] = [];
    const area = {
      left_top: { x: NEST.x - 48, y: NEST.y - 48 },
      right_bottom: { x: NEST.x + 48, y: NEST.y + 48 },
    };
    for (const tile of surface().find_tiles_filtered({ area })) {
      tiles.push({ name: "water", position: tile.position });
      names.push({ name: tile.name, position: tile.position });
    }
    surface().set_tiles(tiles, false, false);

    retaliation.escalate(new_incident());
    const result = process_waves(game.tick + constants.retaliation_wave_delay);
    surface().set_tiles(names, false);

    assert.equal(0, result.launched);
    assert.equal("no-units", current_state().last_wave!.status);
    assert.equal(0, current_state().last_wave!.unit_count);
    assert.is_nil(current_state().pending_wave);
  });
});
