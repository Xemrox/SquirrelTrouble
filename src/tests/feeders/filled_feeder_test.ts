// Behavioral tests for filled feeders in the building tools of the game: blueprints, ghosts, undo, pipette,
// and robots. A copy of a filled feeder is empty.

import type { LuaEntity, LuaInventory, LuaPlayer, MapPosition } from "factorio:runtime";
import * as scene from "tests.scene";
import * as constants from "../../scripts/constants";
import * as feeders from "../../scripts/feeders/module";

const surface = scene.surface;
const ORIGIN = { x: 3600.5, y: -3600.5 };
const NUT = constants.names.nut;
const RED = defines.wire_connector_id.circuit_red;
// Longer than robots need to build or upgrade a feeder.
const ROBOT_TICKS = 1500;

function player(): LuaPlayer {
  return game.players[1]!;
}

function create(name: string, dx: number, dy: number): LuaEntity {
  const entity = surface().create_entity({
    name,
    position: { x: ORIGIN.x + dx, y: ORIGIN.y + dy },
    force: "player",
  });
  assert.is_not_nil(entity);
  return entity!;
}

function slots(entity: LuaEntity): LuaInventory {
  return entity.get_inventory(defines.inventory.chest)!;
}

function player_items(): LuaInventory {
  return player().get_main_inventory()!;
}

function add_robots(item: string): LuaEntity {
  const power = create("electric-energy-interface", -8, 0);
  power.power_production = 1e7;
  power.electric_buffer_size = 1e9;
  power.energy = 1e9;
  create("substation", -6, 3);
  const roboport = create("roboport", -5, -1);
  roboport.energy = roboport.electric_buffer_size!;
  roboport.get_inventory(defines.inventory.roboport_robot)!.insert({ name: "construction-robot", count: 3 });
  const chest = create("storage-chest", -8, 5);
  slots(chest).insert({ name: item, count: 2 });
  return chest;
}

function ghost_of_feeder(): LuaEntity {
  const ghosts = surface().find_entities_filtered({ position: ORIGIN, radius: 0.5, type: "entity-ghost" });
  assert.equal(1, ghosts.length);
  return ghosts[0]!;
}

for (const name of [constants.names.feeder, constants.names.steel_feeder]) {
  function filled_feeder(): LuaEntity {
    const feeder = create(name, 0, 0);
    slots(feeder).insert({ name: NUT, count: 4 });
    feeders.register(feeder);
    return feeder;
  }

  /** Takes a blueprint of everything next to ORIGIN, removes it, and runs prepare before pasting. */
  function paste_blueprint(prepare?: () => void, build_mode?: defines.build_mode): void {
    const items = game.create_inventory(1);
    items[0]!.set_stack("blueprint");
    items[0]!.create_blueprint({
      surface: surface(),
      force: "player",
      area: [
        [ORIGIN.x - 1, ORIGIN.y - 1],
        [ORIGIN.x + 1, ORIGIN.y + 1],
      ],
    });
    scene.set_up(ORIGIN);
    if (prepare) prepare();
    items[0]!.build_blueprint({ surface: surface(), force: "player", position: ORIGIN, build_mode });
    items.destroy();
  }

  /** An empty feeder without a drawing, and with one record. */
  function assert_empty_feeder(): void {
    const found = surface().find_entities_filtered({
      position: ORIGIN,
      radius: 0.5,
      name: constants.feeder_entity_names,
    });
    assert.equal(1, found.length);
    const feeder = found[0]!;
    assert.equal(name, feeder.name);
    assert.is_true(slots(feeder).is_empty());
    assert.equal(1, table_size(storage.feeders));
    const record = storage.feeders.get(feeder.unit_number!);
    assert.is_not_nil(record);
    assert.is_nil(record!.nuts_drawing);
    assert.equal(0, surface().count_entities_filtered({ position: ORIGIN, radius: 0.5, type: "entity-ghost" }));
  }

  tags("slow_other");
  describe("filled " + name, () => {
    let old_position: MapPosition;
    let old_ghost_setting: boolean;
    let saved_items: LuaInventory;

    before_each(() => {
      old_position = player().physical_position;
      old_ghost_setting = player().force.create_ghost_on_entity_death;
      scene.set_up(ORIGIN);
      player().teleport({ x: ORIGIN.x + 4, y: ORIGIN.y }, surface());
      saved_items = game.create_inventory(player_items().length);
      for (const index of $range(0, player_items().length - 1)) {
        saved_items[index]!.swap_stack(player_items()[index]!);
      }
    });

    after_each(() => {
      scene.tear_down();
      player().clear_cursor();
      for (const index of $range(0, player_items().length - 1)) player_items()[index]!.set_stack(saved_items[index]);
      saved_items.destroy();
      player().force.create_ghost_on_entity_death = old_ghost_setting;
      player().teleport(old_position, surface());
    });

    it("becomes an empty feeder when robots build it from a blueprint", () => {
      async(ROBOT_TICKS + 60);
      filled_feeder();
      paste_blueprint();
      ghost_of_feeder();
      add_robots(name);

      after_ticks(ROBOT_TICKS, () => {
        assert_empty_feeder();
        done();
      });
    });

    it("becomes an empty feeder when a player builds it on its ghost", () => {
      async(100);
      filled_feeder();
      paste_blueprint();
      ghost_of_feeder();
      player().cursor_stack!.set_stack({ name, count: 1 });
      player().build_from_cursor({ position: ORIGIN });

      after_ticks(constants.feeder_visual_update_interval + 1, () => {
        assert_empty_feeder();
        done();
      });
    });

    it("becomes an empty feeder when its ghost is revived, with its wire to a neighbour that is built later", () => {
      async(100);
      const feeder = filled_feeder();
      const neighbour = create("wooden-chest", 0, 1);
      feeder.get_wire_connector(RED, true).connect_to(neighbour.get_wire_connector(RED, true));
      paste_blueprint();
      const ghosts = surface().find_entities_filtered({ position: ORIGIN, radius: 2, type: "entity-ghost" });
      assert.equal(2, ghosts.length);
      let neighbour_ghost: LuaEntity | undefined;
      for (const ghost of ghosts) {
        if (ghost.ghost_name === name) ghost.revive({ raise_revive: true });
        else neighbour_ghost = ghost;
      }

      after_ticks(constants.feeder_visual_update_interval + 1, () => {
        assert_empty_feeder();
        assert.is_not_nil(neighbour_ghost);
        const [, built] = neighbour_ghost!.revive();
        assert.is_not_nil(built);
        const connections = built!.get_wire_connector(RED, true).connections;
        assert.equal(1, connections.length);
        assert.equal(name, connections[0]!.target.owner.name);
        done();
      });
    });

    it("stays with its nuts when an empty one is pasted over it with superforced building", () => {
      async(ROBOT_TICKS + 60);
      create(name, 0, 0);
      let pasted_over: LuaEntity | undefined;
      paste_blueprint(() => {
        add_robots(name);
        pasted_over = filled_feeder();
        feeders.sync_registered();
      }, defines.build_mode.superforced);
      const feeder = pasted_over!;
      const unit_number = feeder.unit_number!;

      function assert_unchanged(): void {
        assert.is_true(feeder.valid);
        assert.equal(unit_number, feeder.unit_number);
        assert.is_false(feeder.to_be_deconstructed());
        assert.equal(0, surface().count_entities_filtered({ position: ORIGIN, radius: 0.5, type: "entity-ghost" }));
        assert.equal(4, slots(feeder).get_item_count(NUT));
        assert.is_true(storage.feeders.get(unit_number)!.nuts_drawing!.valid);
      }

      assert_unchanged();
      after_ticks(ROBOT_TICKS, () => {
        assert_unchanged();
        done();
      });
    });

    it("is built again by robots after it was destroyed", () => {
      async(ROBOT_TICKS + 60);
      player().force.create_ghost_on_entity_death = true;
      add_robots(name);
      filled_feeder().die("enemy");
      ghost_of_feeder();

      after_ticks(ROBOT_TICKS, () => {
        assert_empty_feeder();
        done();
      });
    });

    it("comes back when a player undoes mining it", () => {
      async(ROBOT_TICKS + 100);
      add_robots(name);
      assert.is_true(player().mine_entity(filled_feeder(), true));
      assert.equal(1, player_items().get_item_count(name));
      assert.equal(4, player_items().get_item_count(NUT));

      after_ticks(5, () => {
        assert.is_true(player().undo_redo_stack.undo());
        after_ticks(ROBOT_TICKS, () => {
          assert_empty_feeder();
          done();
        });
      });
    });

    it("gives its item to the pipette", () => {
      player_items().insert({ name, count: 1 });

      assert.is_true(player().pipette(prototypes.entity[name]!));

      assert.equal(name, player().cursor_stack!.name);
    });

    it("keeps nuts, slot limit and wires when robots upgrade it", () => {
      async(ROBOT_TICKS + 60);
      const chest = add_robots(name);
      const feeder = filled_feeder();
      const old_unit_number = feeder.unit_number;
      slots(feeder).set_bar(slots(feeder).length);
      const neighbour = create("wooden-chest", 2, 0).get_wire_connector(RED, true);
      feeder.get_wire_connector(RED, true).connect_to(neighbour);
      assert.is_true(feeder.order_upgrade({ target: { name, quality: "normal" }, force: "player" }));

      after_ticks(ROBOT_TICKS, () => {
        assert.is_false(feeder.valid);
        const upgraded = neighbour.connections[0]!.target.owner;
        assert.equal(name, upgraded.name);
        assert.not_equal(old_unit_number, upgraded.unit_number);
        assert.is_false(upgraded.to_be_upgraded());
        assert.equal(4, slots(upgraded).get_item_count(NUT));
        assert.equal(slots(upgraded).length, slots(upgraded).get_bar());
        assert.equal(1, table_size(storage.feeders));
        assert.is_true(storage.feeders.get(upgraded.unit_number!)!.nuts_drawing!.valid);
        assert.equal(2, slots(chest).get_item_count(name));
        done();
      });
    });
  });
}
