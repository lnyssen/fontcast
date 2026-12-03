/*
  FONTCAST · download helper, shared by the data job and the daily archive
*/

// Download JSON. Give up after 20 seconds; try 3 times, waiting a little longer each time.
export async function getJSON(url) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "fontcast (github.com/lnyssen/fontcast)" },
        signal: AbortSignal.timeout(20000),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
      return JSON.parse(text);
    } catch (err) {
      // "fetch failed" alone says nothing: add the network reason (timeout, DNS, reset…)
      const why = err.cause?.code || err.cause?.message;
      lastError = new Error(`${err.message}${why ? ` (${why})` : ""}, after ${attempt} attempt(s)`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 5000));
    }
  }
  throw lastError;
}
