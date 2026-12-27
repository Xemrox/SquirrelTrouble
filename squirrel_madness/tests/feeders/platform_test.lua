-- Behavioral tests for feeders and space platforms. Surface conditions exist only with Space Age, so the normal
-- run skips these tests. Run them with: node scripts/test-factorio.js run "space.platforms" --mods space-age

local constants = require("scripts.constants")
local feeders = require("scripts.feeders.module")
local scene = require("tests.scene")

local ORIGIN = {x = 3800.5, y = -3800.5}
local describe_with_space_age = script.active_mods["space-age"] and describe or describe.skip

describe_with_space_age("feeders on space platforms", function()
  local platform_surface ---@type LuaSurface
  local free_position ---@type MapPosition

  ---@param surface LuaSurface
  ---@param name string
  ---@param position MapPosition
  ---@param check defines.build_check_type
  ---@return boolean
  local function can_place(surface, name, position, check)
    return surface.can_place_entity({name = name, position = position, force = "player", build_check_type = check})
  end

  before_each(function()
    scene.set_up(ORIGIN)
    local platform = game.forces.player.create_space_platform({
      name = "feeder-test",
      planet = "nauvis",
      starter_pack = "space-platform-starter-pack"
    })
    assert.is_not_nil(platform)
    ---@cast platform -?
    platform.apply_starter_pack()
    platform_surface = platform.surface
    for _, tile in ipairs(platform_surface.find_tiles_filtered({name = "space-platform-foundation"})) do
      local position = {x = tile.position.x + 0.5, y = tile.position.y + 0.5}
      if can_place(platform_surface, "inserter", position, defines.build_check_type.manual) then
        free_position = position
        break
      end
    end
    assert.is_not_nil(free_position)
  end)

  after_each(function()
    game.delete_surface(platform_surface)
    scene.tear_down()
  end)

  for _, name in ipairs(constants.feeder_entity_names) do
    it("cannot be built there, only on a planet: " .. name, function()
      for _, check in ipairs({defines.build_check_type.manual, defines.build_check_type.blueprint_ghost}) do
        assert.is_false(can_place(platform_surface, name, free_position, check))
        assert.is_true(can_place(scene.surface(), name, ORIGIN, check))
      end
    end)

    it("has the same surface conditions as a chest of the base game: " .. name, function()
      assert.same(prototypes.entity["wooden-chest"].surface_conditions, prototypes.entity[name].surface_conditions)
    end)
  end

  for _, name in ipairs({constants.names.feeder, constants.names.steel_feeder}) do
    -- An old save can have feeders there.
    it("still changes its look when it already stands there: " .. name, function()
      local variant = constants.feeder_variant_by_name[name]
      local feeder = platform_surface.create_entity({name = variant.empty, position = free_position, force = "player"})
      assert.is_not_nil(feeder)
      ---@cast feeder -?
      feeder.insert({name = constants.names.nut, count = 4})
      feeders.register(feeder)

      feeders.sync_registered()

      local found = platform_surface.find_entities_filtered({name = constants.feeder_entity_names})
      assert.equal(1, #found)
      assert.equal(variant.full, found[1].name)
      assert.equal(4, found[1].get_item_count(constants.names.nut))
    end)
  end
end)
