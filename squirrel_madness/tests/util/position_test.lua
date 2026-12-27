-- Behavioral tests for scripts/util/position.lua.

local constants = require("scripts.constants")
local position_ops = require("scripts.util.position")

describe("util.position submodule", function()
  it("copies a position, so that later changes to the original do not reach the copy", function()
    local original = {x = -5200.5, y = 17.25}

    local copy = position_ops.clone(original)
    original.x = 0
    original.y = 0

    assert.are.same({x = -5200.5, y = 17.25}, copy)
  end)

  it("returns nil when there is no position", function()
    assert.is_nil(position_ops.clone(nil))
  end)

  it("computes the tile bounding box for a chunk", function()
    local area = position_ops.chunk_area({x = 2, y = -1})
    assert.equal(2 * constants.chunk_size, area.left_top.x)
    assert.equal(-1 * constants.chunk_size, area.left_top.y)
    assert.equal((2 * constants.chunk_size) + constants.chunk_size, area.right_bottom.x)
    assert.equal((-1 * constants.chunk_size) + constants.chunk_size, area.right_bottom.y)
  end)
end)
