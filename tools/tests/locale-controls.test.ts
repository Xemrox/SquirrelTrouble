import test from "node:test";
import assert from "node:assert/strict";
import { findNames, readBuilt } from "./built-mod.ts";

test("every custom input has a name in the [controls] locale section", () => {
  const locale = readBuilt("locale/en/squirrel_madness.cfg");
  const inputNames = findNames("prototypes/custom-inputs.lua", "custom-input");
  const controls = locale.split(/^\[/m).find((section) => section.startsWith("controls]")) || "";
  const namedInputs = new Set([...controls.matchAll(/^([^=\r\n]+)=/gm)].map((match) => match[1]));

  assert.deepEqual(
    inputNames.filter((name) => !namedInputs.has(name)),
    [],
  );
});

const inputsIn = (text: string) => [...text.matchAll(/__CONTROL__(.+?)__/g)].map((match) => match[1]!);

test("messages name shortcuts through __CONTROL__, so that they follow the key bindings of the player", () => {
  const locale = readBuilt("locale/en/squirrel_madness.cfg");
  const inputNames = findNames("prototypes/custom-inputs.lua", "custom-input");
  const texts = new Map([...locale.matchAll(/^([^=[\r\n]+)=(.*?)\r?$/gm)].map((match) => [match[1]!, match[2]!]));

  const fixedNames = [...texts].filter(([, text]) => /\b(ALT|CTRL|CONTROL|SHIFT)\s*\+/i.test(text));
  assert.deepEqual(
    fixedNames.map(([key]) => key),
    [],
  );

  const unknownInputs = [...texts.values()].flatMap(inputsIn).filter((name) => !inputNames.includes(name));
  assert.deepEqual(unknownInputs, []);

  const survey = "squirrel-madness-open-region-survey";
  const relocate = "squirrel-madness-relocate-selected-squirrel";
  const expected = {
    "squirrel-madness-survey-station-placed": [survey],
    "squirrel-madness-relocation-no-selection": [relocate],
    "squirrel-madness-squirrel-panel-relocation-locked": [relocate],
    "squirrel-madness-squirrel-panel-relocation-ready": [relocate],
  };
  for (const [key, inputs] of Object.entries(expected)) {
    assert.deepEqual(inputsIn(texts.get(key) || ""), inputs, key);
  }
});
