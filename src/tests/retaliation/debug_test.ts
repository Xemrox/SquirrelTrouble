// Behavioral tests for scripts/retaliation/debug.ts: the report about the pins and alerts.

import type { uint32 } from "factorio:runtime";
import * as retaliation_debug from "../../scripts/retaliation/debug";
import type { RetaliationFeedback } from "../../scripts/storage";
import { set_up, surface, tear_down } from "../scene";

const ORIGIN = { x: 2400, y: 2400 };

function pin_of(player_index: uint32, incident_id: uint32): RetaliationFeedback {
  return {
    kind: "death-site-pin",
    player_index,
    incident_id,
    expires_tick: 1000 + incident_id,
    surface_index: surface().index,
    position: ORIGIN,
    text: "a pin",
  };
}

const ALERT: RetaliationFeedback = {
  kind: "revenge-source-alert",
  player_index: 2,
  incident_id: 2,
  expires_tick: 1002,
  entity_unit_number: 77,
  message: "an alert",
};

const FIRST_PIN = { kind: "death-site-pin", player_index: 1, incident_id: 1, expires_tick: 1001 };
const LAST_PIN = { kind: "death-site-pin", player_index: 1, incident_id: 3, expires_tick: 1003 };
const REPORTED_ALERT = {
  kind: "revenge-source-alert",
  player_index: 2,
  incident_id: 2,
  expires_tick: 1002,
  entity_unit_number: 77,
};

describe("retaliation debug report of the feedback", () => {
  before_each(() => {
    set_up(ORIGIN);
    storage.squirrel_retaliation_feedback = [pin_of(1, 1), ALERT, pin_of(1, 3)];
  });

  after_each(tear_down);

  it("lists what identifies the entries of one player", () => {
    assert.same([FIRST_PIN, LAST_PIN], retaliation_debug.report_feedback(1));
    assert.same([REPORTED_ALERT], retaliation_debug.report_feedback(2));
    assert.same([], retaliation_debug.report_feedback(3));
  });

  it("lists the entries of all players in their order", () => {
    assert.same([FIRST_PIN, REPORTED_ALERT, LAST_PIN], retaliation_debug.report_feedback(false));
  });

  it("returns copies, so that a change of the report does not reach the stored entries", () => {
    retaliation_debug.report_feedback(false)[0]!.expires_tick = 5;

    assert.equal(1001, retaliation_debug.storage_feedback()[0]!.expires_tick);
  });
});
