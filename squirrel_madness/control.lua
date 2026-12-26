local feeder_nut_scene = require("scripts.debug.feeder_nut_scene")
local runtime = require("scripts.runtime")

runtime.register()
feeder_nut_scene.register()

if script.active_mods["factorio-test"] then
  -- FactorioTest is an optional mod, so EmmyLua cannot find its files.
  ---@diagnostic disable-next-line: unresolved-require
  require("__factorio-test__/init")(
    { "scripts.tests" },
    { load_luassert = true, game_speed = 1000 }
  )
end
