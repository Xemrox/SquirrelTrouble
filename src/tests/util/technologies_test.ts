// Behavioral tests for scripts/util/technologies.ts. The real relocation
// technology of the player force is switched on and off.

import type { LuaForce } from "factorio:runtime";
import { technologies as names } from "../../scripts/constants";
import * as technologies from "../../scripts/util/technologies";

const RELOCATION = names.wildlife_relocation;

/** Stands in for a force that the game would not return. */
function fake(fields: { valid: boolean; technologies?: object }): LuaForce {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in has only the fields that the test needs
  return fields as LuaForce;
}

describe("util.technologies submodule", () => {
  let force: LuaForce;
  let was_researched: boolean;

  before_each(() => {
    force = game.forces["player"]!;
    was_researched = force.technologies[RELOCATION]!.researched;
  });

  after_each(() => {
    force.technologies[RELOCATION]!.researched = was_researched;
  });

  it("tells whether the force has researched the technology", () => {
    force.technologies[RELOCATION]!.researched = false;
    assert.is_false(technologies.force_has_technology(force, RELOCATION));

    force.technologies[RELOCATION]!.researched = true;
    assert.is_true(technologies.force_has_technology(force, RELOCATION));
  });

  it("does not report a technology that does not exist", () => {
    assert.is_falsy(technologies.force_has_technology(force, "no-such-technology"));
  });

  it("reports no technology without a usable force", () => {
    const researched = { [RELOCATION]: { valid: true, researched: true } };

    assert.is_true(technologies.force_has_technology(fake({ valid: true, technologies: researched }), RELOCATION));
    assert.is_false(technologies.force_has_technology(undefined, RELOCATION));
    assert.is_false(technologies.force_has_technology(fake({ valid: false, technologies: researched }), RELOCATION));
    assert.is_false(technologies.force_has_technology(fake({ valid: true }), RELOCATION));
  });
});
