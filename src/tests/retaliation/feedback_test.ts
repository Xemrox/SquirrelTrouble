// Behavioral tests for scripts/retaliation/feedback.ts: the pins, alerts, and messages after an incident.

import type {
  Alert,
  BoundingBox,
  LocalisedString,
  LuaCustomChartTag,
  LuaEntity,
  LuaForce,
  LuaPin,
  LuaPlayer,
  LuaSurface,
  MapGenSettings,
  MapPosition,
  PlayerIndex,
  SignalID,
  uint32,
} from "factorio:runtime";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as squirrels from "../../scripts/squirrels/module";
import { fill_region_with_forest, spawn_forest, surface, track_entity } from "../scene";
import * as constants from "../../scripts/constants";
import * as delayed_tasks from "../../scripts/delayed_tasks";
import * as incidents from "../../scripts/incidents/module";
import * as regions from "../../scripts/regions/module";
import * as retaliation_debug from "../../scripts/retaliation/debug";
import * as retaliation from "../../scripts/retaliation/module";
import type { RetaliationFeedback } from "../../scripts/storage";
import * as theft_scene from "../squirrels/theft_scene";
import * as death_scene from "./death_scene";
import { build_nest, expire_feedback, from_origin, move_expiry, new_incident, ORIGIN, player } from "./death_scene";

const DESTINATION = from_origin(6, 0);
const ON_SMALL_MAP: MapPosition = { x: 0, y: 0 };

function add_marker(position: MapPosition, text: string): LuaCustomChartTag {
  const tag = player().force.add_chart_tag(surface(), { position, text });
  assert.is_not_nil(tag);
  return tag!;
}

/** Returns the entry of the pin. */
function report_death(position: MapPosition): RetaliationFeedback {
  retaliation.notify(surface(), player().force, player().index, new_incident({ position }));
  const entries = retaliation_debug.storage_feedback();
  return entries[entries.length - 1]!;
}

function report_relocation(target_player: LuaPlayer, squirrel_id?: uint32): void {
  retaliation.notify_relocation(
    target_player,
    squirrel_id,
    new_incident({
      kind: "relocation",
      destination_region_x: 7,
      destination_region_y: -8,
      destination_position: DESTINATION,
    }),
  );
}

/** The pin of the only entry, which is a relocation. */
function relocation_pin(): LuaPin {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the entry of a death has a chart tag
  return retaliation_debug.storage_feedback()[0]!.tag as LuaPin;
}

/**
 * The game can chart an area later than the script asks for it. So this runs action with a stand-in for the force, and
 * checks the area that the script asks for.
 */
function assert_charts_around(center: MapPosition, action: (force: LuaForce) => void): void {
  const areas: BoundingBox[] = [];
  const force = {
    chart: (_: LuaSurface, area: BoundingBox) => {
      areas.push(area);
    },
    add_chart_tag: () => undefined,
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in has only the functions that the test needs
  action(force as unknown as LuaForce);

  assert.equal(1, areas.length);
  const { left_top, right_bottom } = areas[0]!;
  for (const axis of ["x", "y"] as const) {
    const before = center[axis] - left_top[axis];
    const after = right_bottom[axis] - center[axis];
    assert.is_true(before > 0 && after > 0, axis + ": the area does not surround the place");
    assert.is_true(before + after < 32, axis + ": the area is larger than a chunk");
  }
}

describe("retaliation marks on the map", () => {
  before_each(death_scene.set_up);
  after_each(death_scene.tear_down);

  it("shows the map around the place of a death", () => {
    assert_charts_around(ORIGIN, (force) => {
      retaliation.notify(surface(), force, undefined, new_incident());
    });
  });

  it("shows the map around the destination of a relocation", () => {
    assert_charts_around(DESTINATION, (force) => {
      const target_player = { valid: true, index: 1, force, add_pin: () => undefined };
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in has only the fields that the test needs
      report_relocation(target_player as unknown as LuaPlayer);
    });
  });

  it("names a player of the force as the author of a death site when the killer is unknown", () => {
    retaliation.notify(surface(), player().force, undefined, new_incident());

    assert.equal(player(), player().force.find_chart_tags(surface())[0]!.last_user);
  });

  it("removes a mark that is long over", () => {
    const pin = report_death(ORIGIN).tag!;

    assert.equal(0, expire_feedback(100));
    assert.is_false(pin.valid);
  });

  it("removes only the pin of the expired death when two squirrels died at the same place", () => {
    const first = report_death(ORIGIN);
    const second = report_death(ORIGIN);
    const first_pin = first.tag!;
    const second_pin = second.tag!;
    move_expiry(first, second.expires_tick + 1);
    remove_field(second, "tag");

    assert.equal(1, expire_feedback());
    assert.is_true(first_pin.valid);
    assert.is_false(second_pin.valid);
  });

  it("keeps all other marks when it searches for a pin by its place and text", () => {
    const entry = report_death(ORIGIN);
    const pin = entry.tag!;
    const text = entry.text!;
    const others = [
      add_marker(ORIGIN, "A nice place"),
      add_marker(ORIGIN, "Zoo"),
      add_marker(from_origin(-10, 0), text),
      add_marker(from_origin(10, 0), text),
      add_marker(from_origin(0, -10), text),
      add_marker(from_origin(0, 10), text),
    ];
    remove_field(entry, "tag");
    entry.tag_number = undefined;

    expire_feedback();

    assert.is_false(pin.valid);
    for (const index of $range(0, others.length - 1)) assert.is_true(others[index]!.valid, `marker ${index + 1}`);
  });

  it("drops the mark of a death on a surface that is gone", () => {
    async(60);
    const settings = { width: 64, height: 64 } as MapGenSettings;
    const other_surface = game.create_surface(`retaliation-test-${game.tick}`, settings);
    retaliation.notify(
      other_surface,
      player().force,
      player().index,
      new_incident({ surface_index: other_surface.index, position: { x: 0, y: 0 } }),
    );
    assert.equal(1, retaliation_debug.storage_feedback().length);
    game.delete_surface(other_surface);

    after_ticks(2, () => {
      assert.is_false(other_surface.valid);
      assert.equal(0, expire_feedback());
      done();
    });
  });

  it("drops the mark of a player who is gone", () => {
    report_death(ORIGIN).player_index = 99;

    assert.equal(0, expire_feedback());
  });

  it("drops the alert of a nest that is gone", () => {
    const nest = build_nest(from_origin(18, 0));
    const incident = new_incident();
    incident.revenge_source = retaliation.escalate(incident).revenge_source;
    retaliation.notify(surface(), player().force, player().index, incident);
    assert.equal(2, retaliation_debug.storage_feedback().length);
    nest.destroy();

    assert.equal(0, expire_feedback());
  });

  it("pins a relocated squirrel with its new region until the pin expires", () => {
    const squirrel_id: uint32 = remote.call(
      constants.mod_name,
      "debug_spawn_squirrel",
      surface().index,
      ORIGIN.x + 6,
      ORIGIN.y,
    )!;
    const squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id)!;
    assert.is_not_nil(squirrel_entity);
    report_relocation(player(), squirrel_id);

    const pin = relocation_pin();
    const reported: RetaliationFeedback[] = remote.call(
      constants.mod_name,
      "debug_get_retaliation_feedback",
      player().index,
    );
    assert.same([squirrel_entity], pin.targets);
    assert.equal("Relocated squirrel (7, -8)", pin.label);
    assert.equal(squirrel_entity.unit_number, reported[0]!.entity_unit_number);

    assert.equal(1, expire_feedback(-1));
    assert.is_true(pin.valid);
    assert.equal(0, expire_feedback());
    assert.is_false(pin.valid);
  });

  it("keeps the pin of a relocation in view, and names also the region 0,0", () => {
    retaliation.notify_relocation(
      player(),
      undefined,
      new_incident({
        kind: "relocation",
        destination_region_x: 0,
        destination_region_y: 0,
        destination_position: DESTINATION,
      }),
    );

    const pin = relocation_pin();
    assert.equal("Relocated squirrel (0, 0)", pin.label);
    assert.equal(surface().index, pin.surface_index);
    assert.is_true(pin.always_visible);
    assert.equal(256, pin.preview_distance);
  });

  it("keeps the pin on a relocated squirrel in view, also without a region", () => {
    const squirrel_id: uint32 = remote.call(
      constants.mod_name,
      "debug_spawn_squirrel",
      surface().index,
      ORIGIN.x + 6,
      ORIGIN.y,
    )!;
    retaliation.notify_relocation(player(), squirrel_id, new_incident({ kind: "relocation" }));

    const pin = relocation_pin();
    assert.equal("Relocated squirrel", pin.label);
    assert.is_true(pin.always_visible);
    assert.equal(256, pin.preview_distance);
  });

  it("pins nothing without a player, an incident, a destination, or for another kind of incident", () => {
    retaliation.notify_relocation(undefined, undefined, new_incident({ kind: "relocation" }));
    retaliation.notify_relocation(player(), undefined, undefined);
    retaliation.notify_relocation(player(), undefined, new_incident({ kind: "relocation" }));
    retaliation.notify_relocation(player(), undefined, new_incident({ destination_position: DESTINATION }));

    assert.equal(0, retaliation_debug.storage_feedback().length);
  });

  it("removes all pins with its text that are at most one tile away when its own pin is unknown", () => {
    const entry = report_death(ORIGIN);
    const text = entry.text!;
    const near = [add_marker(from_origin(1, 0), text), add_marker(from_origin(0, -1), text)];
    const far = [
      add_marker(from_origin(1, 1), text),
      add_marker(from_origin(-1, 1), text),
      add_marker(from_origin(-2, 0), text),
      add_marker(from_origin(0, 2), text),
    ];
    remove_field(entry, "tag");
    entry.tag_number = undefined;

    expire_feedback();

    for (const marker of near) assert.is_false(marker.valid);
    for (const marker of far) assert.is_true(marker.valid);
  });

  it("removes the expired marks between others, and keeps the order of these", () => {
    const pins: LuaCustomChartTag[] = [];
    for (const index of $range(0, 4)) {
      const entry = report_death(from_origin(index * 3, 0));
      entry.incident_id = index;
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the entry of a death has a chart tag
      pins.push(entry.tag as LuaCustomChartTag);
      if (index % 2 === 1) move_expiry(entry, entry.expires_tick - 1);
    }

    assert.equal(3, expire_feedback(-1));

    const entries = retaliation_debug.storage_feedback();
    assert.equal(0, entries[0]!.incident_id);
    assert.equal(2, entries[1]!.incident_id);
    assert.equal(4, entries[2]!.incident_id);
    assert.is_nil(entries[3]);
    for (const index of $range(0, 4)) assert.equal(index % 2 === 0, pins[index]!.valid);
  });

  it("pins the destination when the relocated squirrel has no entity", () => {
    report_relocation(player());

    const pin = relocation_pin();
    assert.same([], pin.targets);
    assert.same(DESTINATION, pin.position);
    assert.equal("Relocated squirrel (7, -8)", pin.label);
  });
});

/** Reports a death with an alert, and a relocation without a squirrel. */
function report_all_kinds(): RetaliationFeedback[] {
  build_nest(from_origin(18, 0));
  report_death_at(ORIGIN);
  report_relocation(player());
  const entries = retaliation_debug.storage_feedback();
  assert.same(
    ["death-site-pin", "revenge-source-alert", "relocation-destination-pin"],
    entries.map(({ kind }) => kind),
  );
  return entries;
}

describe("retaliation pin tasks", () => {
  before_each(death_scene.set_up);
  after_each(death_scene.tear_down);

  it("remove each pin exactly when it expires, and leave the entry of the alert to the cleanup", () => {
    const [death, alert, relocation] = report_all_kinds();
    const pins = [death!.tag!, relocation!.tag!];
    const { expires_tick } = alert!;

    delayed_tasks.run_due(expires_tick - 1);
    retaliation.forget_expired(expires_tick - 1);
    assert.equal(3, retaliation_debug.storage_feedback().length);
    for (const pin of pins) assert.is_true(pin.valid);

    delayed_tasks.run_due(expires_tick);
    for (const pin of pins) assert.is_false(pin.valid);
    assert.same([alert], retaliation_debug.storage_feedback());

    retaliation.forget_expired(expires_tick);
    assert.same([], retaliation_debug.storage_feedback());
  });

  it("do nothing when the entry of their pin is gone", () => {
    const { expires_tick } = report_death(ORIGIN);
    const kept = report_death(from_origin(5, 0));
    move_expiry(kept, expires_tick + 1);
    storage.squirrel_retaliation_feedback = [kept];

    delayed_tasks.run_due(expires_tick);

    assert.same([kept], retaliation_debug.storage_feedback());
    assert.is_true(kept.tag!.valid);
  });

  it("go away when the cleanup removes the entry of their pin", () => {
    const { expires_tick, task_id } = report_death(ORIGIN);
    assert.is_true(storage.delayed_tasks.has(task_id!));

    retaliation.forget_expired(expires_tick);

    assert.is_false(storage.delayed_tasks.has(task_id!));
  });

  // The game keeps a chart tag on a cleared surface, and a pin at a place also when the surface is deleted.
  const ways_to_lose: { name: string; lose: (this: void, lost: LuaSurface) => void }[] = [
    { name: "deleted", lose: (lost) => game.delete_surface(lost) },
    { name: "cleared", lose: (lost) => lost.clear() },
  ];
  for (const { name, lose } of ways_to_lose) {
    it(`leave the pins of a ${name} surface to the cleanup, which removes them when they expire`, () => {
      async(60);
      const lost = game.create_surface(`lost-${name}-${game.tick}`, { width: 64, height: 64 });
      const surface_index = lost.index;
      retaliation.notify(lost, player().force, player().index, new_incident({ surface_index, position: ON_SMALL_MAP }));
      retaliation.notify_relocation(
        player(),
        undefined,
        new_incident({ surface_index, kind: "relocation", destination_position: ON_SMALL_MAP }),
      );
      const [death, relocation] = retaliation_debug.storage_feedback();
      const pins = [death!.tag!, relocation!.tag!];
      const { expires_tick } = relocation!;
      lose(lost);

      after_ticks(2, () => {
        assert.same({}, storage.delayed_tasks);
        delayed_tasks.run_due(expires_tick);
        retaliation.forget_expired(expires_tick - 1);
        assert.equal(2, retaliation_debug.storage_feedback().length);
        assert.is_true(pins[1]!.valid);

        retaliation.forget_expired(expires_tick);

        assert.same([], retaliation_debug.storage_feedback());
        for (const pin of pins) assert.is_false(pin.valid);
        if (lost.valid) game.delete_surface(lost);
        done();
      });
    });
  }

  // The migration calls this. A runtime test cannot run the migration itself.
  it("remove the pins of an old save at their old due tick, and overdue ones at the next tick", () => {
    const { tick } = game;
    const [overdue, alert, waiting] = report_all_kinds();
    const pins = [overdue!.tag!, waiting!.tag!];
    overdue!.expires_tick = tick - 50;
    waiting!.expires_tick = tick + 100;
    for (const entry of [overdue!, waiting!]) {
      remove_field(entry, "feedback_id");
      remove_field(entry, "task_id");
    }
    storage.delayed_tasks = new LuaMap();
    storage.delayed_task_queue = [];

    retaliation.schedule_old_pins();

    assert.is_nil(alert!.task_id);
    assert.same(
      [
        { tick: tick + 1, id: overdue!.task_id },
        { tick: tick + 100, id: waiting!.task_id },
      ],
      storage.delayed_task_queue,
    );
    delayed_tasks.run_due(tick + 1);
    assert.is_false(pins[0]!.valid);
    delayed_tasks.run_due(tick + 99);
    assert.is_true(pins[1]!.valid);
    delayed_tasks.run_due(tick + 100);
    assert.is_false(pins[1]!.valid);
    assert.same([alert], retaliation_debug.storage_feedback());
  });
});

describe("retaliation pin on a relocated squirrel", () => {
  let squirrel_id: uint32;

  before_each(() => {
    death_scene.set_up();
    spawn_forest(18, ORIGIN);
    const coord = regions.position_to_region_coord(ORIGIN);
    fill_region_with_forest(coord.x + 2, coord.y, 5);
    squirrel_id = squirrels_debug.debug_spawn_squirrel(surface().index, from_origin(6, 1), game.tick)!;
  });

  after_each(() => {
    for (const [id] of storage.squirrels) track_entity(squirrels.entity_for_squirrel_id(id));
    for (const pin of player().get_pins()) pin.destroy();
    death_scene.tear_down();
    player().teleport({ x: 0, y: 0 }, surface());
  });

  function assert_pinned(): void {
    assert.is_true(game.tick < retaliation_debug.storage_feedback()[0]!.expires_tick);
    const pins = player().get_pins();
    assert.equal(1, pins.length);
    const pin = pins[0]!;
    assert.same([squirrels.entity_for_squirrel_id(squirrel_id)], pin.targets);
    assert.is_true(pin.always_visible);
    assert.equal(256, pin.preview_distance);
  }

  /** Relocates the squirrel to a place where the engineer is near, and maybe a belt. */
  function relocate(with_belt: boolean): LuaPin {
    const { x, y } = incidents.relocate(squirrel_id, player(), game.tick)!.destination_position!;
    player().teleport({ x, y: y - 12 }, surface());
    if (with_belt) theft_scene.create_belt_line({ x: math.floor(x) - 3.5, y: math.floor(y) + 3.5 }, 8, "iron-plate", 0);
    assert_pinned();
    return player().get_pins()[0]!;
  }

  /** The squirrel decides by itself when it sits down and gets up. */
  function when_it_has_the_variant(name: string, action: (this: void) => void): void {
    on_tick(() => {
      if (squirrels.entity_for_squirrel_id(squirrel_id)!.name !== name) return true;
      // The game removes a pin without an entity shortly after.
      after_ticks(5, action);
      return false;
    });
  }

  it("follows the squirrel when it sits down on a belt and gets up again, until the pin expires", () => {
    async(3500);
    const { label } = relocate(true);
    when_it_has_the_variant(constants.names.squirrel_sitting, () => {
      assert_pinned();
      when_it_has_the_variant(constants.names.squirrel, () => {
        assert_pinned();
        assert.equal(label, player().get_pins()[0]!.label);

        assert.equal(1, expire_feedback(-1000));
        assert_pinned();
        assert.equal(0, expire_feedback());
        assert.equal(0, player().get_pins().length);
        done();
      });
    });
  });

  it("stays without a belt", () => {
    async(1100);
    relocate(false);
    after_ticks(1000, () => {
      assert_pinned();
      done();
    });
  });

  it("does not come back when the player removed it before the squirrel sits down", () => {
    async(3500);
    relocate(true).destroy();
    when_it_has_the_variant(constants.names.squirrel_sitting, () => {
      assert.equal(0, player().get_pins().length);
      done();
    });
  });

  it("goes away with a squirrel that dies while it sits on a belt", () => {
    async(3500);
    relocate(true);
    when_it_has_the_variant(constants.names.squirrel_sitting, () => {
      assert_pinned();
      squirrels.entity_for_squirrel_id(squirrel_id)!.die();
      after_ticks(5, () => {
        assert.equal(0, player().get_pins().length);
        done();
      });
    });
  });
});

function custom_alerts(): Alert[] {
  const found: Alert[] = [];
  for (const [, alerts_by_type] of pairs(player().get_alerts({ type: defines.alert_type.custom }))) {
    for (const [, alerts] of pairs(alerts_by_type)) {
      for (const alert of alerts) found.push(alert);
    }
  }
  return found;
}

function report_death_at(position: MapPosition): void {
  const incident = new_incident({ position });
  const { retaliation_level, revenge_source } = retaliation.escalate(incident);
  incident.retaliation_level = retaliation_level;
  incident.revenge_source = revenge_source;
  retaliation.notify(surface(), player().force, player().index, incident);
}

describe("retaliation alerts", () => {
  before_each(() => {
    death_scene.set_up();
    player().remove_alert({ type: defines.alert_type.custom });
  });

  after_each(death_scene.tear_down);

  it("shows the nest that the revenge comes from, with a nut and the message of the death", () => {
    build_nest(from_origin(-30, 0));
    const nest = build_nest(from_origin(18, 0));

    report_death_at(ORIGIN);

    // The game stores each number in a message as a text.
    const alerts = custom_alerts();
    assert.equal(1, alerts.length);
    assert.equal(nest, alerts[0]!.target);
    assert.equal(constants.names.nut, alerts[0]!.icon!.name);
    assert.same(
      ["message.squirrel-madness-squirrel-killed-warning", `${constants.retaliation_death_severity}`],
      alerts[0]!.message,
    );
  });

  it("shows no alert when there is no nest", () => {
    report_death_at(ORIGIN);

    assert.equal(0, custom_alerts().length);
    assert.equal(1, retaliation_debug.storage_feedback().length);
  });

  it("shows no alert when the nest is gone before the players hear of the death", () => {
    const nest = build_nest(from_origin(18, 0));
    const incident = new_incident();
    incident.revenge_source = retaliation.escalate(incident).revenge_source;
    nest.destroy();
    // This one is close, but not where the revenge comes from.
    build_nest(from_origin(28, 0));

    retaliation.notify(surface(), player().force, player().index, incident);

    assert.equal(0, custom_alerts().length);
  });
});

/** A stand-in for a force. The tests of the marks cover its two functions. The force notes the authors of its marks. */
interface Force {
  chart: (this: void) => void;
  add_chart_tag: (this: void, surface: LuaSurface, tag: { last_user: StandIn }) => object | undefined;
  authors: StandIn[];
}

/** A script cannot read what LuaPlayer.print shows. These stand-ins note it. */
interface StandIn {
  index: uint32;
  valid: true;
  force: Force;
  messages: LocalisedString[];
  print: (this: void, message: LocalisedString) => void;
  alerts: { nest: LuaEntity; message: LocalisedString; on_map: boolean }[];
  add_custom_alert: (this: void, nest: LuaEntity, icon: SignalID, message: LocalisedString, on_map: boolean) => void;
}

function new_force(chart_tag?: object): Force {
  const authors: StandIn[] = [];
  return {
    chart: () => {},
    add_chart_tag: (_, { last_user }) => {
      authors.push(last_user);
      return chart_tag;
    },
    authors,
  };
}
function stand_in_player(index: uint32, player_force: Force): StandIn {
  const messages: LocalisedString[] = [];
  const alerts: StandIn["alerts"] = [];
  return {
    index,
    valid: true,
    force: player_force,
    messages,
    print: (message) => {
      messages.push(message);
    },
    alerts,
    add_custom_alert: (nest, _, message, on_map) => {
      alerts.push({ nest, message, on_map });
    },
  };
}

type Kind = "death" | "rough-handling" | "relocation";

/** Runs the action in a game with these players. Only the known one replaces a real player. */
function with_players(connected_players: StandIn[], known: StandIn | undefined, action: () => void): void {
  const globals: Record<string, unknown> = _G;
  const real_game = game;
  const stand_in = {
    connected_players,
    get_player: (index: uint32) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the number is the index of a player
      known && index === known.index ? known : real_game.get_player(index as PlayerIndex),
  };
  rawset(globals, "game", setmetatable(stand_in, { __index: real_game }));
  const [ok, message] = pcall(action);
  rawset(globals, "game", real_game);
  assert(ok, tostring(message));
}

describe("retaliation messages", () => {
  const LEVEL = 5;

  let force: Force;
  let other_force: Force;

  /** Reports an incident that the culprit caused, or a player who is not known. */
  function notify(kind: Kind, culprit: StandIn | undefined, connected_players: StandIn[], level?: number): void {
    const incident = new_incident({ kind, message_key: "message.test" });
    if (level !== undefined) incident.retaliation_level = level;
    with_players(connected_players, culprit, () => {
      retaliation.notify(
        surface(),
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in has only the functions that the test needs
        force as unknown as LuaForce,
        culprit && culprit.index,
        incident,
      );
    });
  }

  before_each(() => {
    death_scene.set_up();
    force = new_force();
    other_force = new_force();
  });

  after_each(death_scene.tear_down);

  it("tells every connected player of the force the retaliation level after a death", () => {
    const culprit = stand_in_player(1, force);
    const colleague = stand_in_player(2, force);
    const stranger = stand_in_player(3, other_force);

    notify("death", culprit, [culprit, colleague, stranger], LEVEL);

    assert.same([["message.test", LEVEL]], culprit.messages);
    assert.same([["message.test", LEVEL]], colleague.messages);
    assert.same([], stranger.messages);
  });

  it("tells the culprit when nobody of the force is connected", () => {
    const culprit = stand_in_player(1, force);
    const stranger = stand_in_player(3, other_force);

    notify("death", culprit, [stranger], LEVEL);

    assert.same([["message.test", LEVEL]], culprit.messages);
    assert.same([], stranger.messages);
  });

  it("tells only the connected players when the culprit is not connected", () => {
    const culprit = stand_in_player(1, force);
    const colleague = stand_in_player(2, force);

    notify("death", culprit, [colleague], LEVEL);

    assert.same([], culprit.messages);
    assert.same([["message.test", LEVEL]], colleague.messages);
  });

  it("tells nobody about rough handling", () => {
    const culprit = stand_in_player(1, force);

    notify("rough-handling", culprit, [culprit]);

    assert.same([], culprit.messages);
  });

  it("tells the severity of the death when the retaliation level is unknown", () => {
    const culprit = stand_in_player(1, force);

    notify("death", culprit, [culprit]);

    assert.same([["message.test", constants.retaliation_death_severity]], culprit.messages);
  });

  it("gives every connected player of the force a mark and an alert that is also on the map", () => {
    const chart_tag = { valid: true, tag_number: 7, destroy: () => {} };
    force = new_force(chart_tag);
    const culprit = stand_in_player(1, force);
    const colleague = stand_in_player(2, force);
    const stranger = stand_in_player(3, other_force);
    const nest = build_nest(from_origin(18, 0));
    const incident = new_incident({ message_key: "message.test", retaliation_level: LEVEL });
    incident.revenge_source = { name: nest.name, position: nest.position };

    with_players([culprit, colleague, stranger], culprit, () => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in has only the functions that the test needs
      retaliation.notify(surface(), force as unknown as LuaForce, culprit.index, incident);
    });

    const entries = retaliation_debug.storage_feedback();
    const kinds = ["death-site-pin", "revenge-source-alert", "death-site-pin", "revenge-source-alert"];
    assert.equal(kinds.length, entries.length);
    for (const index of $range(0, 3)) {
      assert.equal(kinds[index], entries[index]!.kind);
      assert.equal(index < 2 ? 1 : 2, entries[index]!.player_index);
    }
    assert.equal(7, entries[2]!.tag_number);
    const alerts = [{ nest, message: ["message.test", LEVEL], on_map: true }];
    assert.same(alerts, culprit.alerts);
    assert.same(alerts, colleague.alerts);
    assert.same([], stranger.alerts);
    assert.equal(1, force.authors.length);
  });

  it("names no level for an incident that is no death", () => {
    const culprit = stand_in_player(1, force);

    notify("relocation", culprit, [culprit], LEVEL);

    assert.same([["message.test"]], culprit.messages);
    assert.same([], force.authors);
  });

  it("names the culprit as the author of the death site, also when only others are connected", () => {
    const culprit = stand_in_player(1, force);
    const colleague = stand_in_player(2, force);

    notify("death", culprit, [colleague], LEVEL);
    notify("death", undefined, [colleague], LEVEL);

    assert.equal(2, force.authors.length);
    assert.equal(culprit, force.authors[0]);
    assert.equal(colleague, force.authors[1]);
  });

  it("removes the mark of a player who is not connected any more", () => {
    retaliation.notify(surface(), player().force, player().index, new_incident());
    const pin = retaliation_debug.storage_feedback()[0]!.tag!;

    with_players([], undefined, () => {
      assert.equal(0, expire_feedback());
    });

    assert.is_false(pin.valid);
  });
});
