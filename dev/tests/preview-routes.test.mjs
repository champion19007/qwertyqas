import assert from "node:assert/strict";
import { test } from "node:test";

const base = process.env.PREVIEW_URL || "http://localhost:3000";

test("the preview serves root and deep links without crashing", async () => {
  const paths = ["/", "/champion19007/", "/champion19007/settings/"];
  const responses = await Promise.all(paths.map((path) => fetch(`${base}${path}`)));
  const bodies = await Promise.all(responses.map((response) => response.text()));
  responses.forEach((response, index) => {
    assert.equal(response.status, 200, paths[index]);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.match(bodies[index], /Loading Friday/);
  });
});

test("the preview serves its client entry as JavaScript", async () => {
  const html = await (await fetch(base)).text();
  const entry = html.match(/\/assets\/[^"'<>\s]*entry\.client[^"'<>\s]*\.js/)?.[0];
  assert.ok(entry, "HTML must reference the compiled client entry");
  const response = await fetch(new URL(entry, base));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /javascript|ecmascript/);
});
