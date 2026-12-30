// The two parts of retaliation do not know each other: scripts/incidents/module.lua hands the result of
// escalate to notify.

import type { LuaForce, LuaPlayer, LuaSurface, uint32 } from "factorio:runtime";
import type { RetaliationFeedback, RetaliationState } from "../storage";
import * as feedback from "./feedback";
import * as waves from "./waves";
import type { Escalation } from "./waves";

// The Lua type check knows this type from scripts/incidents/module.lua, so it must not leave this file.
type Incident = NonNullable<ReturnType<typeof storage.squirrel_incidents.get>>;

// The functions themselves, so that a call through this module costs nothing more.
export const state: (this: void, surface_index: uint32, player_index: uint32) => RetaliationState = waves.state;
export const escalate: (this: void, incident: Incident) => Escalation = waves.escalate;
export const process_waves: (this: void, tick: uint32) => { launched: uint32 } = waves.process_waves;
export const notify: (
  this: void,
  surface: LuaSurface,
  force: LuaForce,
  player_index: uint32 | undefined,
  incident: Incident,
) => void = feedback.notify;
export const notify_relocation: (
  this: void,
  player: LuaPlayer | undefined,
  squirrel_id: uint32 | undefined,
  incident: Incident | undefined,
) => void = feedback.notify_relocation;
export const process_feedback_expiry: (this: void, tick: uint32) => uint32 = feedback.process_feedback_expiry;
export const storage_feedback: (this: void) => RetaliationFeedback[] = feedback.storage_feedback;
