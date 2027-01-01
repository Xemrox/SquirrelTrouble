// Behavioral tests for scripts/squirrels/placeholder.ts: the placeholder stays under its squirrel, whatever takes it from
// the belt, and nobody keeps it.

import type { LuaEntity, LuaSurface, LuaTransportLine, MapPosition, uint32 } from "factorio:runtime";
import * as field from "./field";
import * as constants from "../../scripts/constants";
import * as belt_ops from "../../scripts/squirrels/belt";
import * as belt_theft from "../../scripts/squirrels/belt_theft";
import * as squirrels_debug from "../../scripts/squirrels/debug";
import * as placeholder from "../../scripts/squirrels/placeholder";
import * as target_ops from "../../scripts/squirrels/target";
import type { SquirrelRecord } from "../../scripts/storage";

const at = field.at;
const surface = field.surface;
const PLACEHOLDER = constants.names.belt_placeholder;
const { north: NORTH, east: EAST, south: SOUTH, west: WEST } = defines.direction;

type TakeBack = (this: void, surface: LuaSurface, position: MapPosition) => void;
const changeable: { take_back: TakeBack } = placeholder;
const take_back: TakeBack = placeholder.take_back;

function place(name: string, dx: number, dy: number, direction: defines.direction = EAST): LuaEntity {
  const entity = surface().create_entity({ name, position: at(dx, dy), direction, force: "player" });
  assert.is_not_nil(entity);
  return entity!;
}

function place_line(): LuaTransportLine {
  return place("transport-belt", 0, 0).get_transport_line(1);
}

/** Fills the first line of the belt. */
function fill_line(line: LuaTransportLine, name: string): void {
  for (const index of $range(0, 3)) assert.is_true(line.insert_at(index * 0.25, { name, count: 1 }));
}

/** An inserter that takes items from the north, and has fuel. */
function place_inserter(dx: number, dy: number): LuaEntity {
  const inserter = place("burner-inserter", dx, dy, NORTH);
  inserter.get_fuel_inventory()!.insert({ name: "coal", count: 5 });
  return inserter;
}

function holds_placeholder(inserter: LuaEntity): boolean {
  const hand = inserter.held_stack;
  return hand.valid_for_read && hand.name === PLACEHOLDER;
}

function placeholder_count(belt: LuaEntity): uint32 {
  return squirrels_debug.debug_blocked_place_count(surface().index, belt.position);
}

function sit_down(belt: LuaEntity): SquirrelRecord {
  const record = field.spawn_squirrel(at(0, 3), at(-6, 0));
  record.target = target_ops.serialize_target(belt, "belt", undefined, 1);
  record.intent = "inspect";
  belt_theft.start_belt_block(record, record.entity, belt, game.tick);
  return record;
}

/** The squirrel stays on the belt until something else ends its ride. */
function stay_for_long(record: SquirrelRecord): void {
  record.blocking_until_tick = game.tick + 10000;
  record.action_due_tick = game.tick + 10000;
}

/** The belts form a ring, so the ride does not end there. */
function place_ring(): LuaEntity[] {
  return [
    place("transport-belt", 0, 0, EAST),
    place("transport-belt", 1, 0, SOUTH),
    place("transport-belt", 1, 1, WEST),
    place("transport-belt", 0, 1, NORTH),
  ];
}

function place_robots(): LuaEntity {
  field.place("electric-energy-interface", at(8, 8));
  field.place("substation", at(5, 8));
  const roboport = field.place("roboport", at(0, 7));
  roboport.insert({ name: "construction-robot", count: 2 });
  return roboport;
}

describe("squirrels.placeholder", () => {
  let player_position: MapPosition;

  before_each(() => {
    field.set_up();
    const player = game.players[1]!;
    player_position = player.position;
    player.teleport(at(-14, 0), surface());
  });

  after_each(() => {
    changeable.take_back = take_back;
    field.tear_down();
    game.players[1]!.teleport(player_position, surface());
  });

  it("returns the new placeholder, not one that lies there already", () => {
    const line = place_line();
    const [, far] = placeholder.put(line, 0.8);
    const [, near] = placeholder.put(line, 0.3);
    const far_id = far!.unique_id;
    const near_id = near!.unique_id;

    assert.not_equal(far_id, near_id);
    assert.is_true(math.abs(far!.position - 0.8) < 0.05 && math.abs(near!.position - 0.3) < 0.05);
    assert.equal(near_id, placeholder.find_on_line(line, near_id)!.unique_id);
    assert.is_nil(placeholder.find_on_line(line, near_id + far_id));
  });

  it("is found on the next belt when the game moves it there", () => {
    const line = place_line();
    const next_belt = place("transport-belt", 1, 0);
    for (const dx of $range(2, 4)) place("transport-belt", dx, 0);

    // The game joins the lines of the belts after about 90 ticks.
    async(130);
    after_ticks(120, () => {
      const [found_line, item] = placeholder.put(line, 0);

      assert.equal(next_belt, found_line!.owner);
      assert.equal(PLACEHOLDER, item!.stack.name);
      done();
    });
  });

  it("fits between items that moved up in the meantime", () => {
    const line = place_line();
    fill_line(line, "iron-plate");

    placeholder.put(line, 0.25);

    assert.equal(1, line.get_item_count(PLACEHOLDER));
    assert.equal(4, line.get_item_count("iron-plate"));
  });

  it("is found and removed on a line beside the last place, but only the one with the id", () => {
    const line = place_line();
    const [, put_item] = placeholder.put(line, 0.8);
    const [, other_item] = placeholder.put(line, 0.3);
    const id = put_item!.unique_id;
    const other_id = other_item!.unique_id;
    const [found_line, item] = placeholder.find_near(surface(), at(1, 0), id);
    assert.equal(line.owner, found_line!.owner);
    assert.equal(id, item!.unique_id);

    placeholder.remove(surface(), at(1, 0), id);

    assert.equal(1, line.get_item_count(PLACEHOLDER));
    assert.is_not_nil(placeholder.find_on_line(line, other_id));
  });

  it("goes back from the inventory of a player to the belt under the squirrel", () => {
    const line = place_line();
    const record = sit_down(line.owner);
    line.clear();
    const player = game.players[1]!;
    player.insert({ name: PLACEHOLDER, count: 1 });
    player.insert({ name: "iron-plate", count: 1 });

    belt_ops.advance_belt_ride(record, record.entity, game.tick);

    assert.equal(0, player.get_item_count(PLACEHOLDER));
    assert.equal(1, player.remove_item({ name: "iron-plate", count: 1 }));
    assert.equal(1, line.get_item_count(PLACEHOLDER));
  });

  for (const [name, stopped] of pairs({ "a moving belt": false, "a backed-up belt": true })) {
    it(`does not leave ${name} when an inserter grabs it`, () => {
      const belts: LuaEntity[] = [];
      for (const dx of $range(0, 5)) {
        const belt = place("transport-belt", dx, 0);
        belts.push(belt);
        if (stopped)
          for (const line_index of $range(1, 2)) fill_line(belt.get_transport_line(line_index), "iron-plate");
      }
      const inserter = place_inserter(2, 1);
      const chest = field.place("wooden-chest", at(2, 2));
      const record = sit_down(belts[stopped ? 2 : 0]!);

      let grabs = 0;
      changeable.take_back = (search_surface, position) => {
        if (holds_placeholder(inserter)) grabs += 1;
        take_back(search_surface, position);
      };

      async(constants.squirrel_belt_inspect_duration + 120);
      on_tick(() => {
        if (record.belt_ride) return;

        assert.is_true(stopped || grabs > 0, "the inserter never grabbed it");
        assert.equal(stopped, chest.get_item_count("iron-plate") > 0);
        assert.equal(0, chest.get_item_count(PLACEHOLDER));
        assert.is_false(holds_placeholder(inserter));
        for (const belt of belts) assert.equal(0, placeholder_count(belt));
        done();
      });
    });
  }

  it("does not go to a player who mines the belt", () => {
    const line = place_line();
    line.insert_at(0.3, { name: "iron-plate", count: 1 });
    const belt = line.owner;
    sit_down(belt);
    const player = game.players[1]!;
    player.teleport(at(-3, 0), surface());

    assert.is_true(player.mine_entity(belt, true));

    assert.equal(0, player.get_item_count(PLACEHOLDER));
    assert.equal(1, player.remove_item({ name: "iron-plate", count: 1 }));
    player.remove_item({ name: "transport-belt", count: 1 });
  });

  it("does not go to a player who mines an inserter that has just grabbed it", () => {
    const inserter = place_inserter(2, 1);
    inserter.held_stack.set_stack({ name: PLACEHOLDER, count: 1 });
    const player = game.players[1]!;
    player.teleport(at(-3, 0), surface());

    assert.is_true(player.mine_entity(inserter, true));

    assert.equal(0, player.get_item_count(PLACEHOLDER));
    assert.equal(1, player.remove_item({ name: "burner-inserter", count: 1 }));
    player.remove_item({ name: "coal", count: 5 });
  });

  it("does not lie on the ground when the belt is destroyed", () => {
    const line = place_line();
    line.insert_at(0.3, { name: "iron-plate", count: 1 });
    const record = sit_down(line.owner);
    line.owner.die();

    belt_ops.advance_belt_ride(record, record.entity, game.tick);

    assert.is_nil(record.belt_ride);
    const dropped = surface().find_entities_filtered({ type: "item-entity", position: field.CENTER, radius: 10 });
    assert.equal(1, dropped.length);
    assert.equal("iron-plate", dropped[0]!.stack.name);
  });

  for (const name of ["transport-belt", "underground-belt", "splitter"]) {
    it(`is not cloned with the other items on this belt type: ${name}`, () => {
      const belt = place(name, 0, 0);
      const line = belt.get_transport_line(2);
      line.insert_at(0.3, { name: "iron-plate", count: 1 });
      assert.is_not_nil(placeholder.put(line, 0.05)[1]);

      const clone = belt.clone({ position: { x: belt.position.x, y: belt.position.y + 5 } })!;

      assert.equal(1, clone.get_transport_line(2).get_item_count("iron-plate"));
      assert.equal(0, placeholder_count(clone));
      assert.equal(1, placeholder_count(belt));
    });
  }

  const HALVES: ("left" | "right")[] = ["left", "right"];
  for (const half of HALVES) {
    it(`rides to the ${half} half of a splitter that sorts squirrels to it`, () => {
      const start = place("transport-belt", 0, 0);
      const ends = { left: place("transport-belt", 2, 0), right: place("transport-belt", 2, 1) };
      const splitter = place("splitter", 1, 0.5);
      splitter.splitter_filter = { name: PLACEHOLDER };
      splitter.splitter_output_priority = half;
      const record = sit_down(start);

      async(200);
      on_tick(() => {
        const belt = record.belt_ride!.belt.entity;
        if (belt === start || belt === splitter) return;

        assert.equal(ends[half], belt);
        done();
      });
    });
  }

  for (const [mode, grabs_squirrel] of pairs({ whitelist: true, blacklist: false })) {
    it(`never reaches the chest of an inserter with a ${mode} of squirrels`, () => {
      const line = place_line();
      // The belt is full, so the squirrel stays in front of the inserter.
      fill_line(line, "coal");
      const chest = field.place("steel-chest", at(0, 2));
      const inserter = place_inserter(0, 1);
      inserter.use_filters = true;
      inserter.inserter_filter_mode = mode;
      inserter.set_filter(1, { name: PLACEHOLDER });
      const record = sit_down(line.owner);
      stay_for_long(record);
      const first_id = record.belt_ride!.placeholder_id;
      let was_grabbed = false;

      async(400);
      on_tick(() => {
        // After each grab, the squirrel gets a new placeholder. It has none at the end of the belt.
        const id = record.belt_ride && record.belt_ride.placeholder_id;
        if (id !== undefined && id !== first_id) was_grabbed = true;
      });
      after_ticks(300, () => {
        assert.equal(grabs_squirrel, was_grabbed);
        assert.equal(!grabs_squirrel, chest.get_item_count("coal") > 0);
        assert.equal(0, chest.get_item_count(PLACEHOLDER));
        done();
      });
    });
  }

  it("stays on the belts when robots upgrade them", () => {
    const belts = place_ring();
    const record = sit_down(belts[0]!);
    stay_for_long(record);
    const roboport = place_robots();
    const chest = field.place("storage-chest", at(4, 4));
    chest.insert({ name: "fast-transport-belt", count: 4 });

    async(60 * 30);
    // The roboport needs some power first.
    after_ticks(60, () => {
      for (const belt of belts) {
        assert.is_true(belt.order_upgrade({ target: "fast-transport-belt", force: "player" }));
      }
    });
    on_tick(() => {
      if (chest.get_item_count("transport-belt") < belts.length) return;

      assert.is_number(record.belt_ride!.placeholder_id);
      let count = 0;
      for (const belt of surface().find_entities_filtered({ name: "fast-transport-belt" })) {
        count += placeholder_count(belt);
      }
      assert.equal(1, count);
      assert.equal(0, chest.get_item_count(PLACEHOLDER));
      assert.equal(0, roboport.get_item_count(PLACEHOLDER));
      done();
    });
  });

  it("does not go to the robots that mine the belts", () => {
    const belts = place_ring();
    const record = sit_down(belts[0]!);
    stay_for_long(record);
    const roboport = place_robots();
    const chest = field.place("storage-chest", at(4, 4));

    async(60 * 30);
    // The roboport needs some power first.
    after_ticks(60, () => {
      assert.is_number(record.belt_ride!.placeholder_id);
      for (const belt of belts) assert.is_true(belt.order_deconstruction("player"));
    });
    on_tick(() => {
      if (chest.get_item_count("transport-belt") < belts.length) return;

      assert.is_nil(record.belt_ride);
      assert.equal(0, chest.get_item_count(PLACEHOLDER));
      assert.equal(0, roboport.get_item_count(PLACEHOLDER));
      done();
    });
  });
});
