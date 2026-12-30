-- Settings for `pnpm run lint:lua`.
std = "lua52+factorio"
-- Factorio does not have these parts of Lua 5.2.
not_globals = {"coroutine", "io", "os"}
cache = false
max_line_length = false

stds.factorio = {
  globals = {"storage"},
  read_globals = {
    -- scripts/check-lua-rules.js reports a global that the stage of a file does not have.
    -- runtime stage
    "commands", "prototypes", "remote", "rcon", "rendering", "script",
    -- all stages, but settings is missing in the settings stage
    "defines", "helpers", "localised_print", "log", "serpent", "settings", "table_size",
    -- Scripts write to objects below game.forces, for example technologies.
    game = {other_fields = true, fields = {forces = {read_only = false, other_fields = true}}},
  },
}

stds.factorio_test = {
  read_globals = {
    "after_all", "after_each", "after_test", "after_ticks", "async", "before_all", "before_each",
    "describe", "done", "it", "on_tick", "tags", "test", "ticks_between_tests",
    -- luassert replaces the built-in assert
    assert = {other_fields = true},
    -- FactorioTest loads the library util of the game, which adds it. Without FactorioTest, it is nil at runtime.
    table = {fields = {"deepcopy"}},
  },
}

files["squirrel_madness/tests"] = {std = "+factorio_test"}
