// Behavioral tests for scripts/util/position.ts.

import { chunk_size } from "../../scripts/constants";
import * as position_ops from "../../scripts/util/position";

describe("util.position submodule", () => {
  it("copies a position, so that later changes to the original do not reach the copy", () => {
    const original = { x: -5200.5, y: 17.25 };

    const copy = position_ops.clone(original);
    original.x = 0;
    original.y = 0;

    assert.same({ x: -5200.5, y: 17.25 }, copy);
  });

  it("returns nil when there is no position", () => {
    assert.is_nil(position_ops.clone(undefined));
  });

  it("surrounds a position with a square", () => {
    assert.same(
      { left_top: { x: 1, y: -5 }, right_bottom: { x: 5, y: -1 } },
      position_ops.square_around({ x: 3, y: -3 }, 2),
    );
  });

  it("accepts the origin before every other place, as a copy", () => {
    const origin = { x: 3, y: 4 };

    const found = position_ops.first_in_rings(origin, 5, () => true);

    assert.same(origin, found);
    assert.not_equal(origin, found);
  });

  it("tries rings around the origin from the inside out, up to the largest radius", () => {
    const origin = { x: 3, y: 4 };
    const distances: number[] = [];
    const count_at = new LuaTable<number, number>();

    assert.is_nil(
      position_ops.first_in_rings(origin, 2, (position) => {
        let distance = math.sqrt((position.x - 3) ** 2 + (position.y - 4) ** 2);
        distance = math.floor(distance * 10 + 0.5) / 10;
        if (distance !== distances[distances.length - 1]) distances.push(distance);
        count_at.set(distance, (count_at.get(distance) ?? 0) + 1);
        return false;
      }),
    );

    assert.same([0, 0.5, 1, 1.5, 2], distances);
    // At least eight places, and otherwise one for every half a tile of the ring.
    assert.same({ 0: 1, 0.5: 8, 1: 12, 1.5: 18, 2: 25 }, count_at);
  });

  it("returns the first place on a ring that is accepted", () => {
    const found = position_ops.first_in_rings({ x: 3, y: 4 }, 5, (position) => position.y > 4.9);

    assert.is_not_nil(found);
    assert.is_true(math.abs(found!.x - 3) < 0.5);
    assert.is_true(found!.y > 4.9 && found!.y <= 5);
  });

  it("goes around a ring from the south-east over the south to the west", () => {
    const places: { x: number; y: number }[] = [];
    position_ops.first_in_rings({ x: 3, y: 4 }, 0.5, (position) => {
      places.push({ x: position.x, y: position.y });
      return false;
    });

    // The origin comes first, and then the eight places of the ring. The first one of them is in the south-east.
    assert.is_true(places[1]!.x > 3.1 && places[1]!.y > 4.1);
    assert.is_true(math.abs(places[2]!.x - 3) < 0.1 && places[2]!.y > 4.1);
    assert.is_true(places[3]!.x < 2.9 && places[3]!.y > 4.1);
  });

  it("computes the tile bounding box for a chunk", () => {
    const area = position_ops.chunk_area({ x: 2, y: -1 });
    assert.equal(2 * chunk_size, area.left_top.x);
    assert.equal(-1 * chunk_size, area.left_top.y);
    assert.equal(2 * chunk_size + chunk_size, area.right_bottom.x);
    assert.equal(-1 * chunk_size + chunk_size, area.right_bottom.y);
  });
});
