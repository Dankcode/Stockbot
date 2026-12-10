import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { allDestinations, moreDestinations, primaryDestinations, settingsDestination } from "../../src/components/navigation/navigation.ts";

test("five primary destinations, in order; Rotation and Selector under More; Settings on its own", () => {
  assert.deepEqual(primaryDestinations.map((entry) => entry.label), ["Overview", "Markets", "Discover", "Sessions", "Strategies"]);
  assert.deepEqual(moreDestinations.map((entry) => entry.label), ["Rotation", "Selector"]);
  assert.equal(settingsDestination.path, "/settings");
  assert.equal(new Set(allDestinations.map((entry) => entry.path)).size, allDestinations.length, "no duplicate paths");
});

test("every top-level route is reachable from the navigation", async () => {
  const routes = await readFile(new URL("../../src/app/routes.tsx", import.meta.url), "utf8");
  const paths = [...routes.matchAll(/path="([a-z]+)"/g)].map((match) => `/${match[1]}`);
  const reachable = new Set(allDestinations.map((entry) => entry.path));
  for (const path of paths) assert.ok(reachable.has(path), `${path} has no navigation entry`);
});

test("number-key shortcuts only cover the primary destinations", async () => {
  const shell = await readFile(new URL("../../src/app/AppShell.tsx", import.meta.url), "utf8");
  assert.match(shell, /index < primaryDestinations\.length/);
  assert.doesNotMatch(shell, /allDestinations|moreDestinations/);
});
