# Entity Checklist — squirrel_madness

Read only the cases that your change touches, and answer each question with a runtime test. You are done when every question of your cases has a test, or a line in the commit message that says why it does not apply.

The mod does not handle the events marked with ✗. Note in the commit message what that means for your entity, but do not widen the change.

## Players can place it

- Does each way to build it create the record? Events: `on_built_entity`, `on_robot_built_entity`, `script_raised_built`, `script_raised_revive`, `on_space_platform_built_entity` ✗, `on_entity_cloned`. Answer `built` and `cloned` in its [description](factorio-guidelines.md#kinds-of-entities).
- Does it keep its quality from item to entity and back?
- Do the pipette, undo after mining, and the ghost after destruction work?
- Does a blueprint contain it, with its wires, also to neighbors that are still ghosts?
- Does an upgrade by robots keep its contents and leave exactly one record?

When **several prototypes share one item**, the item places only one of them. Ask for each other prototype:

- Does `placeable_by` name the item? Without it, blueprints leave the entity out, no ghost appears, undo and the pipette fail, and the game refuses upgrade orders.
- Does mining give the shared item?
- Does a copy from a blueprint or ghost end up with the right variant and exactly one record? It starts as the variant of the original, but without its items.
- What if a blueprint lies over the other variant? Normal building refuses the whole blueprint, forced building skips the entity, and superforced building replaces it.

## Code replaces it with another entity

Create the new entity before you destroy the old one, so that everything can move over directly. Test both directions. Does the new entity keep:

- quality? Without `quality`, `create_entity` uses normal, and items may no longer fit.
- health, direction, and force?
- items with their data, such as damage and ammo? Move each slot with `swap_stack`.
- slot limit and circuit settings? `copy_settings` copies both.
- circuit wires in both colors, also to a neighbor that is replaced next?
- `last_user`, and the deconstruction or upgrade order? Give the order again with `last_user` as its player, or undo cannot cancel it. An upgrade order must name the new variant.
- the ghost of a superforced blueprint on it? Set `preserve_ghosts_and_corpses`.
- its item request? `proxy_target` is read-only, so create a new request and destroy the old one. Robots on their way must still bring exactly the requested items.
- the open window? Set `player.opened` to the new entity.
- the inserters that fill or empty it?

The old entity goes away without an event. Does anything still point to it: record, indexes, targets, selections, drawings, or an entry of the kinds under [It is removed or disappears, or you store data about it](#it-is-removed-or-disappears-or-you-store-data-about-it)?

Squirrels only: a function that needs the record takes the record alone, and reads `record.entity`. Many calls can replace the entity, for example each one that starts a mode. So never keep the entity across such a call: read it from the record again.

## Code moves it, also to another surface

- Does old state go away: fear, target, goal, ride?
- Does it change from the index of the old region to that of the new one?
- What if another mod moves it? Event: `script_raised_teleported`. Answer `moved` in its [description](factorio-guidelines.md#kinds-of-entities). It needs a reaction when its record holds a position. In 2.1.28, `teleport()` moves only players, characters, cars and spidertrons to another surface, and raises an error for all others. So other mods clone them there and destroy the original.
- Squirrels only: does it stay when no player is near? `remove_distant_squirrels` skips only records with `relocated`.

## It is removed or disappears, or you store data about it

- Does each way clean up? Events: `on_player_mined_entity`, `on_robot_mined_entity`, `on_entity_died`, `script_raised_destroy`, `on_space_platform_mined_entity` ✗. Answer `removed` in its [description](factorio-guidelines.md#kinds-of-entities).
- What cleans up when it vanishes without an event, through another mod, a command, or a deleted chunk?
- Is its delayed task cancelled? After a move, the task keeps its tick, but its data must name the right surface. A clone needs a task of its own.
- Does its loot land somewhere? On a surface without chunks, `spill_item_stack` without `max_radius` freezes the game.
- Is its data gone when its surface is deleted or cleared? A new surface can get the same index. Each new table needs a line in `TABLES` in `src/scripts/storage.ts`, which says how the entries of the surface leave it. When the cleanup must leave the entries alone, the line names the reason, and nothing reports a wrong one:
  - `has_no_surface`: the entries belong to no surface.
  - `dropped_with_squirrels`: the squirrels package removes them together with the squirrel, before the other tables are cleaned. Add the table to the test of the squirrels in `src/tests/surface_data_test.ts`.
  - `leaves_later`: something else removes them soon. Name it and the time in a comment beside the table, and test that time. Until then, a new surface with the same index must not use them by mistake.
- Does every entry about it go away, also far from all players: cooldowns, counters, event lists, [delayed tasks](factorio-guidelines.md#delayed-tasks)? Store the entity, and also its unit number if a table uses it as a key.
