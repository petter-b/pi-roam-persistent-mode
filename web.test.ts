import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { ToolCall } from "@earendil-works/pi-roam/v1/web/transcript";
import { formatStatusSnapshot } from "./status-card.ts";

// Node strips TypeScript but does not parse TSX. Transform only this facet.
const facet = new URL("./web.tsx", import.meta.url);
const loader = registerHooks({
  load(url, context, next) {
    if (url !== facet.href) return next(url, context);
    return {
      shortCircuit: true,
      format: "module",
      source: transformSync(readFileSync(facet, "utf8"), {
        loader: "tsx",
        jsx: "automatic",
        format: "esm",
      }).code,
    };
  },
});
const { snapshotCard } = await import("./web.tsx").finally(() => {
  loader.deregister();
});

function render(output: string, expectedCard = true) {
  const Result = snapshotCard.result;
  assert.ok(Result);
  const call: ToolCall = {
    name: "persistent_status",
    args: { kind: "object", value: {} },
    status: "done",
    session: ids.session("test"),
    toolCall: "call-1",
    output,
    images: [],
    diagnostics: [],
  };
  assert.equal(snapshotCard.hasResult?.(call), expectedCard);
  return renderToStaticMarkup(createElement(Result, { call, inline: false }));
}

await test("transcript card renders round, deadline and escaped progress", () => {
  const html = render(
    formatStatusSnapshot({
      status: "active",
      objective: "ship",
      round: 2,
      maxRounds: 4,
      started: 0,
      deadline: 60000,
      progress: "<testing>",
      note: "",
      completedRounds: 1,
    }),
  );
  assert.match(html, /Persistent mode · active/);
  assert.match(html, /Round 2\/4/);
  assert.match(html, /1970-01-01T00:01:00.000Z/);
  assert.match(html, /&lt;testing&gt;/);
});

await test("paused cards show the reason rather than the prior checkpoint", () => {
  const html = render(
    formatStatusSnapshot({
      status: "paused",
      objective: "ship",
      round: 1,
      maxRounds: 2,
      started: 0,
      deadline: 60000,
      progress: "checkpoint",
      note: "need approval",
      completedRounds: 1,
    }),
  );
  assert.match(html, /Persistent mode · paused/);
  assert.match(html, /need approval/);
  assert.doesNotMatch(html, /checkpoint/);
});

await test("malformed results have no transcript card", () => {
  assert.equal(render("invalid", false), "");
});

await test("interruption and denied resume appear separately at snapshot time", () => {
  const html = render(
    formatStatusSnapshot(
      {
        status: "paused",
        objective: "ship",
        round: 1,
        maxRounds: 10,
        started: 0,
        deadline: 60000,
        progress: "",
        note: "Interrupted.",
        completedRounds: 0,
      },
      70000,
      {
        attemptedAt: new Date(65000).toISOString(),
        outcome: "deadline expired",
      },
    ),
  );
  assert.match(html, /Completed 0\/10/);
  assert.match(html, /Deadline expired/);
  assert.match(html, /Interrupted\./);
  assert.match(
    html,
    /Last resume: deadline expired at 1970-01-01T00:01:05\.000Z/,
  );
  assert.match(html, /1970-01-01T00:01:10.000Z/);
});

await test("resume without an objective shows the attempt and no invented budget", () => {
  const html = render(
    formatStatusSnapshot(undefined, 100, {
      outcome: "no objective",
      attemptedAt: new Date(42).toISOString(),
    }),
  );
  assert.match(html, /No persistent objective/);
  assert.match(html, /Last resume: no objective at 1970-01-01T00:00:00\.042Z/);
  assert.doesNotMatch(html, /Round|Completed|deadline/i);
  assert.equal(
    render(
      formatStatusSnapshot(undefined, 100, {
        outcome: "no objective",
        attemptedAt: "bad",
      }),
      false,
    ),
    "",
  );
});

await test("positive time left uses the observation clock and rounds up partial seconds", () => {
  const html = render(
    formatStatusSnapshot(
      {
        status: "active",
        objective: "ship",
        round: 1,
        maxRounds: 2,
        started: 0,
        deadline: 120000,
        progress: "",
        note: "",
        completedRounds: 0,
      },
      59500,
    ),
  );
  assert.match(html, /1m 1s until deadline as of 1970-01-01T00:00:59\.500Z/);
});
