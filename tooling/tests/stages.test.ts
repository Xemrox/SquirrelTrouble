// `pnpm run check:ts` checks each file with the types of its stage. So some mistakes are type errors, and need no lint rule.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

const ROOT = path.join(import.meta.dirname, "../..");
const TSRS = path.join(ROOT, "node_modules/tsrs/bin/tsrs");
const PROJECTS = fs.readFileSync(path.join(ROOT, "package.json"), "utf8").match(/src\/tsconfig\.\w+\.json/g) ?? [];

/**
 * Adds the files to a copy of `src/` and checks it with each stage that `pnpm run check:ts` names.
 * Returns the errors in these files as `<file>:<line> <message>`. The keys are paths in `src/`.
 */
function check(t: TestContext, files: Record<string, string[]>): string[] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stages-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  // Windows creates a junction without special rights.
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"), "junction");
  fs.copyFileSync(path.join(ROOT, "tsconfig.base.json"), path.join(root, "tsconfig.base.json"));
  fs.cpSync(path.join(ROOT, "src"), path.join(root, "src"), { recursive: true });
  for (const [file, lines] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, "src", file)), { recursive: true });
    fs.writeFileSync(path.join(root, "src", file), lines.join("\n"));
  }

  const checked = new Set<string>();
  const errors = PROJECTS.flatMap((project) => {
    const { stdout } = spawnSync(process.execPath, [TSRS, "-p", project, "--listFiles"], {
      cwd: root,
      encoding: "utf8",
    });
    for (const file of Object.keys(files))
      if (stdout.replaceAll("\\", "/").includes(`/src/${file}\n`)) checked.add(file);
    return [...stdout.matchAll(/^src[\\/](.+?)\((\d+),\d+\): error TS\d+: (.*)$/gm)].map(
      ([, file = "", line, message]) => `${file.replaceAll("\\", "/")}:${line} ${message}`,
    );
  });
  // A file that no stage checks would look like one without errors.
  assert.deepEqual([...checked].toSorted(), Object.keys(files).toSorted());
  return errors.filter((error) => Object.keys(files).some((file) => error.startsWith(`${file}:`)));
}

const missing = (file: string, names: string[]) =>
  names.map((name, i) => `${file}:${i + 1} Cannot find name '${name}'.`);

const uses = (names: string[]) => names.map((name) => `print(${name});`);

test("a global of another stage is an error in every file of the stage", (t) => {
  const RUNTIME = ["commands", "game", "prototypes", "rcon", "remote", "rendering", "script", "storage"];
  const DATA = ["data", "grams", "mods", "util"];
  const wrong = {
    "settings.ts": [...RUNTIME, "settings"],
    "data.ts": RUNTIME,
    "data-updates.ts": RUNTIME,
    "prototypes/a.ts": RUNTIME,
    "control.ts": DATA,
    "migrations/a.ts": DATA,
    "scripts/a.ts": DATA,
    // No other stage takes a file at a new place, so it belongs to the runtime stage.
    "other/a.ts": DATA,
    "tests/a_test.ts": DATA,
  };

  const errors = check(t, Object.fromEntries(Object.entries(wrong).map(([file, names]) => [file, uses(names)])));

  const expected = Object.entries(wrong).flatMap(([file, names]) => missing(file, names));
  assert.deepEqual(errors.toSorted(), expected.toSorted());
});

test("the constants can use only the globals of both the data and the runtime stage", (t) => {
  const errors = check(t, { "scripts/constants.ts": uses(["game", "data", "settings"]) });

  assert.deepEqual([...new Set(errors)].toSorted(), [
    "scripts/constants.ts:1 Cannot find name 'game'.",
    "scripts/constants.ts:2 Cannot find name 'data'.",
  ]);
});

test("only the runtime stage can import a module that is still Lua", (t) => {
  const code = ['import { a } from "scripts.a";', "print(a);"];

  const errors = check(t, {
    "types/lua-modules.d.ts": ['declare module "scripts.a" {', "export const a: number;", "}"],
    "prototypes/a.ts": code,
    "scripts/b.ts": code,
  });

  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /^prototypes\/a\.ts:1 Cannot find module 'scripts\.a'/);
});

test("a stage can use its own globals", (t) => {
  const runtime = [
    "print(script.active_mods, game, prototypes, settings.global, settings.startup, rendering, remote);",
  ];
  const files = {
    "settings.ts": ["print(mods, data.raw, helpers);"],
    "data.ts": ["print(mods, data.raw, helpers, settings.startup);"],
    "control.ts": runtime,
    "migrations/a.ts": runtime,
    "tests/a_test.ts": runtime,
  };

  assert.deepEqual(check(t, files), []);
});

test("the data stage has only the startup settings", (t) => {
  const lines = [
    "print(settings.global);",
    'print(settings["global"]);',
    "const { player_default } = settings;",
    "print(player_default);",
  ];

  const errors = check(t, { "prototypes/a.ts": lines });

  assert.equal(errors.length, 3);
  assert.match(String(errors[0]), /^prototypes\/a\.ts:1 Property 'global' does not exist on type 'SettingsGlobal'\.$/);
  assert.match(String(errors[1]), /^prototypes\/a\.ts:2 .* '"global"' can't be used to index type 'SettingsGlobal'\.$/);
  assert.match(
    String(errors[2]),
    /^prototypes\/a\.ts:3 Property 'player_default' does not exist on type 'SettingsGlobal'\.$/,
  );
});

test("active of an entity cannot be written, but the replacement and a field of our own can", (t) => {
  const head =
    'import type { LuaEntity } from "factorio:runtime"; export function f(entity: LuaEntity, own: { active: boolean }): void {';

  const errors = check(t, {
    "scripts/a.ts": [
      head,
      "entity.active = false;",
      'entity["active"] = true;',
      "({ active: entity.active } = own);",
      "entity.disabled_by_script = true;",
      "own.active = entity.active;",
      "}",
    ],
  });

  assert.deepEqual(
    errors,
    [2, 3, 4].map((line) => `scripts/a.ts:${line} Cannot assign to 'active' because it is a read-only property.`),
  );
});

// The type of the storage has no misspelled key, and no key that ensure() removes from old saves.
test("only a stored key of the storage module can be used", (t) => {
  const code = [
    "export function f(name: string): void {",
    "print(storage.squirels);",
    'print(storage["squirels"]);',
    "print(storage.squirrel_region_targets);",
    "const { squirels } = storage; print(squirels);",
    "const stored = storage; print(stored.squirels);",
    "print(storage[name]);",
    "print(storage.squirrels);",
    "}",
  ];
  const errors = check(t, { "scripts/a.ts": code, "tests/a_test.ts": code });

  for (const file of ["scripts/a.ts", "tests/a_test.ts"]) {
    const found = errors.filter((error) => error.startsWith(file));
    const lines = [...new Set(found.map((error) => Number(/:(\d+) /.exec(error)?.[1])))].toSorted((a, b) => a - b);
    assert.deepEqual(lines, [2, 3, 4, 5, 6, 7]);
  }
});
