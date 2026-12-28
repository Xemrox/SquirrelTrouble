-- Squirrels that ride on a belt in this save follow the lines of the belt from now on. The game runs this
-- file once per save.

local belt_ops = require("scripts.squirrels.belt")
local storage_lib = require("scripts.storage")

storage_lib.ensure()
belt_ops.convert_old_rides()
