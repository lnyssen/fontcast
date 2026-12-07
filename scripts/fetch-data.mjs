/*
  FONTCAST · hourly data job
  --------------------------
  Fetches the Brussels weather (Open-Meteo, or MET Norway as a fallback) and fine particles PM2.5
  (IRCEL-CELINE, or Open-Meteo/CAMS as a fallback), then writes
  data/latest.json for the web pages to read.

  Golden rule: never write a broken file. If a source fails, we keep the
  last good values for that source and note the problem in the file.

  Run it yourself with:  node scripts/fetch-data.mjs
  (add --met to skip Open-Meteo and test the MET Norway fallback)
  It needs Node 18 or newer and no extra packages.
*/

import { readFile, writeFile, mkdir } from "node:fs/promises";
import config from "../config.js";
import { openMeteo, metNorway } from "../src/weather.js";
import { airQuality } from "../src/air.js";
import { getJSON } from "./http.mjs";

const OUT = new URL("../data/latest.json", import.meta.url);
const now = new Date();
const problems = [];

// ---------- 1. weather ----------
// Open-Meteo first. GitHub's machines are shared, and Open-Meteo sometimes
// refuses them for the rest of the day (HTTP 429, daily limit): then MET Norway.

async function fetchWeather() {
  try {
    // --met: skip Open-Meteo, to test the fallback
    if (process.argv.includes("--met")) throw new Error("skipped (--met)");
    return await openMeteo(config, getJSON, now);
  } catch (err) {
    problems.push(`Open-Meteo unavailable, used MET Norway: ${err.message}`);
    return await metNorway(config, getJSON, now);
  }
}

// ---------- 2. air quality ----------
// The station first, the model as a fallback: both live in src/air.js, so the
// live page in the browser reads the air exactly the way this job does.

const fetchAir = () => airQuality(config, getJSON, now, (p) => problems.push(p));

// ---------- 3. put it together ----------

let previous = null;
try {
  previous = JSON.parse(await readFile(OUT, "utf8"));
} catch {
  // first run: no previous file, that's fine
}

let weather, air;
try {
  weather = await fetchWeather();
} catch (err) {
  problems.push(`Weather: ${err.message}`);
  weather = previous?.weather ?? null; // keep the last good reading
}
try {
  air = await fetchAir();
} catch (err) {
  problems.push(`Air quality: ${err.message}`);
  air = previous?.air ?? null;
}

if (!weather && !air) {
  console.error("Nothing could be fetched and there is no previous file.\n" + problems.join("\n"));
  process.exit(1);
}

const result = {
  generatedAt: now.toISOString(),
  place: config.place,
  weather,
  air,
  problems,
};

await mkdir(new URL("../data/", import.meta.url), { recursive: true });
await writeFile(OUT, JSON.stringify(result, null, 2) + "\n");

console.log(JSON.stringify(result, null, 2));
if (problems.length) console.warn("\nProblems:\n- " + problems.join("\n- "));
