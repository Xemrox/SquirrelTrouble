// Behavioral tests for scripts/regions/queue.ts, the active-region refresh
// queue owned by the regions package. Driven through the regions interface:
// a region note or mark_dirty queues the region itself, and processing the
// queue updates the cached report. Only regions inside a connected player's
// active area are queued; far regions wait for the active-region refresh.

import type { int32, LuaPlayer, LuaSurface } from "factorio:runtime";
import { create_second_surface, set_up, surface, tear_down } from "tests.scene";
import * as constants from "../../scripts/constants";
import * as regions from "../../scripts/regions/module";
import * as queue from "../../scripts/regions/queue";

const SPAN = constants.region_tile_span;
const RADIUS = constants.active_region_radius;
const REGION_X = 30;
const REGION_Y = 30;
const POSITION = { x: REGION_X * SPAN + 8, y: REGION_Y * SPAN + 8 };
const FAR_REGION_X = REGION_X + RADIUS + 1;
const FAR_POSITION = { x: FAR_REGION_X * SPAN + 8, y: REGION_Y * SPAN + 8 };

function player(): LuaPlayer {
  return game.players[1]!;
}

/** A position in the region that is dx, dy regions away from the region of POSITION. */
function position_at(dx: int32, dy: int32): { x: number; y: number } {
  return { x: POSITION.x + dx * SPAN, y: POSITION.y + dy * SPAN };
}

describe("regions refresh queue", () => {
  before_each(() => {
    set_up(POSITION, FAR_POSITION);
    player().teleport(POSITION, surface());
  });

  after_each(() => {
    tear_down();
    player().teleport({ x: 0, y: 0 }, surface());
  });

  it("a tree-loss note queues its region so processing updates the cached report", () => {
    const { tick } = game;
    regions.note_tree_loss(surface().index, POSITION, 1, tick);

    const stale = regions.get_region_report_at_position(surface(), POSITION);
    const result = regions.process_queue(10, tick);
    const refreshed = regions.get_region_report_at_position(surface(), POSITION);

    assert.equal(0, stale.recent_tree_loss);
    assert.equal(1, result.processed);
    assert.equal(0, result.queued);
    assert.equal(1, refreshed.recent_tree_loss);
    assert.equal(tick, refreshed.last_updated_tick);
  });

  const note_functions = [
    ["note_squirrel_death", regions.note_squirrel_death, "recent_squirrel_deaths"],
    ["note_rough_handling", regions.note_rough_handling, "recent_rough_handling"],
    ["note_successful_relocation", regions.note_successful_relocation, "recent_relocations"],
  ] as const;

  for (const [function_name, note, report_field] of note_functions) {
    it(`${function_name} queues its region so processing updates the cached report`, () => {
      const { tick } = game;
      note(surface().index, POSITION, 1, tick);

      const result = regions.process_queue(10, tick);
      const refreshed = regions.get_region_report_at_position(surface(), POSITION);

      assert.equal(1, result.processed);
      assert.equal(1, refreshed[report_field]);
      assert.equal(tick, refreshed.last_updated_tick);
    });
  }

  it("a relocation note also queues the destination region", () => {
    const { tick } = game;
    const destination = { x: POSITION.x + SPAN, y: POSITION.y };

    regions.note_successful_relocation(surface().index, POSITION, 1, tick, destination);
    const result = regions.process_queue(10, tick);
    const destination_report = regions.get_region_report_at_position(surface(), destination);

    assert.equal(2, result.processed);
    assert.equal(tick, destination_report.last_updated_tick);
    // the relocation event counts for the origin region only
    assert.equal(0, destination_report.recent_relocations);
  });

  it("a relocation note does not queue a destination region that is current", () => {
    const { tick } = game;
    const destination = { x: POSITION.x + SPAN, y: POSITION.y };
    regions.get_region_report_at_position(surface(), destination, { fresh: true, tick });

    regions.note_successful_relocation(surface().index, POSITION, 1, tick, destination);
    const result = regions.process_queue(10, tick);

    assert.equal(1, result.processed);
  });

  it("mark_dirty queues its region so processing recomputes it", () => {
    const first = regions.process_queue(10, game.tick);
    regions.mark_dirty(surface().index, POSITION);
    const second = regions.process_queue(10, game.tick);

    assert.equal(0, first.processed);
    assert.equal(1, second.processed);
    const { last_updated_tick } = regions.get_region_report_at_position(surface(), POSITION);
    assert.equal(game.tick, last_updated_tick);
  });

  it("does not queue a noted region outside every player's active area", () => {
    regions.note_tree_loss(surface().index, FAR_POSITION, 1, game.tick);

    const result = regions.process_queue(10, game.tick);
    const report = regions.get_region_report_at_position(surface(), FAR_POSITION);

    assert.equal(0, result.processed);
    assert.equal(0, report.recent_tree_loss);
  });

  it("refresh queues a dirty far region once a player comes near", () => {
    const { tick } = game;
    regions.note_tree_loss(surface().index, FAR_POSITION, 1, tick);
    player().teleport(FAR_POSITION, surface());

    const enqueued = regions.refresh_active_regions(true);
    const result = regions.process_queue(25, tick);
    const report = regions.get_region_report_at_position(surface(), FAR_POSITION);

    assert.is_true(enqueued >= 1);
    assert.equal(0, result.queued);
    assert.equal(1, report.recent_tree_loss);
  });

  it("skips a queued region that a fresh read recomputed in the meantime", () => {
    const { tick } = game;
    regions.note_tree_loss(surface().index, POSITION, 1, tick);
    regions.get_region_report_at_position(surface(), POSITION, { fresh: true, tick });

    const result = regions.process_queue(10, tick);

    assert.equal(0, result.processed);
    assert.equal(0, result.queued);
  });

  it("queues noted regions around the engineer and around the map view", () => {
    const engineer = player().character!;
    const { tick } = game;
    player().set_controller({ type: defines.controllers.remote, surface: surface(), position: FAR_POSITION });
    const view_position = player().position;
    regions.note_tree_loss(surface().index, POSITION, 1, tick);
    regions.note_tree_loss(surface().index, FAR_POSITION, 1, tick);
    const result = regions.process_queue(10, tick);
    player().set_controller({ type: defines.controllers.character, character: engineer });

    assert.same(FAR_POSITION, view_position);
    assert.equal(2, result.processed);
  });

  it("refreshes the regions around the map view when only the view moves", () => {
    const engineer = player().character!;
    regions.refresh_active_regions(true);
    regions.process_queue(100, game.tick);
    player().set_controller({ type: defines.controllers.remote, surface: surface(), position: FAR_POSITION });
    const enqueued = regions.refresh_active_regions(false);
    const enqueued_again = regions.refresh_active_regions(false);
    player().set_controller({ type: defines.controllers.character, character: engineer });

    assert.is_true(enqueued >= 1);
    assert.equal(0, enqueued_again);
  });

  it("calculates the regions around a player from the nearest to the farthest, in a fixed order", () => {
    const { tick } = game;
    const waiting: { dx: int32; dy: int32 }[] = [];
    for (const dx of $range(-RADIUS, RADIUS)) {
      for (const dy of $range(-RADIUS, RADIUS)) waiting.push({ dx, dy });
    }
    const region_count = waiting.length;

    regions.refresh_active_regions(true);
    const order: string[] = [];
    const distances: number[] = [];
    while (regions.process_queue(1, tick).processed === 1) {
      for (const [index, offset] of ipairs(waiting)) {
        const report = regions.get_region_report_at_position(surface(), position_at(offset.dx, offset.dy));
        if (report.last_updated_tick === tick) {
          order.push(`${offset.dx},${offset.dy}`);
          distances.push(offset.dx ** 2 + offset.dy ** 2);
          table.remove(waiting, index);
          break;
        }
      }
    }

    assert.equal(region_count, order.length);
    for (const index of $range(1, distances.length - 1)) {
      assert.is_true(distances[index - 1]! <= distances[index]!, `a farther region came before ${order[index]}`);
    }
    // At the same distance, west comes before east, and then north before south.
    assert.equal("0,0 -1,0 0,-1 0,1 1,0 -1,-1 -1,1 1,-1 1,1", table.concat(order, " ", 1, 9));
  });

  it("queues a region up to the active radius in every direction, and none beyond it", () => {
    const beyond = RADIUS + 1;
    const inside = [
      [RADIUS, RADIUS],
      [-RADIUS, RADIUS],
      [RADIUS, -RADIUS],
      [-RADIUS, -RADIUS],
    ] as const;
    const outside = [
      [beyond, 0],
      [-beyond, 0],
      [0, beyond],
      [0, -beyond],
    ] as const;

    for (const [dx, dy] of inside) regions.mark_dirty(surface().index, position_at(dx, dy));
    assert.equal(inside.length, regions.process_queue(100, game.tick).processed);

    for (const [dx, dy] of outside) regions.mark_dirty(surface().index, position_at(dx, dy));
    assert.equal(0, regions.process_queue(100, game.tick).processed);
  });

  it("tells whether it added the region", () => {
    const { tick } = game;
    const { index } = surface();

    assert.is_true(queue.enqueue_if_active(index, POSITION, tick));
    // it waits already
    assert.is_false(queue.enqueue_if_active(index, POSITION, tick));
    regions.process_queue(1, tick);
    // it is up to date
    assert.is_false(queue.enqueue_if_active(index, POSITION, tick));
    assert.is_false(queue.enqueue_if_active(index, FAR_POSITION, tick));
  });

  it("uses the given tick to decide which regions are due", () => {
    const { tick } = game;
    const later = tick + constants.region_update_interval;
    regions.get_region_report_at_position(surface(), POSITION, { fresh: true, tick });

    assert.is_true(queue.enqueue_if_active(surface().index, POSITION, later));
    assert.equal(1, regions.process_queue(1, later).processed);
    const { last_updated_tick } = regions.get_region_report_at_position(surface(), POSITION);
    assert.equal(later, last_updated_tick);
  });

  it("uses the current tick when the caller gives none", () => {
    assert.is_true(queue.enqueue_if_active(surface().index, POSITION));
    assert.equal(1, queue.process().processed);

    const { last_updated_tick } = regions.get_region_report_at_position(surface(), POSITION);
    assert.equal(game.tick, last_updated_tick);
  });

  // The test of a moving map view covers the east.
  const moves = { west: [-1, 0], north: [0, -1], south: [0, 1] } as const;
  for (const [direction, [dx, dy]] of pairs(moves)) {
    it(`adds the regions that come near when a player moves one region ${direction}`, () => {
      const { tick } = game;
      regions.refresh_active_regions(false);
      regions.process_queue(100, tick);
      player().teleport(position_at(dx, dy), surface());

      regions.refresh_active_regions(false);
      regions.process_queue(100, tick);

      const edge = position_at(dx * (RADIUS + 1), dy * (RADIUS + 1));
      const { last_updated_tick } = regions.get_region_report_at_position(surface(), edge);
      assert.equal(tick, last_updated_tick);
    });
  }

  describe("with a second surface", () => {
    let other_surface: LuaSurface;

    before_each(() => {
      other_surface = create_second_surface();
    });

    after_each(() => {
      player().teleport(POSITION, surface());
    });

    it("queues only regions of the surface where the player is", () => {
      regions.mark_dirty(other_surface.index, POSITION);
      assert.equal(0, regions.process_queue(10, game.tick).processed);

      player().teleport(POSITION, other_surface);
      regions.mark_dirty(surface().index, POSITION);
      assert.equal(0, regions.process_queue(10, game.tick).processed);

      regions.mark_dirty(other_surface.index, POSITION);
      assert.equal(1, regions.process_queue(10, game.tick).processed);
    });

    it("adds the regions of the new surface when a player changes the surface at the same position", () => {
      const { tick } = game;
      const steps = [
        { from: surface(), to: other_surface },
        { from: other_surface, to: surface() },
      ];

      for (const step of steps) {
        storage.regions = new LuaMap();
        player().teleport(POSITION, step.from);
        regions.refresh_active_regions(false);
        regions.process_queue(100, tick);
        player().teleport(POSITION, step.to);
        regions.refresh_active_regions(false);
        regions.process_queue(100, tick);

        const { last_updated_tick } = regions.get_region_report_at_position(step.to, POSITION);
        assert.equal(tick, last_updated_tick);
      }
    });
  });
});
