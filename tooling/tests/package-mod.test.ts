import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import zlib from "node:zlib";
import { build, compile, FOLDERS, listGenerated, type Folders } from "../build-mod.ts";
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

test("packs the real mod without tests, sources, and source maps, also after a build for tests", (t) => {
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
  const zip = readZip(path.join(dist, `${name}.zip`));
  const copied = fs
    .readdirSync(folders.mod, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folders.mod, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    // FMTK leaves out files such as .DS_Store.
    .filter((file) => !/(^|\/)\./.test(file))
    .filter((file) => !file.startsWith("tests/") && file !== "scripts/tests.lua");
  const generated = listGenerated(folders.source).filter((file) => !file.startsWith("tests/"));
  const expected = [...copied, ...generated, "lualib_bundle.lua"].map((file) => `${name}/${file}`);
  assert.deepEqual([...zip.keys()].toSorted(), expected.toSorted());
  for (const file of copied) {
    assert.ok(zip.get(`${name}/${file}`)?.equals(fs.readFileSync(path.join(folders.mod, file))), file);
  }
  for (const [file, content] of zip) {
    assert.doesNotMatch(file, /\.(ts|map)$|_test\.lua$/);
    if (file.endsWith(".lua")) assert.doesNotMatch(content.toString(), /SourceMapTraceBack|sourceMappingURL/, file);
  }
});

test("replaces an older zip of the same version", (t) => {
  t.mock.method(console, "log", () => {});
  const { folders, dist } = createMod(t);

  assert.equal(
    packageMod(folders, () => 0),
    0,
  );

  assert.equal(readZip(path.join(dist, "nuts_1.2.3.zip")).get("nuts_1.2.3/data.lua")?.toString(), "new");
  assert.deepEqual(fs.readdirSync(dist), ["nuts_1.2.3.zip"]);
});

test("a build that fails leaves no zip, also not the older one", (t) => {
  t.mock.method(console, "error", () => {});
  const { folders, dist } = createMod(t);

  const status = packageMod(folders, () => {
    // Already now, because a run can also be killed.
    assert.equal(fs.existsSync(path.join(dist, "nuts_1.2.3.zip")), false);
    return 3;
  });

  assert.equal(status, 3);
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

  assert.match(String(errors.mock.calls[0]?.arguments[0]), /no nuts left/);
  assert.deepEqual(fs.readdirSync(dist), []);
});
