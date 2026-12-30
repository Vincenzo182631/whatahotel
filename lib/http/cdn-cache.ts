import { NextResponse } from "next/server";

/**
 * JSON response that Vercel's CDN may serve to everyone for `seconds`, then keep
 * serving stale while it refreshes in the background (for up to `staleSeconds`).
 * The cache key includes the full query string, so each city/hotel/date combo
 * is cached separately. Use only for public, non-personal GET data, and only for
 * a real result: an empty or failed answer must not be cached, so the next
 * visitor's request tries the live source again.
 */
export function cachedJson(body: unknown, seconds: number, staleSeconds = seconds * 6) {
  return NextResponse.json(body, {
    headers: {
      "Cache-Control": `public, s-maxage=${seconds}, stale-while-revalidate=${staleSeconds}`,
    },
  });
}
