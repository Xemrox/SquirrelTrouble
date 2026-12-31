import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DATA, readEnv } from "../../tooling/test-factorio.ts";
import { BUILT_MOD } from "./built-mod.ts";

const rootDir = path.resolve(import.meta.dirname, "..", "..");
const assetPathPattern = /__([A-Za-z0-9_-]+)__\/([A-Za-z0-9_./-]+)/g;
const sourceExtensions = new Set([".lua", ".json"]);
const assetExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".ogg", ".wav", ".mp3"]);

function walkFiles(dir: string, matches: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      walkFiles(fullPath, matches);
      continue;
    }

    if (sourceExtensions.has(path.extname(entry.name))) {
      matches.push(fullPath);
    }
  }

  return matches;
}

interface AssetReference {
  filePath: string;
  fullReference: string;
  modName: string;
  relativeAssetPath: string;
}

// The headless build has no images, so its folder does not count.
function findFactorioRoot(): string | null {
  const configured = readEnv()["FACTORIO_PATH"];
  const candidates = configured ? [configured] : [];

  // Default folders on Windows, WSL, and Linux.
  candidates.push(
    "C:\\Program Files\\Factorio\\bin\\x64\\factorio.exe",
    "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Factorio\\bin\\x64\\factorio.exe",
    "/mnt/c/Program Files/Factorio/bin/x64/factorio.exe",
    "/mnt/c/Program Files (x86)/Steam/steamapps/common/Factorio/bin/x64/factorio.exe",
    path.join(os.homedir(), ".local/share/Steam/steamapps/common/Factorio/bin/x64/factorio"),
  );

  for (const candidate of candidates) {
    let current = fs.existsSync(candidate) ? candidate : path.dirname(candidate);
    if (!fs.existsSync(current)) {
      continue;
    }

    if (fs.statSync(current).isFile()) {
      current = path.dirname(current);
    }

    while (true) {
      if (fs.existsSync(path.join(current, "data", "base", "graphics", "icons", "iron-plate.png"))) {
        return current;
      }

      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
  }

  return null;
}

function findDependencyModRoot(modName: string): string | null {
  const modsDir = path.join(DATA, "mods");
  if (!fs.existsSync(modsDir)) {
    return null;
  }

  const exactPath = path.join(modsDir, modName);
  if (fs.existsSync(exactPath)) {
    return exactPath;
  }

  const candidates = fs.readdirSync(modsDir).filter((entry) => entry === modName || entry.startsWith(`${modName}_`));
  if (candidates.length === 0) {
    return null;
  }

  candidates.sort();
  return path.join(modsDir, candidates[candidates.length - 1]!);
}

function resolveModRoot(modName: string, factorioRoot: string | null): string | null {
  if (modName === "squirrel_madness") {
    return BUILT_MOD;
  }

  if (factorioRoot) {
    const bundledDataPath = path.join(factorioRoot, "data", modName);
    if (fs.existsSync(bundledDataPath)) {
      return bundledDataPath;
    }
  }

  return findDependencyModRoot(modName);
}

function collectAssetReferences(): AssetReference[] {
  const references: AssetReference[] = [];

  for (const filePath of walkFiles(BUILT_MOD)) {
    const text = fs.readFileSync(filePath, "utf8");
    const relativePath = path.relative(rootDir, filePath);

    for (const match of text.matchAll(assetPathPattern)) {
      if (!assetExtensions.has(path.posix.extname(match[2]!).toLowerCase())) {
        continue;
      }

      references.push({
        filePath: relativePath,
        fullReference: match[0],
        modName: match[1]!,
        relativeAssetPath: match[2]!,
      });
    }
  }

  return references;
}

function checkAssetReferences(references: AssetReference[], factorioRoot: string | null): void {
  assert.ok(references.length > 0, "No asset references found");
  const unresolvedRoots: string[] = [];
  const missingFiles: string[] = [];

  for (const reference of references) {
    const modRoot = resolveModRoot(reference.modName, factorioRoot);

    if (!modRoot) {
      unresolvedRoots.push(
        `${reference.filePath}: ${reference.fullReference} (unknown asset root __${reference.modName}__)`,
      );
      continue;
    }

    const fullAssetPath = path.join(modRoot, reference.relativeAssetPath);
    if (!fs.existsSync(fullAssetPath)) {
      missingFiles.push(`${reference.filePath}: ${reference.fullReference} -> ${fullAssetPath}`);
    }
  }

  assert.equal(unresolvedRoots.length, 0, `Unresolved asset roots:\n${unresolvedRoots.join("\n")}`);

  assert.equal(missingFiles.length, 0, `Missing asset files:\n${missingFiles.join("\n")}`);
}

const isOwnAsset = (reference: AssetReference) => reference.modName === "squirrel_madness";

test("all referenced assets of this mod resolve to real files", () => {
  checkAssetReferences(collectAssetReferences().filter(isOwnAsset), null);
});

/** The headless Factorio is enough for all other tests, but it has the prototypes of the base game without the images. */
function isHeadless(): boolean {
  const configured = readEnv()["FACTORIO_PATH"];
  return configured !== undefined && fs.existsSync(path.resolve(path.dirname(configured), "../../data/base/info.json"));
}

// GitHub Actions has no Factorio install. Everywhere else, a missing install is an error.
const factorioRoot = findFactorioRoot();
function findSkipReason(): string | false {
  if (factorioRoot) return false;
  if (isHeadless()) return "the headless Factorio has no images";
  return process.env["CI"] ? "no Factorio install" : false;
}
const skip = findSkipReason();

test("all referenced assets of the base game and other mods resolve to real files", { skip }, () => {
  checkAssetReferences(
    collectAssetReferences().filter((reference) => !isOwnAsset(reference)),
    factorioRoot,
  );
});
