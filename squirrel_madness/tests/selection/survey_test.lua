-- Behavioral tests for scripts/selection/survey.lua: the exact report that an
-- engineer gets near a powered survey station.

local constants = require("scripts.constants")
local regions = require("scripts.regions.module")
local scene = require("tests.scene")
local selection = require("scripts.selection.module")

local POSITION = {x = 3600, y = 3000}
local surface = scene.surface

describe("selection survey report", function()
  before_each(function()
    scene.set_up(POSITION)
  end)

  after_each(scene.tear_down)

  it("lists squirrel deaths, rough handling and relocations in the exact report", function()
    regions.note_squirrel_death(surface().index, POSITION, 1, game.tick)
    regions.note_rough_handling(surface().index, POSITION, 1, game.tick)
    regions.note_successful_relocation(surface().index, POSITION, 1, game.tick)

    local printed = {}
    local reader = ({
      surface = surface(),
      print = function(message)
        printed[message[1]] = message
      end
    }) --[[@as LuaPlayer]]
    selection.survey.print_result(reader, {mode = "exact", anchor_position = POSITION})

    local forces = printed["message.squirrel-madness-region-forces"]
    assert.is_table(forces)
    assert.equal(constants.squirrel_death_penalty_per_event, forces[9])
    assert.equal(constants.squirrel_rough_handling_penalty_per_event, forces[10])
    assert.equal(constants.relocation_bonus_per_event, forces[11])
  end)

  it("shows the values of the cluster report on the station panel", function()
    local player = game.players[1]
    ---@param name string
    ---@param x_offset number
    ---@return LuaEntity
    local function spawn(name, x_offset)
      local entity = surface().create_entity({
        name = name,
        position = {x = POSITION.x + x_offset, y = POSITION.y},
        force = player.force
      })
      assert.is_not_nil(entity)
      ---@cast entity -?
      return entity
    end

    local station = spawn(constants.names.survey_station, 0)
    spawn("tree-01", 6)
    spawn(constants.names.nut_tree, 9)
    spawn(constants.names.feeder, -6).get_inventory(defines.inventory.chest).insert({
      name = constants.names.nut,
      count = constants.stocked_feeder_threshold
    })
    spawn(constants.names.feeder, -9)

    selection.survey.show(player, station, game.tick)

    local cluster = regions.get_forest_cluster_report_at_position(surface(), station.position, game.tick)
    local captions = {}
    for _, label in ipairs(player.gui.left["squirrel_madness_survey_station_panel"].children[1].children) do
      captions[label.caption[1]] = label.caption
    end

    selection.survey.clear(player.index)

    ---@param key string
    ---@param index integer
    ---@return string
    local function shown(key, index)
      return tostring(captions["gui.squirrel-madness-survey-panel-" .. key][index])
    end

    assert.is_true(cluster.nut_tree_count >= 1)
    assert.is_true(cluster.feeder_count > cluster.stocked_feeders)
    assert.equal(tostring(cluster.forest_health), shown("health", 2))
    assert.equal(tostring(cluster.squirrel_unrest), shown("unrest", 2))
    assert.equal(tostring(cluster.squirrel_trust), shown("trust", 2))
    assert.equal(tostring(cluster.habitat_pressure), shown("pressure", 2))
    assert.equal(tostring(cluster.tree_count), shown("observed", 2))
    assert.equal(tostring(cluster.nut_tree_count), shown("observed", 3))
    assert.equal(tostring(cluster.stocked_feeders), shown("feeders", 2))
    assert.equal(tostring(cluster.feeder_count), shown("feeders", 3))
    assert.is_not_nil(captions["gui.squirrel-madness-survey-panel-forces"])
  end)
end)
