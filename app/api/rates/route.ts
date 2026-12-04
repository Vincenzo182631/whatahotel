import { NextResponse } from "next/server";
import { hotelDetailsService } from "@/lib/services";
import { getLiveRatesResult, type LiveRatesStatus } from "@/lib/services/live-rates";

export const runtime = "nodejs";

/**
 * GET /api/rates?id=<hotel-slug>&checkIn=YYYY-MM-DD&checkOut=YYYY-MM-DD[&guests=2]
 *
 * Returns real, date-specific room rates + advisor perks fetched live from the
 * WhataHotel booking page. When there is no rate, `availability` says why:
 *   "available" – rooms returned (live: true)
 *   "sold_out"  – the source answered and has no rooms for these dates
 *   "unknown"   – the lookup failed after retries; try again or check the site
 * A failed lookup is never cached, so callers can safely retry it.
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  const checkIn = searchParams.get("checkIn") || "";
  const checkOut = searchParams.get("checkOut") || "";
  const guests = Number(searchParams.get("guests")) || 2;

  if (!id) {
    return NextResponse.json({ error: "Missing hotel id" }, { status: 400 });
  }

  // Curated slug → its source id; any other id is treated as a live WhataHotel
  // source id directly (so live-city cards can fetch real rates too).
  const hotel = await hotelDetailsService.getHotelById(id);
  const sourceHotelId = hotel ? hotel.sourceHotelId : id;

  const nights = nightsBetween(checkIn, checkOut);
  if (nights <= 0) {
    return NextResponse.json(
      { error: "Provide valid checkIn and checkOut dates" },
      { status: 400 },
    );
  }

  // Try live rates from the source.
  let status: LiveRatesStatus = "error";
  if (sourceHotelId) {
    const result = await getLiveRatesResult({ sourceHotelId, checkIn, checkOut, guests });
    status = result.status;
    const live = result.data;
    if (live) {
      return NextResponse.json({
        id,
        name: hotel?.name ?? "",
        live: true,
        availability: "available",
        checkIn,
        checkOut,
        nights: live.nights,
        currency: live.currency,
        entryNightly: live.entryNightly,
        total: live.rooms[0]?.total ?? live.entryNightly * live.nights,
        rooms: live.rooms,
        perks: live.perks.length ? live.perks : (hotel?.perks ?? []),
      });
    }
  }

  // No live rate for these dates — never show an estimated/synthetic price.
  // Say whether it is a real sell-out or a failed lookup, and keep failures out
  // of any HTTP cache so a retry reaches the source again.
  const availability = status === "sold_out" ? "sold_out" : "unknown";
  return NextResponse.json({
    id,
    name: hotel?.name ?? "",
    live: false,
    availability,
    checkIn,
    checkOut,
    nights,
    currency: "USD",
    entryNightly: 0,
    total: 0,
    rooms: [],
    perks: hotel?.perks ?? [],
  }, availability === "unknown" ? { headers: { "Cache-Control": "no-store" } } : undefined);
}

function nightsBetween(checkIn: string, checkOut: string): number {
  if (!checkIn || !checkOut) return 0;
  const diff = Math.round(
    (new Date(checkOut).getTime() - new Date(checkIn).getTime()) / 86_400_000,
  );
  return diff > 0 ? diff : 0;
}
