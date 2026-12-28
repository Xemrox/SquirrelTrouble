-- Behavioral tests for scripts/retaliation/feedback.lua: the pins, alerts, and messages after an incident.

local constants = require("scripts.constants")
local feedback = require("scripts.retaliation.feedback")
local waves = require("scripts.retaliation.waves")
local squirrels = require("scripts.squirrels.module")
local death_scene = require("tests.retaliation.death_scene")
local scene = require("tests.scene")

local surface = scene.surface
local ORIGIN = death_scene.ORIGIN
local player = death_scene.player
local build_nest = death_scene.build_nest
local from_origin = death_scene.from_origin
local new_incident = death_scene.new_incident
local expire_feedback = death_scene.expire_feedback
local set_up = death_scene.set_up
local tear_down = death_scene.tear_down

describe("retaliation marks on the map", function()
  local DESTINATION = from_origin(6, 0)

  before_each(set_up)
  after_each(tear_down)

  ---@param position MapPosition.struct
  ---@param text string
  ---@return LuaCustomChartTag
  local function add_marker(position, text)
    local tag = player().force.add_chart_tag(surface(), {position = position, text = text})
    assert.is_not_nil(tag)
    ---@cast tag -?
    return tag
  end

  ---@param position MapPosition.struct
  ---@return RetaliationFeedback entry of the pin
  local function report_death(position)
    feedback.notify(surface(), player().force --[[@as LuaForce]], player().index, new_incident({position = position}))
    local entries = feedback.storage_feedback()
    return entries[#entries]
  end

  ---@param target_player LuaPlayer
  ---@param squirrel_id integer?
  local function report_relocation(target_player, squirrel_id)
    feedback.notify_relocation(target_player, squirrel_id, new_incident({
      kind = "relocation",
      destination_region_x = 7,
      destination_region_y = -8,
      destination_position = DESTINATION
    }))
  end

  -- The game can chart an area later than the script asks for it. So this runs action with a stand-in for the force,
  -- and checks the area that the script asks for.
  ---@param center MapPosition.struct
  ---@param action fun(force: LuaForce)
  local function assert_charts_around(center, action)
    local areas = {}
    local force = {
      chart = function(_, area)
        areas[#areas + 1] = area
      end,
      add_chart_tag = function() end
    }
    action(force --[[@as any]])

    assert.equal(1, #areas)
    for _, axis in ipairs({"x", "y"}) do
      local before = center[axis] - areas[1].left_top[axis]
      local after = areas[1].right_bottom[axis] - center[axis]
      assert.is_true(before > 0 and after > 0, axis .. ": the area does not surround the place")
      assert.is_true(before + after < 32, axis .. ": the area is larger than a chunk")
    end
  end

  it("shows the map around the place of a death", function()
    assert_charts_around(ORIGIN, function(force)
      feedback.notify(surface(), force, nil, new_incident())
    end)
  end)

  it("shows the map around the destination of a relocation", function()
    assert_charts_around(DESTINATION, function(force)
      local target_player = {valid = true, index = 1, force = force, add_pin = function() end}
      report_relocation(target_player --[[@as any]])
    end)
  end)

  it("names a player of the force as the author of a death site when the killer is unknown", function()
    feedback.notify(surface(), player().force --[[@as LuaForce]], nil, new_incident())

    assert.equal(player(), player().force.find_chart_tags(surface())[1].last_user)
  end)

  it("removes a mark that is long over", function()
    local pin = report_death(ORIGIN).tag

    assert.equal(0, expire_feedback(100))
    assert.is_false(pin.valid)
  end)

  it("removes only the pin of the expired death when two squirrels died at the same place", function()
    local first, second = report_death(ORIGIN), report_death(ORIGIN)
    local first_pin, second_pin = first.tag, second.tag
    first.expires_tick = second.expires_tick + 1
    second.tag = nil

    assert.equal(1, expire_feedback())
    assert.is_true(first_pin.valid)
    assert.is_false(second_pin.valid)
  end)

  it("keeps all other marks when it searches for a pin by its place and text", function()
    local entry = report_death(ORIGIN)
    local pin = entry.tag
    local text = entry.text --[[@as string]]
    local others = {
      add_marker(ORIGIN, "A nice place"),
      add_marker(ORIGIN, "Zoo"),
      add_marker(from_origin(-10, 0), text),
      add_marker(from_origin(10, 0), text),
      add_marker(from_origin(0, -10), text),
      add_marker(from_origin(0, 10), text)
    }
    entry.tag = nil
    entry.tag_number = nil

    expire_feedback()

    assert.is_false(pin.valid)
    for index, other in ipairs(others) do
      assert.is_true(other.valid, "marker " .. index)
    end
  end)

  it("drops the mark of a death on a surface that is gone", function()
    async(60)
    local other_surface = game.create_surface("retaliation-test-" .. game.tick, {width = 64, height = 64} --[[@as MapGenSettings]])
    feedback.notify(other_surface, player().force --[[@as LuaForce]], player().index, new_incident({
      surface_index = other_surface.index,
      position = {x = 0, y = 0}
    }))
    assert.equal(1, #feedback.storage_feedback())
    game.delete_surface(other_surface)

    after_ticks(2, function()
      assert.is_false(other_surface.valid)
      assert.equal(0, expire_feedback())
      done()
    end)
  end)

  it("drops the mark of a player who is gone", function()
    report_death(ORIGIN).player_index = 99

    assert.equal(0, expire_feedback())
  end)

  it("drops the alert of a nest that is gone", function()
    local nest = build_nest(from_origin(18, 0))
    local incident = new_incident()
    incident.revenge_source = waves.escalate(incident).revenge_source
    feedback.notify(surface(), player().force --[[@as LuaForce]], player().index, incident)
    assert.equal(2, #feedback.storage_feedback())
    nest.destroy()

    assert.equal(0, expire_feedback())
  end)

  it("pins a relocated squirrel with its new region until the pin expires", function()
    local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
    local squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id)
    assert.is_not_nil(squirrel_entity)
    ---@cast squirrel_entity -?
    report_relocation(player(), squirrel_id)

    local pin = feedback.storage_feedback()[1].tag --[[@as LuaPin]]
    local reported = remote.call(constants.mod_name, "debug_get_retaliation_feedback", player().index)
    assert.same({squirrel_entity}, pin.targets)
    assert.is_truthy(pin.label:find("(7, -8)", 1, true))
    assert.equal(squirrel_entity.unit_number, reported[1].entity_unit_number)

    assert.equal(1, expire_feedback(-1))
    assert.is_true(pin.valid)
    assert.equal(0, expire_feedback())
    assert.is_false(pin.valid)
  end)

  it("pins the destination when the relocated squirrel has no entity", function()
    report_relocation(player())

    local pin = feedback.storage_feedback()[1].tag --[[@as LuaPin]]
    assert.same({}, pin.targets)
    assert.same(DESTINATION, pin.position)
    assert.is_truthy(pin.label:find("(7, -8)", 1, true))
  end)
end)

describe("retaliation messages", function()
  local LEVEL = 5
  local force, other_force = {}, {}

  -- A script cannot read what LuaPlayer.print shows. These stand-ins note it.
  ---@param index integer
  ---@param player_force table
  ---@return {index: integer, messages: LocalisedString[]}
  local function stand_in_player(index, player_force)
    local messages = {}
    return {
      index = index,
      valid = true,
      force = player_force,
      messages = messages,
      print = function(message)
        messages[#messages + 1] = message
      end
    }
  end

  -- Reports an incident that the player with the index 1 caused.
  ---@param kind IncidentKind
  ---@param culprit table
  ---@param connected_players table[]
  local function notify(kind, culprit, connected_players)
    local real_game = game
    rawset(_G, "game", setmetatable({
      connected_players = connected_players,
      get_player = function(index)
        return index == culprit.index and culprit or nil
      end
    }, {__index = real_game}))
    local ok, message = pcall(feedback.notify, real_game.surfaces["nauvis"], force --[[@as LuaForce]], culprit.index, new_incident({
      player_index = culprit.index,
      kind = kind,
      message_key = "message.test",
      retaliation_level = LEVEL
    }))
    rawset(_G, "game", real_game)
    assert(ok, message --[[@as string?]])
  end

  before_each(function()
    set_up()
    -- The tests of the marks cover these two.
    force.chart = function() end
    force.add_chart_tag = function() end
  end)

  after_each(tear_down)

  it("tells every connected player of the force the retaliation level after a death", function()
    local culprit, colleague = stand_in_player(1, force), stand_in_player(2, force)
    local stranger = stand_in_player(3, other_force)

    notify("death", culprit, {culprit, colleague, stranger})

    assert.same({{"message.test", LEVEL}}, culprit.messages)
    assert.same({{"message.test", LEVEL}}, colleague.messages)
    assert.same({}, stranger.messages)
  end)

  it("tells the culprit when nobody of the force is connected", function()
    local culprit, stranger = stand_in_player(1, force), stand_in_player(3, other_force)

    notify("death", culprit, {stranger})

    assert.same({{"message.test", LEVEL}}, culprit.messages)
    assert.same({}, stranger.messages)
  end)

  it("tells only the connected players when the culprit is not connected", function()
    local culprit, colleague = stand_in_player(1, force), stand_in_player(2, force)

    notify("death", culprit, {colleague})

    assert.same({}, culprit.messages)
    assert.same({{"message.test", LEVEL}}, colleague.messages)
  end)

  it("tells nobody about rough handling", function()
    local culprit = stand_in_player(1, force)

    notify("rough-handling", culprit, {culprit})

    assert.same({}, culprit.messages)
  end)
end)
