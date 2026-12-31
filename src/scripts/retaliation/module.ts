// The two parts of retaliation do not know each other: scripts/incidents/module.ts hands the result of
// escalate to notify.

import type { LuaForce, LuaPlayer, LuaSurface, uint32 } from "factorio:runtime";
import type { TaskHandler } from "../delayed_tasks";
import type { Incident, RetaliationFeedback, RetaliationState } from "../storage";
import * as feedback from "./feedback";
import * as waves from "./waves";
import type { Escalation, SevereIncident } from "./waves";

// The functions themselves, so that a call through this module costs nothing more.
export const state: (this: void, surface_index: uint32, player_index: uint32) => RetaliationState = waves.state;
export const escalate: (this: void, incident: SevereIncident) => Escalation = waves.escalate;
export const schedule_old_waves: (this: void) => void = waves.schedule_old_waves;
export const schedule_old_pins: (this: void) => void = feedback.schedule_old_pins;
export const tasks: readonly TaskHandler[] = [waves.launch_wave, feedback.remove_pin];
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
export const storage_feedback: (this: void) => RetaliationFeedback[] = feedback.storage_feedback;

/** Removes the old incidents and waves, and the expired pins and alerts that no task removes. */
export function forget_expired(tick: uint32): void {
  waves.forget_expired(tick);
  feedback.forget_expired(tick);
}
