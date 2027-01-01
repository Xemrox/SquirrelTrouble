# Debug Helpers

The mod has debug commands to inspect and change a running game. They are functions of the remote interface `squirrel_madness`, so they work in the game console and in tests.

## Commands

List the commands with their parameters:

```bash
grep -nE '^    [a-z_]+\(|^      [a-z_]+\??: [a-z0-9]+,$' src/scripts/debug/module.ts
```

Call one from the game console. The first call spawns a squirrel next to the player, the second prints a report about all squirrels on the surface:

```text
/c remote.call("squirrel_madness", "debug_spawn_squirrel", game.player.surface.index, game.player.position.x + 3, game.player.position.y)
/c game.print(serpent.line(remote.call("squirrel_madness", "debug_get_squirrel_report", game.player.surface.index)))
```

What the names do not tell:

- `debug_kill_squirrel` does the same as a real kill without a player, for example by a biter: grief starts, but the region notes no death and no incident is recorded.
- `debug_relocate_squirrel` reports a relocation like the real shortcut does, so it is recorded as an incident.
- `get_region_at_position` and `get_region_by_coord` recompute a region that needs it before they return it. `force_recompute_at_position` recomputes even a clean region.
- `debug_show_squirrel_overlay` returns nothing unless the squirrel overlay is on, see below.

Gameplay code calls the modules directly, for example `squirrels.relocate_squirrel`. The remote interface is only for debugging and tests.

## Squirrel overlay

Set `debug_squirrel_selection_overlay` to `true` in [constants.ts](../src/scripts/constants.ts), and build the mod, to draw two circles around a selected squirrel. Set it back to `false` before you commit.

- filled orange circle: the area where the squirrel looks for machines and belts nearby
- red ring: how far the squirrel goes to look for belts

## Equipment for playtests

Console commands for a full set of armor, weapons, and robots are in [debug-equipment.md](../manual%20testing/debug-equipment.md).
