// Behavioral tests for scripts/squirrels/render.ts. Exercises the real render
// logic against a live entity and real render objects so the ongoing
// decomposition of the squirrel runtime cannot silently change rendering.

import type { LuaEntity } from "factorio:runtime";
import { set_up, surface, tear_down } from "../scene";
import * as constants from "../../scripts/constants";
import * as render_ops from "../../scripts/squirrels/render";
import { record_with } from "./records";

const PLACE = { x: 210, y: 210 };

describe("squirrels.render submodule", () => {
  let target: LuaEntity;

  before_each(() => {
    set_up(PLACE);
    target = surface().create_entity({ name: "wooden-chest", position: PLACE, force: "player" })!;
    assert.is_not_nil(target);
  });

  after_each(tear_down);

  it("maps cardinal directions to orientations", () => {
    assert.equal(0, render_ops.direction_to_orientation(defines.direction.north));
    assert.equal(0.25, render_ops.direction_to_orientation(defines.direction.east));
    assert.equal(0.5, render_ops.direction_to_orientation(defines.direction.south));
    assert.equal(0.75, render_ops.direction_to_orientation(defines.direction.west));
  });

  it("draws a carried-item sprite and a count label", () => {
    const record = record_with({ entity: target, carrying: { name: constants.names.nut, count: 6 } });

    render_ops.sync_render(record);

    assert.is_not_nil(record.render_id);
    assert.is_not_nil(record.render_count_id);
  });

  it("draws both above the squirrel, and the count as white plain text", () => {
    const record = record_with({ entity: target, carrying: { name: constants.names.nut, count: 6 } });

    render_ops.sync_render(record);

    const label = record.render_count_id!;
    assert.same({ r: 1, g: 1, b: 1, a: 1 }, label.color);
    assert.is_false(label.use_rich_text);
    for (const drawn of [record.render_id!, label]) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the game returns the offset as a list
      const offset = (drawn.target as { offset: [x: number, y: number] }).offset;
      assert.is_true(offset[1] < 0);
    }
  });

  it("skips rendering when nothing is carried", () => {
    const record = record_with({ entity: target });

    render_ops.sync_render(record);

    assert.is_nil(record.render_id);
    assert.is_nil(record.render_count_id);
  });

  it("destroys existing render objects and clears their handles", () => {
    const record = record_with({ entity: target, carrying: { name: constants.names.nut, count: 6 } });
    render_ops.sync_render(record);
    assert.is_not_nil(record.render_id);

    render_ops.destroy_render(record);

    assert.is_nil(record.render_id);
    assert.is_nil(record.render_count_id);
  });
});
