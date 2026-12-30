import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { SourceMap } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { build, compile, FOLDERS, listGenerated, type Folders } from "../build-mod.ts";
import { findLine, main, translate } from "../translate-error.ts";

const TOOL = path.join(import.meta.dirname, "../translate-error.ts");
const LONG = "scripts/a_folder_with_a_very_long_name/and_a_file_with_one";

// TypeScriptToLua needs a moment for each build, so all tests copy the same one.
const TEMPLATE = fs.mkdtempSync(path.join(os.tmpdir(), "translate-error-"));
after(() => fs.rmSync(TEMPLATE, { recursive: true }));

const createFolders = (root: string): Folders => ({
  source: path.join(root, "src"),
  mod: path.join(root, "mod"),
  output: path.join(root, "dist/squirrel_madness"),
});

const NUT = `/** The lines of TypeScript and Lua differ, because Lua has no types. */
interface Nut {
  size: number;
}

declare function error(message: string): never;

export function crack(nut: Nut): void {
  if (nut.size > 1) {
    error("too hard");
  }
}

declare function measure(): number;
declare function store(name: string, size: number): void;

export function save(nut?: Nut): void {
  const copy = {
    first: measure(),
    size: nut!.size,
  };
  store(
    "a long text, so that the arguments get lines of their own" + copy.size,
    nut!.size,
  );
}

declare function find(size: number, place: { tree: number }): { shell?: Nut; all: Nut[] };

declare function pick(options: { tree: number; accept: () => boolean }): Nut;

export function pickSize(): number {
  return pick({
    tree: 5,
    accept: () => {
      return true;
    },
  }).size;
}

export function open(): Nut | undefined {
  const { shell } = find(measure(), {
    tree: 1,
  });
  for (const nut of find(measure(), {
    tree: 2,
  }).all) {
    if (nut.size > 2) return nut;
  }
  try {
    crack(shell!);
  } catch {
    return find(measure(), {
      tree: 3,
    }).shell ?? shell;
  }
  return find(measure(), {
    tree: 4,
  }).shell;
}
`;

const files = {
  "src/tsconfig.json": JSON.stringify({
    extends: path.join(FOLDERS.source, "tsconfig.json"),
    compilerOptions: { rootDir: ".", types: [] },
    include: ["."],
  }),
  "src/scripts/nut.ts": NUT,
  [`src/${LONG}.ts`]: NUT,
  "mod/info.json": JSON.stringify({ version: "1.2.3" }),
  "mod/scripts/tests.lua": "",
  "mod/migrations/first.lua": "",
  "mod/scripts/old.lua": 'local old = {}\nerror("old")\n',
};
for (const [file, content] of Object.entries(files)) {
  fs.mkdirSync(path.dirname(path.join(TEMPLATE, file)), { recursive: true });
  fs.writeFileSync(path.join(TEMPLATE, file), content);
}
assert.equal(build(createFolders(TEMPLATE)), 0);

function createBuild(t: TestContext): Folders {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "translate-error-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  fs.cpSync(TEMPLATE, root, { recursive: true });
  return createFolders(root);
}

/** The number of the only line that contains the text. */
function lineOf(file: string, text: string): number {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const found = lines.flatMap((line, index) => (line.includes(text) ? [index + 1] : []));
  assert.equal(found.length, 1, `${text} in ${file}`);
  return found[0]!;
}

/** The place of the error in nut.ts, as the game and as this tool name it. */
function findPlaces({ source, output }: Folders, file = "scripts/nut") {
  const lua = lineOf(path.join(output, `${file}.lua`), "too hard");
  const typeScript = lineOf(path.join(source, `${file}.ts`), "too hard");
  assert.notEqual(lua, typeScript);
  return { lua: `__squirrel_madness__/${file}.lua:${lua}`, typeScript: `src/${file}.ts:${typeScript}` };
}

const two = (part: number) => String(part).padStart(2, "0");

/** Writes a log like that of Factorio. The game started ten seconds ago, after the build. */
function writeLog({ source, output }: Folders, entries: string, newline = "\n"): string {
  const file = path.join(output, "../factorio-current.log");
  const now = Date.now();
  const old = new Date(now - 60_000);
  for (const folder of [source, output]) {
    for (const name of fs.readdirSync(folder, { recursive: true, encoding: "utf8" })) {
      fs.utimesSync(path.join(folder, name), old, old);
    }
  }
  const start = new Date(now - 10_000);
  const day = `${start.getFullYear()}-${two(start.getMonth() + 1)}-${two(start.getDate())}`;
  const time = `${two(start.getHours())}:${two(start.getMinutes())}:${two(start.getSeconds())}`;
  const log = `   0.004 ${day} ${time}; Factorio 2.1.28 (build 88205, linux64, headless)
   0.370 Loading mod squirrel_madness 1.2.3 (data.lua)
${entries}   0.690 Goodbye
`;
  fs.writeFileSync(file, log.replaceAll("\n", newline));
  return file;
}

/** Links the build beside the log, as FactorioTest does with the mod that it tests. */
function linkMod(output: string, log: string): void {
  const link = path.join(path.dirname(log), "mods/squirrel_madness");
  fs.mkdirSync(path.dirname(link));
  fs.symlinkSync(output, link, "junction");
}

const describeError = (place: string) => `   0.643 Error RunTest.cpp:101: Error at tick 7592: a mod caused an error.
Please report this error to the mod author.

${place}: too hard
stack traceback:
	[C]: in function 'error'
	${place}: in function <${place}>
`;

/** Runs the command, and returns its exit code and what it prints. */
async function run(t: TestContext, args: string[], folders: Folders, lastLog?: string) {
  const [output, errors] = [t.mock.method(console, "log", () => {}), t.mock.method(console, "error", () => {})];
  const status = await main(args, folders, lastLog);
  const join = ({ mock }: typeof output) => mock.calls.map((call) => String(call.arguments[0])).join("\n");
  const result = { status, output: join(output), errors: join(errors) };
  output.mock.restore();
  errors.mock.restore();
  return result;
}

/** The line in nut.ts for a line in nut.lua. */
const translateLine = ({ output }: Folders, line: number) => {
  const lua = fs.readFileSync(path.join(output, "scripts/nut.lua"), "utf8").split("\n");
  const map = new SourceMap(JSON.parse(fs.readFileSync(path.join(output, "scripts/nut.lua.map"), "utf8")));
  return findLine(map, lua, line);
};

/** Builds the mod of this repo in a folder of its own, and returns how to read its files and translate their lines. */
function buildMod(t: TestContext, forTests: boolean) {
  const output = path.join(createBuild(t).output, "../real");
  assert.equal(
    build({ ...FOLDERS, output }, (draft) => compile(draft, forTests)),
    0,
  );
  return (file: string) => {
    const code = fs.readFileSync(path.join(output, file), "utf8");
    const lines = code.split("\n");
    const map = new SourceMap(JSON.parse(fs.readFileSync(path.join(output, `${file}.map`), "utf8")));
    return { code, lines, find: (line: number) => findLine(map, lines, line) };
  };
}

test("finds a line in each part of the code for which the option sourceMapTraceback has one", (t) => {
  const read = buildMod(t, true);

  for (const file of listGenerated(FOLDERS.source)) {
    const { code, lines, find } = read(file);
    const table = /__TS__SourceMapTraceBack\(.*?, \{(.*)\}\);/.exec(code)?.[1];
    assert.ok(table, file);
    for (const [, lua, first] of table.matchAll(/\["(\d+)"\] = (\d+)/g)) {
      const found = find(Number(lua));
      // The option names the start of a table or a call, and this names the line in it.
      assert.ok(found !== undefined && found >= Number(first), `${file}:${lua}: ${found} instead of ${first}`);
      if (/^\s*(local|if|for|return|function)\b/.test(lines[Number(lua) - 1]!))
        assert.equal(found, Number(first), file);
    }
  }
});

// A normal build has no table to compare with. So this compares it with the build for tests, which the test above checks.
test("finds the same lines in a normal build as in a build for tests", (t) => {
  const [normal, forTests] = [buildMod(t, false), buildMod(t, true)];
  const translateAll = ({ lines, find }: ReturnType<typeof normal>) =>
    lines
      .map((text, index) => `${find(index + 1)}: ${text}`)
      // The import and the call that only a build for tests has.
      .filter((line) => !line.includes("__TS__SourceMapTraceBack") && !line.includes('require("lualib_bundle")'));

  for (const file of listGenerated(FOLDERS.source)) {
    const found = translateAll(normal(file));
    assert.deepEqual(found, translateAll(forTests(file)), file);
    assert.ok(
      found.some((line) => /^\d/.test(line)),
      file,
    );
  }
});

// The two tests above compare source maps with each other. This one looks at the code itself.
test("leads from a function in Lua to the same function in TypeScript", (t) => {
  const read = buildMod(t, false);
  let functions = 0;

  for (const file of listGenerated(FOLDERS.source)) {
    const { lines, find } = read(file);
    const typeScript = fs.readFileSync(path.join(FOLDERS.source, file.replace(/\.lua$/, ".ts")), "utf8").split("\n");
    for (const [index, line] of lines.entries()) {
      const name = /^function ____exports\.(\w+)\(/.exec(line)?.[1];
      if (name === undefined) continue;
      functions += 1;
      assert.match(
        typeScript[find(index + 1)! - 1]!,
        new RegExp(`^export function ${name}\\b`),
        `${file}:${index + 1}`,
      );
    }
  }
  assert.ok(functions > 0);
});

test("names the line of a field, and not the start of its table", (t) => {
  const folders = createBuild(t);
  const lua = lineOf(path.join(folders.output, "scripts/nut.lua"), "size = nut.size");

  assert.equal(translateLine(folders, lua), lineOf(path.join(folders.source, "scripts/nut.ts"), "size: nut!.size"));
});

test("names the last argument for an error at the closing bracket of a call", (t) => {
  const folders = createBuild(t);
  const lines = fs.readFileSync(path.join(folders.output, "scripts/nut.lua"), "utf8").split("\n");
  const bracket = lines.indexOf("    )") + 1;
  assert.equal(lines[bracket - 2]?.trim(), "nut.size");

  assert.equal(translateLine(folders, bracket), lineOf(path.join(folders.source, "scripts/nut.ts"), "    nut!.size,"));
});

// Lua names this line when the call returned nil.
test("names the last argument for an error after the closing bracket of a call", (t) => {
  const folders = createBuild(t);
  const lines = fs.readFileSync(path.join(folders.output, "scripts/nut.lua"), "utf8").split("\n");
  const typeScript = fs.readFileSync(path.join(folders.source, "scripts/nut.ts"), "utf8").split("\n");

  const found = lines.flatMap((text, index) => {
    if (!/^\s*}?\)[.\w ]+/.test(text)) return [];
    const line = translateLine(folders, index + 1);
    return [[text.trim(), line === undefined ? undefined : typeScript[line - 1]!.trim()]];
  });

  assert.deepEqual(found, [
    // The last argument ends with a function, and then this is its start.
    ["}).size", "accept: () => {"],
    [").all) do", "tree: 2,"],
    [").shell or", "tree: 3,"],
    [").shell", "tree: 4,"],
  ]);
});

test("names no line for code that TypeScriptToLua adds", (t) => {
  const folders = createBuild(t);
  const lines = fs.readFileSync(path.join(folders.output, "scripts/nut.lua"), "utf8").split("\n");

  for (const added of ["local ____exports = {}", "do", "end)", "if not ____try then", "return ____exports"]) {
    const line = lines.findIndex((text) => text.trim() === added) + 1;
    assert.ok(line > 0, added);
    assert.equal(translateLine(folders, line), undefined, added);
  }
});

test("translates each place of a message", (t) => {
  const folders = createBuild(t);
  const { lua, typeScript } = findPlaces(folders);

  const { text, problems } = translate(describeError(lua), folders);

  assert.equal(text, describeError(typeScript));
  assert.deepEqual([...problems], []);
});

test("keeps everything that no source map covers, byte for byte", (t) => {
  const folders = createBuild(t);
  const text = [
    "__squirrel_madness__/scripts/old.lua:2: old",
    "\t__squirrel_madness__/scripts/nut.lua: no line",
    "\t__base__/scripts/nut.lua:7: in main chunk\r",
    "\t__other__squirrel_madness/scripts/nut.lua:7: in main chunk",
    '\t[string "return 1"]:1: in main chunk',
    "\t...her_mod__/with/a/path/that/is/too/long/scripts/file/nut.lua:7: in main chunk",
    "\tscripts/nut.lua:7 \u{1F43F}",
  ].join("\n");

  assert.deepEqual(translate(text, folders), { text, problems: new Set(), notes: new Set() });
});

test("translates a path that Lua shortened", (t) => {
  const folders = createBuild(t);
  const { lua, typeScript } = findPlaces(folders, LONG);
  const [name, line] = lua.split(":");

  assert.equal(translate(`...${name!.slice(-56)}:${line}: broken`, folders).text, `${typeScript}: broken`);
});

test("keeps a line of Lua that belongs to no TypeScript line, and says so", (t) => {
  const folders = createBuild(t);
  const text = "__squirrel_madness__/scripts/nut.lua:1: in main chunk";
  assert.match(fs.readFileSync(path.join(folders.output, "scripts/nut.lua"), "utf8"), /^local ____exports = \{\}\n/);

  const { text: translated, problems, notes } = translate(text, folders);

  assert.equal(translated, text);
  assert.equal(problems.size, 0);
  assert.match([...notes].join("\n"), /scripts\/nut\.lua:1 stays/);
});

for (const [name, text, change, expected] of [
  ["a file that is not in the build", "scripts/gone.lua:1", () => {}, /gone\.lua is not in the built mod/],
  ["a line that is not in the build", "scripts/nut.lua:999", () => {}, /nut\.lua has no line 999/],
  ["a missing build", "scripts/nut.lua:5", (output) => fs.rmSync(output, { recursive: true }), /There is no built mod/],
  [
    "a missing source map",
    "scripts/nut.lua:5",
    (output) => fs.rmSync(path.join(output, "scripts/nut.lua.map")),
    /source map .*nut\.lua\.map is missing/,
  ],
  [
    "a source map that a build is writing",
    "scripts/nut.lua:5",
    (output) => fs.writeFileSync(path.join(output, "scripts/nut.lua.map"), '{"version"'),
    /Cannot read .*nut\.lua\.map\. If a build is running/,
  ],
] as [string, string, (output: string) => void, RegExp][]) {
  test(`explains ${name}`, (t) => {
    const folders = createBuild(t);
    change(folders.output);
    const message = `__squirrel_madness__/${text}: broken`;

    const { text: translated, problems } = translate(message, folders);

    assert.equal(translated, message);
    assert.equal(problems.size, 1);
    assert.match([...problems][0]!, expected);
  });
}

for (const [name, newline] of [
  ["Linux", "\n"],
  ["Windows", "\r\n"],
] as const) {
  test(`shows only the error of the last log, with the line ends of ${name}`, async (t) => {
    const folders = createBuild(t);
    const { lua, typeScript } = findPlaces(folders);
    const log = writeLog(folders, describeError(lua), newline);
    linkMod(folders.output, log);

    const { status, output, errors } = await run(t, [], folders, log);

    assert.equal(status, 0);
    assert.ok(output.endsWith(`\n${describeError(typeScript).replaceAll("\n", newline)}`), output);
    assert.doesNotMatch(output, /Loading mod|Goodbye/);
    assert.equal(errors, "");
  });
}

test("reads the build that the last run tested, and not the one in dist/", async (t) => {
  const folders = createBuild(t);
  const tested = path.join(folders.output, "../tested");
  fs.cpSync(folders.output, tested, { recursive: true });
  const { lua, typeScript } = findPlaces(folders);
  // In dist/, the same Lua line belongs to other code.
  const nut = path.join(folders.output, "scripts/nut.lua");
  fs.writeFileSync(nut, `\n\n${fs.readFileSync(nut, "utf8")}`);
  const map = JSON.parse(fs.readFileSync(`${nut}.map`, "utf8"));
  fs.writeFileSync(`${nut}.map`, JSON.stringify({ ...map, mappings: `;;${map.mappings}` }));
  const log = writeLog({ ...folders, output: tested }, describeError(lua));
  linkMod(tested, log);

  const translated = await run(t, [], folders, log);
  assert.equal(translated.status, 0);
  assert.ok(translated.output.endsWith(describeError(typeScript)), translated.output);
  assert.equal(translated.errors, "");

  fs.rmSync(tested, { recursive: true });
  const gone = await run(t, [], folders, log);
  assert.equal(gone.status, 1);
  assert.ok(gone.output.endsWith(describeError(lua)), gone.output);
  assert.match(gone.errors, /^Error: There is no built mod in .*mods\/squirrel_madness\. Repeat the error/);
});

test("shows the last errors of a log with very many", async (t) => {
  const folders = createBuild(t);
  const errors = Array.from({ length: 30 }, (_, index) => `   0.5${index + 10} Error Net.cpp:1: number ${index}\n`);

  const { output } = await run(t, [writeLog(folders, errors.join(""))], folders);

  assert.match(output, /last 10 of 30 errors/);
  assert.deepEqual(output.match(/number \d+/g)?.length, 10);
  assert.match(output, /number 29/);
});

test("says that a log has no error", async (t) => {
  const folders = createBuild(t);

  const { status, output } = await run(t, [], folders, writeLog(folders, ""));

  assert.equal(status, 0);
  assert.match(output, /The log has no error/);
});

test("says when the text has no TypeScript code", async (t) => {
  const folders = createBuild(t);
  const text = describeError("__squirrel_madness__/scripts/old.lua:2");

  const { status, output, errors } = await run(t, [writeLog(folders, text)], folders);

  assert.equal(status, 0);
  assert.ok(output.endsWith(text));
  assert.match(errors, /no line of this text belongs to TypeScript code/);
});

for (const file of ["dist/squirrel_madness/scripts/nut.lua", "src/scripts/nut.ts"]) {
  test(`warns when ${path.basename(file)} changed after the game started`, async (t) => {
    const folders = createBuild(t);
    const log = writeLog(folders, describeError(findPlaces(folders).lua));
    // While the game still ran, so the log is newer than the file.
    const changed = new Date(Date.now() - 5000);
    fs.utimesSync(path.join(folders.source, "..", file), changed, changed);

    const { status, errors } = await run(t, [log], folders);

    assert.equal(status, 0);
    assert.match(errors, /changed after the game started, so the TypeScript lines can be wrong/);
    assert.deepEqual(
      errors.match(/\S*nut\.\w+$/gm)?.map((name) => path.basename(name)),
      [path.basename(file)],
    );
  });
}

test("says which build a message without a time must come from", async (t) => {
  const folders = createBuild(t);
  const { lua, typeScript } = findPlaces(folders);
  const file = path.join(folders.output, "../message.txt");
  fs.writeFileSync(file, `${lua}: too hard`);

  const { status, output, errors } = await run(t, [file], folders);

  assert.deepEqual([status, output], [0, `${typeScript}: too hard`]);
  assert.match(errors, /right only if the game ran the build .* That is a build without --tests\./);
});

test("reports an error of another version of the mod", async (t) => {
  const folders = createBuild(t);
  const file = path.join(folders.output, "../message.txt");
  const message = `The mod Squirrel Madness (1.0.0) caused a non-recoverable error.\n${findPlaces(folders).lua}: too hard`;
  fs.writeFileSync(file, message);

  const { status, errors } = await run(t, [file], folders);

  assert.equal(status, 1);
  assert.match(errors, /comes from version 1\.0\.0 of the mod, but the built mod is version 1\.2\.3/);
});

test("reports a missing and an empty log", async (t) => {
  const folders = createBuild(t);
  const file = path.join(folders.output, "../factorio-current.log");

  const missing = await run(t, [], folders, file);
  fs.writeFileSync(file, "\n");
  const empty = await run(t, [], folders, file);

  assert.equal(missing.status, 1);
  assert.match(missing.errors, /there is no file .*\. Run a test first/);
  assert.equal(empty.status, 1);
  assert.match(empty.errors, /is empty/);
});

test("reports a folder instead of a file", async (t) => {
  const folders = createBuild(t);

  const { status, errors } = await run(t, [folders.output], folders);

  assert.equal(status, 1);
  assert.match(errors, /there is no file/);
});

// `>` in Windows PowerShell 5.1 writes UTF-16.
for (const encoding of ["utf16le", "utf8"] as const) {
  test(`reads a log in ${encoding} with a BOM`, async (t) => {
    const folders = createBuild(t);
    const { lua, typeScript } = findPlaces(folders);
    const log = writeLog(folders, describeError(lua));
    fs.writeFileSync(log, `\uFEFF${fs.readFileSync(log, "utf8")}`, encoding);

    const { status, output } = await run(t, [log], folders);

    assert.equal(status, 0);
    assert.match(output, /The game started at/);
    assert.ok(output.includes(typeScript));
  });
}

test("reports a version that it cannot read, for example during a build", async (t) => {
  const folders = createBuild(t);
  const log = writeLog(folders, describeError(findPlaces(folders).lua));
  fs.writeFileSync(path.join(folders.output, "info.json"), "{");

  const { status, errors } = await run(t, [log], folders);

  assert.equal(status, 1);
  assert.match(errors, /Cannot read .*info\.json\. If a build is running/);
});

test("finds a file from the folder in which pnpm was started", (t) => {
  const folders = createBuild(t);
  const folder = path.dirname(folders.output);
  fs.writeFileSync(path.join(folder, "message.txt"), "no place");

  const env = { ...process.env, INIT_CWD: folder };
  const { status, stdout } = spawnSync(process.execPath, [TOOL, "message.txt"], { env, encoding: "utf8" });

  assert.deepEqual([status, stdout], [0, "no place\n"]);
});

test("reads a message from the standard input", () => {
  const { status, stdout } = spawnSync(process.execPath, [TOOL, "-"], { input: "no place", encoding: "utf8" });

  assert.deepEqual([status, stdout], [0, "no place\n"]);
});
