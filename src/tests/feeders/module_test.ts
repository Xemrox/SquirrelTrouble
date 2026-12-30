// Behavioral tests for scripts/feeders/module.ts: the records of feeders (register, unregister, rebuild, and a
// record whose feeder is gone or replaced), and that a feeder keeps everything while it is filled and emptied.

import type {
  LuaContainerControlBehavior,
  LuaEntity,
  LuaInventory,
  LuaPlayer,
  LuaSurface,
  MapPosition,
  uint32,
} from "factorio:runtime";
import * as scene from "tests.scene";
import * as constants from "../../scripts/constants";
import * as inventory_ops from "../../scripts/feeders/inventory";
import * as feeders from "../../scripts/feeders/module";
import * as regions from "../../scripts/regions/module";
import type { FeederRecord } from "../../scripts/storage";

const surface = scene.surface;
const ORIGIN = { x: 1200, y: 1200 };
const NUT = constants.names.nut;

function record_of(feeder: LuaEntity): FeederRecord | undefined {
  return storage.feeders.get(feeder.unit_number!);
}

/** A record of a feeder that is not there. */
function stale_record(surface_index: uint32): FeederRecord {
  return { surface_index, position: { x: 0, y: 0 }, nut_count: 0, stocked: false };
}

function new_feeder(name: string = constants.names.feeder, position: MapPosition = ORIGIN): LuaEntity {
  const entity = surface().create_entity({ name, position, force: "player" });
  assert.is_not_nil(entity);
  return entity!;
}

/** Returns the number of slots of the new feeder. */
function place_feeder(name: string, position: MapPosition): uint32 {
  new_feeder(name, position);
  return prototypes.entity[name]!.get_inventory_size(defines.inventory.chest)!;
}

describe("feeders.module tracking", () => {
  before_each(() => {
    scene.set_up(ORIGIN);
  });

  after_each(scene.tear_down);

  it("identifies feeder entities and rejects non-feeders", () => {
    const feeder = new_feeder();
    assert.is_true(feeders.is_feeder_entity(feeder));
    assert.is_falsy(feeders.is_feeder_entity(undefined));
  });

  it("registers a feeder record keyed by unit_number", () => {
    const feeder = new_feeder();
    const record = feeders.register(feeder);

    assert.is_not_nil(record);
    assert.equal(surface().index, record!.surface_index);
    assert.is_false(record!.stocked);
    assert.is_not_nil(record_of(feeder));
  });

  it("marks the record stocked when registered above the threshold", () => {
    const feeder = new_feeder();
    feeder.get_inventory(defines.inventory.chest)!.insert({ name: NUT, count: constants.stocked_feeder_threshold });
    const record = feeders.register(feeder);
    assert.is_true(record!.stocked);
  });

  it("unregisters by entity and by raw unit_number", () => {
    const first = new_feeder();
    const first_unit = first.unit_number!;
    feeders.register(first);
    feeders.unregister(first);
    assert.is_nil(storage.feeders.get(first_unit));

    const second = new_feeder(constants.names.feeder, { x: ORIGIN.x + 4, y: ORIGIN.y });
    const second_unit = second.unit_number!;
    feeders.register(second);
    feeders.unregister(second_unit);
    assert.is_nil(storage.feeders.get(second_unit));
  });

  it("tells the region about a new feeder, a removed one, and one that vanished without an event", () => {
    const region = regions.mark_dirty(surface().index, ORIGIN);
    function marks_region(change: () => void): boolean {
      region.dirty = false;
      change();
      return region.dirty;
    }
    const feeder = new_feeder();

    assert.is_true(marks_region(() => feeders.register(feeder)));
    assert.is_true(marks_region(() => feeders.unregister(feeder)));
    feeders.register(feeder);
    feeder.destroy();
    assert.is_true(marks_region(() => feeders.sync_registered(surface().index)));
  });

  it("rebuild_tracking drops stale records and re-registers live feeders", () => {
    const feeder = new_feeder();
    feeders.register(feeder);
    // a stale record for an entity that no longer exists
    storage.feeders.set(999999, stale_record(surface().index));

    feeders.rebuild_tracking(surface().index);

    assert.is_nil(storage.feeders.get(999999));
    assert.is_not_nil(record_of(feeder));
    assert.equal(1, table_size(storage.feeders));
  });

  it("rebuild_tracking only touches the requested surface's records", () => {
    const feeder = new_feeder();
    feeders.register(feeder);
    // a record on a different (non-matching) surface index must survive
    storage.feeders.set(888888, stale_record(surface().index + 50));

    feeders.rebuild_tracking(surface().index);

    assert.is_not_nil(storage.feeders.get(888888));
    assert.is_not_nil(record_of(feeder));
  });

  it("sync_registered removes records whose entity has disappeared", () => {
    const feeder = new_feeder();
    const unit = feeder.unit_number!;
    feeders.register(feeder);
    feeder.destroy();

    const changed = feeders.sync_registered(surface().index);

    assert.equal(0, changed);
    assert.is_nil(storage.feeders.get(unit));
  });

  it("sync_registered moves the record to another feeder that replaced a stocked one without an event", () => {
    const old = new_feeder();
    old.insert({ name: NUT, count: constants.stocked_feeder_threshold });
    feeders.register(old);
    const old_unit = old.unit_number!;
    const region = regions.mark_dirty(surface().index, ORIGIN);
    region.dirty = false;
    old.destroy();
    const replacement = new_feeder();

    feeders.sync_registered(surface().index);

    assert.is_nil(storage.feeders.get(old_unit));
    assert.equal(1, table_size(storage.feeders));
    assert.equal(0, record_of(replacement)!.nut_count);
    // The region lost a stocked feeder, so its score must be computed again.
    assert.is_true(region.dirty);
  });

  it("sync_entity marks the region dirty when an empty feeder is refilled", () => {
    const feeder = new_feeder();
    feeders.register(feeder);
    const region = regions.mark_dirty(surface().index, ORIGIN);
    region.dirty = false;
    feeder.get_inventory(defines.inventory.chest)!.insert({ name: NUT, count: constants.stocked_feeder_threshold });

    const [, , stocked_changed] = feeders.sync_entity(feeder);

    assert.is_true(stocked_changed);
    assert.is_true(region.dirty);
  });

  it("sync_entity leaves the region alone while an empty feeder stays below the stock threshold", () => {
    const feeder = new_feeder();
    feeders.register(feeder);
    const region = regions.mark_dirty(surface().index, ORIGIN);
    region.dirty = false;
    feeder.insert({ name: NUT, count: constants.stocked_feeder_threshold - 1 });

    const [entity, changed_visual, changed_stocked] = feeders.sync_entity(feeder);

    assert.equal(feeder, entity);
    assert.is_true(changed_visual);
    assert.is_false(changed_stocked);
    assert.is_false(region.dirty);
  });

  it("sync_entity adds the record of a feeder that has none", () => {
    const feeder = new_feeder();
    feeder.insert({ name: NUT, count: constants.stocked_feeder_threshold });

    const [, changed_visual, changed_stocked] = feeders.sync_entity(feeder);

    assert.is_true(changed_visual);
    assert.is_false(changed_stocked);
    assert.is_true(record_of(feeder)!.stocked);
  });

  it("unregister ignores a feeder without a record, an unknown number, and nothing", () => {
    const known = new_feeder();
    feeders.register(known);
    const unknown = new_feeder(constants.names.feeder, { x: ORIGIN.x + 4, y: ORIGIN.y });

    feeders.unregister(unknown);
    feeders.unregister(999999);
    feeders.unregister(undefined);

    assert.equal(1, table_size(storage.feeders));
    assert.is_not_nil(record_of(known));
  });

  it("does not track an entity that is no feeder", () => {
    const chest = new_feeder("wooden-chest");

    assert.is_nil(feeders.register(chest));
    const [entity, changed_visual, changed_stocked] = feeders.sync_entity(chest);
    assert.is_nil(entity);
    assert.is_false(changed_visual);
    assert.is_false(changed_stocked);
    assert.equal(0, table_size(storage.feeders));
  });

  it("rebuild_tracking drops the records of a surface that no longer exists", () => {
    const missing_index = surface().index + 1000;
    storage.feeders.set(999999, stale_record(missing_index));

    feeders.rebuild_tracking(missing_index);

    assert.equal(0, table_size(storage.feeders));
  });

  it("sync_registered returns how many feeders changed their look", () => {
    const first = new_feeder();
    const second = new_feeder(constants.names.steel_feeder, { x: ORIGIN.x + 4, y: ORIGIN.y });
    const unchanged = new_feeder(constants.names.feeder, { x: ORIGIN.x + 8, y: ORIGIN.y });
    for (const feeder of [first, second, unchanged]) feeders.register(feeder);
    first.insert({ name: NUT, count: constants.feeder_visual_stock_threshold });
    second.insert({ name: NUT, count: constants.feeder_visual_stock_threshold });

    assert.equal(2, feeders.sync_registered(surface().index));
  });

  it("sync_registered moves the record to an older feeder that was moved to the place", () => {
    const older = new_feeder(constants.names.feeder, { x: ORIGIN.x + 4, y: ORIGIN.y });
    const newer = new_feeder();
    feeders.register(newer);
    newer.destroy();
    assert.is_true(older.teleport(ORIGIN));

    feeders.sync_registered(surface().index);

    assert.equal(1, table_size(storage.feeders));
    assert.is_not_nil(record_of(older));
  });

  it("sync_registered keeps the drawing of a feeder that took the place of a moved one", () => {
    const moved = new_feeder();
    feeders.register(moved);
    assert.is_true(moved.teleport({ x: ORIGIN.x + 4, y: ORIGIN.y }));
    const feeder = new_feeder();
    feeder.insert({ name: NUT, count: constants.feeder_visual_stock_threshold });
    feeders.register(feeder);
    feeders.sync_entity(feeder);
    const drawing = record_of(feeder)!.nuts_drawing;

    feeders.sync_registered(surface().index);

    assert.equal(1, table_size(storage.feeders));
    assert.equal(drawing, record_of(feeder)!.nuts_drawing);
  });

  it("takes one nut at a time and tells the region, until the feeder is empty", () => {
    const feeder = new_feeder();
    feeder.get_inventory(defines.inventory.chest)!.insert({ name: NUT, count: 2 });
    const region = regions.mark_dirty(surface().index, ORIGIN);
    assert.equal(2, feeders.nut_count(feeder));

    for (const left of [1, 0]) {
      region.dirty = false;
      assert.is_true(feeders.take_nut(feeder));
      assert.equal(left, feeders.nut_count(feeder));
      assert.is_true(region.dirty);
    }

    region.dirty = false;
    assert.is_false(feeders.take_nut(feeder));
    assert.is_false(region.dirty);
  });

  describe("debug_state", () => {
    const STEEL_POSITION = { x: ORIGIN.x + 4, y: ORIGIN.y };
    const changeable: { get_inventory: (this: void, entity: LuaEntity) => LuaInventory | undefined } = inventory_ops;
    const real_get_inventory = changeable.get_inventory;

    after_each(() => {
      changeable.get_inventory = real_get_inventory;
    });

    it("describes the feeder at the position, not another one in the same row", () => {
      const wooden_size = place_feeder(constants.names.feeder, ORIGIN);
      const steel_size = place_feeder(constants.names.steel_feeder, STEEL_POSITION);

      assert.same(
        { name: constants.names.feeder, nut_count: 0, stocked: false, inventory_size: wooden_size },
        feeders.debug_state(surface().index, ORIGIN),
      );
      assert.same(
        { name: constants.names.steel_feeder, nut_count: 0, stocked: false, inventory_size: steel_size },
        feeders.debug_state(surface().index, STEEL_POSITION),
      );
    });

    it("counts a feeder without an inventory as empty", () => {
      new_feeder();
      changeable.get_inventory = () => undefined;

      assert.same(
        { name: constants.names.feeder, nut_count: 0, stocked: false, inventory_size: 0 },
        feeders.debug_state(surface().index, ORIGIN),
      );
    });

    it("returns nothing for a place without a feeder and for a surface that does not exist", () => {
      assert.is_nil(feeders.debug_state(surface().index, ORIGIN));
      assert.is_nil(feeders.debug_state(surface().index + 1000, ORIGIN));
    });
  });
});

function registered_feeder(on_surface: LuaSurface, position: MapPosition): LuaEntity {
  const entity = on_surface.create_entity({ name: constants.names.feeder, position, force: "player" });
  assert.is_not_nil(entity);
  feeders.register(entity);
  return entity!;
}

function known_nuts(feeder: LuaEntity): uint32 {
  return record_of(feeder)!.nut_count;
}

describe("feeders.module on two surfaces", () => {
  let other_surface: LuaSurface;

  before_each(() => {
    scene.set_up(ORIGIN);
    other_surface = scene.create_second_surface({ x: 0, y: 0 });
  });

  after_each(scene.tear_down);

  it("sync_registered updates only the feeders of the requested surface", () => {
    const here = registered_feeder(surface(), ORIGIN);
    const there = registered_feeder(other_surface, { x: 0, y: 0 });
    here.insert({ name: NUT, count: 3 });
    there.insert({ name: NUT, count: 3 });

    feeders.sync_registered(surface().index);
    assert.equal(3, known_nuts(here));
    assert.equal(0, known_nuts(there));

    here.insert({ name: NUT, count: 1 });
    feeders.sync_registered(other_surface.index);
    assert.equal(3, known_nuts(here));
    assert.equal(3, known_nuts(there));
  });

  it("rebuild_tracking of a newer surface keeps the records of an older one", () => {
    const here = registered_feeder(surface(), ORIGIN);
    const there = registered_feeder(other_surface, { x: 0, y: 0 });

    feeders.rebuild_tracking(other_surface.index);

    assert.is_not_nil(record_of(here));
    assert.is_not_nil(record_of(there));
  });
});

function player(): LuaPlayer {
  return game.players[1]!;
}

function create(name: string, position: MapPosition, quality?: string): LuaEntity {
  const entity = surface().create_entity({ name, position, force: "player", quality });
  assert.is_not_nil(entity);
  return entity!;
}

function slots(feeder: LuaEntity): LuaInventory {
  return feeder.get_inventory(defines.inventory.chest)!;
}

function settings_of(feeder: LuaEntity): LuaContainerControlBehavior {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a feeder is a container
  return feeder.get_or_create_control_behavior() as LuaContainerControlBehavior;
}

/** Gives the feeder one of everything that a player can set on it. */
function set_up(feeder: LuaEntity): void {
  feeder.health = 77;
  slots(feeder)[1]!.set_stack({ name: "firearm-magazine", count: 2, ammo: 3, health: 0.5 });
  slots(feeder).set_bar(2);

  const chest = create("wooden-chest", { x: ORIGIN.x + 2, y: ORIGIN.y });
  for (const id of [defines.wire_connector_id.circuit_red, defines.wire_connector_id.circuit_green]) {
    assert.is_true(feeder.get_wire_connector(id, true).connect_to(chest.get_wire_connector(id, true)));
  }
  const settings = settings_of(feeder);
  settings.read_contents = false;
  settings.read_empty_slots = true;
  settings.empty_slots_signal = { type: "virtual", name: "signal-A" };

  const request = surface().create_entity({
    name: "item-request-proxy",
    position: feeder.position,
    force: "player",
    target: feeder,
    modules: [
      {
        id: { name: NUT },
        items: { in_inventory: [{ inventory: defines.inventory.chest, stack: 0, count: 7 }] },
      },
    ],
  });
  assert.is_not_nil(request);
  player().opened = feeder;
}

/** Everything of a feeder except its nuts. */
function state(feeder: LuaEntity) {
  const other_item = slots(feeder)[1]!;
  const settings = settings_of(feeder);
  const [upgrade, upgrade_quality] = feeder.get_upgrade_target();
  const wires: unknown[] = [];
  for (const [id, connector] of pairs(feeder.get_wire_connectors(false))) {
    for (const connection of connector.connections) wires.push([id, connection.target.owner.unit_number]);
  }
  return {
    unit_number: feeder.unit_number,
    name: feeder.name,
    quality: feeder.quality.name,
    health: feeder.health,
    last_user: feeder.last_user?.index,
    slot_limit: slots(feeder).get_bar(),
    other_item: [other_item.name, other_item.count, other_item.ammo, other_item.health],
    wires,
    settings: [settings.read_contents, settings.read_empty_slots, settings.empty_slots_signal],
    request: feeder.item_request_proxy?.insert_plan,
    upgrade: upgrade && [upgrade.name, upgrade_quality!.name],
    deconstruction: feeder.to_be_deconstructed(),
    window: player().opened === feeder,
  };
}

// The steel feeder has two slots, so it has room for a slot limit and for another item.
describe("feeders.module filling and emptying", () => {
  let old_position: MapPosition | undefined;

  before_each(() => {
    scene.set_up(ORIGIN);
    old_position = player().physical_position;
    // A player can only open a feeder within reach.
    player().teleport({ x: ORIGIN.x + 4, y: ORIGIN.y }, surface());
  });

  after_each(() => {
    player().opened = undefined;
    scene.tear_down();
    if (old_position) player().teleport(old_position, surface());
  });

  const ORDERS: Record<string, (feeder: LuaEntity) => void> = {
    // Without the quality mod, robots can bring only normal quality.
    "an upgrade order": (feeder) => {
      assert.is_true(
        feeder.order_upgrade({
          target: { name: feeder.name, quality: "normal" },
          force: "player",
          player: player(),
        }),
      );
    },
    "a deconstruction order": (feeder) => {
      assert.is_true(feeder.order_deconstruction("player", player()));
    },
  };

  for (const [title, order] of pairs(ORDERS)) {
    it("changes nothing else on a feeder with " + title, () => {
      // The base game has this quality besides "normal", so the test needs no other mod.
      const feeder = create(constants.names.steel_feeder, ORIGIN, "quality-unknown");
      set_up(feeder);
      order(feeder);
      feeders.register(feeder);
      const before = state(feeder);
      assert.equal(2, before.wires.length);

      for (const nuts of [1, 0, 5]) {
        slots(feeder)[0]!.set_stack(nuts > 0 ? { name: NUT, count: nuts } : undefined);
        feeders.sync_registered(surface().index);

        assert.is_true(feeder.valid);
        assert.same(before, state(feeder));
        assert.equal(nuts, slots(feeder).get_item_count(NUT));
        assert.equal(1, table_size(storage.feeders));
        assert.equal(nuts, record_of(feeder)!.nut_count);
      }
    });
  }
});
