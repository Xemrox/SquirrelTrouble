// Behavioral tests for scripts/feeders/coverage.ts through the feeders module
// interface: region credit for an area and the protection check for a position.

import type { BoundingBox, LuaEntity, MapPosition, uint32 } from "factorio:runtime";
import { set_up, surface, tear_down } from "tests.scene";
import * as constants from "../../scripts/constants";
import * as coverage from "../../scripts/feeders/coverage";
import * as feeders from "../../scripts/feeders/module";

const ORIGIN = { x: 1500, y: 1500 };

function spawn_feeder(name: string, position: MapPosition, nuts: uint32): LuaEntity {
  const feeder = surface().create_entity({ name, position, force: game.forces.player });
  assert.is_not_nil(feeder);

  if (nuts > 0) {
    assert.equal(
      nuts,
      feeder!.get_inventory(defines.inventory.chest)!.insert({ name: constants.names.nut, count: nuts }),
    );
  }

  return feeder!;
}

describe("feeders coverage", () => {
  before_each(() => {
    set_up(ORIGIN);
  });

  after_each(tear_down);

  it("gives region credit by tier for stocked feeders and ignores feeders below the stock threshold", () => {
    spawn_feeder(constants.names.feeder, { x: ORIGIN.x, y: ORIGIN.y }, 20);
    spawn_feeder(constants.names.steel_feeder, { x: ORIGIN.x + 4, y: ORIGIN.y }, 20);
    spawn_feeder(constants.names.feeder, { x: ORIGIN.x + 8, y: ORIGIN.y }, 19);

    const credit = feeders.region_credit(surface(), {
      left_top: { x: ORIGIN.x - 10, y: ORIGIN.y - 10 },
      right_bottom: { x: ORIGIN.x + 20, y: ORIGIN.y + 10 },
    });

    assert.equal(3, credit.feeder_count);
    assert.equal(2, credit.stocked_feeders);
    // Wooden feeder 12 + steel feeder 18; the 19-nut feeder gives nothing.
    assert.equal(30, credit.stocked_feeder_credit);
  });

  describe("without a bonus of its own for the steel feeder", () => {
    const bonuses: Record<string, uint32 | undefined> = constants.stocked_feeder_bonus_by_name;
    const real_bonus = bonuses[constants.names.steel_feeder];

    before_each(() => {
      bonuses[constants.names.steel_feeder] = undefined;
    });

    after_each(() => {
      bonuses[constants.names.steel_feeder] = real_bonus;
    });

    it("gives the default region credit", () => {
      spawn_feeder(constants.names.steel_feeder, ORIGIN, constants.stocked_feeder_threshold);

      const credit = feeders.region_credit(surface(), {
        left_top: { x: ORIGIN.x - 10, y: ORIGIN.y - 10 },
        right_bottom: { x: ORIGIN.x + 10, y: ORIGIN.y + 10 },
      });

      assert.equal(constants.stocked_feeder_bonus_per_feeder, credit.stocked_feeder_credit);
    });
  });

  it("protects a position near a stocked feeder and returns that feeder", () => {
    const feeder = spawn_feeder(constants.names.feeder, ORIGIN, 20);
    const radius = feeders.protection_radius(feeder.name);

    const near = { x: ORIGIN.x + radius - 1, y: ORIGIN.y };
    const far = { x: ORIGIN.x + radius + 3, y: ORIGIN.y };

    assert.equal(feeder, feeders.find_protecting_feeder(surface().index, near));
    assert.is_nil(feeders.find_protecting_feeder(surface().index, far));
  });

  it("does not protect a position near a feeder below the stock threshold", () => {
    spawn_feeder(constants.names.feeder, ORIGIN, 19);

    assert.is_nil(feeders.find_protecting_feeder(surface().index, { x: ORIGIN.x + 2, y: ORIGIN.y }));
  });

  it("does not protect a position near a chest with nuts, because it is no feeder", () => {
    spawn_feeder("wooden-chest", ORIGIN, constants.stocked_feeder_threshold);

    assert.is_nil(feeders.find_protecting_feeder(surface().index, { x: ORIGIN.x + 2, y: ORIGIN.y }));
  });

  it("treats a feeder as stocked when its nuts of all qualities reach the stock threshold together", () => {
    const feeder = spawn_feeder(constants.names.steel_feeder, ORIGIN, 1);
    // The base game has this quality besides "normal", so the test needs no other mod.
    const others = constants.stocked_feeder_threshold - 1;
    assert.equal(others, feeder.insert({ name: constants.names.nut, count: others, quality: "quality-unknown" }));

    assert.equal(feeder, feeders.find_protecting_feeder(surface().index, { x: ORIGIN.x + 2, y: ORIGIN.y }));
    const credit = feeders.region_credit(surface(), {
      left_top: { x: ORIGIN.x - 10, y: ORIGIN.y - 10 },
      right_bottom: { x: ORIGIN.x + 10, y: ORIGIN.y + 10 },
    });
    assert.equal(1, credit.stocked_feeders);
  });

  it("protects nothing on a surface that does not exist", () => {
    assert.is_nil(feeders.find_protecting_feeder(surface().index + 1000, ORIGIN));
  });

  // Today all feeders have the same radius, so the search never finds a feeder that is too far away.
  describe("with a larger radius for the steel feeder", () => {
    const RADIUS = constants.squirrel_feeder_protection_radius;
    const changeable: { protection_radius: (this: void, name: string) => number } = coverage;
    const real_protection_radius = changeable.protection_radius;

    before_each(() => {
      changeable.protection_radius = (name) => (name === constants.names.steel_feeder ? 2 * RADIUS : RADIUS);
    });

    after_each(() => {
      changeable.protection_radius = real_protection_radius;
    });

    // The position that is this far away from the edge of the feeder.
    const POSITIONS: Record<string, (box: BoundingBox, distance: number) => MapPosition> = {
      west: (box, distance) => ({ x: box.left_top.x - distance, y: ORIGIN.y }),
      east: (box, distance) => ({ x: box.right_bottom.x + distance, y: ORIGIN.y }),
      north: (box, distance) => ({ x: ORIGIN.x, y: box.left_top.y - distance }),
      south: (box, distance) => ({ x: ORIGIN.x, y: box.right_bottom.y + distance }),
    };

    for (const [side, position_at] of pairs(POSITIONS)) {
      it(`protects up to the radius of the feeder itself, to the ${side}`, () => {
        const feeder = spawn_feeder(constants.names.feeder, ORIGIN, constants.stocked_feeder_threshold);
        const box = feeder.bounding_box;

        assert.equal(feeder, feeders.find_protecting_feeder(surface().index, position_at(box, RADIUS)));
        assert.is_nil(feeders.find_protecting_feeder(surface().index, position_at(box, RADIUS + 0.5)));
      });
    }
  });
});
