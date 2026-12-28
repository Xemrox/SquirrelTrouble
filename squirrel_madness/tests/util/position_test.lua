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

  it("surrounds a position with a square", function()
    assert.same({left_top = {x = 1, y = -5}, right_bottom = {x = 5, y = -1}}, position_ops.square_around({x = 3, y = -3}, 2))
  end)

  it("accepts the origin before every other place, as a copy", function()
    local origin = {x = 3, y = 4}

    local found = position_ops.first_in_rings(origin, 5, function() return true end)

    assert.same(origin, found)
    assert.is_not.equal(origin, found)
  end)

  it("tries rings around the origin from the inside out, up to the largest radius", function()
    local origin = {x = 3, y = 4}
    local distances = {}
    local count_at = {}

    assert.is_nil(position_ops.first_in_rings(origin, 2, function(position)
      local distance = math.sqrt((position.x - 3) ^ 2 + (position.y - 4) ^ 2)
      distance = math.floor((distance * 10) + 0.5) / 10
      if distance ~= distances[#distances] then
        distances[#distances + 1] = distance
      end
      count_at[distance] = (count_at[distance] or 0) + 1
      return false
    end))

    assert.same({0, 0.5, 1, 1.5, 2}, distances)
    -- At least eight places, and otherwise one for every half a tile of the ring.
    assert.same({[0] = 1, [0.5] = 8, [1] = 12, [1.5] = 18, [2] = 25}, count_at)
  end)

  it("returns the first place on a ring that is accepted", function()
    local found = position_ops.first_in_rings({x = 3, y = 4}, 5, function(position)
      return position.y > 4.9
    end)

    assert.is_not_nil(found)
    ---@cast found -?
    assert.is_true(math.abs(found.x - 3) < 0.5)
    assert.is_true(found.y > 4.9 and found.y <= 5)
  end)

  it("computes the tile bounding box for a chunk", function()
    local area = position_ops.chunk_area({x = 2, y = -1})
    assert.equal(2 * constants.chunk_size, area.left_top.x)
    assert.equal(-1 * constants.chunk_size, area.left_top.y)
    assert.equal((2 * constants.chunk_size) + constants.chunk_size, area.right_bottom.x)
    assert.equal((-1 * constants.chunk_size) + constants.chunk_size, area.right_bottom.y)
  end)
end)
