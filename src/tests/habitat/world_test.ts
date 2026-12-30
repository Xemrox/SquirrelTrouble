// Behavioral tests for scripts/habitat/world.ts. These are pure world/geometry
// helpers with no storage dependency. positions_equal and
// chunk_key back the tracked-entry bookkeeping, and
// is_supported_surface gates every habitat mutation to the primary surface.

import type { LuaSurface } from "factorio:runtime";
import { surface } from "tests.scene";
import * as world from "../../scripts/habitat/world";

/** A stand-in for a surface with only the fields that the check reads. */
function stand_in(fields: { valid: boolean; name: string }): LuaSurface {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the check reads only these fields
  return fields as LuaSurface;
}

describe("habitat.world submodule", () => {
  it("compares positions by value", () => {
    assert.is_true(world.positions_equal({ x: 1, y: 2 }, { x: 1, y: 2 }));
    assert.is_falsy(world.positions_equal({ x: 1, y: 2 }, { x: 1, y: 3 }));
    assert.is_falsy(world.positions_equal({ x: 0, y: 2 }, { x: 1, y: 2 }));
  });

  it("builds a stable string key from a chunk position", () => {
    assert.equal("3,-4", world.chunk_key({ x: 3, y: -4 }));
  });

  it("treats only the primary surface as supported", () => {
    assert.is_true(world.is_supported_surface(surface()));
    assert.is_falsy(world.is_supported_surface(undefined));
    assert.is_falsy(world.is_supported_surface(stand_in({ valid: true, name: "some-other-surface" })));
  });
});
