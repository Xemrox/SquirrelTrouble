// Behavioral tests for scripts/relocation.ts. The tests of the choice set the values of the regions.
// The others use a real forest and show that the values and the choice fit together.

import type { int32, LuaPlayer } from "factorio:runtime";
import * as squirrels from "scripts.squirrels.module";
import {
  fill_region_with_forest,
  set_region_values,
  set_up,
  spawn_forest,
  surface,
  tear_down,
  track_entity,
} from "tests.scene";
import * as constants from "../scripts/constants";
import * as regions from "../scripts/regions/module";
import * as relocation from "../scripts/relocation";
import * as retaliation from "../scripts/retaliation/module";
import type { RelocationCandidate } from "../scripts/storage";

type Offset = [dx: int32, dy: int32];

/** The values of a region that decide whether it is a destination. */
interface Values {
  forest_health: number;
  squirrel_trust: number;
  habitat_pressure: number;
  tree_count: number;
}

/** The fields of an incident that these tests read. */
interface Relocation {
  kind: string;
  destination_region_x: number;
  destination_region_y: number;
  destination_forest_health: number;
  destination_squirrel_trust: number;
  destination_habitat_pressure: number;
  destination_tree_mass: number;
  destination_score: number;
}

const ORIGIN = { x: 3000, y: 3000 };
// The region to the east of the one with ORIGIN.
const DESTINATION_X = regions.position_to_region_coord(ORIGIN).x + 1;
const DESTINATION_Y = regions.position_to_region_coord(ORIGIN).y;
const AREA = regions.region_area(DESTINATION_X, DESTINATION_Y);

function player(): LuaPlayer {
  return game.players[1]!;
}

describe("relocation", () => {
  before_each(() => {
    set_up({ x: AREA.left_top.x + 32, y: AREA.left_top.y + 32 });
  });

  after_each(tear_down);

  it("counts each nut tree of a destination once", () => {
    const trees = fill_region_with_forest(DESTINATION_X, DESTINATION_Y, 5);
    for (const index of $range(0, 4)) {
      const { position } = trees[index]!;
      trees[index]!.destroy();
      assert.is_not_nil(surface().create_entity({ name: constants.names.nut_tree, position, force: "neutral" }));
    }

    const [, candidates] = relocation.find_destination(surface(), ORIGIN, game.tick);
    let destination: RelocationCandidate | undefined;
    for (const candidate of candidates) {
      if (candidate.region_x === DESTINATION_X && candidate.region_y === DESTINATION_Y) destination = candidate;
    }

    assert.is_table(destination);
    assert.equal(trees.length, destination!.tree_mass);
  });
});

describe("choice of the relocation destination", () => {
  const ORIGIN_REGION = regions.position_to_region_coord(ORIGIN);
  const RADIUS = constants.relocation_search_radius;

  // A valid destination. It has only as many trees as it needs, because the score counts no more than a certain number.
  const VALID: Values = {
    forest_health: constants.relocation_min_forest_health + 10,
    squirrel_trust: constants.relocation_min_trust + 10,
    habitat_pressure: constants.relocation_max_habitat_pressure - 10,
    tree_count: constants.relocation_min_tree_count,
  };

  /**
   * Makes a region a valid destination. dx and dy are its distance from the region of the squirrel,
   * and more is what its values have on top of VALID.
   */
  function set_valid_region(dx: int32, dy: int32, more: Partial<Values> = {}): void {
    set_region_values(ORIGIN_REGION.x + dx, ORIGIN_REGION.y + dy, {
      forest_health: VALID.forest_health + (more.forest_health ?? 0),
      squirrel_trust: VALID.squirrel_trust + (more.squirrel_trust ?? 0),
      habitat_pressure: VALID.habitat_pressure + (more.habitat_pressure ?? 0),
      tree_count: VALID.tree_count + (more.tree_count ?? 0),
    });
  }

  /** All valid destinations as [dx, dy], the best one first. */
  function ranking(): Offset[] {
    const [best, candidates] = relocation.find_destination(surface(), ORIGIN, game.tick);
    assert.equal(candidates[0], best);

    const offsets: Offset[] = [];
    for (const candidate of candidates) {
      offsets.push([candidate.region_x - ORIGIN_REGION.x, candidate.region_y - ORIGIN_REGION.y]);
    }
    return offsets;
  }

  before_each(() => {
    set_up(ORIGIN);
    // Natural trees and the trees of other tests must not add destinations.
    for (const dx of $range(-RADIUS, RADIUS)) {
      for (const dy of $range(-RADIUS, RADIUS)) set_region_values(ORIGIN_REGION.x + dx, ORIGIN_REGION.y + dy, {});
    }
  });

  after_each(tear_down);

  it("searches every region within the radius except the one of the squirrel", () => {
    const expected = new LuaMap<string, number>();
    for (const dx of $range(-RADIUS - 1, RADIUS + 1)) {
      for (const dy of $range(-RADIUS - 1, RADIUS + 1)) {
        set_valid_region(dx, dy);
        if (math.max(math.abs(dx), math.abs(dy)) <= RADIUS) expected.set(`${dx},${dy}`, 1);
      }
    }
    expected.delete("0,0");

    const found = new LuaMap<string, number>();
    for (const [dx, dy] of ranking()) {
      const key = `${dx},${dy}`;
      found.set(key, (found.get(key) ?? 0) + 1);
    }

    assert.same(expected, found);
  });

  const limits: { name: string; field: keyof Values; value: number; beyond: number }[] = [
    {
      name: "the least forest health",
      field: "forest_health",
      value: constants.relocation_min_forest_health,
      beyond: -1,
    },
    { name: "the least trust", field: "squirrel_trust", value: constants.relocation_min_trust, beyond: -1 },
    {
      name: "the least number of trees",
      field: "tree_count",
      value: constants.relocation_min_tree_count,
      beyond: -1,
    },
    {
      name: "the highest habitat pressure",
      field: "habitat_pressure",
      value: constants.relocation_max_habitat_pressure,
      beyond: 1,
    },
  ];
  for (const { name, field, value, beyond } of limits) {
    it(`accepts a region with ${name} that is allowed, and none beyond it`, () => {
      const to_limit = value - VALID[field];
      set_valid_region(1, 0, { [field]: to_limit });
      assert.same([[1, 0]], ranking());

      set_valid_region(1, 0, { [field]: to_limit + beyond });
      assert.same([], ranking());
    });
  }

  // In each case the other region lies further west, so it would win if both had the same score.
  const preferences: { name: string; better: Partial<Values>; other: Partial<Values> }[] = [
    { name: "more health", better: { forest_health: 1 }, other: {} },
    { name: "more trust", better: { squirrel_trust: 1 }, other: {} },
    { name: "more trees", better: { tree_count: 1 }, other: {} },
    { name: "less pressure", better: {}, other: { habitat_pressure: 1 } },
    {
      name: "more health, when the other has as much more trust",
      better: { forest_health: 10 },
      other: { squirrel_trust: 10 },
    },
    {
      name: "more trust, when the other has as many more trees",
      better: { squirrel_trust: 4 },
      other: { tree_count: 4 },
    },
    {
      name: "less pressure, when the other has as much more trust",
      better: {},
      other: { habitat_pressure: 4, squirrel_trust: 4 },
    },
  ];
  for (const { name, better, other } of preferences) {
    it(`prefers a region with ${name}`, () => {
      set_valid_region(1, 0, better);
      set_valid_region(-1, 0, other);

      assert.same(
        [
          [1, 0],
          [-1, 0],
        ],
        ranking(),
      );
    });
  }

  it("counts more trees as no advantage when both regions have a very dense forest", () => {
    set_valid_region(1, 0, { tree_count: 2000 });
    set_valid_region(-1, 0, { tree_count: 1000 });

    // With equal scores, the western region comes first.
    assert.same(
      [
        [-1, 0],
        [1, 0],
      ],
      ranking(),
    );
  });

  // The farther region lies further west or north, so it would win if both had the same score.
  const distances: { name: string; near: Offset; far: Offset }[] = [
    { name: "from west to east", near: [1, 0], far: [-2, 0] },
    { name: "from north to south", near: [0, 1], far: [0, -2] },
    { name: "as the sum of both directions", near: [1, 1], far: [0, 3] },
  ];
  for (const { name, near, far } of distances) {
    it(`prefers the nearer of two equal regions, measured ${name}`, () => {
      set_valid_region(near[0], near[1]);
      set_valid_region(far[0], far[1]);

      assert.same([near, far], ranking());
    });
  }

  /** One region per distance, on alternating sides, so that neither side decides. */
  function set_regions_healthier_with_distance(
    health_per_step: number,
  ): LuaMultiReturn<[nearest_first: Offset[], farthest_first: Offset[]]> {
    const nearest_first: Offset[] = [];
    const farthest_first: Offset[] = [];
    for (const distance of $range(1, RADIUS)) {
      const dx = distance % 2 === 0 ? distance : -distance;
      set_valid_region(dx, 0, { forest_health: distance * health_per_step });
      nearest_first.push([dx, 0]);
      farthest_first.unshift([dx, 0]);
    }
    return $multi(nearest_first, farthest_first);
  }

  it("prefers a nearer region when a farther one is only a little healthier", () => {
    const [nearest_first] = set_regions_healthier_with_distance(2);

    assert.same(nearest_first, ranking());
  });

  it("prefers a farther region when it is much healthier", () => {
    const [, farthest_first] = set_regions_healthier_with_distance(4);

    assert.same(farthest_first, ranking());
  });

  it("prefers the healthier region when the scores are equal", () => {
    // One step of distance costs as much as three points of health bring.
    const [, farthest_first] = set_regions_healthier_with_distance(3);

    const [best, candidates] = relocation.find_destination(surface(), ORIGIN, game.tick);
    assert.is_not_nil(best);
    for (const candidate of candidates) assert.equal(best!.score, candidate.score);
    assert.same(farthest_first, ranking());
  });

  it("prefers the western and then the northern region when score and health are equal", () => {
    const expected: Offset[] = [
      [-2, 0],
      [-1, -1],
      [-1, 1],
      [0, -2],
      [0, 2],
      [1, -1],
      [1, 1],
      [2, 0],
    ];
    for (const [dx, dy] of expected) set_valid_region(dx, dy);

    assert.same(expected, ranking());
  });

  it("returns the values of the region and the score that follows from them", () => {
    set_region_values(ORIGIN_REGION.x + 1, ORIGIN_REGION.y - 1, {
      forest_health: 90,
      squirrel_trust: 40,
      habitat_pressure: 10,
      tree_count: 38,
      sapling_count: 2,
    });

    const [best] = relocation.find_destination(surface(), ORIGIN, game.tick);

    assert.same(
      {
        region_x: ORIGIN_REGION.x + 1,
        region_y: ORIGIN_REGION.y - 1,
        forest_health: 90,
        squirrel_trust: 40,
        habitat_pressure: 10,
        tree_mass: 40,
        // Health, trust, at most 32 trees, pressure, and two steps of distance.
        score: 90 * 2 + 40 * 1.25 + 32 - 10 * 1.5 - 2 * 6,
      },
      best,
    );
  });

  it("calculates regions again that are too old at the given tick", () => {
    const tick = game.tick + constants.region_update_interval;

    relocation.find_destination(surface(), ORIGIN, tick);

    const region = regions.get_region_report_by_coord(surface(), ORIGIN_REGION.x + 1, ORIGIN_REGION.y);
    assert.equal(tick, region.last_updated_tick);
  });
});

describe("relocation of a squirrel", () => {
  before_each(() => {
    set_up(ORIGIN);
  });

  after_each(() => {
    // Removes the map pin of the destination.
    retaliation.process_feedback_expiry(game.tick + constants.retaliation_feedback_duration);
    tear_down();
  });

  it("records the destination metrics when a squirrel is relocated", () => {
    const origin_trees = spawn_forest(18, ORIGIN);
    const origin_coord = regions.position_to_region_coord(ORIGIN);
    fill_region_with_forest(origin_coord.x + 2, origin_coord.y, 5);

    for (const index of $range(0, 3)) {
      regions.note_tree_loss(surface().index, origin_trees[index]!.position, 1, game.tick);
      origin_trees[index]!.destroy();
    }

    const squirrel_id: number = remote.call(
      constants.mod_name,
      "debug_spawn_squirrel",
      surface().index,
      ORIGIN.x + 6,
      ORIGIN.y,
    );
    const { best }: { best: RelocationCandidate } = remote.call(
      constants.mod_name,
      "debug_find_relocation_destination",
      surface().index,
      ORIGIN.x,
      ORIGIN.y,
    );
    const incident: Relocation = remote.call(
      constants.mod_name,
      "debug_relocate_squirrel",
      squirrel_id,
      player().index,
    );
    track_entity(squirrels.entity_for_squirrel_id(squirrel_id));

    assert.is_table(incident);
    assert.equal("relocation", incident.kind);
    assert.equal(best.region_x, incident.destination_region_x);
    assert.equal(best.region_y, incident.destination_region_y);
    assert.equal(best.forest_health, incident.destination_forest_health);
    assert.equal(best.squirrel_trust, incident.destination_squirrel_trust);
    assert.equal(best.habitat_pressure, incident.destination_habitat_pressure);
    assert.equal(best.tree_mass, incident.destination_tree_mass);
    assert.equal(best.score, incident.destination_score);
  });
});
