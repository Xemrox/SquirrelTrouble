-- Behavioral tests for scripts/feeders/nut_overlay.lua: filling and emptying keeps the entity and toggles a drawing.

local constants = require("scripts.constants")
local feeders = require("scripts.feeders.module")

local ORIGIN = {x = 1200.5, y = 1200.5}

---@return integer
local function drawings()
  return #rendering.get_all_objects(constants.mod_name)
end

describe("feeder nut overlay", function()
  local before ---@type integer

  before_each(function()
    local surface = game.surfaces["nauvis"]
    surface.request_to_generate_chunks(ORIGIN, 1)
    surface.force_generate_chunk_requests()
    storage.feeders = {}
    before = drawings()
  end)

  for _, name in ipairs({constants.names.feeder, constants.names.steel_feeder}) do
    ---@return LuaEntity
    local function filled_feeder()
      local feeder = game.surfaces["nauvis"].create_entity({
        name = name, position = ORIGIN, force = "player", raise_built = true
      }) --[[@as LuaEntity]]
      feeder.insert({name = constants.names.nut, count = 1})
      feeders.sync_registered()
      return feeder
    end

    it("keeps the entity and toggles the drawing: " .. name, function()
      local feeder = filled_feeder()
      local unit_number = feeder.unit_number
      assert.is_true(feeder.valid)
      assert.equal(before + 1, drawings())
      assert.equal(0, feeders.sync_registered())
      feeders.rebuild_tracking()
      feeders.sync_registered()
      assert.equal(before + 1, drawings())

      feeder.get_inventory(defines.inventory.chest).clear()
      feeders.sync_registered()

      assert.is_true(feeder.valid)
      assert.equal(name, feeder.name)
      -- The number is from before, so the property is read again.
      ---@diagnostic disable-next-line: preferred-local-alias
      assert.equal(unit_number, feeder.unit_number)
      assert.equal(before, drawings())
      feeder.destroy()
    end)

    it("removes the drawing when the feeder is mined: " .. name, function()
      local feeder = filled_feeder()
      assert.equal(before + 1, drawings())

      assert.is_true(game.players[1].mine_entity(feeder, true))

      assert.is_false(feeder.valid)
      assert.equal(before, drawings())
      assert.is_nil(next(storage.feeders))
    end)

    it("removes the drawing when it drops the record of a moved feeder: " .. name, function()
      local feeder = filled_feeder()

      assert.is_true(feeder.teleport({x = ORIGIN.x + 3, y = ORIGIN.y}))
      feeders.sync_registered()

      assert.equal(before, drawings())
      assert.is_nil(storage.feeders[feeder.unit_number])
      feeder.destroy()
    end)

    it("draws the nuts of the right feeder when another one takes the place of a moved one: " .. name, function()
      local moved = filled_feeder()
      assert.is_true(moved.teleport({x = ORIGIN.x + 3, y = ORIGIN.y}))
      local feeder = filled_feeder()
      feeders.sync_registered()

      assert.equal(before + 1, drawings())
      assert.equal(1, table_size(storage.feeders))
      assert.equal(feeder, storage.feeders[feeder.unit_number].nuts_drawing.target.entity)
      moved.destroy()
      feeder.destroy()
      assert.equal(before, drawings())
    end)
  end
end)
