-- Behavioral tests for scripts/feeders/module.lua: the records of feeders (register, unregister, rebuild, and a
-- record whose feeder is gone or replaced), and that a feeder keeps everything while it is filled and emptied.

local feeders = require("scripts.feeders.module")
local regions = require("scripts.regions.module")
local inventory_ops = require("scripts.feeders.inventory")
local constants = require("scripts.constants")
local scene = require("tests.scene")

local surface = scene.surface
local ORIGIN = {x = 1200, y = 1200}

---@param entries table?
---@return integer
local function count(entries)
  local total = 0
  for _ in pairs(entries or {}) do
    total = total + 1
  end
  return total
end

describe("feeders.module tracking", function()
  before_each(function()
    scene.set_up(ORIGIN)
  end)

  after_each(scene.tear_down)

  ---@param name string?
  ---@param position MapPosition?
  ---@return LuaEntity
  local function new_feeder(name, position)
    local entity = surface().create_entity({
      name = name or constants.names.feeder,
      position = position or ORIGIN,
      force = "player"
    })
    assert.is_not_nil(entity)
    ---@cast entity -?
    return entity
  end

  it("identifies feeder entities and rejects non-feeders", function()
    local feeder = new_feeder()
    assert.is_true(feeders.is_feeder_entity(feeder))
    assert.is_falsy(feeders.is_feeder_entity(nil))
  end)

  it("registers a feeder record keyed by unit_number", function()
    local feeder = new_feeder()
    local record = feeders.register(feeder)

    assert.is_not_nil(record)
    assert.equal(surface().index, record.surface_index)
    assert.is_false(record.stocked)
    assert.is_not_nil(storage.feeders[feeder.unit_number])
  end)

  it("marks the record stocked when registered above the threshold", function()
    local feeder = new_feeder()
    feeder.get_inventory(defines.inventory.chest).insert({
      name = constants.names.nut,
      count = constants.stocked_feeder_threshold
    })
    local record = feeders.register(feeder)
    assert.is_true(record.stocked)
  end)

  it("unregisters by entity and by raw unit_number", function()
    local first = new_feeder()
    local first_unit = first.unit_number
    feeders.register(first)
    feeders.unregister(first)
    assert.is_nil(storage.feeders[first_unit])

    local second = new_feeder(constants.names.feeder, {x = ORIGIN.x + 4, y = ORIGIN.y})
    local second_unit = second.unit_number
    feeders.register(second)
    feeders.unregister(second_unit)
    assert.is_nil(storage.feeders[second_unit])
  end)

  it("tells the region about a new feeder, a removed one, and one that vanished without an event", function()
    local region = regions.mark_dirty(surface().index, ORIGIN)
    ---@param change fun()
    ---@return boolean
    local function marks_region(change)
      region.dirty = false
      change()
      return region.dirty
    end
    local feeder = new_feeder()

    assert.is_true(marks_region(function() feeders.register(feeder) end))
    assert.is_true(marks_region(function() feeders.unregister(feeder) end))
    feeders.register(feeder)
    feeder.destroy()
    assert.is_true(marks_region(function() feeders.sync_registered(surface().index) end))
  end)

  it("rebuild_tracking drops stale records and re-registers live feeders", function()
    local feeder = new_feeder()
    feeders.register(feeder)
    -- a stale record for an entity that no longer exists
    storage.feeders[999999] = {surface_index = surface().index, position = {x = 0, y = 0}}

    feeders.rebuild_tracking(surface().index)

    assert.is_nil(storage.feeders[999999])
    assert.is_not_nil(storage.feeders[feeder.unit_number])
    assert.equal(1, count(storage.feeders))
  end)

  it("rebuild_tracking only touches the requested surface's records", function()
    local feeder = new_feeder()
    feeders.register(feeder)
    -- a record on a different (non-matching) surface index must survive
    storage.feeders[888888] = {surface_index = surface().index + 50, position = {x = 0, y = 0}}

    feeders.rebuild_tracking(surface().index)

    assert.is_not_nil(storage.feeders[888888])
    assert.is_not_nil(storage.feeders[feeder.unit_number])
  end)

  it("sync_registered removes records whose entity has disappeared", function()
    local feeder = new_feeder()
    local unit = feeder.unit_number
    feeders.register(feeder)
    feeder.destroy()

    local changed = feeders.sync_registered(surface().index)

    assert.equal(0, changed)
    assert.is_nil(storage.feeders[unit])
  end)

  it("sync_registered moves the record to another feeder that replaced a stocked one without an event", function()
    local old = new_feeder()
    old.insert({name = constants.names.nut, count = constants.stocked_feeder_threshold})
    feeders.register(old)
    local old_unit = old.unit_number
    local region = regions.mark_dirty(surface().index, ORIGIN)
    region.dirty = false
    old.destroy()
    local new = new_feeder()

    feeders.sync_registered(surface().index)

    assert.is_nil(storage.feeders[old_unit])
    assert.equal(1, count(storage.feeders))
    assert.equal(0, storage.feeders[new.unit_number].nut_count)
    -- The region lost a stocked feeder, so its score must be computed again.
    assert.is_true(region.dirty)
  end)

  it("sync_entity marks the region dirty when an empty feeder is refilled", function()
    local feeder = new_feeder()
    feeders.register(feeder)
    local region = regions.mark_dirty(surface().index, ORIGIN)
    region.dirty = false
    feeder.get_inventory(defines.inventory.chest).insert({
      name = constants.names.nut,
      count = constants.stocked_feeder_threshold
    })

    local _, _, stocked_changed = feeders.sync_entity(feeder)

    assert.is_true(stocked_changed)
    assert.is_true(region.dirty)
  end)

  it("does not track an entity that is no feeder", function()
    local chest = new_feeder("wooden-chest")

    assert.is_nil(feeders.register(chest))
    assert.same({nil, false, false}, {feeders.sync_entity(chest)})
    assert.equal(0, count(storage.feeders))
  end)

  it("rebuild_tracking drops the records of a surface that no longer exists", function()
    local missing_index = surface().index + 1000
    storage.feeders[999999] = {surface_index = missing_index, position = {x = 0, y = 0}}

    feeders.rebuild_tracking(missing_index)

    assert.equal(0, count(storage.feeders))
  end)

  it("sync_registered returns how many feeders changed their look", function()
    local first = new_feeder()
    local second = new_feeder(constants.names.steel_feeder, {x = ORIGIN.x + 4, y = ORIGIN.y})
    local unchanged = new_feeder(constants.names.feeder, {x = ORIGIN.x + 8, y = ORIGIN.y})
    for _, feeder in ipairs({first, second, unchanged}) do
      feeders.register(feeder)
    end
    first.insert({name = constants.names.nut, count = constants.feeder_visual_stock_threshold})
    second.insert({name = constants.names.nut, count = constants.feeder_visual_stock_threshold})

    assert.equal(2, feeders.sync_registered(surface().index))
  end)

  it("sync_registered moves the record to an older feeder that was moved to the place", function()
    local older = new_feeder(constants.names.feeder, {x = ORIGIN.x + 4, y = ORIGIN.y})
    local newer = new_feeder()
    feeders.register(newer)
    newer.destroy()
    assert.is_true(older.teleport(ORIGIN))

    feeders.sync_registered(surface().index)

    assert.equal(1, count(storage.feeders))
    assert.is_not_nil(storage.feeders[older.unit_number])
  end)

  it("sync_registered keeps the drawing of a feeder that took the place of a moved one", function()
    local moved = new_feeder()
    feeders.register(moved)
    assert.is_true(moved.teleport({x = ORIGIN.x + 4, y = ORIGIN.y}))
    local feeder = new_feeder()
    feeder.insert({name = constants.names.nut, count = constants.feeder_visual_stock_threshold})
    feeders.register(feeder)
    feeders.sync_entity(feeder)
    local drawing = storage.feeders[feeder.unit_number].nuts_drawing

    feeders.sync_registered(surface().index)

    assert.equal(1, count(storage.feeders))
    assert.equal(drawing, storage.feeders[feeder.unit_number].nuts_drawing)
  end)

  it("takes one nut at a time and tells the region, until the feeder is empty", function()
    local feeder = new_feeder()
    feeder.get_inventory(defines.inventory.chest).insert({name = constants.names.nut, count = 2})
    local region = regions.mark_dirty(surface().index, ORIGIN)
    assert.equal(2, feeders.nut_count(feeder))

    for left = 1, 0, -1 do
      region.dirty = false
      assert.is_true(feeders.take_nut(feeder))
      assert.equal(left, feeders.nut_count(feeder))
      assert.is_true(region.dirty)
    end

    region.dirty = false
    assert.is_false(feeders.take_nut(feeder))
    assert.is_false(region.dirty)
  end)

  describe("debug_state", function()
    local STEEL_POSITION = {x = ORIGIN.x + 4, y = ORIGIN.y}
    local real_get_inventory = inventory_ops.get_inventory

    after_each(function()
      inventory_ops.get_inventory = real_get_inventory
    end)

    it("describes the feeder at the position, not another one in the same row", function()
      local size_by_name = {}
      for name, position in pairs({
        [constants.names.feeder] = ORIGIN,
        [constants.names.steel_feeder] = STEEL_POSITION
      }) do
        new_feeder(name, position)
        size_by_name[name] = prototypes.entity[name].get_inventory_size(defines.inventory.chest)
      end

      assert.same({
        name = constants.names.feeder,
        nut_count = 0,
        stocked = false,
        inventory_size = size_by_name[constants.names.feeder]
      }, feeders.debug_state(surface().index, ORIGIN))
      assert.same({
        name = constants.names.steel_feeder,
        nut_count = 0,
        stocked = false,
        inventory_size = size_by_name[constants.names.steel_feeder]
      }, feeders.debug_state(surface().index, STEEL_POSITION))
    end)

    it("counts a feeder without an inventory as empty", function()
      new_feeder()
      inventory_ops.get_inventory = function() return nil end

      assert.same({
        name = constants.names.feeder, nut_count = 0, stocked = false, inventory_size = 0
      }, feeders.debug_state(surface().index, ORIGIN))
    end)

    it("returns nothing for a place without a feeder and for a surface that does not exist", function()
      assert.is_nil(feeders.debug_state(surface().index, ORIGIN))
      assert.is_nil(feeders.debug_state(surface().index + 1000, ORIGIN))
    end)
  end)
end)

describe("feeders.module on two surfaces", function()
  local NUT = constants.names.nut
  local other_surface ---@type LuaSurface

  before_each(function()
    scene.set_up(ORIGIN)
    other_surface = scene.create_second_surface({x = 0, y = 0})
  end)

  after_each(scene.tear_down)

  ---@param on_surface LuaSurface
  ---@param position MapPosition
  ---@return LuaEntity
  local function registered_feeder(on_surface, position)
    local entity = on_surface.create_entity({name = constants.names.feeder, position = position, force = "player"})
    assert.is_not_nil(entity)
    ---@cast entity -?
    feeders.register(entity)
    return entity
  end

  ---@param feeder LuaEntity
  ---@return integer
  local function known_nuts(feeder)
    return storage.feeders[feeder.unit_number].nut_count
  end

  it("sync_registered updates only the feeders of the requested surface", function()
    local here = registered_feeder(surface(), ORIGIN)
    local there = registered_feeder(other_surface, {x = 0, y = 0})
    here.insert({name = NUT, count = 3})
    there.insert({name = NUT, count = 3})

    feeders.sync_registered(surface().index)
    assert.equal(3, known_nuts(here))
    assert.equal(0, known_nuts(there))

    here.insert({name = NUT, count = 1})
    feeders.sync_registered(other_surface.index)
    assert.equal(3, known_nuts(here))
    assert.equal(3, known_nuts(there))
  end)

  it("rebuild_tracking of a newer surface keeps the records of an older one", function()
    local here = registered_feeder(surface(), ORIGIN)
    local there = registered_feeder(other_surface, {x = 0, y = 0})

    feeders.rebuild_tracking(other_surface.index)

    assert.is_not_nil(storage.feeders[here.unit_number])
    assert.is_not_nil(storage.feeders[there.unit_number])
  end)
end)

-- The steel feeder has two slots, so it has room for a slot limit and for another item.
describe("feeders.module filling and emptying", function()
  local NUT = constants.names.nut
  local old_position ---@type MapPosition?

  ---@return LuaPlayer
  local function player()
    return game.players[1]
  end

  before_each(function()
    scene.set_up(ORIGIN)
    old_position = player().physical_position
    -- A player can only open a feeder within reach.
    player().teleport({x = ORIGIN.x + 4, y = ORIGIN.y}, surface())
  end)

  after_each(function()
    player().opened = nil
    scene.tear_down()
    if old_position then
      player().teleport(old_position, surface())
    end
  end)

  ---@param name string
  ---@param position MapPosition
  ---@param quality string?
  ---@return LuaEntity
  local function create(name, position, quality)
    local entity = surface().create_entity({name = name, position = position, force = "player", quality = quality})
    assert.is_not_nil(entity)
    ---@cast entity -?
    return entity
  end

  ---@param feeder LuaEntity
  ---@return LuaInventory
  local function slots(feeder)
    return feeder.get_inventory(defines.inventory.chest) --[[@as LuaInventory]]
  end

  -- Gives the feeder one of everything that a player can set on it.
  ---@param feeder LuaEntity
  local function set_up(feeder)
    feeder.health = 77
    slots(feeder)[2].set_stack({name = "firearm-magazine", count = 2, ammo = 3, health = 0.5})
    slots(feeder).set_bar(2)

    local chest = create("wooden-chest", {x = ORIGIN.x + 2, y = ORIGIN.y})
    for _, id in ipairs({defines.wire_connector_id.circuit_red, defines.wire_connector_id.circuit_green}) do
      local connector = feeder.get_wire_connector(id, true) --[[@as LuaWireConnector]]
      assert.is_true(connector.connect_to(chest.get_wire_connector(id, true) --[[@as LuaWireConnector]]))
    end
    local settings = feeder.get_or_create_control_behavior() --[[@as LuaContainerControlBehavior]]
    settings.read_contents = false
    settings.read_empty_slots = true
    settings.empty_slots_signal = {type = "virtual", name = "signal-A"}

    local request = surface().create_entity({
      name = "item-request-proxy",
      position = feeder.position,
      force = "player",
      target = feeder,
      modules = {{
        id = {name = NUT},
        items = {in_inventory = {{inventory = defines.inventory.chest, stack = 0, count = 7}}}
      }}
    })
    assert.is_not_nil(request)
    player().opened = feeder
  end

  -- Everything of a feeder except its nuts.
  ---@param feeder LuaEntity
  ---@return table<string, any>
  local function state(feeder)
    local other_item = slots(feeder)[2]
    local settings = feeder.get_or_create_control_behavior() --[[@as LuaContainerControlBehavior]]
    local request = feeder.item_request_proxy
    local upgrade, upgrade_quality = feeder.get_upgrade_target()
    local wires = {}
    for id, connector in pairs(feeder.get_wire_connectors(false)) do
      for _, connection in ipairs(connector.connections) do
        wires[#wires + 1] = {id, connection.target.owner.unit_number}
      end
    end
    return {
      unit_number = feeder.unit_number,
      name = feeder.name,
      quality = feeder.quality.name,
      health = feeder.health,
      last_user = feeder.last_user and feeder.last_user.index,
      slot_limit = slots(feeder).get_bar(),
      other_item = {other_item.name, other_item.count, other_item.ammo, other_item.health},
      wires = wires,
      settings = {settings.read_contents, settings.read_empty_slots, settings.empty_slots_signal},
      request = request and request.insert_plan,
      upgrade = upgrade and {upgrade.name, upgrade_quality.name},
      deconstruction = feeder.to_be_deconstructed(),
      window = player().opened == feeder
    }
  end

  ---@type table<string, fun(feeder: LuaEntity)>
  local ORDERS = {
    -- Without the quality mod, robots can bring only normal quality.
    ["an upgrade order"] = function(feeder)
      assert.is_true(feeder.order_upgrade({
        target = {name = feeder.name, quality = "normal"}, force = "player", player = player()
      }))
    end,
    ["a deconstruction order"] = function(feeder)
      assert.is_true(feeder.order_deconstruction("player", player()))
    end
  }

  for title, order in pairs(ORDERS) do
    it("changes nothing else on a feeder with " .. title, function()
      -- The base game has this quality besides "normal", so the test needs no other mod.
      local feeder = create(constants.names.steel_feeder, ORIGIN, "quality-unknown")
      set_up(feeder)
      order(feeder)
      feeders.register(feeder)
      local before = state(feeder)
      assert.equal(2, #before.wires)

      for _, nuts in ipairs({1, 0, 5}) do
        slots(feeder)[1].set_stack(nuts > 0 and {name = NUT, count = nuts} or nil)
        feeders.sync_registered(surface().index)

        assert.is_true(feeder.valid)
        assert.same(before, state(feeder))
        assert.equal(nuts, slots(feeder).get_item_count(NUT))
        assert.equal(1, count(storage.feeders))
        assert.equal(nuts, storage.feeders[feeder.unit_number].nut_count)
      end
    end)
  end
end)
