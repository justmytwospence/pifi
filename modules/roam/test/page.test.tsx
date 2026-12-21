// The page's hold: an owner's page asks for a snapshot at once and then every 10 seconds, one call at a time; it stops
// when the page goes; nobody else's page holds anything.
import assert from "node:assert/strict";
import { it } from "node:test";
import { REFRESH_MS } from "../web.tsx";

it("refreshes every 10 seconds", () => {
	assert.equal(REFRESH_MS, 10_000);
});
