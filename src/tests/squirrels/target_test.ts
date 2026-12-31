// Behavioral tests for scripts/squirrels/target.ts. Exercises the real
// serialization and resolution logic against live entities so the decomposition
// of the squirrel runtime cannot silently change target handling.

import type { LuaEntity } from "factorio:runtime";
import { set_up, surface, tear_down } from "../scene";
import * as constants from "../../scripts/constants";
import * as target_ops from "../../scripts/squirrels/target";
import type { SquirrelTarget } from "../../scripts/storage";
import { record_with } from "./records";

const PLACE = { x: 220, y: 220 };

function old_target(feeder: LuaEntity | undefined, old_name: string): SquirrelTarget {
  const target = target_ops.serialize_target(feeder, "feeder")!;
  const changeable: { entity?: LuaEntity } = target;
  changeable.entity = undefined;
  target.name = old_name;
  return target;
}

describe("squirrels.target submodule", () => {
  let entity: LuaEntity;

  before_each(() => {
    set_up(PLACE);
    entity = surface().create_entity({ name: "transport-belt", position: PLACE, force: game.forces.player })!;
    assert.is_not_nil(entity);
  });

  after_each(tear_down);

  it("returns a valid entity reference and nil for invalid ones", () => {
    assert.equal(entity, target_ops.resolve_entity_reference(entity));
    assert.is_nil(target_ops.resolve_entity_reference(undefined));

    entity.destroy();
    assert.is_nil(target_ops.resolve_entity_reference(entity));
  });

  it("keys a target by its unit number, or by its place when it has none", () => {
    assert.equal(tostring(entity.unit_number), target_ops.target_key(entity));

    const tree = surface().create_entity({ name: "tree-01", position: { x: 226.5, y: 220.5 } })!;
    assert.is_nil(tree.unit_number);
    assert.equal(`${surface().index}:tree-01:2265:2205`, target_ops.target_key(tree));
  });

  it("serializes a target with a cloned position", () => {
    const target = target_ops.serialize_target(entity, "chest", "iron-plate", 3)!;

    assert.equal("chest", target.target_type);
    assert.equal(entity, target.entity);
    assert.equal(entity.unit_number, target.unit_number);
    assert.equal(entity.name, target.name);
    assert.equal("iron-plate", target.item_name);
    assert.equal(3, target.count);
    assert.equal(entity.position.x, target.position.x);
    assert.equal(entity.position.y, target.position.y);
    assert.is_false(rawequal(entity.position, target.position));
    assert.is_nil(target_ops.serialize_target(undefined, "chest"));
  });

  it("defaults count to 1 when omitted", () => {
    const target = target_ops.serialize_target(entity, "chest")!;
    assert.equal(1, target.count);
  });

  it("resolves a target reference from a live entity", () => {
    const target = target_ops.serialize_target(entity, "chest");
    assert.equal(entity, target_ops.resolve_target_reference(entity.surface.index, target));
    assert.is_nil(target_ops.resolve_target_reference(entity.surface.index, undefined));
  });

  it("falls back to position/name lookup when the cached entity is gone", () => {
    const target = target_ops.serialize_target(entity, "chest");
    const surface_index = entity.surface.index;
    entity.destroy();

    // Stale reference and unit number can no longer resolve; the position+name
    // find filter must recover the freshly recreated entity.
    const replacement = surface().create_entity({
      name: "transport-belt",
      position: PLACE,
      force: game.forces.player,
    });

    const resolved = target_ops.resolve_target_reference(surface_index, target);
    assert.equal(replacement, resolved);
  });

  it("resolves nothing when the entity and its surface are gone", () => {
    const target = target_ops.serialize_target(entity, "belt");
    entity.destroy();

    assert.is_nil(target_ops.resolve_target_reference(9999, target));
  });

  it("resolves nothing when the entity came from a mod that the player removed", () => {
    const target = target_ops.serialize_target(entity, "belt")!;
    entity.destroy();
    target.name = "belt-of-a-removed-mod";

    assert.is_nil(target_ops.resolve_target_reference(surface().index, target));
  });

  // What src/migrations/2026-12-27-one-feeder-entity.ts calls, because a test cannot run a migration.
  it("finds the feeders of a save from when an empty feeder was its own entity", () => {
    const old_squirrels = storage.squirrels;
    const wooden = surface().create_entity({
      name: constants.names.feeder,
      position: { x: 224.5, y: 220.5 },
      force: "player",
    });
    const steel = surface().create_entity({
      name: constants.names.steel_feeder,
      position: { x: 228.5, y: 220.5 },
      force: "player",
    });

    const both = record_with({
      target: old_target(wooden, "squirrel-feeder-empty"),
      excursion_target: old_target(steel, "steel-squirrel-feeder-empty"),
    });
    const belt = record_with({ excursion_target: target_ops.serialize_target(entity, "belt") });
    storage.squirrels = new LuaMap();
    storage.squirrels.set(1, both);
    storage.squirrels.set(2, belt);
    storage.squirrels.set(3, record_with({}));
    target_ops.rename_old_feeders();
    storage.squirrels = old_squirrels;

    assert.equal(wooden, target_ops.resolve_target_reference(surface().index, both.target));
    assert.equal(steel, target_ops.resolve_target_reference(surface().index, both.excursion_target));
    assert.equal("transport-belt", belt.excursion_target!.name);
  });
});
