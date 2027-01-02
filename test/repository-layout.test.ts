import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { checkRepositoryLayout } from "./repository-layout.ts";

const repository = "https://github.com/petter-b/pi-roam-stuff";
const version = "0.1.0";

function writeJson(root: string, file: string, contents: unknown): void {
  writeFileSync(join(root, file), JSON.stringify(contents));
}

function writeRootPackage(
  root: string,
  overrides: Record<string, unknown> = {},
): void {
  writeJson(root, "package.json", {
    private: true,
    workspaces: ["plugins/*"],
    chord: { plugins: ["plugins/*"] },
    repository: { type: "git", url: `git+${repository}.git` },
    homepage: repository,
    bugs: { url: `${repository}/issues` },
    ...overrides,
  });
}

function writePluginPackage(
  root: string,
  name: string,
  overrides: Record<string, unknown> = {},
): void {
  const directory = `plugins/${name}`;
  writeJson(root, `${directory}/package.json`, {
    name: `pi-roam-${name}`,
    version,
    repository: { type: "git", url: `git+${repository}.git`, directory },
    homepage: `${repository}/tree/main/${directory}`,
    bugs: { url: `${repository}/issues` },
    scripts: {
      typecheck: "tsc --noEmit",
      "check:plugin": "pi-roam plugin check",
      test: "node --test",
    },
    ...overrides,
  });
}

function addPluginFixture(root: string, name: string): void {
  const directory = `plugins/${name}`;
  mkdirSync(join(root, directory), { recursive: true });
  for (const file of [
    "README.md",
    "CHANGELOG.md",
    "LICENSE",
    "tsconfig.json",
  ]) {
    writeFileSync(
      join(root, directory, file),
      file === "tsconfig.json" ? "{}" : "Example fixture\n",
    );
  }
  writePluginPackage(root, name);
  writeJson(root, `${directory}/plugin.json`, {
    name: `example.${name}`,
    version,
  });
}

function createLayoutFixture(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "pi-roam-layout-"));
  t.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  writeRootPackage(root);
  addPluginFixture(root, "first");
  return root;
}

function assertInvalidLayout(root: string, message: RegExp): void {
  assert.throws(() => {
    checkRepositoryLayout(root);
  }, message);
}

await test("all repository plugin folders follow the collection layout", () => {
  checkRepositoryLayout(join(import.meta.dirname, ".."));
});

await test("a second plugin folder needs no discovery configuration change", (t) => {
  const root = createLayoutFixture(t);
  addPluginFixture(root, "second");
  checkRepositoryLayout(root);
  rmSync(join(root, "plugins/second/LICENSE"));
  assertInvalidLayout(root, /must be a regular file: plugins\/second\/LICENSE/);
});

await test("an incomplete new plugin directory is not silently skipped", (t) => {
  const root = createLayoutFixture(t);
  mkdirSync(join(root, "plugins/unfinished"));
  assertInvalidLayout(
    root,
    /must be a regular file: plugins\/unfinished\/package\.json/,
  );
});

await test("duplicate plugin IDs are rejected across different packages", (t) => {
  const root = createLayoutFixture(t);
  addPluginFixture(root, "second");
  writeJson(root, "plugins/second/plugin.json", {
    name: "example.first",
    version,
  });
  assertInvalidLayout(
    root,
    /Duplicate repository layout name: plugin ID example\.first/,
  );
});

await test("duplicate npm package names are rejected across different plugin IDs", (t) => {
  const root = createLayoutFixture(t);
  addPluginFixture(root, "second");
  writePluginPackage(root, "second", { name: "pi-roam-first" });
  assertInvalidLayout(
    root,
    /Duplicate repository layout name: npm package name pi-roam-first/,
  );
});

await test("a malformed plugin ID is rejected", (t) => {
  const root = createLayoutFixture(t);
  writeJson(root, "plugins/first/plugin.json", {
    name: "example.BAD",
    version,
  });
  assertInvalidLayout(root, /Invalid plugin ID/);
});

await test("npm package names must fit the collection's installable name conventions", (t) => {
  const root = createLayoutFixture(t);
  writePluginPackage(root, "first", { name: "@example/roam-helper" });
  checkRepositoryLayout(root);
  for (const name of [
    "Bad Package",
    "-example",
    "@example/_helper",
    "node_modules",
  ]) {
    writePluginPackage(root, "first", { name });
    assertInvalidLayout(
      root,
      /npm package name does not meet collection conventions/,
    );
  }
});

await test("manifest and package versions must match", (t) => {
  const root = createLayoutFixture(t);
  writeJson(root, "plugins/first/plugin.json", {
    name: "example.first",
    version: "0.2.0",
  });
  assertInvalidLayout(
    root,
    /version must match package version: plugins\/first\/plugin\.json and plugins\/first\/package\.json/,
  );
});

await test("package repository directories must point to the owning plugin", (t) => {
  const root = createLayoutFixture(t);
  writePluginPackage(root, "first", {
    repository: {
      type: "git",
      url: `git+${repository}.git`,
      directory: "plugins/elsewhere",
    },
  });
  assertInvalidLayout(
    root,
    /Incorrect package repository\.directory: plugins\/first\/package\.json/,
  );
});

await test("package metadata must point to the current repository", (t) => {
  const root = createLayoutFixture(t);
  writePluginPackage(root, "first", {
    bugs: { url: "https://github.com/example/other/issues" },
  });
  assertInvalidLayout(
    root,
    /Incorrect package bugs\.url: plugins\/first\/package\.json/,
  );
});

await test("npm and Pi Roam must both discover every direct plugin folder", (t) => {
  const root = createLayoutFixture(t);
  writeRootPackage(root, { workspaces: ["plugins/first"] });
  assertInvalidLayout(root, /package\.json: workspaces/);
  writeRootPackage(root, { chord: { plugins: ["plugins/first"] } });
  assertInvalidLayout(root, /package\.json: chord\.plugins/);
});
