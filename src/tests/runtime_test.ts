// Behavioral tests for scripts/runtime.ts: each event reaches the subsystems
// that react to it. The game raises the events where a script can cause them.
// Tests call a handler directly only for the events that it cannot cause, such
// as a key press or on_init, and where a test must choose the tick.

import type { EventId, ForceID, LuaEntity, LuaPlayer, LuaRenderObject, MapPosition, uint32 } from "factorio:runtime";
import * as util from "util";
import * as constants from "../scripts/constants";
import * as delayed_tasks from "../scripts/delayed_tasks";
import type { EntityKind } from "../scripts/entity_kinds";
import * as feeders from "../scripts/feeders/module";
import * as habitat_debug from "../scripts/habitat/debug";
import * as habitat from "../scripts/habitat/module";
import * as incidents from "../scripts/incidents/module";
import * as regions from "../scripts/regions/module";
import * as retaliation from "../scripts/retaliation/module";
import * as runtime from "../scripts/runtime";
import * as selection_debug from "../scripts/selection/debug";
import * as selection from "../scripts/selection/module";
import * as squirrel_kind from "../scripts/squirrel_kind";
import * as squirrels_debug from "../scripts/squirrels/debug";
import * as squirrel_migrations from "../scripts/squirrels/migrations";
import * as squirrels from "../scripts/squirrels/module";
import * as storage_lib from "../scripts/storage";
import type { Region } from "../scripts/storage";
import * as player_places from "../scripts/util/player_places";
import * as noted_calls from "./noted_calls";
import * as player_messages from "./player_messages";
import * as scene from "./scene";

type RegionReport = ReturnType<typeof regions.get_region_report_at_position>;
type SquirrelRecord = NonNullable<ReturnType<typeof storage.squirrels.get>>;
type Action = (this: void) => void;
/** An event of the game, or the name of a key. */
type EventName = defines.events | string;
type Handler = (this: void, event: object) => void;

const ORIGIN = { x: 5200, y: -5200 };
// The starting grove and the relocation reach further than one place. With the corners, the scene clears
// 128 tiles around ORIGIN.
const PLACES = [
  ORIGIN,
  { x: ORIGIN.x - 64, y: ORIGIN.y - 64 },
  { x: ORIGIN.x + 64, y: ORIGIN.y - 64 },
  { x: ORIGIN.x - 64, y: ORIGIN.y + 64 },
  { x: ORIGIN.x + 64, y: ORIGIN.y + 64 },
];
const surface = scene.surface;

let saved_position: MapPosition;
let saved_spawn_position: MapPosition;

function player(): LuaPlayer {
  return game.players[1]!;
}

function at(dx: number, dy: number): { x: number; y: number } {
  return { x: ORIGIN.x + dx, y: ORIGIN.y + dy };
}

function area_around(position: MapPosition, radius: number): { left_top: MapPosition; right_bottom: MapPosition } {
  return {
    left_top: { x: position.x - radius, y: position.y - radius },
    right_bottom: { x: position.x + radius, y: position.y + radius },
  };
}

function spawn(name: string, position: MapPosition, options?: { force?: ForceID; raise_built?: boolean }): LuaEntity {
  const entity = surface().create_entity({
    name,
    position,
    force: options?.force ?? player().force,
    raise_built: options?.raise_built ?? false,
  });
  assert.is_not_nil(entity);
  return entity!;
}

/** The tests pass only the event fields that the handler reads. */
function handler_of(event: EventName): Handler {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above
  return script.get_event_handler(event as string) as Handler;
}

function spawn_squirrel(position: MapPosition): LuaMultiReturn<[entity: LuaEntity, squirrel_id: uint32]> {
  const squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, position);
  const entity = squirrels.entity_for_squirrel_id(squirrel_id);
  assert.same(position, entity!.position);
  return $multi(entity!, squirrel_id!);
}

function report_at(position: MapPosition): RegionReport {
  return regions.get_region_report_at_position(surface(), position, { fresh: true });
}

function raw_region(position: MapPosition): Partial<Region> {
  const coord = regions.position_to_region_coord(position);
  return storage.regions.get(surface().index)!.get(`${coord.x},${coord.y}`)!;
}

/** What the mod notes for the squirrels of a region. */
function activity_at(position: MapPosition): { grief_until_tick: uint32 } {
  const coord = regions.position_to_region_coord(position);
  return storage.squirrel_region_activity.get(surface().index)!.get(`${coord.x},${coord.y}`)!;
}

/** A player whom the game does not know any more. */
const GONE_PLAYER = 9999;

/** Runs the action, and returns true when it left the region of ORIGIN dirty. */
function dirties_region(action: Action): boolean | undefined {
  report_at(ORIGIN);
  assert.is_false(raw_region(ORIGIN).dirty);
  action();
  return raw_region(ORIGIN).dirty;
}

function only_entry<Key extends AnyNotNil, Entry>(entries: ReadonlyLuaMap<Key, Entry>): Entry {
  assert.equal(1, table_size(entries));
  const found: Entry[] = [];
  for (const [, entry] of entries) found.push(entry);
  return found[0]!;
}

/** A stored table with the ids 1, 2, and so on. */
function by_id<Entry>(...entries: NoInfer<Entry>[]): LuaMap<uint32, Entry> {
  const map = new LuaMap<uint32, Entry>();
  for (const [index, entry] of ipairs(entries)) map.set(index, entry);
  return map;
}

/** The storage for a test that takes a key away, or that stores less than the type asks for. */
function loose_storage(): Record<string, unknown> {
  return storage;
}

/** The entity on which the nuts of a feeder are drawn. */
function drawn_on(drawing: LuaRenderObject): LuaEntity | undefined {
  const { target } = drawing;
  return "entity" in target ? target.entity : undefined;
}

function incidents_by_kind(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [, incident] of storage.squirrel_incidents) {
    counts[incident.kind] = (counts[incident.kind] ?? 0) + 1;
  }
  return counts;
}

interface RecordedHandlers {
  setup: LuaMap<"on_init" | "on_configuration_changed", Action>;
  events: LuaMap<EventName, Handler>;
}

/**
 * Registers all handlers with a recorder instead of the game. Only this way a
 * test can reach on_init and on_configuration_changed.
 */
function recorded_handlers(): RecordedHandlers {
  const handlers: RecordedHandlers = { setup: new LuaMap(), events: new LuaMap() };
  const recorder = {
    on_init: (handler: Action) => {
      handlers.setup.set("on_init", handler);
    },
    on_configuration_changed: (handler: Action) => {
      handlers.setup.set("on_configuration_changed", handler);
    },
    on_event: (event: EventName, handler: Handler) => {
      handlers.events.set(event, handler);
    },
  };
  player_messages.with_global("script", recorder, runtime.register);
  return handlers;
}

/** Registers a sapling or a picked nut tree that becomes a nut tree at the tick. */
function register_due(tree: LuaEntity, due_tick: uint32): void {
  if (tree.name === constants.names.nut_sapling) {
    habitat_debug.register_sapling(tree, due_tick - constants.nut_sapling_growth_time);
  } else {
    habitat_debug.register_harvested_nut_tree(tree, due_tick - constants.nut_tree_harvest_regrowth_time);
  }
}

/** Lets the engineer mine a nut tree there. The picked nut tree comes one tick later. */
function harvest(position: MapPosition, tick: uint32): void {
  const nut_tree = spawn(constants.names.nut_tree, position, { force: "neutral" });
  habitat_debug.on_tree_removed(nut_tree, true, undefined, tick);
  nut_tree.destroy();
}

function run_tick(tick: uint32): void {
  recorded_handlers().events.get(defines.events.on_tick)!({ tick });
}

/**
 * Returns the next tick that is a multiple of 60. The feeders (15), the
 * squirrels (20) and the overlays (60) all have work in such a tick.
 */
function next_busy_tick(): uint32 {
  return math.ceil(game.tick / 60) * 60;
}

function build_as_player(item_name: string, position: MapPosition): void {
  const cursor = player().cursor_stack!;
  assert.is_true(cursor.set_stack({ name: item_name, count: 1 }));
  player().build_from_cursor({ position });
  assert.is_false(cursor.valid_for_read);
}

function add_robots(): void {
  const roboport = spawn("roboport", at(20, 0));
  roboport.energy = roboport.electric_buffer_size!;
  roboport.get_inventory(defines.inventory.roboport_robot)!.insert({ name: "construction-robot", count: 5 });
}

/** Waits until the condition is true, then ends the test with the check. */
function finish_when(condition: (this: void) => boolean, check: Action): void {
  async(3600);
  on_tick(() => {
    if (condition()) {
      check();
      done();
      return false;
    }
    return undefined;
  });
}

function prepare(): void {
  saved_position = player().physical_position;
  saved_spawn_position = player().force.get_spawn_position(surface());
  scene.set_up(...PLACES);
  player().teleport(ORIGIN, surface());
  player().get_main_inventory()!.clear();
}

function restore(): void {
  remove_field(player(), "selected");
  player().cursor_stack!.clear();
  player().get_main_inventory()!.clear();
  player().force.set_spawn_position(saved_spawn_position, surface());
  player().teleport(saved_position, surface());
  storage_lib.ensure();
  selection.reset();
  squirrels_debug.debug_clear_surface(surface().index);
  for (const tag of player().force.find_chart_tags(surface())) tag.destroy();
  scene.tear_down();
}

describe("runtime entity creation", () => {
  before_each(prepare);
  after_each(restore);

  it("starts the growth of a sapling that a player plants, and shows the hint once", () => {
    const first = at(3, 0);
    const messages = player_messages.during(() => {
      build_as_player(constants.names.nut_sapling_item, first);
      build_as_player(constants.names.nut_sapling_item, at(-3, 0));
    });

    assert.same(["message.squirrel-madness-sapling-planted"], messages);
    assert.equal(2, table_size(storage.saplings));
    assert.equal(game.tick + constants.nut_sapling_growth_time, storage.saplings.get(1)!.mature_tick);
    assert.equal(surface().index, storage.saplings.get(1)!.surface_index);
    assert.is_not_nil(surface().find_entity(constants.names.nut_sapling, storage.saplings.get(1)!.position));
    assert.equal(2, report_at(ORIGIN).sapling_count);
  });

  it("tracks a feeder that a player places and says how to use it", () => {
    let messages: string[] | undefined;
    assert.is_true(
      dirties_region(() => {
        messages = player_messages.during(() => {
          build_as_player(constants.names.feeder, at(3, 0));
        });
      }),
    );

    assert.same(["message.squirrel-madness-feeder-placed"], messages);
    const record = only_entry(storage.feeders);
    assert.equal(surface().index, record.surface_index);
    assert.equal(0, record.nut_count);
    assert.is_true(
      feeders.is_feeder_entity(
        surface().find_entities_filtered({
          position: record.position,
          name: constants.feeder_entity_names,
        })[0],
      ),
    );
  });

  it("updates the region and tells the player when a survey station is placed", () => {
    let messages: string[] | undefined;
    assert.is_true(
      dirties_region(() => {
        messages = player_messages.during(() => {
          build_as_player(constants.names.survey_station, at(4, 0));
        });
      }),
    );

    assert.same(["message.squirrel-madness-survey-station-placed"], messages);
    assert.equal(0, table_size(storage.feeders));
  });

  it("ignores other buildings", () => {
    let messages: string[] | undefined;
    assert.is_false(
      dirties_region(() => {
        messages = player_messages.during(() => {
          build_as_player("burner-inserter", at(-3, 0));
          build_as_player("wooden-chest", at(3, 0));
        });
      }),
    );

    assert.same({}, messages);
    assert.equal(0, table_size(storage.feeders));
    assert.equal(0, table_size(storage.saplings));
  });

  it("tracks what a script builds without a message", () => {
    const messages = player_messages.during(() => {
      spawn(constants.names.nut_sapling, at(3, 0), { raise_built: true, force: "neutral" });
      spawn(constants.names.feeder, at(-3, 0), { raise_built: true });
      assert.is_true(
        dirties_region(() => {
          spawn(constants.names.survey_station, at(0, 5), { raise_built: true });
        }),
      );
    });

    assert.same({}, messages);
    assert.equal(1, table_size(storage.saplings));
    assert.equal(1, table_size(storage.feeders));
    assert.is_nil(storage.force_tutorials.get(player().force.index));
  });

  const SCRIPTED_TREES: Record<string, Action> = {
    script_raised_built: () => {
      spawn(constants.names.nut_tree_harvested, at(3.5, 0.5), { raise_built: true, force: "neutral" });
    },
    // The game makes no ghost of a tree, but another mod can raise the event itself.
    script_raised_revive: () => {
      const tree = spawn(constants.names.nut_tree_harvested, at(3.5, 0.5), { force: "neutral" });
      script.raise_script_revive({ entity: tree });
    },
  };
  for (const [event, place_tree] of pairs(SCRIPTED_TREES)) {
    it(`lets a picked nut tree that a script places become a nut tree after the usual time: ${event}`, () => {
      const is_dirty = dirties_region(place_tree);

      const entry = only_entry(storage.harvested_nut_trees);
      assert.equal(surface().index, entry.surface_index);
      assert.same(at(3.5, 0.5), entry.position);
      assert.is_true(is_dirty);

      const ready = game.tick + constants.nut_tree_harvest_regrowth_time;
      delayed_tasks.run_due(ready - 1);
      assert.is_nil(surface().find_entity(constants.names.nut_tree, at(3.5, 0.5)));
      delayed_tasks.run_due(ready);
      assert.is_not_nil(surface().find_entity(constants.names.nut_tree, at(3.5, 0.5)));
      assert.equal(0, table_size(storage.harvested_nut_trees));
    });
  }

  it("shows no hint about saplings for a picked nut tree", () => {
    const tree = spawn(constants.names.nut_tree_harvested, at(3.5, 0.5), { force: "neutral" });

    const messages = player_messages.during(() => {
      handler_of(defines.events.on_built_entity)({ entity: tree, player_index: player().index });
    });

    assert.same({}, messages);
  });

  it("does nothing for another tree that a script places", () => {
    const is_dirty = dirties_region(() => {
      for (const [index, name] of ["tree-01", constants.names.nut_tree].entries()) {
        spawn(name, at(3.5 + 4 * index, 0.5), { raise_built: true, force: "neutral" });
      }
    });

    assert.is_false(is_dirty);
    assert.equal(0, table_size(storage.saplings));
    assert.equal(0, table_size(storage.harvested_nut_trees));
  });

  it("tracks a feeder that a script revives from its ghost", () => {
    const ghost = surface().create_entity({
      name: "entity-ghost",
      inner_name: constants.names.feeder,
      position: at(3, 0),
      force: player().force,
    });
    assert.equal(0, table_size(storage.feeders));

    const [, feeder] = ghost!.revive({ raise_revive: true });

    assert.is_not_nil(storage.feeders.get(feeder!.unit_number!));
  });

  it("tracks a feeder that a robot builds", () => {
    add_robots();
    spawn("passive-provider-chest", at(16, 0)).insert({ name: constants.names.feeder, count: 1 });
    surface().create_entity({
      name: "entity-ghost",
      inner_name: constants.names.feeder,
      position: at(10, 0),
      force: player().force,
    });

    finish_when(
      () => {
        return (
          surface().count_entities_filtered({
            name: constants.feeder_entity_names,
            area: area_around(at(10, 0), 1),
          }) === 1
        );
      },
      () => {
        assert.equal(1, table_size(storage.feeders));
      },
    );
  });

  it("ignores an entity that another mod destroyed during the same event", () => {
    const feeder = spawn(constants.names.feeder, at(3, 0));
    feeder.destroy();

    handler_of(defines.events.script_raised_built)({ entity: feeder });

    assert.equal(0, table_size(storage.feeders));
  });

  it("tracks what a player built who is gone, and tells nobody", () => {
    const feeder = spawn(constants.names.feeder, at(3, 0));
    const station = spawn(constants.names.survey_station, at(-4, 0));
    const handler = handler_of(defines.events.on_built_entity);

    const messages = player_messages.during(() => {
      handler({ entity: feeder, player_index: GONE_PLAYER });
      handler({ entity: station, player_index: GONE_PLAYER });
    });

    assert.same({}, messages);
    assert.equal(1, table_size(storage.feeders));
  });
});

describe("runtime entity removal", () => {
  before_each(prepare);
  after_each(restore);

  it("stops the growth of a sapling that a player mines, and counts no lost tree", () => {
    const sapling = spawn(constants.names.nut_sapling, at(3, 0), { raise_built: true, force: "neutral" });
    assert.equal(1, table_size(storage.saplings));

    assert.is_true(
      dirties_region(() => {
        assert.is_true(player().mine_entity(sapling, true));
      }),
    );

    assert.equal(0, table_size(storage.saplings));
    assert.equal(0, report_at(ORIGIN).recent_tree_loss);
  });

  it("leaves a picked nut tree when a player mines a nut tree, and shows the hint", () => {
    const nut_tree = spawn(constants.names.nut_tree, at(3, 0), { force: "neutral" });
    const position = nut_tree.position;
    const mined_tick = game.tick;

    const messages = player_messages.during(() => {
      assert.is_true(player().mine_entity(nut_tree, true));
    });

    assert.same(["message.squirrel-madness-nut-tree-harvested"], messages);
    assert.equal(0, report_at(ORIGIN).recent_tree_loss);
    assert.same(
      [
        {
          replacement_id: 1,
          task_id: 1,
          surface_index: surface().index,
          position,
          name: constants.names.nut_tree_harvested,
          due_tick: mined_tick + 1,
        },
      ],
      storage.pending_entity_replacements,
    );

    finish_when(
      () => {
        return storage.pending_entity_replacements.length === 0;
      },
      () => {
        assert.is_not_nil(surface().find_entity(constants.names.nut_tree_harvested, position));
        const entry = only_entry(storage.harvested_nut_trees);
        assert.same(position, entry.position);
        assert.equal(mined_tick + 1 + constants.nut_tree_harvest_regrowth_time, entry.mature_tick);
      },
    );
  });

  it("leaves a picked nut tree when a robot mines a nut tree, and shows no hint", () => {
    add_robots();
    spawn("storage-chest", at(16, 0));
    const nut_tree = spawn(constants.names.nut_tree, at(10, 0), { force: "neutral" });
    nut_tree.order_deconstruction(player().force);

    finish_when(
      () => {
        return !nut_tree.valid && storage.pending_entity_replacements.length === 0;
      },
      () => {
        assert.equal(1, table_size(storage.harvested_nut_trees));
        assert.equal(0, report_at(ORIGIN).recent_tree_loss);
        assert.is_nil(storage.force_tutorials.get(player().force.index));
      },
    );
  });

  it("counts a nut tree that dies as a lost tree and does not bring it back", () => {
    spawn(constants.names.nut_tree, at(3, 0), { force: "neutral" }).die();

    assert.equal(1, report_at(ORIGIN).recent_tree_loss);
    assert.equal(0, storage.pending_entity_replacements.length);
  });

  it("counts a nut tree that a script destroys as a lost tree and does not bring it back", () => {
    spawn(constants.names.nut_tree, at(3, 0), { force: "neutral" }).destroy({ raise_destroy: true });

    assert.equal(1, report_at(ORIGIN).recent_tree_loss);
    assert.equal(0, storage.pending_entity_replacements.length);
  });

  it("counts a picked nut tree that a player mines as a lost tree and forgets its regrowth", () => {
    spawn(constants.names.nut_tree, at(3, 0), { force: "neutral" });
    assert.is_true(player().mine_entity(assert(surface().find_entity(constants.names.nut_tree, at(3, 0))), true));
    run_tick(game.tick + 1);
    assert.equal(1, table_size(storage.harvested_nut_trees));

    assert.is_true(
      player().mine_entity(assert(surface().find_entity(constants.names.nut_tree_harvested, at(3, 0))), true),
    );

    assert.equal(0, table_size(storage.harvested_nut_trees));
    assert.equal(1, report_at(ORIGIN).recent_tree_loss);
  });

  it("keeps the regrowth of a picked nut tree when a player removes ghosts on the same spot", () => {
    const tree = spawn(constants.names.nut_tree_harvested, at(3.5, 0.5), { force: "neutral" });
    habitat_debug.register_harvested_nut_tree(tree);

    for (const [ghost_name, inner_name] of pairs({ "entity-ghost": "wooden-chest", "tile-ghost": "concrete" })) {
      const ghost = surface().create_entity({
        name: ghost_name,
        inner_name,
        position: tree.position,
        force: player().force,
      });
      assert.same(tree.position, ghost!.position);
      assert.is_true(player().mine_entity(assert(ghost), true));
      assert.equal(1, table_size(storage.harvested_nut_trees), ghost_name);
    }
  });

  it("shows the deforestation hint after a player mines three trees", () => {
    function mine_tree(dx: number): void {
      assert.is_true(player().mine_entity(spawn("tree-01", at(dx, 0), { force: "neutral" }), true));
    }

    mine_tree(3);
    mine_tree(3);
    assert.is_nil(storage.force_tutorials.get(player().force.index)!.deforestation_hint);
    mine_tree(3);

    assert.is_true(storage.force_tutorials.get(player().force.index)!.deforestation_hint);
    assert.equal(3, report_at(ORIGIN).recent_tree_loss);
  });

  it("counts no lost tree and shows no hint for a dead trunk", () => {
    const messages = player_messages.during(() => {
      assert.is_true(player().mine_entity(spawn("dry-tree", at(3, 0), { force: "neutral" }), true));
    });

    assert.same({}, messages);
    assert.equal(0, report_at(ORIGIN).recent_tree_loss);
  });

  it("forgets a feeder that a script destroys", () => {
    const feeder = spawn(constants.names.feeder, at(3, 0), { raise_built: true });
    assert.equal(1, table_size(storage.feeders));

    assert.is_true(
      dirties_region(() => {
        feeder.destroy({ raise_destroy: true });
      }),
    );

    assert.equal(0, table_size(storage.feeders));
  });

  it("removes the survey panel when the shown station goes away", () => {
    const station = spawn(constants.names.survey_station, at(5, 0));
    const chest = spawn("wooden-chest", at(-5, 0));
    const inserter = spawn("burner-inserter", at(-8, 0));
    selection_debug.survey.show(player(), station, game.tick);

    assert.is_false(
      dirties_region(() => {
        chest.die();
        inserter.die();
      }),
    );
    assert.is_not_nil(selection_debug.survey.state(player().index));

    assert.is_true(
      dirties_region(() => {
        station.die();
      }),
    );
    assert.is_nil(selection_debug.survey.state(player().index));
  });

  it("reports a kill by the engineer, removes the squirrel panel and lets the region grieve", () => {
    const [squirrel] = spawn_squirrel(at(5, 0));
    selection_debug.squirrel.show(player(), squirrel, game.tick);
    assert.is_not_nil(selection_debug.squirrel.state(player().index));

    squirrel.die(player().force, player().character);

    assert.same({ death: 1 }, incidents_by_kind());
    assert.equal(player().index, only_entry(storage.squirrel_incidents).player_index);
    assert.equal(1, report_at(ORIGIN).recent_squirrel_deaths);
    assert.is_nil(selection_debug.squirrel.state(player().index));
    assert.equal(0, table_size(storage.squirrels));
    assert.equal(game.tick + constants.squirrel_grief_duration, activity_at(at(5, 0)).grief_until_tick);
  });

  it("reports no incident when something other than the engineer kills a squirrel", () => {
    const biter = spawn("small-biter", at(-10, 0), { force: "enemy" });
    spawn_squirrel(at(5, 0))[0].die("enemy", biter);
    const stranger = spawn("character", at(-12, 0));
    spawn_squirrel(at(5, 0))[0].die(player().force, stranger);
    stranger.destroy();
    spawn_squirrel(at(5, 0))[0].die();

    assert.same({}, incidents_by_kind());
    assert.equal(0, table_size(storage.squirrels));
  });

  it("reports no incident when a script removes a squirrel", () => {
    spawn_squirrel(at(5, 0))[0].destroy({ raise_destroy: true });

    assert.same({}, incidents_by_kind());
    assert.equal(0, table_size(storage.squirrels));
  });

  it("keeps the squirrel and lets no region grieve when the squirrel changes its variant", () => {
    const [, squirrel_id] = spawn_squirrel(at(5, 0));
    const record = storage.squirrels.get(squirrel_id)!;
    const activity = activity_at(at(5, 0));
    const grief_before = activity.grief_until_tick;

    const sitting = squirrels_debug.ensure_entity_variant(record, constants.names.squirrel_sitting);

    assert.equal(record, storage.squirrels.get(squirrel_id)!);
    assert.equal(sitting, squirrels.entity_for_squirrel_id(squirrel_id));
    assert.equal(grief_before, activity.grief_until_tick);
    assert.same({}, incidents_by_kind());
  });

  it("ignores an entity that another mod destroyed during the same event", () => {
    const feeder = spawn(constants.names.feeder, at(3, 0), { raise_built: true });
    feeder.destroy();

    handler_of(defines.events.script_raised_destroy)({ entity: feeder });

    assert.equal(1, table_size(storage.feeders));
  });
});

const TRACKED_NAMES = [
  constants.names.feeder,
  constants.names.steel_feeder,
  constants.names.nut_sapling,
  constants.names.nut_tree_harvested,
];

function clone_of(name: string): LuaEntity {
  const clone = surface().find_entities_filtered({ name, area: area_around(at(12, 0), 2) })[0];
  assert.is_not_nil(clone);
  return clone!;
}

describe("runtime cloned entities", () => {
  before_each(prepare);
  after_each(restore);

  // The ways in which another mod can clone what stands at ORIGIN. Each one clones it to ORIGIN + (12, 0).
  const CLONE_METHODS = {
    clone: () => {
      for (const entity of surface().find_entities_filtered({ area: area_around(ORIGIN, 2) })) {
        if (entity.type !== "character") {
          const position = entity.position;
          entity.clone({ position: { x: position.x + 12, y: position.y } });
        }
      }
    },
    clone_area: () => {
      surface().clone_area({
        source_area: area_around(ORIGIN, 2),
        destination_area: area_around(at(12, 0), 2),
        clone_tiles: false,
        clone_decoratives: false,
      });
    },
    clone_brush: () => {
      const tiles: MapPosition[] = [];
      for (const dx of $range(-2, 1)) {
        for (const dy of $range(-2, 1)) {
          tiles.push(at(dx, dy));
        }
      }
      surface().clone_brush({
        source_offset: { x: 0, y: 0 },
        destination_offset: { x: 12, y: 0 },
        source_positions: tiles,
        clone_tiles: false,
        clone_decoratives: false,
      });
    },
  };

  before_each(() => {
    // The clone methods would also clone the engineer.
    player().teleport(at(0, 20), surface());
  });

  for (const [method, clone] of pairs(CLONE_METHODS)) {
    it(`tracks a cloned feeder and draws its nuts: ${method}`, () => {
      const feeder = spawn(constants.names.feeder, at(0.5, 0.5), { raise_built: true });
      feeder.insert({ name: constants.names.nut, count: 30 });
      feeders.sync_registered();

      const messages = player_messages.during(clone);

      assert.same({}, messages);
      const copy = clone_of(constants.names.feeder);
      const record = storage.feeders.get(copy.unit_number!)!;
      assert.is_not_nil(record);
      assert.same(copy.position, record.position);
      assert.equal(30, record.nut_count);
      assert.is_true(record.stocked);
      feeders.sync_registered();
      assert.equal(copy, drawn_on(storage.feeders.get(copy.unit_number!)!.nuts_drawing!));
      assert.equal(feeder, drawn_on(storage.feeders.get(feeder.unit_number!)!.nuts_drawing!));
    });

    for (const [name, table_name] of pairs({
      [constants.names.nut_sapling]: "saplings",
      [constants.names.nut_tree_harvested]: "harvested_nut_trees",
    } as const)) {
      it(`lets a clone grow at the same time as its source: ${name}, ${method}`, () => {
        const source = spawn(name, at(0.5, 0.5), { force: "neutral" });
        register_due(source, game.tick + 1000);

        clone();

        const surface_index = surface().index;
        assert.same(
          [
            { surface_index, position: source.position, mature_tick: game.tick + 1000, task_id: 1 },
            { surface_index, position: clone_of(name).position, mature_tick: game.tick + 1000, task_id: 2 },
          ],
          storage[table_name],
        );
      });
    }

    it(`tracks a cloned stash with its items: ${method}`, () => {
      const source = spawn(constants.names.stash, at(0.5, 0.5), { force: "neutral" });
      source.insert({ name: "iron-plate", count: 7 });

      clone();

      const coord = regions.position_to_region_coord(at(12, 0));
      const stashes = squirrels_debug.available_region_stashes(surface().index, coord.x, coord.y);
      assert.equal(1, stashes.length);
      assert.equal(clone_of(constants.names.stash), stashes[0]!.entity);
      assert.equal(7, stashes[0]!.entity.get_item_count("iron-plate"));
    });

    for (const name of constants.squirrel_entity_name_list) {
      it(`removes a cloned squirrel and leaves the source as it was: ${name}, ${method}`, () => {
        const [, squirrel_id] = spawn_squirrel(at(0.5, 0.5));
        const record = storage.squirrels.get(squirrel_id)!;
        const entity = squirrels_debug.ensure_entity_variant(record, name);
        record.carrying = { name: "iron-plate", count: 3 };
        const activity = activity_at(ORIGIN);
        const grief_before = activity.grief_until_tick;
        const count_squirrels = () => surface().count_entities_filtered({ name: constants.squirrel_entity_name_list });
        // Other tests can leave squirrels far away.
        const count_before = count_squirrels();

        clone();

        assert.equal(count_before, count_squirrels());
        assert.is_true(entity!.valid);
        assert.equal(entity, squirrels.entity_for_squirrel_id(squirrel_id));
        assert.equal(1, table_size(storage.squirrels));
        assert.same({ name: "iron-plate", count: 3 }, record.carrying);
        assert.same({}, incidents_by_kind());
        assert.equal(grief_before, activity.grief_until_tick);
        assert.equal(
          0,
          surface().count_entities_filtered({
            type: ["item-entity", "corpse"],
            area: area_around(ORIGIN, 30),
          }),
        );
      });
    }
  }

  it("updates the region of a cloned feeder and of a cloned tree", () => {
    for (const name of TRACKED_NAMES) {
      const source = spawn(name, at(-20.5, 0.5));
      assert.is_true(
        dirties_region(() => {
          source.clone({ position: at(5.5, 0.5) });
        }),
        name,
      );
      source.destroy();
    }
  });

  it("starts the full growth of a clone when the mod does not know its source", () => {
    spawn(constants.names.nut_sapling, at(0.5, 0.5), { force: "neutral" }).clone({ position: at(12.5, 0.5) });
    spawn(constants.names.nut_tree_harvested, at(0.5, 4.5), { force: "neutral" }).clone({ position: at(12.5, 4.5) });

    assert.equal(game.tick + constants.nut_sapling_growth_time, only_entry(storage.saplings).mature_tick);
    assert.equal(
      game.tick + constants.nut_tree_harvest_regrowth_time,
      only_entry(storage.harvested_nut_trees).mature_tick,
    );
  });

  it("lets a cloned sapling and a cloned picked nut tree become nut trees", () => {
    spawn(constants.names.nut_sapling, at(0.5, 0.5), { force: "neutral", raise_built: true }).clone({
      position: at(12.5, 0.5),
    });
    spawn(constants.names.nut_tree_harvested, at(0.5, 4.5), { force: "neutral" }).clone({ position: at(12.5, 4.5) });

    habitat_debug.force_mature_all_saplings();
    habitat_debug.force_recover_all_harvested_nut_trees();

    assert.is_not_nil(surface().find_entity(constants.names.nut_tree, at(12.5, 0.5)));
    assert.is_not_nil(surface().find_entity(constants.names.nut_tree, at(12.5, 4.5)));
  });

  it("tracks feeders and stashes that are cloned to another surface, but no trees", () => {
    const other = scene.create_second_surface(ORIGIN);
    for (const entity of other.find_entities_filtered({ area: area_around(ORIGIN, 40) })) {
      entity.destroy();
    }
    spawn(constants.names.feeder, at(0.5, 0.5), { raise_built: true });
    spawn(constants.names.nut_sapling, at(4.5, 0.5), { force: "neutral", raise_built: true });
    spawn(constants.names.stash, at(8.5, 0.5), { force: "neutral" });
    spawn_squirrel(at(4.5, 4.5));

    surface().clone_area({
      source_area: area_around(at(5, 5), 8),
      destination_area: area_around(at(5, 5), 8),
      destination_surface: other,
      clone_tiles: false,
    });

    const feeder = other.find_entities_filtered({ name: constants.names.feeder })[0];
    assert.is_not_nil(feeder);
    assert.equal(other.index, storage.feeders.get(feeder!.unit_number!)!.surface_index);
    assert.equal(2, table_size(storage.feeders));
    // Like a sapling that is planted there: nut trees grow only on Nauvis.
    assert.equal(1, other.count_entities_filtered({ name: constants.names.nut_sapling }));
    assert.equal(surface().index, only_entry(storage.saplings).surface_index);
    assert.equal(1, table_size(storage.squirrel_stashes.get(other.index)!));
    assert.equal(0, other.count_entities_filtered({ name: constants.squirrel_entity_name_list }));
    assert.equal(1, table_size(storage.squirrels));
  });

  it("gives a clone the growth of its source when it replaces another sapling", () => {
    const source = spawn(constants.names.nut_sapling, at(0.5, 0.5), { force: "neutral" });
    register_due(source, game.tick + 1000);
    const replaced = spawn(constants.names.nut_sapling, at(12.5, 0.5), { force: "neutral", raise_built: true });

    surface().clone_area({
      source_area: area_around(ORIGIN, 2),
      destination_area: area_around(at(12, 0), 2),
      clear_destination_entities: true,
      clone_tiles: false,
    });

    assert.is_false(replaced.valid);
    assert.equal(2, table_size(storage.saplings));
    for (const [, entry] of storage.saplings) {
      assert.equal(game.tick + 1000, entry.mature_tick);
    }
    // The task of the sapling that is gone must not stay.
    assert.equal(2, table_size(storage.delayed_tasks));
    assert.is_true(source.valid);
  });

  it("ignores a clone that another mod destroyed during the same event", () => {
    const source = spawn(constants.names.feeder, at(3, 0));
    const clone = spawn(constants.names.feeder, at(6, 0));
    clone.destroy();

    handler_of(defines.events.on_entity_cloned)({ source, destination: clone });

    assert.equal(0, table_size(storage.feeders));
  });

  it("tracks a clone whose source another mod destroyed during the same event", () => {
    const source = spawn(constants.names.nut_sapling, at(3, 0), { force: "neutral" });
    const clone = spawn(constants.names.nut_sapling, at(6, 0), { force: "neutral" });
    source.destroy();

    handler_of(defines.events.on_entity_cloned)({ source, destination: clone, tick: game.tick });

    assert.same(clone.position, only_entry(storage.saplings).position);
  });

  it("leaves a clone alone that does not belong to the mod", () => {
    const source = spawn("wooden-chest", at(3, 0));
    const clone = spawn("wooden-chest", at(6, 0));

    handler_of(defines.events.on_entity_cloned)({ source, destination: clone });

    assert.is_true(clone.valid);
  });
});

function move(entity: LuaEntity, position: MapPosition): void {
  assert.is_true(entity.teleport(position, undefined, true));
}

/** The regions that list the stash, as `surface:x,y`. */
function regions_with_stash(stash_id: uint32): string[] {
  const places: string[] = [];
  for (const [surface_index, by_region] of storage.squirrel_stashes_by_region) {
    for (const [key, { ids }] of by_region) {
      if (ids.has(stash_id)) places.push(`${surface_index}:${key}`);
    }
  }
  return places;
}

/** Checks that the mod knows the stash where it stands, and nowhere else. */
function assert_known_in_place(stash: LuaEntity, stash_id: uint32): void {
  const surface_index = stash.surface.index;
  const coord = regions.position_to_region_coord(stash.position);
  for (const [index, stashes] of storage.squirrel_stashes) {
    assert.equal(index === surface_index, stashes.has(stash_id));
  }
  assert.same(
    {
      stash_id,
      entity: stash,
      surface_index,
      region_x: coord.x,
      region_y: coord.y,
      position: stash.position,
    },
    storage.squirrel_stashes.get(surface_index)!.get(stash_id),
  );
  assert.same([`${surface_index}:${coord.x},${coord.y}`], regions_with_stash(stash_id));
}

/** The stash belongs to the region where it stands. */
function spawn_stash(position: MapPosition): LuaMultiReturn<[stash: LuaEntity, stash_id: uint32]> {
  const stash = spawn(constants.names.stash, position, { force: "neutral" });
  const coord = regions.position_to_region_coord(position);
  return $multi(stash, squirrels_debug.register_stash(stash, coord.x, coord.y)!);
}

describe("runtime teleported entities", () => {
  before_each(prepare);
  after_each(restore);

  const FAR = at(70, 0);

  /** Runs the action, and returns true when it left both regions dirty. */
  function dirties_both_regions(action: Action): boolean | undefined {
    report_at(FAR);
    assert.is_false(raw_region(FAR).dirty);
    return dirties_region(action) && raw_region(FAR).dirty;
  }

  for (const [distance, destination] of pairs({ "one tile": at(4.5, 0.5), "one region": FAR })) {
    it(`keeps track of a feeder that moves by ${distance}`, () => {
      const feeder = spawn(constants.names.feeder, at(3.5, 0.5), { raise_built: true });
      feeder.insert({ name: constants.names.nut, count: 30 });
      feeders.sync_registered();
      const drawing = storage.feeders.get(feeder.unit_number!)!.nuts_drawing!;

      move(feeder, destination);
      feeders.sync_registered();

      const record = only_entry(storage.feeders);
      assert.equal(record, storage.feeders.get(feeder.unit_number!)!);
      assert.same(feeder.position, record.position);
      assert.equal(drawing, record.nuts_drawing);
      assert.equal(feeder, drawn_on(drawing));
      assert.equal(1, rendering.get_all_objects("squirrel_madness").length);

      feeder.get_inventory(defines.inventory.chest)!.clear();
      feeders.sync_registered();
      assert.is_false(drawing.valid);
    });
  }

  it("updates the old and the new region of a feeder and of a tree", () => {
    for (const name of TRACKED_NAMES) {
      const entity = spawn(name, at(3.5, 0.5));
      assert.is_true(
        dirties_both_regions(() => {
          move(entity, FAR);
        }),
        name,
      );
      entity.destroy();
    }
  });

  for (const [name, table_name] of pairs({
    [constants.names.nut_sapling]: "saplings",
    [constants.names.nut_tree_harvested]: "harvested_nut_trees",
  } as const)) {
    it(`keeps the growth of a tree that moves: ${name}`, () => {
      const tree = spawn(name, at(3.5, 0.5), { force: "neutral" });
      register_due(tree, game.tick + 1000);

      move(tree, at(9.5, 0.5));

      const entry = only_entry(storage[table_name]);
      assert.same(
        {
          surface_index: surface().index,
          position: at(9.5, 0.5),
          mature_tick: game.tick + 1000,
          task_id: 2,
        },
        entry,
      );
    });

    it(`starts the full growth of a tree that moves when the mod did not know it: ${name}`, () => {
      move(spawn(name, at(3.5, 0.5), { force: "neutral" }), at(9.5, 0.5));

      const entry = only_entry(storage[table_name]);
      assert.same(at(9.5, 0.5), entry.position);
      assert.is_true(entry.mature_tick >= game.tick + constants.nut_tree_harvest_regrowth_time);
    });
  }

  for (const [distance, destination] of pairs({ "one tile": at(4.5, 0.5), "one region": at(70.5, 0.5) })) {
    it(`keeps track of a stash that moves by ${distance}`, () => {
      const [stash, stash_id] = spawn_stash(at(3.5, 0.5));
      const [, other_id] = spawn_stash(at(3.5, 5.5));
      stash.insert({ name: "iron-plate", count: 7 });

      move(stash, destination);

      assert.same(destination, stash.position);
      assert_known_in_place(stash, stash_id);
      assert.equal(7, stash.get_item_count("iron-plate"));
      assert.equal(1, regions_with_stash(other_id).length);
    });
  }

  it("leaves a stash alone that moves when the mod did not know it", () => {
    const [stash, stash_id] = spawn_stash(at(3.5, 0.5));

    move(spawn(constants.names.stash, at(3.5, 5.5), { force: "neutral" }), at(9.5, 5.5));

    assert_known_in_place(stash, stash_id);
    assert.equal(1, table_size(storage.squirrel_stashes.get(surface().index)!));
  });

  // The game moves no stash to another surface yet: teleport() raises an error. So the test puts the entity there itself.
  it("keeps track of a stash that is on another surface after the event, and its squirrel takes another one", () => {
    const [old_entity, stash_id] = spawn_stash(at(3.5, 0.5));
    const [, squirrel_id] = spawn_squirrel(at(5, 5));
    const record = storage.squirrels.get(squirrel_id)!;
    squirrels_debug.set_record_stash(record, stash_id);
    const stash = scene.create_second_surface(ORIGIN).create_entity({
      name: constants.names.stash,
      position: at(70.5, 0.5),
      force: "neutral",
    })!;
    storage.squirrel_stashes.get(surface().index)!.get(stash_id)!.entity = stash;
    old_entity.destroy();

    handler_of(defines.events.script_raised_teleported)({
      entity: stash,
      old_surface_index: surface().index,
      old_position: at(3.5, 0.5),
      tick: game.tick,
    });

    assert_known_in_place(stash, stash_id);
    const new_stash = squirrels_debug.ensure_stash(record, { name: "iron-plate", count: 3 });
    assert.equal(surface(), new_stash!.surface);
    assert.not_equal(stash_id, record.stash_id);
    assert.is_nil(storage.squirrel_stash_target_counts.get(stash_id));
  });

  it("still knows a stash and a squirrel that move", () => {
    const stash = spawn(constants.names.stash, at(3.5, 0.5), { force: "neutral" });
    const stash_id = squirrels_debug.register_stash(stash, 0, 0);
    const [squirrel, squirrel_id] = spawn_squirrel(at(5, 5));

    move(stash, at(9.5, 0.5));
    move(squirrel, at(9, 5));

    assert.equal(stash, storage.squirrel_stashes.get(surface().index)!.get(stash_id!)!.entity);
    assert.equal(squirrel, squirrels.entity_for_squirrel_id(squirrel_id));
  });

  it("ignores an entity that another mod destroyed during the same event", () => {
    const feeder = spawn(constants.names.feeder, at(3, 0));
    feeder.destroy();

    handler_of(defines.events.script_raised_teleported)({
      entity: feeder,
      old_surface_index: surface().index,
      old_position: at(6, 0),
    });

    assert.equal(0, table_size(storage.feeders));
  });

  it("does not update the old region of an entity that another mod destroyed during the same event", () => {
    const feeder = spawn(constants.names.feeder, at(3, 0));
    feeder.destroy();

    assert.is_false(
      dirties_region(() => {
        handler_of(defines.events.script_raised_teleported)({
          entity: feeder,
          old_surface_index: surface().index,
          old_position: ORIGIN,
        });
      }),
    );
  });
});

/**
 * The source does the damage, for example a bullet or a car. The cause is
 * the one behind it.
 */
function hurt_by(cause: LuaEntity | undefined, source: LuaEntity | undefined, amount?: number): void {
  const [squirrel] = spawn_squirrel(at(5, 0));
  squirrel.damage(amount ?? 1, player().force, "physical", source, cause);
}

describe("runtime squirrel damage", () => {
  before_each(prepare);
  after_each(restore);

  it("reports rough handling when the engineer is the cause", () => {
    hurt_by(player().character, spawn("car", at(-10, 0)));

    const incident = only_entry(storage.squirrel_incidents);
    assert.equal("rough-handling", incident.kind);
    assert.equal(player().index, incident.player_index);
    assert.equal(game.tick, incident.tick);
    assert.same(at(5, 0), incident.position);
  });

  it("reports rough handling when the engineer is only the source", () => {
    hurt_by(spawn("car", at(-10, 0)), player().character);

    assert.same({ "rough-handling": 1 }, incidents_by_kind());
  });

  it("reports rough handling of a sitting squirrel", () => {
    const sitting = spawn(constants.names.squirrel_sitting, at(5, 0));

    sitting.damage(1, player().force, "physical", undefined, player().character);

    assert.same({ "rough-handling": 1 }, incidents_by_kind());
  });

  it("reports a deadly hit as a kill only", () => {
    hurt_by(player().character, player().character, 10000);

    assert.same({ death: 1 }, incidents_by_kind());
  });

  it("reports nothing when the engineer did not do the damage", () => {
    const biter = spawn("small-biter", at(-10, 0), { force: "enemy" });
    const car = spawn("car", at(-15, 0));
    hurt_by(undefined, undefined);
    hurt_by(biter, biter);
    hurt_by(car, car);

    assert.same({}, incidents_by_kind());
  });

  it("reports nothing when the player of the engineer is gone", () => {
    const [squirrel] = spawn_squirrel(at(5, 0));

    handler_of(defines.events.on_entity_damaged)({
      entity: squirrel,
      cause: { valid: true, type: "character", player: { index: GONE_PLAYER } },
      final_health: 1,
      tick: game.tick,
    });

    assert.same({}, incidents_by_kind());
  });
});

function step_to(position: MapPosition): void {
  player().teleport(position, surface());
  handler_of(defines.events.on_player_changed_position)({
    player_index: player().index,
    tick: game.tick,
  });
}

describe("runtime player events", () => {
  before_each(prepare);
  after_each(restore);

  it("lets a squirrel flee when the engineer steps on it", () => {
    const [, squirrel_id] = spawn_squirrel(at(10, 0));

    step_to(at(10, 0));

    const snapshot = squirrels_debug.snapshot(squirrel_id);
    assert.is_not_nil(snapshot);
    assert.equal("flee", snapshot!.mode);
    assert.equal(player().index, snapshot!.feared_player_index);
  });

  it("reports rough handling when the engineer hurts a squirrel right after a step on it", () => {
    const [squirrel] = spawn_squirrel(at(10, 0));
    step_to(at(10, 0));
    assert.same({}, incidents_by_kind());

    squirrel.damage(1, player().force, "physical", undefined, player().character);

    assert.same({ "rough-handling": 1 }, incidents_by_kind());
  });

  it("shows a feeder's radius while the player selects it", () => {
    const feeder = spawn(constants.names.feeder, at(5, 0));
    player().selected = feeder;
    assert.equal(feeder.unit_number, selection_debug.feeder.state(player().index)!.unit_number!);

    remove_field(player(), "selected");
    assert.is_nil(selection_debug.feeder.state(player().index));
  });

  it("runs the region survey for the survey key", () => {
    const handler = handler_of(constants.names.survey_input);
    const messages = player_messages.during(() => {
      handler({ player_index: player().index, input_name: constants.names.survey_input, tick: game.tick });
    });

    assert.same(["message.squirrel-madness-forest-surveying-required"], messages);
  });

  it("handles the selected squirrel for the relocation key", () => {
    const handler = handler_of(constants.names.relocation_input);
    const messages = player_messages.during(() => {
      handler({ player_index: player().index, input_name: constants.names.relocation_input, tick: game.tick });
    });

    assert.same(["message.squirrel-madness-relocation-required"], messages);
  });

  it("does nothing for a key of another name", () => {
    const handler = handler_of(constants.names.relocation_input);
    const messages = player_messages.during(() => {
      handler({ player_index: player().index, input_name: "other", tick: game.tick });
    });

    assert.same({}, messages);
  });

  it("ignores the steps and keys of a player who is gone", () => {
    const [, squirrel_id] = spawn_squirrel(at(10, 0));

    const messages = player_messages.during(() => {
      handler_of(defines.events.on_player_changed_position)({ player_index: GONE_PLAYER, tick: game.tick });
      for (const input_name of [constants.names.survey_input, constants.names.relocation_input]) {
        handler_of(input_name)({ player_index: GONE_PLAYER, input_name, tick: game.tick });
      }
    });

    assert.same({}, messages);
    assert.is_nil(squirrels_debug.snapshot(squirrel_id)!.feared_player_index);
  });
});

describe("runtime event filters", () => {
  const { events } = defines;
  const { names } = constants;
  const belts = ["type transport-belt", "type underground-belt", "type splitter"];
  const feeder_names = [`name ${names.feeder}`, `name ${names.steel_feeder}`];
  const hurt_squirrels = [`name ${names.squirrel}`, `name ${names.squirrel_sitting}`];
  const all_squirrels = [...hurt_squirrels, `name ${names.squirrel_panicked}`];
  const station = `name ${names.survey_station}`;

  type Filtered = EventId<object, { filter: string; name?: string; type?: string }>;
  const on_built = ["type tree", ...feeder_names, station];
  const on_removed = ["type tree", ...belts, "type inserter", ...feeder_names, station, ...all_squirrels];
  const cases: [event: string, id: Filtered, expected: string[]][] = [
    ["on_built_entity", events.on_built_entity, on_built],
    ["on_robot_built_entity", events.on_robot_built_entity, on_built],
    ["script_raised_built", events.script_raised_built, on_built],
    ["script_raised_revive", events.script_raised_revive, on_built],
    ["on_player_mined_entity", events.on_player_mined_entity, on_removed],
    ["on_robot_mined_entity", events.on_robot_mined_entity, on_removed],
    ["on_entity_died", events.on_entity_died, on_removed],
    ["script_raised_destroy", events.script_raised_destroy, on_removed],
    [
      "on_entity_cloned",
      events.on_entity_cloned,
      ["type tree", ...belts, ...feeder_names, `name ${names.stash}`, ...all_squirrels],
    ],
    [
      "script_raised_teleported",
      events.script_raised_teleported,
      ["type tree", ...feeder_names, `name ${names.stash}`],
    ],
    ["on_entity_damaged", events.on_entity_damaged, hurt_squirrels],
  ];

  for (const [event, id, expected] of cases) {
    it(`lets only entities that matter to the mod raise ${event}`, () => {
      const filtered: string[] = [];
      for (const { filter, name, type } of script.get_event_filter(id)!) filtered.push(`${filter} ${name ?? type}`);

      assert.same(expected.toSorted(), filtered.toSorted());
    });
  }

  it("has a reason for each event that does nothing to a kind of entity", () => {
    const kinds: Record<string, EntityKind> = {
      tree: habitat.kind,
      feeder: feeders.kind,
      station: selection_debug.survey.kind,
      stash: squirrels.stash_kind,
      belt: squirrels.belt_kind,
      inserter: squirrels.inserter_kind,
      squirrel: squirrel_kind.kind,
    };
    for (const [name, { built, removed, cloned, moved }] of pairs(kinds)) {
      for (const [event, answer] of pairs({ built, removed, cloned, moved })) {
        if (typeof answer !== "function") assert.is_true(answer.nothing_because.length > 0, `${name} ${event}`);
      }
    }
  });
});

/** Creates the entity from its ghost, and takes it away again. */
function revive(name: string): void {
  const ghost = surface().create_entity({
    name: "entity-ghost",
    inner_name: name,
    position: at(3, 0),
    force: player().force,
  });
  const [, revived] = ghost!.revive({ raise_revive: true });
  revived!.destroy();
}

/** Lets the game raise each of the events for the entity. */
function build_and_remove(name: string): void {
  build_as_player(name, at(3, 0));
  assert.is_true(player().mine_entity(surface().find_entities_filtered({ name })[0]!, true));
  revive(name);
  const entity = spawn(name, at(3, 0), { raise_built: true });
  entity.damage(1, "enemy");
  entity.clone({ position: at(8, 0) })!.destroy({ raise_destroy: true });
  move(entity, at(6, 0));
  entity.die();
}

describe("runtime events of entities that do not belong to the mod", () => {
  const { events } = defines;
  const EVENTS = {
    on_built_entity: events.on_built_entity,
    on_player_mined_entity: events.on_player_mined_entity,
    on_entity_died: events.on_entity_died,
    script_raised_built: events.script_raised_built,
    script_raised_revive: events.script_raised_revive,
    script_raised_destroy: events.script_raised_destroy,
    on_entity_cloned: events.on_entity_cloned,
    script_raised_teleported: events.script_raised_teleported,
    on_entity_damaged: events.on_entity_damaged,
  };
  /** The events that reached the mod. */
  let calls: string[];
  let restore_handlers: Action[];

  before_each(() => {
    prepare();
    calls = [];
    restore_handlers = [];
    for (const [name, id] of pairs(EVENTS)) {
      const event = id as EventId<object, object>;
      const handler = handler_of(id);
      const filters = script.get_event_filter(event);
      const register = (run: Handler) => {
        // oxlint-disable-next-line no-restricted-properties -- the real filters must decide what arrives
        script.on_event(event, run);
        // During a test run, FactorioTest replaces on_event() and drops the filters.
        script.set_event_filter(event, filters);
      };
      register((data) => {
        calls.push(name);
        handler(data);
      });
      restore_handlers.push(() => {
        register(handler);
      });
    }
  });
  after_each(() => {
    for (const restore_handler of restore_handlers) restore_handler();
    restore();
  });

  it("runs no handler", () => {
    build_and_remove("wooden-chest");

    assert.same([], calls);
  });

  it("runs the handlers for a feeder", () => {
    build_and_remove(constants.names.feeder);

    assert.same(
      [
        "on_built_entity",
        "on_player_mined_entity",
        "script_raised_revive",
        "script_raised_built",
        "on_entity_cloned",
        "script_raised_destroy",
        "script_raised_teleported",
        "on_entity_died",
      ],
      calls,
    );
  });

  it("runs the handlers for a vanilla tree, which match by the type", () => {
    const tree = spawn("tree-01", at(3, 0), { force: "neutral", raise_built: true });
    tree.die();

    assert.same(["script_raised_built", "on_entity_died"], calls);
    assert.equal(1, report_at(ORIGIN).recent_tree_loss);
  });

  it("changes no region when a script moves or clones a vanilla tree", () => {
    const tree = spawn("tree-01", at(3, 0), { force: "neutral" });

    assert.is_false(
      dirties_region(() => {
        tree.clone({ position: at(8, 0) });
        move(tree, at(6, 0));
      }),
    );

    assert.same(["on_entity_cloned", "script_raised_teleported"], calls);
    assert.equal(0, table_size(storage.saplings));
    assert.equal(0, table_size(storage.harvested_nut_trees));
  });
});

describe("runtime map and research events", () => {
  before_each(prepare);
  after_each(restore);

  it("seeds a nut tree and a squirrel in a new forest chunk, once", () => {
    const chunk = { x: math.floor(ORIGIN.x / 32), y: math.floor(ORIGIN.y / 32) };
    const area = {
      left_top: { x: chunk.x * 32, y: chunk.y * 32 },
      right_bottom: { x: (chunk.x + 1) * 32, y: (chunk.y + 1) * 32 },
    };
    player().teleport(at(100, 0), surface());
    for (const index of $range(0, 11)) {
      spawn(
        "tree-01",
        {
          x: area.left_top.x + 4 + (index % 4) * 6,
          y: area.left_top.y + 4 + math.floor(index / 4) * 6,
        },
        { force: "neutral" },
      );
    }
    const event = { surface: surface(), position: chunk, area, tick: game.tick };
    const handler = handler_of(defines.events.on_chunk_generated);

    handler(event);

    assert.equal(1, surface().count_entities_filtered({ name: constants.names.nut_tree, area }));
    assert.equal(1, table_size(storage.squirrels));
    handler(event);
    assert.equal(1, surface().count_entities_filtered({ name: constants.names.nut_tree, area }));
  });

  it("seeds the chunks that the game generates, also without prepared storage", () => {
    const chunk = { x: 180, y: -165 };
    surface().delete_chunk(chunk);
    loose_storage().seeded_chunks = undefined;

    finish_when(
      () => {
        return !surface().is_chunk_generated(chunk);
      },
      () => {
        surface().request_to_generate_chunks({ x: chunk.x * 32 + 16, y: chunk.y * 32 + 16 }, 0);
        surface().force_generate_chunk_requests();

        assert.is_true(storage.seeded_chunks.get(surface().index)!.has("180,-165"));
      },
    );
  });

  it("remembers that a finished technology showed its hint, also without prepared storage", () => {
    const technology = player().force.technologies[constants.technologies.arboriculture]!;
    const researched = technology.researched;
    technology.researched = false;
    loose_storage().force_tutorials = undefined;

    technology.researched = true;
    technology.researched = researched;

    assert.is_true(storage.force_tutorials.get(player().force.index)!.arboriculture_hint);
  });
});

/** The trees that the region of ORIGIN counted last, without a new count. */
function counted(): { dirty: boolean | undefined; nut_trees: number | undefined; picked: number | undefined } {
  const { dirty, nut_tree_count, harvested_nut_tree_count } = raw_region(ORIGIN);
  return { dirty, nut_trees: nut_tree_count, picked: harvested_nut_tree_count };
}

describe("runtime tick", () => {
  before_each(prepare);
  after_each(restore);

  it("brings back a mined nut tree when its replacement is due", () => {
    const { tick } = game;
    harvest(at(3, 0), tick + 9);

    run_tick(tick + 9);
    assert.is_nil(surface().find_entity(constants.names.nut_tree_harvested, at(3, 0)));
    run_tick(tick + 10);
    assert.is_not_nil(surface().find_entity(constants.names.nut_tree_harvested, at(3, 0)));
  });

  describe("with all regions up to date", () => {
    before_each(() => {
      do run_tick(game.tick);
      while (storage.region_refresh_queue.length > 0);
      assert.same({ dirty: false, nut_trees: 0, picked: 0 }, counted());
    });

    it("counts a picked nut tree in its region in the tick in which it takes the place of a mined one", () => {
      harvest(at(3, 0), game.tick);

      // Without the picked nut tree, the region would lose a tree for a moment, and a survey could show it.
      run_tick(game.tick + 1);

      assert.same({ dirty: false, nut_trees: 0, picked: 1 }, counted());
    });

    it("counts a nut tree in its region in the tick in which it grows", () => {
      register_due(spawn(constants.names.nut_sapling, at(3, 0), { force: "neutral" }), game.tick + 10);
      register_due(spawn(constants.names.nut_tree_harvested, at(8, 0), { force: "neutral" }), game.tick + 10);
      report_at(ORIGIN);
      assert.same({ dirty: false, nut_trees: 0, picked: 1 }, counted());

      run_tick(game.tick + 10);

      assert.same({ dirty: false, nut_trees: 2, picked: 0 }, counted());
    });
  });

  it("runs on a save that has no list of replacements yet", () => {
    loose_storage().pending_entity_replacements = undefined;

    run_tick(game.tick);

    assert.equal(22, storage.region_refresh_queue.length);
  });

  it("queues the 25 regions around a player who moved and recomputes three of them per tick", () => {
    run_tick(game.tick);
    assert.equal(22, storage.region_refresh_queue.length);
    run_tick(game.tick);
    assert.equal(19, storage.region_refresh_queue.length);

    player().teleport(at(320, 0), surface());
    run_tick(game.tick);
    assert.equal(41, storage.region_refresh_queue.length);
  });

  it("queues no regions while the player stays in one region", () => {
    run_tick(game.tick);
    storage.region_refresh_queue = [];
    storage.region_refresh_enqueued = new LuaMap();

    run_tick(game.tick);

    assert.equal(0, storage.region_refresh_queue.length);
  });

  it("draws the nuts of a filled feeder only every 15th tick", () => {
    const feeder = spawn(constants.names.feeder, at(3.5, 0.5), { raise_built: true });
    feeder.insert({ name: constants.names.nut, count: 1 });
    const tick = next_busy_tick();

    run_tick(tick + 14);
    assert.is_nil(storage.feeders.get(feeder.unit_number!)!.nuts_drawing);
    run_tick(tick + 15);

    assert.is_true(storage.feeders.get(feeder.unit_number!)!.nuts_drawing!.valid);
  });

  it("removes the panel of a station that the player no longer selects", () => {
    selection_debug.survey.show(player(), spawn(constants.names.survey_station, at(5, 0)), game.tick);
    remove_field(player(), "selected");

    run_tick(next_busy_tick());

    assert.is_nil(selection_debug.survey.state(player().index));
  });

  it("releases the squirrel selection after the player looks away", () => {
    const [squirrel, squirrel_id] = spawn_squirrel(at(5, 0));
    storage.squirrel_selection_locks.set(player().index, {
      squirrel_id,
      squirrel_unit_number: squirrel.unit_number,
      surface_index: surface().index,
      expires_tick: game.tick + 1000,
      next_refresh_tick: game.tick,
    });

    run_tick(game.tick);
    assert.is_not_nil(selection_debug.squirrel.lock_state(player().index));
    run_tick(game.tick + 20);
    assert.is_nil(selection_debug.squirrel.lock_state(player().index));
  });

  it("removes the pin of a squirrel death after its time", () => {
    const [squirrel] = spawn_squirrel(at(5, 0));
    squirrel.die(player().force, player().character);
    const tag = storage.squirrel_retaliation_feedback[0]!.tag!;

    run_tick(game.tick + 3599);
    assert.is_true(tag.valid);
    run_tick(game.tick + 3600);
    assert.is_false(tag.valid);
  });

  it("starts the retaliation wave three seconds after a kill", () => {
    const [squirrel] = spawn_squirrel(at(5, 0));
    squirrel.die(player().force, player().character);
    const state = only_entry(storage.squirrel_retaliation);

    run_tick(game.tick + 179);
    assert.is_nil(state.last_wave);
    run_tick(game.tick + 180);
    assert.equal(game.tick + 180, state.last_wave!.launched_tick);
  });

  it("removes a squirrel that is far away from every player", () => {
    const [squirrel] = spawn_squirrel(at(5, 0));
    player().teleport(at(320, 0), surface());

    run_tick(next_busy_tick());

    assert.is_false(squirrel.valid);
    assert.equal(0, table_size(storage.squirrels));
  });
});

/** Runs the jobs of the cleanup in the current tick, although it is no multiple of their interval. */
function run_refresh(): void {
  for (const { interval, run } of runtime.jobs) {
    if (interval === constants.cleanup_interval) run(game.tick);
  }
}

/** What the jobs call. The squirrels have their own list, and squirrels/module_test.ts checks what its jobs call. */
const JOB_FUNCTIONS: [module_name: string, module: object, functions: string[]][] = [
  ["regions", regions, ["refresh_active_regions", "process_queue", "forget_expired_events"]],
  ["selection", selection, ["refresh_locked_squirrel_selections", "refresh_overlays"]],
  ["feeders", feeders, ["sync_registered"]],
  ["retaliation", retaliation, ["forget_expired"]],
  ["delayed_tasks", delayed_tasks, ["run_due"]],
  ["storage", storage_lib, ["ensure"]],
  ["squirrels", squirrels, ["forget_expired_targets"]],
  ["incidents", incidents, ["forget_expired_rough_handling", "forget_expired_incidents"]],
];

describe("runtime order of the repeating jobs", () => {
  let noted: noted_calls.NotedCalls;

  before_each(() => {
    prepare();
    noted = noted_calls.create();
    for (const [module_name, module, functions] of JOB_FUNCTIONS) {
      for (const key of functions) noted.replace(`${module_name}.${key}`, module, key);
    }
    for (const [index, job] of squirrels.jobs.entries()) noted.replace(`squirrels.jobs[${index}]`, job, "run");
  });
  after_each(() => {
    noted.restore();
    restore();
  });

  it("runs all jobs in their order in a tick in which all of them are due", () => {
    run_tick(1200);

    assert.same(
      [
        "delayed_tasks.run_due 1200",
        "regions.refresh_active_regions false",
        "regions.process_queue 3 1200",
        "selection.refresh_locked_squirrel_selections 1200",
        "feeders.sync_registered",
        "selection.refresh_overlays 1200",
        "squirrels.jobs[0] 1200",
        "squirrels.jobs[1] 1200",
        "squirrels.jobs[2] 1200",
        "squirrels.jobs[3] 1200",
        "squirrels.jobs[4] 1200",
        "squirrels.jobs[5] 1200",
        "storage.ensure",
        "squirrels.forget_expired_targets 1200",
        "incidents.forget_expired_rough_handling 1200",
        "incidents.forget_expired_incidents 1200",
        "retaliation.forget_expired 1200",
        "regions.forget_expired_events 1200",
        "regions.refresh_active_regions true",
      ],
      noted.calls,
    );
  });

  it("runs each job as often as its interval says", () => {
    const on_tick_handler = recorded_handlers().events.get(defines.events.on_tick)!;

    for (const tick of $range(1, 600)) on_tick_handler({ tick });

    assert.same(
      {
        "delayed_tasks.run_due": 600,
        // In every tick, and in the cleanup.
        "regions.refresh_active_regions": 601,
        "regions.process_queue": 600,
        "selection.refresh_locked_squirrel_selections": 600,
        "feeders.sync_registered": 40,
        "selection.refresh_overlays": 10,
        "squirrels.jobs[0]": 600,
        "squirrels.jobs[1]": 2,
        "squirrels.jobs[2]": 600,
        "squirrels.jobs[3]": 30,
        "squirrels.jobs[4]": 30,
        "squirrels.jobs[5]": 30,
        "storage.ensure": 1,
        "squirrels.forget_expired_targets": 1,
        "incidents.forget_expired_rough_handling": 1,
        "incidents.forget_expired_incidents": 1,
        "retaliation.forget_expired": 1,
        "regions.forget_expired_events": 1,
      },
      noted.counts,
    );
  });
});

describe("runtime periodic refresh", () => {
  before_each(prepare);
  after_each(restore);

  it("grows ready saplings, picked nut trees and mined nut trees", () => {
    const sapling = spawn(constants.names.nut_sapling, at(3, 0), { force: "neutral" });
    const picked = spawn(constants.names.nut_tree_harvested, at(8, 0), { force: "neutral" });
    register_due(sapling, game.tick);
    register_due(picked, game.tick);
    harvest(at(13, 0), game.tick - 1);

    // The refresh leaves them to their delayed tasks, which run in every tick.
    run_refresh();
    assert.is_true(sapling.valid);
    assert.is_true(picked.valid);
    assert.equal(1, storage.pending_entity_replacements.length);
    run_tick(game.tick + 1);

    assert.is_not_nil(surface().find_entity(constants.names.nut_tree, at(3, 0)));
    assert.is_not_nil(surface().find_entity(constants.names.nut_tree, at(8, 0)));
    assert.is_not_nil(surface().find_entity(constants.names.nut_tree_harvested, at(13, 0)));
  });

  it("forgets target cooldowns and rough handling that are over", () => {
    const handled_tick = game.tick - constants.squirrel_damage_attribution_cooldown;
    loose_storage().squirrel_target_cooldowns = { over: game.tick, running: game.tick + 1 };
    loose_storage().squirrel_damage_attribution = { over: handled_tick, running: handled_tick + 1 };

    run_refresh();

    assert.same({ running: game.tick + 1 }, storage.squirrel_target_cooldowns);
    assert.same({ running: handled_tick + 1 }, storage.squirrel_damage_attribution);
  });

  it("forgets incidents that are older than the retaliation window", () => {
    const oldest_tick = game.tick - constants.retaliation_window;
    const kept = { incident_id: 2, tick: oldest_tick, surface_index: surface().index };
    loose_storage().squirrel_incidents = {
      [1]: { incident_id: 1, tick: oldest_tick - 1, surface_index: surface().index },
      [2]: kept,
    };

    run_refresh();

    assert.same([kept], remote.call(constants.mod_name, "debug_get_squirrel_incidents", surface().index));
  });

  it("forgets old region events far from every player and keeps the recent ones", () => {
    const windows = {
      tree_loss_events: constants.recent_tree_loss_window,
      squirrel_death_events: constants.squirrel_conflict_window,
      rough_handling_events: constants.squirrel_conflict_window,
      relocation_events: constants.squirrel_conflict_window,
    };
    const note = {
      tree_loss_events: regions.note_tree_loss,
      squirrel_death_events: regions.note_squirrel_death,
      rough_handling_events: regions.note_rough_handling,
      relocation_events: regions.note_successful_relocation,
    };
    const far = at(3000, 0);
    let region: Region | undefined;
    for (const [field_name, window] of pairs(windows)) {
      note[field_name](surface().index, far, 1, game.tick - window - 1);
      region = note[field_name](surface().index, far, 1, game.tick - window);
    }

    run_refresh();

    for (const [field_name, window] of pairs(windows)) {
      assert.same([{ tick: game.tick - window, amount: 1 }], region![field_name], field_name);
    }
    assert.is_true(region!.dirty);
  });

  it("queues the regions again although the player did not move", () => {
    run_refresh();
    storage.region_refresh_queue = [];
    storage.region_refresh_enqueued = new LuaMap();

    run_refresh();

    assert.equal(25, storage.region_refresh_queue.length);
  });

  it("sets up storage that is missing", () => {
    loose_storage().saplings = undefined;

    run_refresh();

    assert.same({}, storage.saplings);
  });
});

/**
 * A selected feeder with nuts that the mod does not track yet, and storage
 * without a key that the setup adds.
 */
function prepare_untracked_world(): void {
  const feeder = spawn(constants.names.feeder, at(-5.5, 0.5));
  feeder.insert({ name: constants.names.nut, count: 20 });
  selection_debug.feeder.show(player(), feeder, game.tick);
  loose_storage().squirrel_incidents = undefined;
}

function check_tracked_world(): void {
  assert.is_nil(selection_debug.feeder.state(player().index));
  assert.same({}, storage.squirrel_incidents);
  const feeder = surface().find_entity(constants.names.feeder, at(-5.5, 0.5));
  assert.equal(20, storage.feeders.get(feeder!.unit_number!)!.nut_count);
}

describe("runtime start of a game or a new mod version", () => {
  before_each(prepare);
  after_each(restore);

  it("plants the starting grove, tracks the feeders and recomputes three regions at the start of a game", () => {
    prepare_untracked_world();
    player().force.set_spawn_position(ORIGIN, surface());

    recorded_handlers().setup.get("on_init")!();

    check_tracked_world();
    assert.equal(
      constants.starting_grove_target,
      surface().count_entities_filtered({
        name: constants.names.nut_tree,
        area: area_around(ORIGIN, constants.starting_grove_radius),
      }),
    );
    assert.equal(22, storage.region_refresh_queue.length);
  });

  it("calculates the region of a player at the start of a game, with the trees of the grove", () => {
    player().force.set_spawn_position(ORIGIN, surface());

    recorded_handlers().setup.get("on_init")!();

    const coord = regions.position_to_region_coord(ORIGIN);
    const nut_trees = surface().count_entities_filtered({
      name: constants.names.nut_tree,
      area: regions.region_area(coord.x, coord.y),
    });
    assert.is_true(nut_trees > 0);
    assert.same({ dirty: false, nut_trees, picked: 0 }, counted());
    assert.equal(game.tick, raw_region(ORIGIN).last_updated_tick);
  });

  it("calculates all regions around a player who joins after the start of a game", () => {
    // A new game has no player yet when on_init runs.
    const changeable: { active: (this: void) => player_places.ActivePlace[] } = player_places;
    const { active } = player_places;
    changeable.active = () => [];
    const [is_ok, message] = pcall(recorded_handlers().setup.get("on_init")!);
    changeable.active = active;
    assert.is_true(is_ok, tostring(message));
    assert.equal(0, storage.region_refresh_queue.length);

    // Three regions per tick.
    for (const _ of $range(1, 9)) run_tick(game.tick);

    const radius = constants.active_region_radius;
    for (const dx of $range(-radius, radius)) {
      for (const dy of $range(-radius, radius)) {
        const region = raw_region(at(dx * constants.region_tile_span, dy * constants.region_tile_span));
        assert.is_false(region.dirty, `${dx},${dy}`);
        assert.equal(game.tick, region.last_updated_tick, `${dx},${dy}`);
      }
    }
  });

  it("tracks the feeders, calms panicked squirrels and queues all regions for a new mod version", () => {
    prepare_untracked_world();
    const [squirrel, squirrel_id] = spawn_squirrel(at(0, 10));
    squirrel.destroy();
    storage.squirrels.get(squirrel_id)!.entity = spawn(constants.names.squirrel_panicked, at(0, 10));
    storage.player_region_centers = new LuaMap();

    recorded_handlers().setup.get("on_configuration_changed")!();

    check_tracked_world();
    assert.equal(constants.names.squirrel, squirrels.entity_for_squirrel_id(squirrel_id)!.name);
    assert.equal(25, storage.region_refresh_queue.length);
  });

  it("forgets the loot of a panicked squirrel when the player removed the mod with the item", () => {
    const [squirrel, squirrel_id] = spawn_squirrel(at(0, 10));
    squirrel.destroy();
    const record = storage.squirrels.get(squirrel_id)!;
    record.entity = spawn(constants.names.squirrel_panicked, at(0, 10));
    record.carrying = { name: "item-of-a-removed-mod", count: 1, quality: "normal" };

    recorded_handlers().setup.get("on_configuration_changed")!();

    assert.is_nil(record.carrying);
    assert.equal(constants.names.squirrel, squirrels.entity_for_squirrel_id(squirrel_id)!.name);
  });

  for (const [setup, queued] of [
    // At the start of a game, three regions are recomputed at once.
    ["on_init", 22],
    ["on_configuration_changed", 25],
  ] as const) {
    it(`draws the nuts of the feeders again: ${setup}`, () => {
      prepare_untracked_world();

      recorded_handlers().setup.get(setup)!();

      assert.is_true(only_entry(storage.feeders).nuts_drawing!.valid);
    });

    it(`queues the regions again although the player did not move: ${setup}`, () => {
      regions.refresh_active_regions(false);
      storage.region_refresh_queue = [];
      storage.region_refresh_enqueued = new LuaMap();

      recorded_handlers().setup.get(setup)!();

      assert.equal(queued, storage.region_refresh_queue.length);
    });
  }
});

/** The same calls as in src/migrations/2026-12-26-rebuild-squirrel-indexes.ts, which a test cannot run. */
function load_save(): void {
  storage_lib.ensure();
  squirrel_migrations.rebuild_indexes();
}

function add_old_stash(): LuaEntity {
  const coord = regions.position_to_region_coord(ORIGIN);
  const stash = spawn(constants.names.stash, at(12, 0), { force: "neutral" });
  storage.squirrel_stashes.set(
    surface().index,
    by_id({
      stash_id: 1,
      entity: stash,
      surface_index: surface().index,
      region_x: coord.x,
      region_y: coord.y,
      position: stash.position,
    }),
  );
  storage.next_squirrel_stash_id = 2;
  return stash;
}

function counted_squirrels(): uint32 {
  const coord = regions.position_to_region_coord(ORIGIN);
  return squirrels_debug.count_region_squirrels(surface().index, coord.x, coord.y);
}

// Commit 1e03673 from 2026-04-10 added the indexes of the squirrels and stashes.
describe("runtime load of a save without squirrel indexes", () => {
  before_each(prepare);
  after_each(restore);

  const OLD_KEYS = [
    "squirrel_region_index",
    "squirrel_entity_index",
    "squirrel_stashes_by_region",
    "squirrel_stash_target_counts",
  ];

  /** Adds a squirrel with the fields that a record had in such a save. */
  function add_old_squirrel(position: MapPosition): SquirrelRecord {
    const squirrel_id = storage.next_squirrel_id;
    storage.next_squirrel_id = squirrel_id + 1;
    const coord = regions.position_to_region_coord(ORIGIN);
    storage.squirrels.set(squirrel_id, {
      squirrel_id,
      entity: spawn(constants.names.squirrel, position, {
        force: game.forces[constants.squirrel_force_name] ?? "player",
      }),
      surface_index: surface().index,
      home_position: position,
      region_x: coord.x,
      region_y: coord.y,
      state: "calm",
      mode: "idle",
      next_decision_tick: game.tick + 1000,
      action_due_tick: game.tick + 1000,
      last_action_tick: 0,
      roam_step: 0,
    });
    for (const key of OLD_KEYS) {
      loose_storage()[key] = undefined;
    }
    return storage.squirrels.get(squirrel_id)!;
  }

  before_each(() => {
    if (!game.forces[constants.squirrel_force_name]) {
      game.create_force(constants.squirrel_force_name);
    }
  });

  it("counts an old squirrel and shows its panel", () => {
    const record = add_old_squirrel(at(5, 0));

    load_save();

    assert.equal(1, counted_squirrels());
    assert.equal(record.squirrel_id, squirrels.squirrel_id_for_entity(record.entity));
    const shown = selection_debug.squirrel.show(player(), record.entity, game.tick);
    assert.is_not_nil(shown);
    assert.equal("calm", shown!.state);
  });

  it("lets an old squirrel flee when the engineer hurts it", () => {
    const record = add_old_squirrel(at(5, 0));
    load_save();

    record.entity.damage(1, player().force, "physical", undefined, player().character);

    assert.equal("flee", record.mode);
  });

  it("relocates an old squirrel that the player selected", () => {
    const record = add_old_squirrel(at(5, 0));
    const coord = regions.position_to_region_coord(ORIGIN);
    scene.fill_region_with_forest(coord.x + 1, coord.y, 6);
    const technology = player().force.technologies[constants.technologies.wildlife_relocation]!;
    technology.researched = true;
    load_save();
    player().selected = record.entity;
    assert.equal(record.entity, player().selected);

    handler_of(constants.names.relocation_input)({
      player_index: player().index,
      input_name: constants.names.relocation_input,
      tick: game.tick,
    });

    technology.researched = false;
    assert.is_true(record.relocated);
    assert.equal(coord.x + 1, record.region_x);
    assert.equal(0, counted_squirrels());
  });

  it("removes an old squirrel when every player is far away", () => {
    const record = add_old_squirrel(at(5, 0));
    load_save();
    player().teleport(at(320, 0), surface());

    run_tick(next_busy_tick());

    assert.is_false(record.entity.valid);
    assert.same({}, storage.squirrels);
  });

  it("lets an old squirrel use an old stash", () => {
    const record = add_old_squirrel(at(5, 0));
    const stash = add_old_stash();

    load_save();

    assert.equal(
      stash,
      squirrels_debug.ensure_stash(record, { name: "iron-plate", count: 1, quality: "normal" }, at(5, 0)),
    );
  });

  it("keeps an empty old stash while a squirrel is on its way to it", () => {
    const record = add_old_squirrel(at(5, 0));
    const stash = add_old_stash();
    record.stash_id = 1;

    load_save();

    squirrels_debug.cleanup_empty_stashes();
    assert.is_true(stash.valid);
    squirrels_debug.set_record_stash(record, undefined);
    squirrels_debug.cleanup_empty_stashes();
    assert.is_false(stash.valid);
  });

  it("does not count squirrels on their way to a stash that is gone", () => {
    const without_record = add_old_squirrel(at(5, 0));
    const without_entity = add_old_squirrel(at(8, 0));
    add_old_stash().destroy();
    without_record.stash_id = 99;
    without_entity.stash_id = 1;
    loose_storage().squirrel_stash_target_counts = { [1]: 1, [99]: 1 };

    load_save();

    assert.same({}, storage.squirrel_stash_target_counts);
  });

  it("changes nothing when it runs again", () => {
    add_old_squirrel(at(5, 0)).stash_id = 1;
    add_old_squirrel(at(8, 0)).stash_id = 1;
    add_old_stash();
    load_save();
    assert.same({ [1]: 2 }, storage.squirrel_stash_target_counts);
    const before: Record<string, unknown> = {};
    for (const key of ["squirrels", "squirrel_stashes", ...OLD_KEYS]) {
      before[key] = util.table.deepcopy(loose_storage()[key]);
    }

    load_save();

    assert.equal(2, counted_squirrels());
    for (const [key, value] of pairs(before)) {
      assert.same(value, loose_storage()[key], key);
    }
  });

  it("drops the loot of a killed old squirrel where it died", () => {
    const record = add_old_squirrel(at(12, 0));
    record.carrying = { name: "iron-plate", count: 3 };
    record.entity.teleport(at(-12, 0));
    load_save();

    record.entity.die(player().force, player().character);

    assert.same({}, storage.squirrels);
    assert.equal(3, surface().count_entities_filtered({ name: "item-on-ground", area: area_around(at(-12, 0), 4) }));
    assert.equal(0, surface().count_entities_filtered({ name: "item-on-ground", area: area_around(at(12, 0), 4) }));
  });

  it("drops the loot of an old squirrel whose entity is gone", () => {
    const record = add_old_squirrel(at(5, 0));
    record.carrying = { name: "iron-plate", count: 3 };
    record.entity.destroy();

    load_save();
    assert.equal(1, counted_squirrels());
    run_tick(math.ceil(game.tick / constants.squirrel_cleanup_interval) * constants.squirrel_cleanup_interval);

    assert.same({}, storage.squirrels);
    assert.equal(0, counted_squirrels());
    assert.equal(3, surface().count_entities_filtered({ name: "item-on-ground", area: area_around(at(5, 0), 4) }));
  });

  it("keeps squirrels above the limit of a region until every player is far away", () => {
    const coord = regions.position_to_region_coord(ORIGIN);
    scene.fill_region_with_forest(coord.x, coord.y, 6);
    for (const index of $range(1, 2 * constants.max_visible_squirrels_per_region)) {
      add_old_squirrel(at(index - 8, 10));
    }
    load_save();
    function living_squirrels(): uint32 {
      let living = 0;
      for (const [, record] of storage.squirrels) {
        if (record.entity.valid && record.region_x === coord.x && record.region_y === coord.y) {
          living += 1;
        }
      }
      return living;
    }

    run_tick(next_busy_tick());
    run_tick(next_busy_tick() + 60);
    assert.equal(16, counted_squirrels());
    assert.equal(16, living_squirrels());

    player().teleport(at(320, 0), surface());
    run_tick(next_busy_tick());
    assert.equal(0, living_squirrels());
    assert.equal(0, counted_squirrels());
  });
});
