// Behavioral tests for scripts/squirrels/variant.ts. Swaps the entity variant
// of real squirrels and checks what the squirrel keeps, against live entities
// and real storage.

import type { LuaEntity, LuaRenderObject } from "factorio:runtime";
import * as constants from "../../scripts/constants";
import * as carrying from "../../scripts/squirrels/carrying";
import * as record_ops from "../../scripts/squirrels/record";
import * as variant from "../../scripts/squirrels/variant";
import type { SquirrelRecord } from "../../scripts/storage";
import { set_up, surface, tear_down } from "../scene";
import { entity_index } from "./records";

const ORIGIN = { x: 2400, y: 2400 };
const REGION_X = 18;
const REGION_Y = 18;

const WALKING = constants.names.squirrel;
const SITTING = constants.names.squirrel_sitting;

function spawn(name: string): LuaEntity {
  const entity = surface().create_entity({ name, position: ORIGIN, force: "neutral" });
  assert.is_not_nil(entity);
  return entity!;
}

/** Call this inside a test, not in before_each: the squirrel must not get a tick to walk or turn. */
function spawn_tracked(name: string): LuaMultiReturn<[record: SquirrelRecord, entity: LuaEntity]> {
  const entity = spawn(name);
  const record = record_ops.create_record(entity, ORIGIN, REGION_X, REGION_Y, game.tick);
  assert.is_not_nil(record);
  return $multi(record!, entity);
}

function assert_drawn_on(entity: LuaEntity, drawn: LuaRenderObject | undefined): void {
  assert.is_not_nil(drawn);
  assert.is_true(drawn!.valid);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the drawing belongs to an entity
  assert.equal(entity, (drawn!.target as { entity: LuaEntity }).entity);
}

describe("squirrels.variant swap", () => {
  before_each(() => {
    set_up(ORIGIN);
  });
  after_each(tear_down);

  it("keeps the health of a hurt squirrel", () => {
    const [record, squirrel] = spawn_tracked(WALKING);
    squirrel.health = 4;

    const sitting = variant.ensure_entity_variant(record, SITTING)!;
    assert.equal(SITTING, sitting.name);
    assert.equal(4, sitting.health);

    const walking = variant.ensure_entity_variant(record, WALKING)!;
    assert.equal(WALKING, walking.name);
    assert.equal(4, walking.health);
  });

  // The game always reports direction 0 for a unit, so these tests read the orientation.
  it("turns the squirrel to the direction that the caller passes", () => {
    const [record, squirrel] = spawn_tracked(WALKING);
    squirrel.orientation = 0.75;

    const sitting = variant.ensure_entity_variant(record, SITTING, defines.direction.east)!;
    assert.equal(0.25, sitting.orientation);

    const walking = variant.ensure_entity_variant(record, WALKING, defines.direction.south)!;
    assert.equal(0.5, walking.orientation);
  });

  it("keeps the way the squirrel faces when the caller passes no direction", () => {
    const [record, squirrel] = spawn_tracked(SITTING);
    squirrel.orientation = 0.75;

    const walking = variant.ensure_entity_variant(record, WALKING)!;

    assert.equal(0.75, walking.orientation);
  });

  it("keeps the record and points it and the entity index to the new entity", () => {
    const [record] = spawn_tracked(WALKING);
    const squirrel_id = record.squirrel_id;

    const sitting = variant.ensure_entity_variant(record, SITTING)!;
    assert.equal(squirrel_id, record.squirrel_id);
    assert.equal(sitting, record.entity);
    assert.same(entity_index(sitting, squirrel_id), storage.squirrel_entity_index);

    const walking = variant.ensure_entity_variant(record, WALKING)!;
    assert.equal(squirrel_id, record.squirrel_id);
    assert.equal(walking, record.entity);
    assert.same(entity_index(walking, squirrel_id), storage.squirrel_entity_index);
  });

  it("removes the old entity", () => {
    const [record, squirrel] = spawn_tracked(WALKING);

    const sitting = variant.ensure_entity_variant(record, SITTING)!;
    assert.is_false(squirrel.valid);

    variant.ensure_entity_variant(record, WALKING);
    assert.is_false(sitting.valid);
  });

  it("only turns a squirrel that already has the variant", () => {
    const [record, squirrel] = spawn_tracked(SITTING);
    const unit_number = squirrel.unit_number;
    squirrel.orientation = 0.75;

    const result = variant.ensure_entity_variant(record, SITTING, defines.direction.east)!;

    assert.equal(unit_number, result.unit_number);
    assert.is_true(squirrel.valid);
    assert.equal(0.25, squirrel.orientation);
  });

  it("leaves a squirrel as it is that already has the variant, when the caller passes no direction", () => {
    const [record, squirrel] = spawn_tracked(SITTING);
    squirrel.orientation = 0.75;

    assert.equal(squirrel, variant.ensure_entity_variant(record, SITTING));

    assert.equal(0.75, squirrel.orientation);
  });

  it("shows the loot above the new entity", () => {
    const [record, squirrel] = spawn_tracked(WALKING);
    carrying.set_carrying(record, squirrel, constants.names.nut, 3);
    const old_picture = record.render_id!;

    const sitting = variant.ensure_entity_variant(record, SITTING)!;

    assert.is_false(old_picture.valid);
    assert_drawn_on(sitting, record.render_id);
    assert_drawn_on(sitting, record.render_count_id);
  });

  it("lets a pin follow only this squirrel, and keeps its other targets in their order", () => {
    const [record, squirrel] = spawn_tracked(WALKING);
    const before = spawn(WALKING);
    const after = spawn(WALKING);
    const player = game.players[1]!;
    const shared_pin = player.add_pin({ entity: squirrel });
    shared_pin.targets = [before, squirrel, after];
    const other_pin = player.add_pin({ entity: before });

    const sitting = variant.ensure_entity_variant(record, SITTING)!;
    const shared_targets = shared_pin.targets;
    const other_targets = other_pin.targets;
    shared_pin.destroy();
    other_pin.destroy();

    assert.same([before, sitting, after], shared_targets);
    assert.same([before], other_targets);
  });

  it("returns nil when the entity of the record is gone", () => {
    const [record, squirrel] = spawn_tracked(WALKING);
    squirrel.destroy();

    assert.is_nil(variant.ensure_entity_variant(record, SITTING));
  });

  // runtime_test.ts covers that a panicked squirrel becomes calm.
  it("does not normalize a squirrel that is not panicked", () => {
    const [record, sitting] = spawn_tracked(SITTING);

    variant.normalize_entity_variants();

    assert.is_true(sitting.valid);
    assert.equal(sitting, record.entity);
  });

  it("normalizes the other squirrels when the entity of one is gone", () => {
    const [, gone] = spawn_tracked(WALKING);
    const [record] = spawn_tracked(constants.names.squirrel_panicked);
    gone.destroy();

    variant.normalize_entity_variants();

    assert.equal(WALKING, record.entity.name);
  });
});
