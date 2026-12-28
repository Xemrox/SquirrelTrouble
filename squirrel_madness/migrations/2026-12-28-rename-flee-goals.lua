-- Gives the flight goal of each squirrel in this save its new name. The game runs this file once per save.

local flee = require("scripts.squirrels.flee")
local storage_lib = require("scripts.storage")

storage_lib.ensure()
flee.rename_flee_goals()
