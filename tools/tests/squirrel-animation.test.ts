import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BUILT_MOD, readBuilt } from "./built-mod.ts";

test("squirrel prototype uses paired body and shadow sprite sheets", () => {
  const source = readBuilt("prototypes/entities.lua");
  const bodyRelativePath = "graphics/entities/squirrel/sq.png";
  const shadowRelativePath = "graphics/entities/squirrel/sq_shadow.png";
  const bodyAbsolutePath = path.join(BUILT_MOD, bodyRelativePath);
  const shadowAbsolutePath = path.join(BUILT_MOD, shadowRelativePath);

  assert.match(source, /graphics\/entities\/squirrel\/sq\.png/);
  assert.match(source, /graphics\/entities\/squirrel\/sq_shadow\.png/);
  assert.match(source, /width = 132/);
  assert.match(source, /height = 78/);
  assert.match(source, /frame_count = 5/);
  assert.match(source, /direction_count = 16/);
  assert.match(source, /width_in_frames = 8/);
  assert.match(source, /height_in_frames = 10/);
  assert.match(source, /draw_as_shadow = true/);
  assert.match(source, /local squirrel_shadow_tint = \{r = 0, g = 0, b = 0, a = 1\}/);
  assert.match(source, /local squirrel_scale = 0\.581818/);
  assert.match(source, /return squirrel_animation\(0\.3\)/);
  assert.match(source, /return squirrel_animation\(0\.01\)/);
  assert.equal(fs.existsSync(bodyAbsolutePath), true, `missing squirrel sprite sheet: ${bodyRelativePath}`);
  assert.equal(fs.existsSync(shadowAbsolutePath), true, `missing squirrel shadow sheet: ${shadowRelativePath}`);
});
