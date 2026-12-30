-- tooling/busy-save.ts replaces this file in the copy of the mod.

---@class BusySaveOptions
---@field code string the fingerprint of the mod
---@field ticks integer how long to measure
---@field refreshes integer how often to call the periodic refresh for its own time

---@type BusySaveOptions
return {code = "", ticks = 1000, refreshes = 1}
