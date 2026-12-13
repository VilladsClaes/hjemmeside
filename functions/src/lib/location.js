"use strict";

const EARTH_RADIUS_M = 6371000;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

/** Haversine-afstand mellem to punkter, i meter. */
function haversineMeters(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

function isValidLat(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= -90 && value <= 90;
}

function isValidLon(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= -180 && value <= 180;
}

function isLocationExpired(updatedAt, now, maxAgeMs) {
  if (!updatedAt || typeof updatedAt.toMillis !== "function") return true;
  const updatedAtMs = updatedAt.toMillis();
  return !Number.isFinite(updatedAtMs) || now - updatedAtMs > maxAgeMs;
}

module.exports = { haversineMeters, isValidLat, isValidLon, isLocationExpired };
