-- Behavioral tests for scripts/habitat/world.lua. These are pure world/geometry
-- helpers with no storage dependency. positions_equal and
-- chunk_key back the tracked-entry bookkeeping, and
-- is_supported_surface gates every habitat mutation to the primary surface.

local world = require("scripts.habitat.world")
local scene = require("tests.scene")

local surface = scene.surface

describe("habitat.world submodule", function()
  it("compares positions by value", function()
    assert.is_true(world.positions_equal({x = 1, y = 2}, {x = 1, y = 2}))
    assert.is_falsy(world.positions_equal({x = 1, y = 2}, {x = 1, y = 3}))
    assert.is_falsy(world.positions_equal({x = 0, y = 2}, {x = 1, y = 2}))
  end)

  it("builds a stable string key from a chunk position", function()
    assert.equal("3,-4", world.chunk_key({x = 3, y = -4}))
  end)

  it("treats only the primary surface as supported", function()
    assert.is_true(world.is_supported_surface(surface()))
    assert.is_falsy(world.is_supported_surface(nil))
    assert.is_falsy(world.is_supported_surface(({valid = true, name = "some-other-surface"}) --[[@as LuaSurface]]))
  end)
end)
