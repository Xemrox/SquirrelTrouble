-- The JSON file with the same name renames the empty feeders, but not the names that the mod stores.

local storage_lib = require("scripts.storage")
local target_ops = require("scripts.squirrels.target")

storage_lib.ensure()
target_ops.rename_old_feeders()
