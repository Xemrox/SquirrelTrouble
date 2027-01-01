// Behavioral tests for scripts/squirrels/migrations.ts: the indexes that an old save lacks.

import * as constants from "../../scripts/constants";
import * as migrations from "../../scripts/squirrels/migrations";
import * as record_ops from "../../scripts/squirrels/record";
import * as stash_ops from "../../scripts/squirrels/stash";
import { set_up, surface, tear_down } from "../scene";
import { entity_index, region_of } from "./records";

const ORIGIN = { x: 340, y: 340 };
const REGION_X = 5;
const REGION_Y = -3;
const REGION_KEY = "5,-3";

describe("squirrels.migrations submodule", () => {
  before_each(() => {
    set_up(ORIGIN);
  });
  after_each(tear_down);

  it("rebuilds the indexes of the squirrels and stashes, and the counts of the stashes", () => {
    const squirrel = surface().create_entity({
      name: constants.names.squirrel,
      position: ORIGIN,
      force: record_ops.ensure_squirrel_force(),
    })!;
    const stash = surface().create_entity({
      name: constants.names.stash,
      position: { x: ORIGIN.x + 4, y: ORIGIN.y },
      force: "neutral",
    });
    const record = record_ops.create_record(squirrel, ORIGIN, REGION_X, REGION_Y, game.tick)!;
    const stash_id = stash_ops.register_stash(stash, REGION_X, REGION_Y)!;
    record.stash_id = stash_id;
    storage.squirrel_region_index = new LuaMap();
    storage.squirrel_entity_index = new LuaMap();
    storage.squirrel_stashes_by_region = new LuaMap();
    storage.squirrel_stash_target_counts = new LuaMap();

    migrations.rebuild_indexes();

    assert.same(region_of(record), storage.squirrel_region_index.get(surface().index)!.get(REGION_KEY));
    assert.same(entity_index(squirrel, record.squirrel_id), storage.squirrel_entity_index);
    assert.same(
      { ids: { [stash_id]: true } },
      storage.squirrel_stashes_by_region.get(surface().index)!.get(REGION_KEY),
    );
    assert.same({ [stash_id]: 1 }, storage.squirrel_stash_target_counts);
  });
});
