-- Notes the messages that players see. A script cannot read what LuaPlayer.print and LuaForce.print show, so a
-- test puts a stand-in in place of the real object.

local M = {}

-- Runs action while the global variable has another value.
---@param name string
---@param value table
---@param action fun()
function M.with_global(name, value, action)
  local original = _G[name]
  rawset(_G, name, value)
  local ok, message = pcall(action)
  rawset(_G, name, original)
  assert(ok, message --[[@as string?]])
end

-- Returns a stand-in that notes the key of each message in shown, and has all other values of the original.
---@param original LuaPlayer|LuaForce
---@param shown string[]
---@param values table? values that differ from the original
---@return table
function M.noting(original, shown, values)
  local stand_in = values or {}
  stand_in.print = function(message)
    shown[#shown + 1] = message[1]
  end
  return setmetatable(stand_in, {
    __index = function(_, key)
      return original[key]
    end
  })
end

-- Runs action while game.get_player returns a stand-in for the first player. Returns the keys of the messages
-- to this player and to its force.
---@param action fun()
---@return string[]
function M.during(action)
  local shown = {}
  local real_game = game
  local player = real_game.players[1]
  local force = M.noting(player.force --[[@as LuaForce]], shown)
  local reader = M.noting(player, shown, {force = force}) --[[@as LuaPlayer]]
  local stand_in = setmetatable({
    ---@param index integer
    ---@return LuaPlayer?
    get_player = function(index)
      return index == player.index and reader or real_game.get_player(index)
    end
  }, {__index = real_game})

  M.with_global("game", stand_in, action)
  return shown
end

return M
