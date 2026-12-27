-- The JSON file with the same name renames the empty feeders. It does not change the names that the mod stores, and
-- the game raises an error when a squirrel looks for its target by a name that no longer exists.

local storage_lib = require("scripts.storage")

local NEW_NAMES = {
  ["squirrel-feeder-empty"] = "squirrel-feeder",
  ["steel-squirrel-feeder-empty"] = "steel-squirrel-feeder"
}

storage_lib.ensure()
for _, record in pairs(storage.squirrels) do
  for _, target in pairs({record.target, record.excursion_target}) do
    target.name = NEW_NAMES[target.name] or target.name
  end
end
