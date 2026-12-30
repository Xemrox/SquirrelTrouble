import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import zlib from "node:zlib";
import luaparse from "luaparse";
import { build, compile, FOLDERS, listFiles, listGenerated, type Folders } from "../build-mod.ts";
import { packageMod } from "../package-mod.ts";

function createFolder(t: TestContext): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "package-mod-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  return folder;
}

/** Creates a small mod without TypeScript, and a zip of the same version that an earlier run left. */
function createMod(t: TestContext, scripts: Record<string, string> = {}): { folders: Folders; dist: string } {
  const root = createFolder(t);
  const dist = path.join(root, "dist");
  for (const folder of ["src", "mod/scripts", "mod/migrations", "dist"]) {
    fs.mkdirSync(path.join(root, folder), { recursive: true });
  }
  fs.writeFileSync(path.join(root, "mod/scripts/tests.lua"), "");
  fs.writeFileSync(path.join(root, "mod/migrations/first.lua"), "");
  fs.writeFileSync(path.join(root, "mod/data.lua"), "new");
  const info = { name: "nuts", version: "1.2.3", package: { scripts } };
  fs.writeFileSync(path.join(root, "mod/info.json"), JSON.stringify(info));
  fs.writeFileSync(path.join(dist, "nuts_1.2.3.zip"), "old");
  return {
    folders: { source: path.join(root, "src"), mod: path.join(root, "mod"), output: path.join(dist, "nuts") },
    dist,
  };
}

/** Returns the content of each file in a zip. It reads only what FMTK writes: one disk, no ZIP64. */
function readZip(file: string): Map<string, Buffer> {
  const zip = fs.readFileSync(file);
  const end = zip.lastIndexOf("PK\x05\x06");
  const files = new Map<string, Buffer>();
  let entry = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
    const [method, size] = [zip.readUInt16LE(entry + 10), zip.readUInt32LE(entry + 20)];
    const nameEnd = entry + 46 + zip.readUInt16LE(entry + 28);
    const local = zip.readUInt32LE(entry + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    files.set(zip.toString("utf8", entry + 46, nameEnd), method === 0 ? data : zlib.inflateRawSync(data));
    entry = nameEnd + zip.readUInt16LE(entry + 30) + zip.readUInt16LE(entry + 32);
  }
  return files;
}

// Factorio loads these by their name. TypeScriptToLua always writes the bundle, even when no module needs it yet.
const LOADED_BY_NAME = [
  /^(info\.json|changelog\.txt|thumbnail\.png|lualib_bundle\.lua)$/,
  /^(control|(settings|data)(-updates|-final-fixes)?)\.lua$/,
  /^locale\/[^/]+\/[^/]+\.cfg$/,
  /^migrations\/[^/]+\.(lua|json)$/,
];

/** Files in the zip that the mod does not load, each with the reason why players still need it. */
const EXCEPTIONS: Record<string, string> = {
  "THIRD_PARTY.md": "names the authors and the licenses of graphics in the zip",
};

const LICENSE = /(^|\/)(licen[cs]e|copying|credits|notice|third.party)[^/]*$/i;

/** The paths in our mod that a text names, also in rich text such as `[img=…]`. A full stop can end a sentence. */
const findAssets = (text: string): string[] =>
  [...text.matchAll(/__squirrel_madness__\/([\w./-]*)/g)].map(([, asset]) => asset!.replace(/\.$/, ""));

function listStrings(lua: string): string[] {
  const strings: string[] = [];
  luaparse.parse(lua, {
    luaVersion: "5.2",
    comments: false,
    encodingMode: "pseudo-latin1",
    onCreateNode: (node) => {
      if (node.type === "StringLiteral") strings.push(node.value);
    },
  });
  return strings;
}

/**
 * Compares the files in the zip with those that the mod uses. A file counts as used only when a text in the code or the
 * locale has its whole path, so a path that the code puts together from parts is in `missing`.
 */
function checkUse(zip: Map<string, string>, built: string[], exceptions = EXCEPTIONS) {
  const used = new Set(built.filter((file) => LOADED_BY_NAME.some((pattern) => pattern.test(file))));
  for (const [file, content] of zip) {
    if (file.endsWith(".cfg")) for (const asset of findAssets(content)) used.add(asset);
    if (!file.endsWith(".lua")) continue;
    for (const text of listStrings(content)) {
      const module = `${text.replaceAll(".", "/")}.lua`;
      if (built.includes(module)) used.add(module);
      for (const asset of findAssets(text)) used.add(asset);
      // The end of a joined path. The path of another mod starts with its name, such as `__base__`.
      if (/^(?!__)\S*\.(png|jpg|ogg|wav)$/.test(text)) used.add(text);
    }
  }
  const reasons = Object.keys(exceptions);
  return {
    unused: [...zip.keys()].filter((file) => !used.has(file) && !reasons.includes(file)),
    missing: [...used].filter((file) => !zip.has(file)),
    needlessExceptions: reasons.filter((file) => used.has(file) || !zip.has(file)),
  };
}

test("the check of the zip finds files that nothing uses, and used files that are missing", () => {
  const files = {
    "data.lua": `require("prototypes.nut")`,
    "prototypes/nut.lua": `-- "__squirrel_madness__/graphics/comment.png"
      icon = "__squirrel_madness__/graphics/nut.png"
      sound = "__squirrel_madness__/sound/lost.ogg"
      other = "__base__/graphics/other.png"
      text = "See [img=__squirrel_madness__/graphics/icon.png] in __squirrel_madness__."
      joined = "__squirrel_madness__/graphics/" .. tier .. "-joined.png"`,
    "prototypes/old.lua": "",
    "locale/en/nut.cfg":
      "nut=[img=__squirrel_madness__/graphics/text.png]\r\nend=It is __squirrel_madness__/graphics/end.png.",
    "graphics/nut.png": "",
    "graphics/text.png": "",
    "graphics/icon.png": "",
    "graphics/end.png": "",
    "graphics/comment.png": "",
    "graphics/steel-joined.png": "",
    "graphics/nut.psd": "",
    "graphics/notes.md": "",
    "CREDITS.md": "",
  };
  const built = [...Object.keys(files), "prototypes/lost.lua", "migrations/lost.json"];
  const exceptions = { "CREDITS.md": "", "graphics/nut.png": "is used", "graphics/gone.png": "is not there" };

  assert.deepEqual(checkUse(new Map(Object.entries(files)), built, exceptions), {
    unused: [
      "prototypes/old.lua",
      "graphics/comment.png",
      "graphics/steel-joined.png",
      "graphics/nut.psd",
      "graphics/notes.md",
    ],
    missing: ["migrations/lost.json", "sound/lost.ogg", "graphics/", "-joined.png"],
    needlessExceptions: ["graphics/nut.png", "graphics/gone.png"],
  });
});

test("packs the real mod with only the files that it uses, also after a build for tests", (t) => {
  t.mock.method(console, "log", () => {});
  const dist = createFolder(t);
  const folders = { ...FOLDERS, output: path.join(dist, "squirrel_madness") };
  assert.equal(
    build(folders, (draft) => compile(draft, true)),
    0,
  );
  const readOutput = () => fs.readFileSync(path.join(folders.output, "scripts/util/position.lua"), "utf8");
  const testBuild = readOutput();
  assert.match(testBuild, /__TS__SourceMapTraceBack/);

  assert.equal(packageMod(folders), 0);

  assert.equal(readOutput(), testBuild, "another terminal can still use the build for tests");

  const info: { version: string } = JSON.parse(fs.readFileSync(path.join(folders.mod, "info.json"), "utf8"));
  const name = `squirrel_madness_${info.version}`;
  assert.deepEqual(fs.readdirSync(dist).toSorted(), ["squirrel_madness", `${name}.zip`]);
  const zip = new Map(
    [...readZip(path.join(dist, `${name}.zip`))].map(([file, content]) => {
      assert.ok(file.startsWith(`${name}/`), file);
      return [file.slice(name.length + 1), content];
    }),
  );
  const copied = listFiles(folders.mod);
  const built = [...copied, ...listGenerated(folders.source), "lualib_bundle.lua"].filter(
    (file) => !file.startsWith("tests/") && file !== "scripts/tests.lua",
  );
  const texts = new Map([...zip].map(([file, content]) => [file, content.toString()]));
  assert.deepEqual(
    checkUse(texts, built),
    { unused: [], missing: [], needlessExceptions: [] },
    "Leave out unused files with `package.ignore` in info.json, and write each path of a used file in one piece",
  );
  const lostLicenses = built.filter((file) => LICENSE.test(file) && !zip.has(file));
  assert.deepEqual(lostLicenses, [], "Keep these notes in the zip");
  for (const [file, content] of zip) {
    if (copied.includes(file)) assert.ok(content.equals(fs.readFileSync(path.join(folders.mod, file))), file);
  }
  for (const [file, content] of zip) {
    assert.doesNotMatch(file, /\.(ts|map)$|_test\.lua$/);
    if (file.endsWith(".lua")) assert.doesNotMatch(content.toString(), /SourceMapTraceBack|sourceMappingURL/, file);
  }
});

test("replaces an older zip of the same version", (t) => {
  const log = t.mock.method(console, "log", () => {});
  const { folders, dist } = createMod(t);

  assert.equal(
    packageMod(folders, () => 0),
    0,
  );
  const zip = path.relative(process.cwd(), path.join(dist, "nuts_1.2.3.zip"));
  assert.equal(log.mock.calls.at(-1)?.arguments[0], `Created ${zip}`);

  assert.equal(readZip(path.join(dist, "nuts_1.2.3.zip")).get("nuts_1.2.3/data.lua")?.toString(), "new");
  assert.deepEqual(fs.readdirSync(dist), ["nuts_1.2.3.zip"]);
});

test("a build that fails leaves no zip, also not the older one", (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const { folders, dist } = createMod(t);

  const status = packageMod(folders, () => {
    // Already now, because a run can also be killed.
    assert.equal(fs.existsSync(path.join(dist, "nuts_1.2.3.zip")), false);
    return 3;
  });

  assert.equal(status, 3);
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /build failed, so there is no zip/);
  assert.deepEqual(fs.readdirSync(dist), []);
});

test("a build that throws leaves nothing", (t) => {
  const { folders, dist } = createMod(t);

  assert.throws(
    () =>
      packageMod(folders, () => {
        throw new Error("no compiler");
      }),
    /no compiler/,
  );

  assert.deepEqual(fs.readdirSync(dist), []);
});

test("packing that fails leaves no zip, and shows the output of FMTK", (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const { folders, dist } = createMod(t, { prepackage: "echo no nuts left&& exit 3" });

  assert.equal(
    packageMod(folders, () => 0),
    3,
  );

  assert.match(String(errors.mock.calls[0]?.arguments[0]), /no nuts left[^]*\nError: FMTK failed, so there is no zip/);
  assert.deepEqual(fs.readdirSync(dist), []);
});
