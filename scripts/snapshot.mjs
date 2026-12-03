/*
  FONTCAST · daily archive
  ------------------------
  One poster a day, at noon (Brussels time):
    archive/YYYY/YYYY-MM-DD.svg   vector, for print (book, exhibition)
    archive/YYYY/YYYY-MM-DD.png   image, for viewing and sharing
    archive/YYYY/YYYY-MM-DD.json  the exact data used
  and refresh archive/index.json, the list read by archive.html.

  The poster is always made from the weather and air AT NOON that day
  (Open-Meteo hourly values, IRCEL-CELINE hourly mean), never from "now".
  So it does not matter when GitHub starts the job: any run catches up on
  every day that is missing since config.firstDay (today too, once it is
  past noon in Brussels). GitHub often starts scheduled runs hours late.

  Run it yourself:
    node scripts/snapshot.mjs                  archive every missing day
    node scripts/snapshot.mjs --force          also re-do today (even before noon)
    node scripts/snapshot.mjs --date 2026-11-30   re-do that day
    node scripts/snapshot.mjs --check          only say if a day is missing (no download)
*/

import { readFile, writeFile, mkdir, readdir, access, appendFile } from "node:fs/promises";
import config from "../config.js";
import { hourIn } from "../src/live.js";

const root = new URL("../", import.meta.url);
const tz = config.place.timezone;
const args = process.argv.slice(2);
const force = args.includes("--force");
const check = args.includes("--check");
const onlyDate = args.includes("--date") ? args[args.indexOf("--date") + 1] : null;
const MAX_DAYS_PER_RUN = 10;
const now = new Date();

// "2026-11-14" in Brussels
const ymdOf = (date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
const addDays = (ymd, n) => {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const fileOf = (ymd, ext) => new URL(`archive/${ymd.slice(0, 4)}/${ymd}.${ext}`, root);
const exists = (url) => access(url).then(() => true, () => false);

// ---------- 1. which days to do ----------

const today = ymdOf(now);
const pastNoon = Math.floor(hourIn(now, tz)) >= 12;
const lastDue = pastNoon ? today : addDays(today, -1);

let todo = [];
if (onlyDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(onlyDate)) throw new Error(`--date needs YYYY-MM-DD, got "${onlyDate}"`);
  todo = [onlyDate];
} else {
  for (let d = config.firstDay; d <= lastDue; d = addDays(d, 1)) {
    if (!(await exists(fileOf(d, "svg")))) todo.push(d);
  }
  if (force && !todo.includes(today)) todo.push(today);
  todo = todo.slice(-MAX_DAYS_PER_RUN); // newest ones first if many are missing
}

if (check) {
  console.log(todo.length ? `Missing: ${todo.join(", ")}` : `Nothing missing (up to ${lastDue}).`);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `go=${todo.length > 0}\n`);
  process.exit(0);
}
if (!todo.length) {
  console.log(`Nothing to do: every day up to ${lastDue} is archived.`);
  process.exit(0);
}

const { Resvg } = await import("@resvg/resvg-js");
const { poster } = await import("../src/render.js");
const { weatherFrom, footerFrom } = await import("../src/live.js");
const { openMeteoAt, offsetOf } = await import("../src/weather.js");
const { getJSON } = await import("./http.mjs");

// ---------- 2. the data at noon ----------

const isNumber = (v) => typeof v === "number" && Number.isFinite(v);

// 12:00 in Brussels on that day, as a real date
const noonOf = (ymd) => new Date(`${ymd}T12:00:00${offsetOf(new Date(`${ymd}T12:00:00Z`), tz)}`);

// PM2.5 at noon: the IRCEL-CELINE hourly mean that ends closest before noon,
// else the CAMS model value from Open-Meteo.
async function airAt(ymd, noon) {
  try {
    const from = new Date(noon - config.air.maxAgeHours * 3600000).toISOString().replace(/\.\d+Z$/, "Z");
    const to = noon.toISOString().replace(/\.\d+Z$/, "Z");
    const data = await getJSON(`${config.air.url}/getData?timespan=${from}/${to}`);
    const last = (data.values || []).filter((p) => isNumber(p.value) && p.value >= 0 && p.timestamp <= +noon).pop();
    if (!last) throw new Error("no value around noon");
    return {
      source: "IRCEL-CELINE",
      attribution: config.air.attribution,
      station: config.air.station,
      pm2_5: last.value,
      unit: "µg/m³",
      measuredAt: new Date(last.timestamp).toISOString(),
      fetchedAt: now.toISOString(),
    };
  } catch (err) {
    problems.push(`IRCEL-CELINE at noon unavailable, used fallback: ${err.message}`);
  }
  const { latitude, longitude } = config.place;
  const params = new URLSearchParams({ latitude, longitude, timezone: tz, hourly: "pm2_5", start_date: ymd, end_date: ymd });
  const data = await getJSON(`${config.airFallback.url}?${params}`);
  const i = data.hourly?.time?.indexOf(`${ymd}T12:00`) ?? -1;
  const v = data.hourly?.pm2_5?.[i];
  if (i < 0 || !isNumber(v)) throw new Error(`Open-Meteo air quality has no pm2_5 for ${ymd} 12:00`);
  return {
    source: "Open-Meteo (CAMS)",
    attribution: config.airFallback.attribution,
    station: "model forecast, no station",
    pm2_5: v,
    unit: "µg/m³",
    measuredAt: noon.toISOString(),
    fetchedAt: now.toISOString(),
  };
}

let problems = [];
async function noonData(ymd) {
  problems = [];
  const noon = noonOf(ymd);
  const weather = await openMeteoAt(config, getJSON, ymd, 12, now);
  let air = null;
  try {
    air = await airAt(ymd, noon);
  } catch (err) {
    problems.push(`Air quality at noon: ${err.message}`);
  }
  return { generatedAt: now.toISOString(), at: noon.toISOString(), place: config.place, weather, air, problems };
}

// ---------- 3. PNG font ----------
// The poster's small text is set in IBM Plex Mono: fetch the official
// font file from Google Fonts. If that fails, a system monospace is used.
async function plexMono() {
  try {
    const css = await (await fetch("https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400",
      { signal: AbortSignal.timeout(15000) })).text();
    const url = css.match(/url\((https:[^)]+\.ttf)\)/)?.[1];
    if (!url) throw new Error("no .ttf link in the Google Fonts answer");
    const file = new URL("node_modules/.cache/IBMPlexMono-Regular.ttf", root);
    await mkdir(new URL("node_modules/.cache/", root), { recursive: true });
    await writeFile(file, Buffer.from(await (await fetch(url)).arrayBuffer()));
    return file.pathname;
  } catch (err) {
    console.warn(`IBM Plex Mono not available (${err.message}), using a system monospace for the PNG.`);
    return null;
  }
}
const fontFile = await plexMono();

// ---------- 4. make each missing day ----------

const done = [];
for (const ymd of todo) {
  let data;
  try {
    data = await noonData(ymd);
  } catch (err) {
    // No noon weather (Open-Meteo refused or down). For today only, fall back
    // to the latest hourly data, as before; past days wait for the next run.
    if (ymd !== today) {
      console.warn(`${ymd}: skipped, no noon weather (${err.message}). The next run will try again.`);
      continue;
    }
    console.warn(`${ymd}: no noon weather (${err.message}), using data/latest.json instead.`);
    data = JSON.parse(await readFile(new URL("data/latest.json", root), "utf8"));
    data.problems = [...(data.problems || []), `Noon weather unavailable, used the latest data: ${err.message}`];
  }

  const noon = noonOf(ymd);
  const W = { ...weatherFrom(data, noon, tz), hour: 12 };
  // The footer reads "updated 12:00": the time the values are for.
  const asOfNoon = data.at
    ? { ...data, weather: data.weather && { ...data.weather, fetchedAt: data.at }, air: data.air && { ...data.air, fetchedAt: data.at } }
    : data;
  const svg = poster(W, {
    lines: config.text,
    ranges: config.ranges, firstDay: config.firstDay,
    date: noon,
    timezone: tz,
    footer: footerFrom(asOfNoon, data.at ? noon : now, tz, config.staleAfterHours),
  });
  const png = new Resvg(svg, {
    fitTo: { mode: "width", value: 2000 },
    font: {
      fontFiles: fontFile ? [fontFile] : [],
      loadSystemFonts: true,
      defaultFontFamily: fontFile ? "IBM Plex Mono" : "DejaVu Sans Mono",
      monospaceFamily: fontFile ? "IBM Plex Mono" : "DejaVu Sans Mono",
    },
  }).render().asPng();

  await mkdir(new URL(`archive/${ymd.slice(0, 4)}/`, root), { recursive: true });
  await writeFile(fileOf(ymd, "svg"), svg);
  await writeFile(fileOf(ymd, "png"), png);
  await writeFile(fileOf(ymd, "json"), JSON.stringify(data, null, 2) + "\n");
  done.push(ymd);
  const v = data.weather?.values || {};
  console.log(`Archived ${ymd}: ${v.temperature_2m}°C, ${v.relative_humidity_2m}%, rain ${v.precipitation} mm/h, PM2.5 ${data.air?.pm2_5} · SVG ${(svg.length / 1024).toFixed(0)} KB, PNG ${(png.length / 1024).toFixed(0)} KB${data.problems?.length ? `\n  problems: ${data.problems.join(" | ")}` : ""}`);
}

// ---------- 5. rebuild archive/index.json from the files on disk (newest first) ----------

const days = [];
for (const y of (await readdir(new URL("archive/", root), { withFileTypes: true })).filter((d) => d.isDirectory())) {
  for (const f of await readdir(new URL(`archive/${y.name}/`, root))) {
    const m = f.match(/^(\d{4}-\d{2}-\d{2})\.json$/);
    if (!m) continue;
    const d = JSON.parse(await readFile(new URL(`archive/${y.name}/${f}`, root), "utf8"));
    const v = d.weather?.values || {};
    days.push({
      date: m[1],
      svg: `archive/${y.name}/${m[1]}.svg`,
      png: `archive/${y.name}/${m[1]}.png`,
      temperature: v.temperature_2m ?? null,
      humidity: v.relative_humidity_2m ?? null,
      precipitation: v.precipitation ?? null,
      pm25: d.air?.pm2_5 ?? null,
    });
  }
}
days.sort((a, b) => b.date.localeCompare(a.date));
await writeFile(new URL("archive/index.json", root), JSON.stringify(days, null, 2) + "\n");

console.log(`${done.length ? `Archived: ${done.join(", ")}.` : "Nothing archived."} ${days.length} day(s) in the archive.`);
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `days=${done.join(" ")}\n`);
if (!done.length) process.exit(1);
