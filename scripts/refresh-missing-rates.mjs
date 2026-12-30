// Retry the starting rate for catalogue hotels that have none, several times
// before giving up. A hotel with no rate after every attempt shows "Rate on
// request" (scripts/generate.mjs no longer fills the gap with the city median).
//
// For each hotel without a rate (no directory price and none in
// data/hotel-enrichment.json), ask for live rates for 6 sample stays (1 to 6
// months out) from this site's /api/rates, which reads the official WhataHotel!
// data feed; if that finds nothing for a stay, the whatahotel.com rates page is
// tried. After a pause, a second round retries the hotels still without a rate.
// The lowest nightly rate found is written to hotel-enrichment.json, the overlay
// mock-data.ts applies.
//
//   node scripts/refresh-missing-rates.mjs [dataDir] [ratesApiBase]
//   (ratesApiBase defaults to https://whatahotel.vercel.app)
//
import fs from "node:fs";
import path from "node:path";

const DATA = process.argv[2] || "data";
const BASE = "https://www.whatahotel.com";
const RATES_API = (process.argv[3] || "https://whatahotel.vercel.app").replace(/\/$/, "");
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
const FX = { USD: 1, EUR: 1.08, GBP: 1.27, JPY: 0.0067, IDR: 0.000062, AED: 0.272 };
const ROUNDS = 2;
const ROUND_PAUSE_MS = 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const decode = (s) => (s || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const iso = (d) => d.toISOString().slice(0, 10);

function stays() {
  const out = [];
  for (const [months, nights] of [[1, 3], [2, 3], [3, 2], [4, 3], [5, 3], [6, 2]]) {
    const ci = new Date();
    ci.setUTCMonth(ci.getUTCMonth() + months);
    const co = new Date(ci.getTime() + nights * 86_400_000);
    out.push([iso(ci), iso(co)]);
  }
  return out;
}

// Same parsing as scripts/enrich-rates-perks.mjs.
function parseEntryRate(html) {
  let best = null;
  for (const m0 of html.matchAll(/<h[234][^>]*>([\s\S]*?)<\/h[234]>/gi)) {
    const m = decode(m0[1]).match(/Starting at:\s*([\d.,]+)\s*([A-Z]{3})/i);
    if (!m) continue;
    const n = parseFloat(m[1].replace(/,/g, ""));
    if (n && (!best || n < best.nightly)) best = { nightly: Math.round(n), currency: m[2].toUpperCase() };
  }
  return best;
}

async function rateFor(id, stay) {
  return (await liveRate(id, stay)) ?? (await pageRate(id, stay));
}

async function liveRate(id, [ci, co]) {
  try {
    const r = await fetch(`${RATES_API}/api/rates?id=${id}&checkIn=${ci}&checkOut=${co}&guests=2`, {
      signal: AbortSignal.timeout(60_000),
    });
    const j = r.ok ? await r.json() : null;
    return j?.live && j.entryNightly > 0 ? { nightly: Math.round(j.entryNightly), currency: j.currency } : null;
  } catch {
    return null;
  }
}

async function pageRate(id, [ci, co]) {
  try {
    const r = await fetch(`${BASE}/booking/showRates.cfm?hotelID=${id}&guests=2&checkIn=${ci}&checkOut=${co}`, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(30_000),
    });
    return r.ok ? parseEntryRate(await r.text()) : null;
  } catch {
    return null;
  }
}

const all = JSON.parse(fs.readFileSync(path.join(DATA, "whatahotel-hotels.json"), "utf8"));
const enrichFile = path.join(DATA, "hotel-enrichment.json");
const enrich = JSON.parse(fs.readFileSync(enrichFile, "utf8"));
const price = (h) => parseFloat(String(h.entryPrice || "").replace(/,/g, "")) || 0;
let pending = all.filter((h) => h.name.trim() && !price(h) && !enrich[h.hotelID]?.startingRate);
console.log(`${pending.length} hotels without a starting rate.`);

const found = [];
for (let round = 1; round <= ROUNDS && pending.length; round++) {
  if (round > 1) await sleep(ROUND_PAUSE_MS);
  console.log(`Round ${round}: ${pending.length} hotels × ${stays().length} stays`);
  const still = [];
  for (const h of pending) {
    let best = null;
    for (const stay of stays()) {
      const r = await rateFor(h.hotelID, stay);
      if (r && FX[r.currency] && (!best || r.nightly * FX[r.currency] < best.nightly * FX[best.currency])) best = r;
      await sleep(300);
    }
    if (best) {
      enrich[h.hotelID] = {
        ...(enrich[h.hotelID] ?? { perks: [], amenities: [] }),
        startingRate: Math.round(best.nightly * FX[best.currency]),
        localRate: best.nightly,
        localCurrency: best.currency,
      };
      found.push(h);
      console.log(`  + ${h.hotelID} ${h.name}: ${best.nightly} ${best.currency}`);
    } else still.push(h);
  }
  pending = still;
}

fs.writeFileSync(enrichFile, JSON.stringify(enrich, null, 2));
console.log(`\nFound a rate for ${found.length}; ${pending.length} still have none after ${ROUNDS} rounds (shown as "Rate on request"):`);
for (const h of pending) console.log(`  - ${h.hotelID} ${h.name} (${h.city})`);
