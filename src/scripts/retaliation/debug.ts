// What only the debug commands and tests read of the retaliation. Gameplay code uses scripts/retaliation/module.ts and must
// not import this file.

import type { uint32 } from "factorio:runtime";
import type { RetaliationFeedback, RetaliationState } from "../storage";
import * as feedback from "./feedback";
import * as waves from "./waves";

export const state: (this: void, surface_index: uint32, player_index: uint32) => RetaliationState = waves.state;
/** The stored entries themselves, not copies. */
export const storage_feedback: (this: void) => RetaliationFeedback[] = feedback.storage_feedback;

/** Copies what identifies the pins and alerts of a player, or of all players when player_index is false. */
export function report_feedback(player_index: uint32 | false): RetaliationFeedback[] {
  const entries: RetaliationFeedback[] = [];

  for (const entry of feedback.storage_feedback()) {
    if (player_index === false || entry.player_index === player_index) {
      entries.push({
        kind: entry.kind,
        player_index: entry.player_index,
        incident_id: entry.incident_id,
        expires_tick: entry.expires_tick,
        entity_unit_number: entry.entity_unit_number,
      });
    }
  }

  return entries;
}
