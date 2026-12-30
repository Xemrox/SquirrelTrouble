# EmmyLua Quirks — squirrel_madness

Findings of the type check that make no sense at first, and what to do. Both `pnpm run check:types` and the editor use EmmyLua with the settings in `.emmyrc.json`.

- **Missing fields in a test that passes only some fields of a class:** cast the table, with parentheses: `local record = ({squirrel_id = 1}) --[[@as SquirrelRecord]]`. An argument of a call needs them too. `return {squirrel_id = 1} --[[@as SquirrelRecord]]` needs none.
- **Findings after a function checked an entity:** give that function `---@return_cast entity LuaEntity` next to `---@return boolean?`. Then its caller has an entity after the check. With `TypeGuard` instead, EmmyLua takes every entity for impossible when the check fails, and reports the code after it.
- **Findings about a `local` that only a `before_each` fills:** give it a type, for example `local squirrel ---@type LuaEntity?`.
- **`Cannot assign string to string` for `record.mode`, or a record with the wrong type, after two comparisons of `record.mode`:** `SquirrelRecord` is one type for each mode, and EmmyLua remembers the first comparison for too long. Compare a copy: `local mode = record.mode`. Then a wrong name of a mode is still a finding when you assign it.
