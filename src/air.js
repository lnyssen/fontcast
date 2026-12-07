/*
  FONTCAST · air quality sources
  ------------------------------
  Shared by the hourly job (scripts/fetch-data.mjs, on GitHub) and the live
  page (index.html, in the visitor's browser), so both read the air the same
  way. Same idea as src/weather.js.

  ircel()       first choice: the PM2.5 measured at the IRCEL-CELINE station.
  cams()        fallback: the CAMS model value served by Open-Meteo.
  airQuality()  tries IRCEL first, then CAMS.

  getJSON(url) is passed in: the job adds a User-Agent and retries, the browser
  uses a plain fetch.
*/

const isNumber = (v) => typeof v === "number" && Number.isFinite(v);

// Open-Meteo gives local times without an offset ("2026-11-14T11:00")
// plus the offset in seconds. Turn that into a proper UTC timestamp.
function localToUTC(local, offsetSeconds) {
  const asIfUTC = new Date(local + "Z").getTime();
  return new Date(asIfUTC - offsetSeconds * 1000).toISOString();
}

// First choice: the measured value at the IRCEL-CELINE station.
export async function ircel(config, getJSON, now = new Date()) {
  const { url, station, maxAgeHours, attribution } = config.air;
  const data = await getJSON(url);
  const last = data.lastValue;
  if (!last || !isNumber(last.value) || !isNumber(last.timestamp)) {
    throw new Error("IRCEL-CELINE returned no usable lastValue");
  }
  const measuredAt = new Date(last.timestamp).toISOString();
  const age = (now - new Date(measuredAt)) / 3600000;
  if (age > maxAgeHours) {
    throw new Error(`IRCEL-CELINE latest value is ${age.toFixed(1)} h old (limit ${maxAgeHours} h)`);
  }
  if (last.value < 0) throw new Error(`IRCEL-CELINE value is negative (${last.value})`);
  return {
    source: "IRCEL-CELINE",
    attribution,
    station,
    pm2_5: last.value,
    unit: data.uom || "µg/m³",
    measuredAt,
    fetchedAt: now.toISOString(),
  };
}

// Fallback: the CAMS model value served by Open-Meteo.
export async function cams(config, getJSON, now = new Date()) {
  const { url, attribution } = config.airFallback;
  const { latitude, longitude, timezone } = config.place;
  const params = new URLSearchParams({ latitude, longitude, timezone, current: "pm2_5" });
  const data = await getJSON(`${url}?${params}`);
  const v = data.current?.pm2_5;
  if (!isNumber(v)) throw new Error(`Open-Meteo air quality did not return "pm2_5" (got ${JSON.stringify(v)})`);
  return {
    source: "Open-Meteo (CAMS)",
    attribution,
    station: "model forecast, no station",
    pm2_5: v,
    unit: data.current_units?.pm2_5 || "µg/m³",
    measuredAt: localToUTC(data.current.time, data.utc_offset_seconds ?? 0),
    fetchedAt: now.toISOString(),
  };
}

// IRCEL first, CAMS when it fails. onProblem() is told why, if anyone listens.
export async function airQuality(config, getJSON, now = new Date(), onProblem = () => {}) {
  try {
    return await ircel(config, getJSON, now);
  } catch (err) {
    onProblem(`IRCEL-CELINE unavailable, used fallback: ${err.message}`);
    return await cams(config, getJSON, now);
  }
}
