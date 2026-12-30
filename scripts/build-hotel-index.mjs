// Build data/whatahotel-hotel-index.json: every hotel whatahotel.com currently
// shows (ID, name, location, main photo), for the sitemap (each at /stay/<id>)
// and as a fallback for hotel pages the live data source can't fill.
// whatahotel.com's own sitemap-hotels.xml also lists retired hotels whose pages
// now return 404, so each page is checked and only live ones are kept.
//
//   node scripts/build-hotel-index.mjs [dataDir]
//
// Re-run it when hotels are added on whatahotel.com, then commit the JSON.
import fs from "node:fs";
import path from "node:path";

const DATA = process.argv[2] || "data";
const SITEMAP = "https://www.whatahotel.com/sitemap-hotels.xml";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
const CONCURRENCY = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const decode = (s) =>
  (s || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();

const absolute = (u) =>
  !u ? "" : u.startsWith("//") ? "https:" + u : u.startsWith("/") ? "https://www.whatahotel.com" + u : u;

async function get(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
      return { status: r.status, html: r.ok ? await r.text() : "" };
    } catch (e) {
      if (i === tries - 1) return { status: 0, html: "", error: String(e) };
      await sleep(1000 * (i + 1));
    }
  }
}

const xml = (await get(SITEMAP)).html;
const urls = [...new Map([...xml.matchAll(/<loc>(https:\/\/www\.whatahotel\.com\/hotels\/(\d+)\/[^<]+)<\/loc>/g)].map((m) => [m[2], m[1]]))];
if (urls.length < 1000) throw new Error(`Only ${urls.length} hotels in ${SITEMAP}; refusing to overwrite the index.`);
console.log(`${urls.length} hotels listed in whatahotel.com's sitemap; checking each page…`);

const hotels = [];
const skipped = { notFound: 0, noName: 0, failed: 0 };
let i = 0;
let done = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (i < urls.length) {
      const [id, url] = urls[i++];
      const { status, html } = await get(url);
      if (status === 404) skipped.notFound++;
      else if (status !== 200) skipped.failed++;
      else {
        const name = decode(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]);
        if (!name) skipped.noName++;
        else
          hotels.push({
            id,
            name,
            city: decode(html.match(/"addressLocality"\s*:\s*"([^"]+)"/)?.[1]),
            country: decode(html.match(/"addressCountry"\s*:\s*"([^"]+)"/)?.[1]),
            // Main photo (the page's share image), for a hotel page the live data source can't fill.
            image: absolute(html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1]),
          });
      }
      if (++done % 250 === 0) console.log(`  ${done}/${urls.length}`);
      await sleep(100);
    }
  }),
);

// A run that couldn't reach most pages must not replace a good index.
if (skipped.failed > urls.length * 0.05) {
  throw new Error(`${skipped.failed} pages failed to load; refusing to overwrite the index.`);
}
hotels.sort((a, b) => Number(a.id) - Number(b.id));
const out = path.join(DATA, "whatahotel-hotel-index.json");
fs.writeFileSync(out, JSON.stringify({ source: SITEMAP, checked: new Date().toISOString().slice(0, 10), hotels }, null, 1) + "\n");
console.log(
  `Wrote ${hotels.length} live hotels to ${out} (skipped: ${skipped.notFound} retired/404, ${skipped.noName} without a name, ${skipped.failed} failed to load).`,
);
