// Shows the TypeScript lines of an error that stopped the game: `node tooling/translate-error.ts [file]`.
// Without a file it reads the log of the last test run, and with `-` a message that someone pastes.
// Factorio writes such an error itself, so it names the generated Lua lines. The source maps of the build lead back.
import fs from "node:fs";
import { SourceMap, type SourceMapPayload } from "node:module";
import path from "node:path";
import { buffer as readAll } from "node:stream/consumers";
import { FOLDERS, listFiles, type Folders } from "./build-mod.ts";
import { isStarted } from "./is-started.ts";

const ROOT = path.join(import.meta.dirname, "..");
const MOD = "__squirrel_madness__/";
const MOST_ERRORS = 10;
const REPEAT = "Repeat the error with the current build, and then translate it again.";

const readConfig = () =>
  JSON.parse<{ dataDirectory: string }>(fs.readFileSync(path.join(ROOT, "factorio-test.json"), "utf8"));

const show = (file: string) => path.relative(process.cwd(), file).replaceAll("\\", "/");

const modifiedAt = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;

// A build can replace the files while this reads them.
const cannotRead = (file: string) =>
  `Cannot read ${show(file)}. If a build is running, wait for its end, and try again.`;

const toTypeScript = (file: string) => file.replace(/\.lua$/, ".ts");

/** Lua shows at most 59 characters of a path: of a longer one the last 56, after three dots. */
const shorten = (name: string) => (name.length > 59 ? `...${name.slice(-56)}` : name);

/**
 * The TypeScript line of a line of a Lua file, or undefined when TypeScriptToLua wrote the line without one.
 * A line can come from several TypeScript lines. This returns the one of the outermost code, which starts the Lua line. It is nearly
 * always the first of them, which the option `sourceMapTraceback` of TypeScriptToLua returns. But for `super.method()`, that option
 * returns the line of the class, because TypeScriptToLua maps the name of the parent class to `extends`.
 * And when the fields of a table have their own Lua lines, the option still names the start of the table, and this names the field.
 */
export function findLine(map: SourceMap, lua: string[], line: number): number | undefined {
  const text = lua[line - 1];
  if (text === undefined) throw new Error(`The Lua code has no line ${line}`);
  for (let column = 0; column <= text.length; column += 1) {
    const entry = map.findEntry(line - 1, column);
    // Without a mapping in this line, Node returns the last one before it.
    if ("originalLine" in entry && entry.generatedLine === line - 1) return entry.originalLine + 1;
  }
  // A line after `(` or a comma can be an argument that TypeScriptToLua adds, such as `self,`.
  if (/[(,]$/.test(lua[line - 2] ?? "")) return findLine(map, lua, line - 1);
  // A line that starts with a closing bracket goes on with an expression: `)`, `).field`, `) or`. The other lines without a
  // mapping are nearly always code that TypeScriptToLua adds, such as `end` and `do`, and no line is better than a wrong one.
  if (!/^\s*[)}\]]/.test(text)) return undefined;
  // Lua reads the last argument of a call only at the closing bracket, and names the line of a field when the call before it
  // returned nil. So this usually returns the end of the last argument, or its start when it is a function. The source map has no place
  // for the bracket or the field, but they are in the same statement.
  const before = map.findEntry(line - 1, 0);
  return "originalLine" in before ? before.originalLine + 1 : undefined;
}

export interface Translation {
  text: string;
  /** Why lines are not translated, or certainly wrong. */
  problems: Set<string>;
  notes: Set<string>;
}

/**
 * Replaces each Lua line that a source map covers. The rest stays as it is.
 * `started` is the time when the game read the code, if it is known.
 */
export function translate(text: string, { source, output }: Folders, started?: number): Translation {
  const [problems, notes, changed] = [new Set<string>(), new Set<string>(), new Set<string>()];
  let built: string[] = [];
  try {
    if (fs.existsSync(output)) built = listFiles(output);
  } catch {
    problems.add(cannotRead(output));
  }
  let kind: string | undefined;

  function read<T>(file: string, parse: (content: string) => T): T | undefined {
    try {
      return parse(fs.readFileSync(file, "utf8"));
    } catch {
      problems.add(cannotRead(file));
      return undefined;
    }
  }

  /** The file of the built mod with this name, which can be shortened. Without one, it notes the reason if it is a problem. */
  function findBuilt(name: string): string | undefined {
    const files = built.filter((entry) => shorten(MOD + entry) === name);
    // A shortened path of another mod, or one that fits to several files.
    if (name.startsWith("...") && files.length !== 1) return undefined;
    if (built.length === 0) problems.add(`There is no built mod in ${show(output)}. ${REPEAT}`);
    else if (files.length === 0) {
      problems.add(
        `${name.slice(MOD.length)} is not in the built mod, so the error comes from another build. ${REPEAT}`,
      );
    }
    return files[0];
  }

  const translated = text.replace(
    /(?:__squirrel_madness__\/|\.\.\.)[^\s:"'<>]*\.lua:(\d+)/g,
    (place: string, digits: string) => {
      const [name, line] = [place.slice(0, place.lastIndexOf(":")), Number(digits)];
      const file = findBuilt(name);
      if (file === undefined) return place;

      const lua = path.join(output, file);
      const code = read(lua, String);
      if (code === undefined) return place;
      const lines = code.split("\n");
      if (line < 1 || line > lines.length) {
        problems.add(`${file} has no line ${line} in the built mod, so the error comes from another build. ${REPEAT}`);
        return place;
      }

      const typeScript = path.join(source, toTypeScript(file));
      if (!built.includes(`${file}.map`)) {
        // Otherwise the build itself wrote the file, or it is the library of TypeScriptToLua.
        if (fs.existsSync(typeScript)) problems.add(`The source map ${show(lua)}.map is missing. ${REPEAT}`);
        return place;
      }

      const map = read(`${lua}.map`, (content) => new SourceMap(JSON.parse<SourceMapPayload>(content)));
      if (map === undefined) return place;

      const found = findLine(map, lines, line);
      if (found === undefined) {
        notes.add(`${file}:${line} stays, because no TypeScript line belongs to this Lua line.`);
        return place;
      }
      // The build writes only files whose content changes, so a newer Lua file has other code than the game had.
      for (const part of [lua, typeScript]) {
        if ((modifiedAt(part) ?? Infinity) > (started ?? Infinity)) changed.add(show(part));
      }
      kind = code.includes("__TS__SourceMapTraceBack(") ? "a build for tests" : "a build without --tests";
      return `src/${toTypeScript(file)}:${found}`;
    },
  );

  if (changed.size > 0) {
    const files = [...changed].map((file) => `  ${file}`).join("\n");
    notes.add(`These files changed after the game started, so the TypeScript lines can be wrong:\n${files}\n${REPEAT}`);
  }
  if (kind && started === undefined) {
    notes.add(
      `This text does not say when the game started. The TypeScript lines are right only if the game ran the build that is in ${show(output)} now. That is ${kind}. A build for tests has other Lua lines than \`pnpm run build\` and a release.`,
    );
  }
  return { text: translated, problems, notes };
}

const PASTED = "the text";

/** `>` in Windows PowerShell 5.1 writes UTF-16, and other programs put a BOM before UTF-8. TextDecoder removes both. */
const decode = (bytes: Buffer): string =>
  new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : "utf-8").decode(bytes);

/** The version of the mod that ran is in the log, and in most messages. */
function compareVersions(text: string, { output }: Folders): string | undefined {
  const version = /(?:squirrel_madness |Squirrel Madness \()(\d+\.\d+\.\d+)/.exec(text)?.[1];
  const file = path.join(output, "info.json");
  if (!version || !fs.existsSync(file)) return undefined;
  let info: { version: string };
  try {
    info = JSON.parse<{ version: string }>(fs.readFileSync(file, "utf8"));
  } catch {
    return cannotRead(file);
  }
  if (info.version === version) return undefined;
  return `The error comes from version ${version} of the mod, but the built mod is version ${info.version}. So the TypeScript lines are wrong.`;
}

/** The entries of a log that report an error, each with all its lines. */
const findErrors = (log: string): string[] =>
  log
    .split(/^(?= *\d+\.\d{3} )/m)
    .filter((entry) => /^ *\d+\.\d{3} Error /.test(entry) || entry.includes("stack traceback:"));

/** Returns the file that the argument names, or undefined for `-`, which means the terminal. */
function findInput(argument: string | undefined, lastLog: string): string | undefined {
  if (argument === "-") return undefined;
  // pnpm changes to the root of the repo, and INIT_CWD names the folder of the terminal.
  return argument === undefined ? lastLog : path.resolve(process.env.INIT_CWD ?? "", argument);
}

/** Returns the text of the file, or of the terminal without a file. When there is none, it says so and returns undefined. */
async function readInput(file: string | undefined, hint: string): Promise<string | undefined> {
  if (file === undefined && process.stdin.isTTY) {
    const keys = process.platform === "win32" ? "Ctrl+Z and Enter" : "Ctrl+D";
    console.error(`Paste the message. Then press Enter, and ${keys}.`);
  }
  if (file !== undefined && !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    console.error(`Error: there is no file ${file}.${hint}`);
    return undefined;
  }
  const input = decode(file === undefined ? await readAll(process.stdin) : fs.readFileSync(file));
  if (input.trim() !== "") return input;
  console.error(`Error: ${file ?? PASTED} is empty.`);
  return undefined;
}

/**
 * Returns the last errors of a log and the time when the game started, or undefined when the log has no error. Any other input
 * is a message, and all of it matters.
 */
function findMessage(input: string, file: string | undefined): { message: string; started?: number } | undefined {
  // Only a whole log has this first line.
  const start = /^ *\d+\.\d{3} (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d); Factorio /.exec(input);
  if (!start) return { message: input };
  const errors = findErrors(input);
  console.log(`Log: ${file ?? PASTED}\nThe game started at ${start[1]} ${start[2]}.\n`);
  if (errors.length === 0) {
    console.log("The log has no error. If a test failed, its output names the TypeScript line already.");
    return undefined;
  }
  if (errors.length > MOST_ERRORS) console.log(`Only the last ${MOST_ERRORS} of ${errors.length} errors:\n`);
  // The log has no fractions of the second. The game cannot start after its last entry, whatever time zone the log uses.
  const latest = file === undefined ? undefined : modifiedAt(file);
  const started = Math.min(Date.parse(`${start[1]}T${start[2]}`) + 1000, latest ?? Infinity);
  return { message: errors.slice(-MOST_ERRORS).join(""), started };
}

/** Returns the exit code: 1 when there is nothing to read, or when a line that belongs to TypeScript is not translated. */
export async function main(
  [argument]: string[],
  folders: Folders = FOLDERS,
  lastLog = path.resolve(ROOT, readConfig().dataDirectory, "factorio-current.log"),
): Promise<number> {
  const file = findInput(argument, lastLog);
  const input = await readInput(file, argument ? "" : " Run a test first, or name a log.");
  if (input === undefined) return 1;
  const found = findMessage(input, file);
  if (!found) return 0;
  const { message, started } = found;

  // The last run can have tested another build than the one in dist/, for example that of the branch coverage.
  // FactorioTest links the mod that it tests into this folder. When that build is gone, translate() says so.
  const ran =
    file === lastLog ? { ...folders, output: path.join(path.dirname(lastLog), "mods/squirrel_madness") } : folders;
  const { text, problems, notes } = translate(message, ran, started);
  const otherVersion = compareVersions(input, ran);
  if (otherVersion && text !== message) problems.add(otherVersion);
  console.log(text);
  for (const problem of problems) console.error(`Error: ${problem}`);
  for (const note of notes) console.error(`Note: ${note}`);
  if (text === message && problems.size === 0 && notes.size === 0) {
    console.error("Note: no line of this text belongs to TypeScript code, so nothing changed.");
  }
  return problems.size > 0 ? 1 : 0;
}

if (isStarted(import.meta)) process.exitCode = await main(process.argv.slice(2));
