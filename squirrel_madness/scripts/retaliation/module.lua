-- The two parts of retaliation do not know each other: scripts/incidents/module.lua hands the result of
-- escalate to notify.

local feedback = require("scripts.retaliation.feedback")
local waves = require("scripts.retaliation.waves")

return {
  state = waves.state,
  escalate = waves.escalate,
  process_waves = waves.process_waves,
  notify = feedback.notify,
  notify_relocation = feedback.notify_relocation,
  process_feedback_expiry = feedback.process_feedback_expiry,
  storage_feedback = feedback.storage_feedback
}
