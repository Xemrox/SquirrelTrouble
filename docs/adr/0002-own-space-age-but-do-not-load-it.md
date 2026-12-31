# 0002: Players own Space Age, but need not load it

Accepted by the maintainer on 2026-12-31. The first use is [#121](https://github.com/Xemrox/SquirrelTrouble/issues/121), trees that grow visibly. Nothing uses it yet, so the mod still runs without Space Age.

## Decision

The mod may use features of the game that need Space Age, such as the entity type `plant`. Then players must own Space Age. The mod must still work when Space Age is not loaded, so it is no dependency in `info.json`.

## How it works

Tried with a plant in Factorio 2.1.28, headless on Linux, with Space Age not loaded:

- The first feature that needs it sets the matching flag in `squirrel_madness/info.json`. A plant needs `space_travel_required`. `expansion_required` covers only the stacking on belts. The [API docs](https://lua-api.factorio.com/2.1.28/auxiliary/mod-structure.html) list all flags.
- With `space_travel_required`, the game does not start without a tile named `empty-space`. Space Age brings it. So the mod must add its own, but only when Space Age is not loaded.

## Consequences

- From the first such feature on, people who own only the base game cannot play the mod. Name this in the release notes.
- Items, recipes and other prototypes that Space Age itself adds are still missing when it is not loaded. Guard them as [factorio-guidelines.md](../factorio-guidelines.md#other-mods) says.
- Test each such feature with and without Space Age loaded.
