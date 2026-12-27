-- PROTOTYPE #164: filling and emptying keeps the entity and toggles a drawing.

local constants = require("scripts.constants")
local feeders = require("scripts.feeders.module")
local scene = require("scripts.debug.feeder_nut_scene")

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

  for _, name in ipairs({constants.names.feeder_empty, constants.names.steel_feeder_empty}) do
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
  end
end)

-- With a game window, this leaves the player in the scene. See feeder_nut_scene.lua.
describe("nut comparison scene", function()
  -- Hooks at the top of the milestone tests run after each test and empty storage.feeders. Without its record, a
  -- feeder never loses its nuts, so the scene for the player is built after those hooks.
  after_all(function()
    scene.build()
    scene.show(game.players[1])
  end)

  it("has a drawing on each feeder of the overlay rows only", function()
    storage.feeders = {}
    local before = drawings()
    local surface, overlay_feeders = scene.build()
    feeders.sync_registered(surface.index)

    local drawn = 0
    for _, record in pairs(storage.feeders) do
      drawn = drawn + (record.nuts_drawing and 1 or 0)
    end
    assert.is_true(overlay_feeders > 0)
    assert.equal(overlay_feeders, drawn)
    assert.is_true(drawings() > before)

    scene.show(game.players[1])
    assert.equal(surface, game.players[1].surface)
    assert.equal(0, surface.daytime)
    scene.toggle(game.players[1])
    assert.equal(0.5, surface.daytime)
    scene.toggle(game.players[1])
    assert.equal(0, surface.daytime)
  end)
end)
