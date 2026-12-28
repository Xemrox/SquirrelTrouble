-- Behavioral tests for scripts/incidents/module.lua. Squirrels are hurt and
-- killed through real Factorio damage and die calls with a character as the
-- cause, so the runtime dispatch reaches the incident entry point.

local constants = require("scripts.constants")
local incidents = require("scripts.incidents.module")
local regions = require("scripts.regions.module")
local scene = require("tests.scene")
local selection = require("scripts.selection.module")
local squirrels = require("scripts.squirrels.module")

local ORIGIN = {x = 2600, y = 2400}
local surface = scene.surface
local track_entity = scene.track_entity

local function player()
  return game.players[1]
end

local function clear_chart_tags()
  for _, tag in ipairs(player().force.find_chart_tags(surface())) do
    if tag.valid then
      tag.destroy()
    end
  end
end

local function spawn_squirrel()
  scene.spawn_forest(18, ORIGIN)
  local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
  local squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id)
  assert.is_not_nil(squirrel_entity)
  ---@cast squirrel_entity -?
  assert.equal(constants.names.squirrel, squirrel_entity.name)
  return squirrel_id, squirrel_entity
end

-- Spawns a squirrel in a damaged origin forest with a healthy forest two
-- regions east, so a relocation has a destination and raises origin trust.
---@return integer
---@return LuaEntity
local function spawn_squirrel_for_relocation()
  local origin_trees = scene.spawn_forest(18, ORIGIN)
  local origin_coord = regions.position_to_region_coord(ORIGIN)
  scene.fill_region_with_forest(origin_coord.x + 2, origin_coord.y, 5)

  for index = 1, 4 do
    regions.note_tree_loss(surface().index, origin_trees[index].position, 1, game.tick)
    origin_trees[index].destroy()
  end

  local squirrel_id = remote.call(constants.mod_name, "debug_spawn_squirrel", surface().index, ORIGIN.x + 6, ORIGIN.y) --[[@as integer]]
  local squirrel_entity = squirrels.entity_for_squirrel_id(squirrel_id)
  assert.is_not_nil(squirrel_entity)
  ---@cast squirrel_entity -?
  return squirrel_id, squirrel_entity
end

---@param squirrel_id integer
local function track_relocated_squirrel(squirrel_id)
  track_entity(squirrels.entity_for_squirrel_id(squirrel_id))
end

---@return table[]
local function recorded_incidents()
  local recorded = remote.call(constants.mod_name, "debug_get_squirrel_incidents", surface().index) ---@type any
  return recorded
end

---@param position MapPosition
---@return RegionReport
local function fresh_region_report(position)
  return regions.get_region_report_at_position(surface(), position, {fresh = true})
end

describe("incidents", function()
  local relocation_researched

  before_each(function()
    relocation_researched = player().force.technologies[constants.technologies.wildlife_relocation].researched
    scene.set_up(ORIGIN)
    player().teleport({x = 0, y = 0}, surface())
  end)

  after_each(function()
    player().selected = nil
    clear_chart_tags()
    scene.tear_down()
    player().force.technologies[constants.technologies.wildlife_relocation].researched = relocation_researched
  end)

  it("records one rough-handling incident and one region note when a character damages a squirrel", function()
    local _, squirrel_entity = spawn_squirrel()
    local position = squirrel_entity.position

    assert.is_true(squirrel_entity.damage(1, player().force, nil, player().character, player().character) > 0)

    local all = recorded_incidents()
    assert.equal(1, #all)
    assert.equal("rough-handling", all[1].kind)
    assert.equal(player().index, all[1].player_index)
    assert.equal(1, fresh_region_report(position).recent_rough_handling)
  end)

  it("records no second rough-handling incident for a second hit inside the cooldown window", function()
    local squirrel_id, squirrel_entity = spawn_squirrel()
    local position = squirrel_entity.position

    assert.is_true(squirrel_entity.damage(1, player().force, nil, player().character, player().character) > 0)
    local hurt_entity = squirrels.entity_for_squirrel_id(squirrel_id)
    assert.equal(squirrel_entity.unit_number, hurt_entity.unit_number)
    assert.is_true(hurt_entity.damage(1, player().force, nil, player().character, player().character) > 0)

    assert.equal(1, #recorded_incidents())
    assert.equal(1, fresh_region_report(position).recent_rough_handling)
  end)

  it("forgets the rough handling of a squirrel when the cooldown window is over", function()
    local _, squirrel_entity = spawn_squirrel()
    local tick = game.tick
    assert.is_table(incidents.report_rough_handling(squirrel_entity, player(), tick))

    incidents.forget_expired_rough_handling(tick + constants.squirrel_damage_attribution_cooldown - 1)
    assert.equal(1, table_size(storage.squirrel_damage_attribution))

    incidents.forget_expired_rough_handling(tick + constants.squirrel_damage_attribution_cooldown)
    assert.equal(0, table_size(storage.squirrel_damage_attribution))
  end)

  it("records one kill incident when a character kills a squirrel", function()
    local _, squirrel_entity = spawn_squirrel()
    local position = squirrel_entity.position

    assert.is_true(squirrel_entity.die(player().force, player().character))

    local all = recorded_incidents()
    assert.equal(1, #all)
    assert.equal("death", all[1].kind)
    assert.equal(player().index, all[1].player_index)
    assert.equal(1, fresh_region_report(position).recent_squirrel_deaths)
  end)

  it("forgets a kill after the retaliation window and leaves the retaliation as it is", function()
    local _, squirrel_entity = spawn_squirrel()
    assert.is_true(squirrel_entity.die(player().force, player().character))
    local tick = recorded_incidents()[1].tick

    incidents.forget_expired_incidents(tick + constants.retaliation_window)
    assert.equal(1, #recorded_incidents())

    incidents.forget_expired_incidents(tick + constants.retaliation_window + 1)
    assert.equal(0, #recorded_incidents())
    local state = remote.call(constants.mod_name, "debug_get_retaliation_state", surface().index, player().index)
    assert.equal(1, #state.recent_incidents)
    assert.equal(constants.retaliation_death_severity, state.total_severity)
  end)

  it("returns the incident from the entry point and makes the hurt squirrel flee", function()
    local squirrel_id, squirrel_entity = spawn_squirrel()

    local incident = incidents.report_rough_handling(squirrel_entity, player(), game.tick)

    assert.is_table(incident)
    assert.equal("rough-handling", incident.kind)
    assert.equal(player().index, incident.player_index)
    assert.equal(surface().index, incident.surface_index)
    assert.same({incident}, recorded_incidents())
    assert.equal("flee", squirrels.snapshot(squirrel_id).mode)
    assert.is_nil(incidents.report_rough_handling(squirrels.entity_for_squirrel_id(squirrel_id), player(), game.tick))
  end)

  it("raises origin trust and returns a relocation incident when the relocation handler moves the selected squirrel", function()
    player().force.technologies[constants.technologies.wildlife_relocation].researched = true
    local squirrel_id, squirrel_entity = spawn_squirrel_for_relocation()
    local before = fresh_region_report(ORIGIN)
    player().selected = squirrel_entity
    assert.equal(squirrel_entity, player().selected)

    local incident = incidents.relocate_selected_squirrel(player(), game.tick)
    track_relocated_squirrel(squirrel_id)

    assert.is_table(incident)
    assert.equal("relocation", incident.kind)
    assert.equal(player().index, incident.player_index)
    assert.same({incident}, recorded_incidents())
    assert.is_true(fresh_region_report(ORIGIN).squirrel_trust > before.squirrel_trust)
  end)

  it("relocates the squirrel and returns a relocation incident from the entry point", function()
    local squirrel_id = spawn_squirrel_for_relocation()
    local origin_coord = regions.position_to_region_coord(ORIGIN)
    local before = fresh_region_report(ORIGIN)
    local destination = remote.call(constants.mod_name, "debug_find_relocation_destination", surface().index, ORIGIN.x, ORIGIN.y)

    local incident = incidents.relocate(squirrel_id, player(), game.tick)
    track_relocated_squirrel(squirrel_id)
    local after = fresh_region_report(ORIGIN)
    local feedback = remote.call(constants.mod_name, "debug_get_retaliation_feedback", player().index)

    assert.is_table(incident)
    assert.equal("relocation", incident.kind)
    assert.equal(origin_coord.x, incident.region_x)
    assert.equal(origin_coord.y, incident.region_y)
    assert.is_not_nil(destination)
    assert.is_table(destination.best)
    assert.equal(destination.best.region_x, incident.destination_region_x)
    assert.equal(destination.best.region_y, incident.destination_region_y)
    assert.same({incident}, recorded_incidents())
    local relocated = squirrels.snapshot(squirrel_id)
    assert.is_not_nil(squirrels.entity_for_squirrel_id(squirrel_id))
    assert.is_not_nil(relocated)
    assert.equal(incident.destination_region_x, relocated.region_x)
    assert.equal(incident.destination_region_y, relocated.region_y)
    assert.equal(1, #feedback)
    assert.equal("relocation-destination-pin", feedback[1].kind)
    assert.equal(game.tick + constants.retaliation_feedback_duration, feedback[1].expires_tick)
    assert.is_true(after.relocation_bonus > before.relocation_bonus)
    assert.is_true(after.squirrel_trust > before.squirrel_trust)
    assert.is_true(after.squirrel_unrest < before.squirrel_unrest)
  end)

  it("notes the squirrel death in the region but records no incident when the killer has no player", function()
    local position = {x = ORIGIN.x + 6, y = ORIGIN.y} --[[@as MapPosition]]

    assert.is_nil(incidents.report_death(surface(), position, nil, game.tick))

    assert.equal(0, #recorded_incidents())
    assert.equal(1, fresh_region_report(position).recent_squirrel_deaths)
  end)

  it("reports no rough handling of an entity that is not a squirrel", function()
    local chest = track_entity(surface().create_entity({name = "wooden-chest", position = ORIGIN, force = player().force}))

    assert.is_nil(incidents.report_rough_handling(chest, player(), game.tick))

    assert.equal(0, #recorded_incidents())
    assert.equal(0, fresh_region_report(ORIGIN).recent_rough_handling)
  end)

  it("returns nil and moves nothing when a relocation lacks the squirrel or the player", function()
    local squirrel_id = spawn_squirrel_for_relocation()
    local before = squirrels.snapshot(squirrel_id)

    assert.is_nil(incidents.relocate(nil, player(), game.tick))
    assert.is_nil(incidents.relocate(squirrel_id + 1, player(), game.tick))
    assert.is_nil(incidents.relocate(squirrel_id, nil, game.tick))

    assert.equal(0, #recorded_incidents())
    local after = squirrels.snapshot(squirrel_id)
    assert.equal(before.region_x, after.region_x)
    assert.equal(before.region_y, after.region_y)
  end)

  it("gives a kill the mourning message and rough handling the harm warning", function()
    local _, hurt = spawn_squirrel()
    assert.is_true(hurt.damage(1, player().force, nil, player().character, player().character) > 0)
    local _, killed = spawn_squirrel()
    assert.is_true(killed.die(player().force, player().character))

    local keys = {}
    for _, incident in ipairs(recorded_incidents()) do
      keys[incident.kind] = incident.message_key
    end

    assert.equal("message.squirrel-madness-squirrel-harmed-warning", keys["rough-handling"])
    assert.equal("message.squirrel-madness-squirrel-killed-warning", keys["death"])
  end)

  it("charts the destination of a relocation", function()
    local squirrel_id = spawn_squirrel_for_relocation()
    local force = player().force
    force.clear_chart(surface())

    local incident = incidents.relocate(squirrel_id, player(), game.tick)
    track_relocated_squirrel(squirrel_id)

    assert.is_table(incident)
    assert.is_true(force.is_chunk_charted(surface(), {
      x = math.floor(incident.destination_position.x / 32),
      y = math.floor(incident.destination_position.y / 32)
    }))
  end)

  it("lets a squirrel flee from a step of the engineer without an incident or a loss of trust", function()
    async(120)
    local squirrel_id, squirrel_entity = spawn_squirrel()
    local position = squirrel_entity.position
    local start_position = player().physical_position
    local before = fresh_region_report(position)
    player().selected = squirrel_entity
    selection.update_for_player(player(), game.tick)
    assert.equal(squirrel_entity, player().selected)
    assert.is_not_nil(selection.squirrel.lock_state(player().index))
    player().teleport(position)

    after_ticks(3, function()
      local snapshot = squirrels.snapshot(squirrel_id)
      local after = fresh_region_report(position)
      local selected = player().selected
      local lock = selection.squirrel.lock_state(player().index)
      player().teleport(start_position)

      assert.is_not_nil(snapshot)
      ---@cast snapshot -?
      assert.equal("flee", snapshot.mode)
      assert.equal(player().index, snapshot.feared_player_index)
      assert.is_nil(selected)
      assert.is_nil(lock)
      assert.same({}, recorded_incidents())
      assert.equal(0, after.recent_rough_handling)
      assert.equal(0, after.rough_handling_penalty)
      assert.equal(before.squirrel_trust, after.squirrel_trust)
      assert.equal(before.squirrel_unrest, after.squirrel_unrest)
      done()
    end)
  end)

  it("lets no squirrel flee when only the map view moves over it", function()
    async(120)
    local squirrel_id, squirrel_entity = spawn_squirrel()
    local map_player = player()
    local engineer = map_player.character
    local engineer_position = map_player.physical_position

    ---@param position MapPosition
    local function view_from(position)
      map_player.set_controller({type = defines.controllers.remote, surface = surface(), position = position})
    end

    view_from({x = squirrel_entity.position.x + 10, y = squirrel_entity.position.y --[[@as number]]})

    after_ticks(2, function()
      view_from(squirrel_entity.position)

      after_ticks(3, function()
        local view_position = map_player.position
        local physical_position = map_player.physical_position
        local snapshot = squirrels.snapshot(squirrel_id)
        map_player.set_controller({type = defines.controllers.character, character = engineer})

        assert.are_not.same(engineer_position, view_position)
        assert.are.same(engineer_position, physical_position)
        assert.is_not_nil(snapshot)
        ---@cast snapshot -?
        assert.are_not.equal("flee", snapshot.mode)
        assert.is_nil(snapshot.feared_player_index)
        assert.same({}, recorded_incidents())
        done()
      end)
    end)
  end)

  it("lets a hurt squirrel flee from the engineer, not from the map view", function()
    async(120)
    local squirrel_id, squirrel_entity = spawn_squirrel()
    local map_player = player()
    local engineer = map_player.character
    local engineer_position = map_player.physical_position
    squirrel_entity.damage(1, map_player.force, "physical", engineer)
    map_player.set_controller({
      type = defines.controllers.remote,
      surface = surface(),
      position = {x = squirrel_entity.position.x + 10, y = squirrel_entity.position.y --[[@as number]]}
    })

    after_ticks(constants.squirrel_flee_repath_interval * 2, function()
      local snapshot = remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id)
      map_player.set_controller({type = defines.controllers.character, character = engineer})

      assert.are.same(engineer_position, snapshot.fear_position)
      done()
    end)
  end)

  it("keeps squirrels damageable by the player force", function()
    local squirrel_id, squirrel_entity = spawn_squirrel()
    local squirrel_force = game.forces[constants.squirrel_force_name]

    assert.is_not_nil(squirrel_force)
    assert.is_false(player().force.get_cease_fire(squirrel_force))
    assert.is_false(player().force.get_friend(squirrel_force))

    local before_health = squirrel_entity.health
    local dealt = squirrel_entity.damage(1, player().force, nil, player().character, player().character)
    local after_snapshot = remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id)
    local active_entity = squirrels.entity_for_squirrel_id(squirrel_id)

    assert.is_true(dealt > 0)
    assert.is_table(after_snapshot)
    assert.is_not_nil(active_entity)
    assert.is_true(active_entity.health < before_health)
  end)

  it("attributes player rough handling without launching retaliation", function()
    local squirrel_id, squirrel_entity = spawn_squirrel()
    local position = squirrel_entity.position
    local before = remote.call(constants.mod_name, "force_recompute_at_position", surface().index, position.x, position.y)
    local before_snapshot = remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id)

    assert.is_true(squirrel_entity.damage(1, player().force, nil, player().character, player().character) > 0)

    local after = remote.call(constants.mod_name, "force_recompute_at_position", surface().index, position.x, position.y)
    local after_snapshot = remote.call(constants.mod_name, "debug_get_squirrel_snapshot", squirrel_id)
    local all = recorded_incidents()
    local state = remote.call(constants.mod_name, "debug_get_retaliation_state", surface().index, player().index)
    local feedback = remote.call(constants.mod_name, "debug_get_retaliation_feedback", player().index)
    local launched = remote.call(constants.mod_name, "debug_process_retaliation_waves", game.tick + constants.retaliation_wave_delay)
    local incident = all[#all]

    assert.equal("rough-handling", incident.kind)
    assert.equal(constants.retaliation_step_severity, incident.severity)
    assert.is_nil(incident.revenge_source)
    assert.equal(0, state.total_severity)
    assert.is_nil(state.pending_wave)
    assert.equal(0, #feedback)
    assert.equal(0, launched.launched)
    assert.equal("flee", after_snapshot.mode)
    assert.equal(player().index, after_snapshot.feared_player_index)
    assert.is_not_nil(after_snapshot.destination)
    assert.is_true(after_snapshot.destination.x > before_snapshot.position.x)
    assert.is_true(after.rough_handling_penalty > before.rough_handling_penalty)
    assert.is_true(after.squirrel_trust < before.squirrel_trust)
  end)
end)
