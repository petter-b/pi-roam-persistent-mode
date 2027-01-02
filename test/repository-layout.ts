import assert from "node:assert/strict";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import { plugin } from "@earendil-works/pi-roam/v1";

const repository = "https://github.com/petter-b/pi-roam-stuff";
const pluginGlob = ["plugins/*"];
const pluginFiles = [
  "package.json",
  "plugin.json",
  "tsconfig.json",
  "README.md",
  "CHANGELOG.md",
  "LICENSE",
];

function requireFile(root: string, file: string): void {
  assert.ok(
    lstatSync(join(root, file), { throwIfNoEntry: false })?.isFile(),
    `Required plugin layout file must be a regular file: ${file}`,
  );
}

function jsonFields(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(Object.entries(value));
}

function readJsonFields(root: string, file: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(join(root, file), "utf8"));
  return jsonFields(value);
}

function checkRepositoryMetadata(
  pkg: Record<string, unknown>,
  packagePath: string,
  directory?: string,
): void {
  const metadata = jsonFields(pkg["repository"]);
  assert.equal(
    metadata["type"],
    "git",
    `Incorrect package repository.type: ${packagePath}`,
  );
  assert.equal(
    metadata["url"],
    `git+${repository}.git`,
    `Incorrect package repository.url: ${packagePath}`,
  );
  assert.equal(
    metadata["directory"],
    directory,
    `Incorrect package repository.directory: ${packagePath}`,
  );
  assert.equal(
    pkg["homepage"],
    directory ? `${repository}/tree/main/${directory}` : repository,
    `Incorrect package homepage: ${packagePath}`,
  );
  assert.equal(
    jsonFields(pkg["bugs"])["url"],
    `${repository}/issues`,
    `Incorrect package bugs.url: ${packagePath}`,
  );
}

function checkPluginId(value: unknown, path: string): string {
  assert.ok(typeof value === "string", `Missing plugin ID (name): ${path}`);
  assert.doesNotThrow(() => plugin(value), `Invalid plugin ID: ${path}`);
  return value;
}

function checkPackageName(value: unknown, path: string): string {
  assert.ok(typeof value === "string", `Missing npm package name: ${path}`);
  // Use the collection’s subset of npm names accepted by Pi Roam’s npm: sources.
  const pattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
  assert.ok(
    value.length <= 214 &&
      pattern.test(value) &&
      !isBuiltin(value) &&
      value !== "node_modules" &&
      value !== "favicon.ico",
    `npm package name does not meet collection conventions: ${path} ${JSON.stringify(value)}`,
  );
  return value;
}

function checkPluginDirectory(root: string, directory: string) {
  for (const file of pluginFiles) requireFile(root, `${directory}/${file}`);
  const packagePath = `${directory}/package.json`;
  const manifestPath = `${directory}/plugin.json`;
  const pkg = readJsonFields(root, packagePath);
  const manifest = readJsonFields(root, manifestPath);
  checkRepositoryMetadata(pkg, packagePath, directory);
  assert.ok(
    pkg["private"] === undefined || pkg["private"] === false,
    `Plugin package must be publishable: ${packagePath}`,
  );
  const version = pkg["version"];
  assert.ok(
    typeof version === "string" && version.trim() !== "",
    `Missing plugin package version: ${packagePath}`,
  );
  assert.equal(
    manifest["version"],
    version,
    `Plugin manifest version must match package version: ${manifestPath} and ${packagePath}`,
  );
  const scripts = jsonFields(pkg["scripts"]);
  for (const name of ["typecheck", "check:plugin", "test"]) {
    const script = scripts[name];
    assert.ok(
      typeof script === "string" && script.trim() !== "",
      `Missing plugin package script: ${packagePath} scripts.${name}`,
    );
  }
  return {
    pluginId: checkPluginId(manifest["name"], manifestPath),
    packageName: checkPackageName(pkg["name"], packagePath),
  };
}

function discoverPluginDirectories(root: string): string[] {
  assert.ok(
    lstatSync(join(root, "plugins"), { throwIfNoEntry: false })?.isDirectory(),
    "plugins/ must be a directory",
  );
  const directories = [];
  for (const entry of readdirSync(join(root, "plugins"), {
    withFileTypes: true,
  })) {
    const directory = `plugins/${entry.name}`;
    assert.ok(
      !entry.isSymbolicLink(),
      `Plugin directory must not be a symbolic link: ${directory}`,
    );
    if (!entry.isDirectory()) continue;
    assert.match(
      entry.name,
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      `Plugin directory must use a lowercase kebab-case folder name: ${directory}`,
    );
    directories.push(directory);
  }
  assert.ok(
    directories.length > 0,
    "plugins/ must contain at least one plugin",
  );
  return directories.sort();
}

function requireUniqueName(
  seen: Map<string, string>,
  name: string,
  directory: string,
  kind: string,
): void {
  const previous = seen.get(name);
  if (previous !== undefined) {
    assert.fail(
      `Duplicate repository layout name: ${kind} ${name} in ${directory} and ${previous}`,
    );
  }
  seen.set(name, directory);
}

/** Checks the repository layout for every direct plugin folder without loading plugin code. */
export function checkRepositoryLayout(root: string): void {
  requireFile(root, "package.json");
  const pkg = readJsonFields(root, "package.json");
  assert.equal(
    pkg["private"],
    true,
    "package.json: root workspace must be private",
  );
  assert.deepEqual(
    pkg["workspaces"],
    pluginGlob,
    'package.json: workspaces must be ["plugins/*"]',
  );
  assert.deepEqual(
    jsonFields(pkg["chord"])["plugins"],
    pluginGlob,
    'package.json: chord.plugins must be ["plugins/*"]',
  );
  checkRepositoryMetadata(pkg, "package.json");

  const pluginIds = new Map<string, string>();
  const packageNames = new Map<string, string>();
  for (const directory of discoverPluginDirectories(root)) {
    const { pluginId, packageName } = checkPluginDirectory(root, directory);
    requireUniqueName(pluginIds, pluginId, directory, "plugin ID");
    requireUniqueName(packageNames, packageName, directory, "npm package name");
  }
}
