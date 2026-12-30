import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { build, compile, listGenerated, watch, type Folders } from "../build-mod.ts";

/** Creates the folders of a small mod. The keys are paths such as `mod/data.lua`. */
function createMod(t: TestContext, files: Record<string, string>): Folders {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "build-mod-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const needed = { "mod/migrations/first.lua": "" };
  for (const [file, content] of Object.entries({ ...needed, ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return { source: path.join(root, "src"), mod: path.join(root, "mod"), output: path.join(root, "dist/mod") };
}

const read = ({ output }: Folders, file: string) => fs.readFileSync(path.join(output, file), "utf8");

/** Stands in for TypeScriptToLua: it copies each TypeScript file to its Lua file. */
function copyTypeScript({ source, output }: Folders): number {
  for (const file of listGenerated(source)) {
    fs.mkdirSync(path.dirname(path.join(output, file)), { recursive: true });
    fs.copyFileSync(path.join(source, file.replace(/\.lua$/, ".ts")), path.join(output, file));
  }
  return 0;
}

test("copies the mod, and removes files of an earlier build", (t) => {
  const folders = createMod(t, { "src/a.ts": "", "mod/graphics/nut.png": "png", "dist/mod/old.lua": "" });

  assert.equal(build(folders, copyTypeScript), 0);

  assert.equal(read(folders, "graphics/nut.png"), "png");
  assert.equal(fs.existsSync(path.join(folders.output, "old.lua")), false);
});

test("registers the tests, and records lines only in a build for the coverage", (t) => {
  const folders = createMod(t, { "src/tests/util/new_test.ts": "", "src/tests/scene.ts": "" });
  const recorder = path.join(folders.output, "tests/coverage.lua");

  assert.equal(build(folders, copyTypeScript, true), 0);
  assert.equal(read(folders, "scripts/tests.lua"), 'require("tests.coverage")\nrequire("tests.util.new_test")\n');
  assert.match(fs.readFileSync(recorder, "utf8"), /debug\.sethook/);

  assert.equal(build(folders, copyTypeScript), 0);
  assert.equal(read(folders, "scripts/tests.lua"), 'require("tests.util.new_test")\n');
  assert.equal(fs.existsSync(recorder), false);
});

test("refuses a file that exists in Lua and in TypeScript, and starts no compiler", (t) => {
  const messages = t.mock.method(console, "error", () => {});
  const folders = createMod(t, { "src/scripts/a.ts": "", "mod/scripts/a.lua": "", "dist/mod/old.lua": "" });

  assert.equal(
    build(folders, () => assert.fail("the compiler started")),
    1,
  );

  assert.match(String(messages.mock.calls[0]?.arguments[0]), /Delete the Lua file:\nscripts\/a\.lua$/);
  assert.equal(fs.existsSync(path.join(folders.output, "old.lua")), true);
});

test("returns the exit code of the compiler", (t) => {
  const folders = createMod(t, { "src/a.ts": "" });

  assert.equal(
    build(folders, () => 3),
    3,
  );
});

test("a build that fails keeps the mod of the last build", (t) => {
  const folders = createMod(t, { "src/a.ts": "", "mod/data.lua": "new", "dist/mod/data.lua": "old" });

  build(folders, ({ output }) => {
    fs.writeFileSync(path.join(output, "a.lua"), "half");
    return 1;
  });

  assert.equal(read(folders, "data.lua"), "old");
  assert.deepEqual(fs.readdirSync(path.join(folders.output, "..")), ["mod"]);
});

test("a migration that needs a missing module fails the build", (t) => {
  const messages = t.mock.method(console, "error", () => {});
  const folders = createMod(t, {
    "src/scripts/ported.ts": "",
    "mod/migrations/first.lua": 'require("scripts.ported")\nrequire("scripts.gone")\nrequire("scripts.lost")',
    "mod/data.lua": "new",
    "dist/mod/data.lua": "old",
  });

  assert.equal(build(folders, copyTypeScript), 1);

  const message = String(messages.mock.calls[0]?.arguments[0]);
  assert.match(
    message,
    /^Error: .*old saves.*\nmigrations\/first\.lua:2: scripts\/gone\.lua does not exist\nmigrations\/first\.lua:3: scripts\/lost\.lua does not exist$/,
  );
  assert.equal(read(folders, "data.lua"), "old");
});

test("a compiler that succeeds without writing a file does not change the output", (t) => {
  const messages = t.mock.method(console, "error", () => {});
  const folders = createMod(t, {
    "src/a.ts": "",
    "src/scripts/b.ts": "",
    "src/scripts/c.ts": "",
    "dist/mod/a.lua": "old",
  });

  const status = build(folders, ({ output }) => {
    fs.writeFileSync(path.join(output, "a.lua"), "new");
    return 0;
  });

  assert.equal(status, 1);
  assert.match(String(messages.mock.calls[0]?.arguments[0]), /^Error: .*warning.*\nscripts\/b\.lua\nscripts\/c\.lua$/);
  assert.equal(read(folders, "a.lua"), "old");
  assert.deepEqual(fs.readdirSync(path.join(folders.output, "..")), ["mod"]);
});

test("builds again when a TypeScript file disappears during the build", (t) => {
  const folders = createMod(t, { "src/a.ts": "a", "src/b.ts": "b" });

  const status = build(folders, (draft) => {
    fs.rmSync(path.join(folders.source, "b.ts"), { force: true });
    return copyTypeScript(draft);
  });

  assert.equal(status, 0);
  assert.equal(read(folders, "a.lua"), "a");
  assert.equal(fs.existsSync(path.join(folders.output, "b.lua")), false);
});

// The compiler prints its warnings itself, so this test shows one in its output.
test("a warning of the real compiler stops the build", (t) => {
  t.mock.method(console, "error", () => {});
  const folders = createMod(t, {
    "src/tsconfig.json":
      '{ "compilerOptions": { "target": "esnext", "strict": true, "noEmitOnError": true, "types": [] }, "tstl": { "luaTarget": "5.2" } }',
    "src/a.ts": "declare const size: number;\nexport const a = size ? 1 : 2;",
    "dist/mod/a.lua": "old",
  });

  assert.equal(build(folders), 1);
  assert.equal(read(folders, "a.lua"), "old");
});

/**
 * Starts builds of the same folders in processes of their own. Each one writes its name into the output.
 * They wait for each other after compiling, so that all of them change the output at the same time.
 */
async function buildInParallel(folders: Folders, names: string[]): Promise<(number | null)[]> {
  const code = `
    import fs from "node:fs";
    import path from "node:path";
    import { build, listGenerated } from ${JSON.stringify(new URL("../build-mod.ts", import.meta.url).href)};
    const [folders, name, count] = JSON.parse(process.argv[1]);
    const ready = path.join(folders.source, "../ready");
    process.exitCode = build(folders, ({ source, output }) => {
      for (const file of listGenerated(source)) {
        fs.mkdirSync(path.dirname(path.join(output, file)), { recursive: true });
        fs.writeFileSync(path.join(output, file), name.repeat(5000));
      }
      fs.mkdirSync(path.join(ready, name), { recursive: true });
      // With an end, because nobody stops this process when the test is killed.
      const end = Date.now() + 10_000;
      while (fs.readdirSync(ready).length < count && Date.now() < end);
      return 0;
    });`;
  return Promise.all(
    names.map(async (name) => {
      const args = ["--input-type=module", "-e", code, JSON.stringify([folders, name, names.length])];
      const [status] = await once(spawn(process.execPath, args, { stdio: "inherit" }), "exit");
      return status;
    }),
  );
}

test("a build that starts during another one does not disturb it", (t) => {
  const folders = createMod(t, { "src/a.ts": "a", "mod/data.lua": "data" });

  const status = build(folders, (first) => {
    assert.equal(build(folders, copyTypeScript), 0);
    return copyTypeScript(first);
  });

  assert.equal(status, 0);
  assert.deepEqual([read(folders, "a.lua"), read(folders, "data.lua")], ["a", "data"]);
  assert.deepEqual(fs.readdirSync(path.join(folders.output, "..")), ["mod"]);
});

test("builds at the same time leave the complete mod of one of them", async (t) => {
  const files = Array.from({ length: 200 }, (_, index) => `part${index % 4}/file${index}`);
  const folders = createMod(t, Object.fromEntries(files.map((file) => [`src/${file}.ts`, ""])));

  // Several times, because the builds do not disturb each other in every run.
  for (let round = 1; round <= 3; round += 1) {
    assert.deepEqual(await buildInParallel(folders, ["x", "y", "z"]), [0, 0, 0]);

    const contents = files.map((file) => read(folders, `${file}.lua`));
    assert.equal(new Set(contents).size, 1);
    assert.match(contents[0]!, /^(x{5000}|y{5000}|z{5000})$/);
    fs.rmSync(path.join(folders.source, "../ready"), { recursive: true });
  }
});

test("a slow build does not bring back the old code of a file that changed since its start", (t) => {
  const folders = createMod(t, { "src/a.ts": "old" });
  let builds = 0;

  build(folders, (slow) => {
    builds += 1;
    copyTypeScript(slow);
    if (builds === 1) {
      fs.writeFileSync(path.join(folders.source, "a.ts"), "new code");
      build(folders, copyTypeScript);
    }
    return 0;
  });

  assert.equal(read(folders, "a.lua"), "new code");
});

test("removes what a killed build left behind, but not the files of a build that runs", (t) => {
  const folders = createMod(t, {
    "src/a.ts": "",
    "dist/mod.new-killed/a.lua": "",
    "dist/mod.new-running/a.lua": "",
    "dist/other/a.lua": "",
  });
  const dist = path.dirname(folders.output);
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  for (const old of ["mod.new-killed", "other"]) fs.utimesSync(path.join(dist, old), twoDaysAgo, twoDaysAgo);

  build(folders, copyTypeScript);

  assert.deepEqual(fs.readdirSync(dist).toSorted(), ["mod", "mod.new-running", "other"]);
});

test("changes only the files that differ, so that the watch mode of FactorioTest sees each change", (t) => {
  const folders = createMod(t, { "src/a.ts": "", "mod/data.lua": "same", "mod/locale/en/nut.cfg": "old" });
  build(folders, copyTypeScript);
  const folder = fs.statSync(folders.output).ino;
  const past = new Date(0);
  for (const file of ["a.lua", "data.lua"]) fs.utimesSync(path.join(folders.output, file), past, past);
  fs.writeFileSync(path.join(folders.mod, "locale/en/nut.cfg"), "new");

  build(folders, copyTypeScript);

  assert.equal(read(folders, "locale/en/nut.cfg"), "new");
  assert.equal(fs.statSync(folders.output).ino, folder);
  for (const file of ["a.lua", "data.lua"]) assert.equal(fs.statSync(path.join(folders.output, file)).mtimeMs, 0);
});

test("a folder can take the name of a file, and a file the name of a folder", (t) => {
  const folders = createMod(t, {
    "src/a.ts": "",
    "mod/nut": "file",
    "mod/tree/oak.png": "png",
    "dist/mod/nut/old.lua": "",
    "dist/mod/tree": "",
  });

  assert.equal(build(folders, copyTypeScript), 0);

  assert.equal(read(folders, "nut"), "file");
  assert.equal(read(folders, "tree/oak.png"), "png");
});

async function waitFor(condition: () => boolean): Promise<void> {
  const end = Date.now() + 5000;
  while (!condition()) {
    assert.ok(Date.now() < end, `still waiting for: ${String(condition)}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("only a build for tests translates stack traces to TypeScript", (t) => {
  const folders = createMod(t, {
    "src/tsconfig.json": '{ "compilerOptions": { "target": "esnext", "types": [] }, "tstl": { "luaTarget": "5.2" } }',
    "src/a.ts": "export const a = 1;",
  });

  assert.equal(compile(folders), 0);
  assert.doesNotMatch(read(folders, "a.lua"), /SourceMapTraceBack/);
  assert.equal(compile(folders, true), 0);
  assert.match(read(folders, "a.lua"), /SourceMapTraceBack/);
});

test("watching builds at the start, and after each change to a file in the sources", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const folders = createMod(t, {
    "src/a.ts": "a1",
    "src/gone.ts": "",
    "mod/data.lua": "data1",
    "mod/locale/en/nut.cfg": "nut1",
    "mod/graphics/nut.png": "png1",
    "mod/graphics/gone.png": "",
  });
  const has = (file: string, content: string) => {
    const built = path.join(folders.output, file);
    return fs.existsSync(built) && fs.readFileSync(built, "utf8") === content;
  };
  const watcher = watch(folders, copyTypeScript, 5);
  t.after(() => clearInterval(watcher));
  await waitFor(() => has("data.lua", "data1"));
  await waitFor(() => log.mock.callCount() === 1);
  assert.deepEqual(log.mock.calls[0]?.arguments, ["The built mod is up to date."]);
  // It does not build again without a change.
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(log.mock.callCount(), 1);

  // One after the other, so that each kind of file must start its own build.
  fs.writeFileSync(path.join(folders.source, "a.ts"), "a, changed");
  await waitFor(() => has("a.lua", "a, changed"));
  fs.writeFileSync(path.join(folders.mod, "data.lua"), "data, changed");
  await waitFor(() => has("data.lua", "data, changed"));
  fs.writeFileSync(path.join(folders.mod, "locale/en/nut.cfg"), "nut, changed");
  await waitFor(() => has("locale/en/nut.cfg", "nut, changed"));
  fs.writeFileSync(path.join(folders.mod, "graphics/nut.png"), "png, changed");
  await waitFor(() => has("graphics/nut.png", "png, changed"));
  fs.writeFileSync(path.join(folders.mod, "graphics/new.png"), "new");
  await waitFor(() => has("graphics/new.png", "new"));
  fs.rmSync(path.join(folders.source, "gone.ts"));
  await waitFor(() => !fs.existsSync(path.join(folders.output, "gone.lua")));
  fs.rmSync(path.join(folders.mod, "graphics/gone.png"));
  await waitFor(() => !fs.existsSync(path.join(folders.output, "graphics/gone.png")));
});

test("watching goes on after a build that failed", async (t) => {
  t.mock.method(console, "log", () => {});
  const errors = t.mock.method(console, "error", () => {});
  const folders = createMod(t, { "src/a.ts": "", "mod/data.lua": "one" });
  let failures = 0;
  const failTwice = (draft: Folders): number => {
    failures += 1;
    if (failures === 1) return 1;
    if (failures === 2) throw new Error("no compiler");
    return copyTypeScript(draft);
  };
  const watcher = watch(folders, failTwice, 5);
  t.after(() => clearInterval(watcher));

  await waitFor(() => failures === 1);
  fs.writeFileSync(path.join(folders.mod, "data.lua"), "two, longer");
  await waitFor(() => failures === 2);
  fs.writeFileSync(path.join(folders.mod, "data.lua"), "three, much longer");
  await waitFor(() => fs.existsSync(folders.output) && read(folders, "data.lua") === "three, much longer");

  assert.match(String(errors.mock.calls[0]?.arguments[0]), /^Error: the build failed/);
  assert.equal(errors.mock.callCount(), 2);
});

test("watching ends together with the program that started it", { timeout: 20_000 }, async (t) => {
  const folders = createMod(t, { "src/types.d.ts": "" });
  const code = `
    import { stopWithParent, watch } from ${JSON.stringify(new URL("../build-mod.ts", import.meta.url).href)};
    watch(JSON.parse(process.argv[1]), () => 0, 5);
    stopWithParent();`;
  // It gets the input of the watcher, as the program that started it has. A killed program closes it.
  const watcher = spawn(process.execPath, ["--input-type=module", "-e", code, JSON.stringify(folders)]);
  t.after(() => watcher.kill("SIGKILL"));
  await once(watcher.stdout, "data");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(watcher.exitCode, null);

  watcher.stdin.end();

  await waitFor(() => watcher.exitCode === 0);
});

test("lists the Lua files of the TypeScript code, without declarations", (t) => {
  const { source } = createMod(t, {
    "src/b/c.ts": "",
    "src/types/d.d.ts": "",
    "src/tsconfig.json": "",
    "src/a.ts": "",
  });

  assert.deepEqual(listGenerated(source), ["a.lua", "b/c.lua"]);
});

// The one test that starts the program itself. It builds our mod, so it is slow and comes last.
test("the program builds our mod with all its options", { timeout: 120_000 }, async (t) => {
  const { output } = createMod(t, {});
  const root = path.join(import.meta.dirname, "../..");
  const args = ["--watch", "--stop-with-parent", "--tests", "--branches", path.relative(root, output)];
  const program = spawn(process.execPath, [path.join(root, "tooling/build-mod.ts"), ...args]);
  t.after(() => program.kill("SIGKILL"));
  const [text] = await once(program.stdout, "data");
  assert.match(String(text), /up to date/);

  const lua = fs.readFileSync(path.join(output, "scripts/squirrels/flee.lua"), "utf8");
  assert.match(lua, /__(condition|present)\(/);
  assert.match(lua, /SourceMapTraceBack/);
  assert.equal(fs.existsSync(path.join(output, "info.json")), true);

  program.stdin.end();
  await waitFor(() => program.exitCode === 0);
});
