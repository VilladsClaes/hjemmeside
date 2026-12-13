"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { haversineMeters, isValidLat, isValidLon, isLocationExpired } = require("../src/lib/location");

test("Haversine returns zero for the same point and a known one-degree distance", () => {
  assert.equal(haversineMeters(56.15, 10.21, 56.15, 10.21), 0);
  assert.ok(Math.abs(haversineMeters(0, 0, 0, 1) - 111195) < 10);
});

test("coordinate validation accepts bounds and rejects non-finite or out-of-range values", () => {
  assert.equal(isValidLat(-90), true);
  assert.equal(isValidLat(90), true);
  assert.equal(isValidLat(90.01), false);
  assert.equal(isValidLat(NaN), false);
  assert.equal(isValidLon(-180), true);
  assert.equal(isValidLon(180), true);
  assert.equal(isValidLon(Infinity), false);
  assert.equal(isValidLon("10"), false);
});

test("location expires only after its age limit, and malformed timestamps are expired", () => {
  const now = 2_000_000;
  const timestamp = (value) => ({ toMillis: () => value });
  assert.equal(isLocationExpired(timestamp(now - 30_000), now, 60_000), false);
  assert.equal(isLocationExpired(timestamp(now - 60_001), now, 60_000), true);
  assert.equal(isLocationExpired(null, now, 60_000), true);
  assert.equal(isLocationExpired({}, now, 60_000), true);
  assert.equal(isLocationExpired(timestamp(NaN), now, 60_000), true);
});
