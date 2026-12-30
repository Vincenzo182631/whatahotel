import Link from "next/link";
import { cache } from "react";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { MapPin, UtensilsCrossed, Check } from "lucide-react";
import { PerksList } from "@/components/hotel/perks-list";
import { BackButton } from "@/components/ui/back-button";
import { getLiveHotel, getLiveRates, getHotelInfo, type LiveHotelFull } from "@/lib/services/live-rates";
import { ZoomableImage } from "@/components/ui/zoomable-image";
import { CityMap } from "@/components/hotel/city-map";
import { StayDatePicker } from "@/components/search/stay-date-picker";
import { StayBooking } from "@/components/search/stay-booking";
import { DockedAdvisor } from "@/components/hotel/docked-advisor";
import { JsonLd } from "@/components/seo/json-ld";
import { lodgingSchema, breadcrumbSchema, canonicalUrl } from "@/lib/seo/schema";
import { stayMetaDescription } from "@/lib/seo/hotel-description";
import { resolveDestination, DESTINATIONS } from "@/lib/services/mock-data";
import { getCatalogueHotelBySourceId, relatedPairs } from "@/lib/seo/comparisons";
import { formatCurrency } from "@/lib/utils";
import hotelIndex from "@/data/whatahotel-hotel-index.json";
import type { Hotel } from "@/lib/services/types";


// One hotel-info lookup per request, shared by generateMetadata and the page.
const hotelInfoFor = cache((name: string, city: string) => getHotelInfo(name, city));

/**
 * Live identity first; if the source is down or throttled, a curated hotel still renders
 * from the catalogue. A hotel with no name at all is treated as not found: it used to
 * render a blank page titled " | WhataHotel!".
 */
const resolveHotel = cache(async (id: string): Promise<LiveHotelFull | null> => {
  const live = await getLiveHotel(id);
  const fallback = catalogueFallback(id) ?? indexFallback(id);
  if (live && !live.name.trim() && fallback) return { ...live, name: fallback.name };
  const hotel = live ?? fallback;
  return hotel && hotel.name.trim() ? hotel : null;
});

/** Metadata for /stay/<id>, shared by the cached and the dated routes. */
export async function stayMetadata(id: string): Promise<Metadata> {
  const hotel = await resolveHotel(id);
  if (!hotel) return { title: "Hotel | WhataHotel!" };
  const title = `${hotel.name} | WhataHotel!`;
  const url = canonicalUrl(`/stay/${id}`);
  // Each hotel gets its own snippet (it used to inherit the site-wide default).
  const description = stayMetaDescription(hotel, await hotelInfoFor(hotel.name, hotel.city));
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { title, description, url, type: "website", images: hotel.image ? [hotel.image] : undefined },
    twitter: { title, description },
  };
}

type IndexHotel = { id: string; name: string; city: string; country: string; image?: string };
const INDEX = new Map((hotelIndex.hotels as IndexHotel[]).map((h) => [h.id, h]));
const regionName = (code: string) => {
  try {
    return (code && new Intl.DisplayNames(["en"], { type: "region" }).of(code)) || code;
  } catch {
    return code;
  }
};

/**
 * A hotel whatahotel.com shows but the live data source returns nothing for
 * (about 1 in 100, e.g. St. Regis Le Morne): render it from the checked hotel
 * index (name, location, main photo) with its whatahotel.com booking link,
 * rather than an error page.
 */
function indexFallback(sourceId: string): LiveHotelFull | null {
  const h = INDEX.get(sourceId);
  if (!h) return null;
  return {
    sourceHotelId: sourceId,
    name: h.name,
    city: h.city,
    country: regionName(h.country),
    image: h.image ?? "",
    gallery: [],
    perks: [],
    bookingUrl: `https://www.whatahotel.com/booking/showRates.cfm?hotelID=${sourceId}`,
  };
}

function catalogueFallback(sourceId: string): LiveHotelFull | null {
  const h = getCatalogueHotelBySourceId(sourceId);
  if (!h) return null;
  return {
    sourceHotelId: sourceId,
    name: h.name,
    city: h.city,
    country: h.country,
    image: h.image,
    gallery: h.gallery,
    perks: h.perks.map((p) => p.label),
    bookingUrl: h.bookingUrl ?? "",
    coordinates: h.coordinates?.lat && h.coordinates?.lng ? h.coordinates : undefined,
  };
}

function nightsBetween(a: string, b: string) {
  if (!a || !b) return 0;
  const d = Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86_400_000);
  return d > 0 ? d : 0;
}

/**
 * The hotel page body. `cached` is set by the cached route (no dates): there a
 * failed lookup throws instead of rendering "not found", because the source
 * answers a throttled request the same way as an unknown hotel, and a cached
 * "not found" would hide a real hotel for an hour. A throw is never cached, and
 * Vercel keeps serving the last good copy while it retries.
 */
export async function StayView({
  id,
  checkIn = "",
  checkOut = "",
  cached = false,
}: {
  id: string;
  checkIn?: string;
  checkOut?: string;
  cached?: boolean;
}) {
  const hotel = await resolveHotel(id);
  if (!hotel) {
    if (cached) throw new Error(`Hotel ${id} could not be loaded right now`);
    notFound();
  }

  const nights = nightsBetween(checkIn, checkOut);
  const [info, rates] = await Promise.all([
    hotelInfoFor(hotel.name, hotel.city),
    nights > 0 ? getLiveRates({ sourceHotelId: id, checkIn, checkOut }) : Promise.resolve(null),
  ]);

  const perks = hotel.perks.length ? hotel.perks : info ? [] : [];
  const gallery = hotel.gallery.filter((g) => g !== hotel.image).slice(0, 6);

  // One real photo per room category (its own primary image) — tap it to zoom.
  const roomsForBooking = (rates?.rooms ?? []).map((r) => {
    const own = [...new Set((r.images ?? (r.image ? [r.image] : [])).filter(Boolean))];
    const primary = own[0] ?? r.image;
    return {
      name: r.name,
      nightly: r.nightly,
      currency: r.currency,
      image: primary,
      images: primary ? [primary] : [],
      bookingURL: r.bookingURL,
    };
  });

  // Shape the live hotel into the advisor's Hotel type so the docked advisor can
  // load its full knowledge base (the /api/hotel-chat route resolves this live
  // source id back via getLiveHotel + getHotelInfo and builds the dossier).
  const advisorHotel: Hotel = {
    id: hotel.sourceHotelId,
    sourceHotelId: hotel.sourceHotelId,
    name: hotel.name,
    city: hotel.city,
    destinationKey: "",
    country: hotel.country,
    neighborhood: hotel.address || hotel.city,
    shortPitch: "",
    description: info?.description ?? "",
    image: hotel.image,
    gallery: hotel.gallery,
    rating: 0,
    reviewCount: 0,
    starRating: 0,
    startingRate: 0,
    currency: "USD",
    amenities: info?.amenities ?? [],
    highlights: [],
    perks: hotel.perks.map((p, i) => ({ id: `p${i}`, label: p.replace(/\*+$/g, ""), detail: "" })),
    vibes: [],
    goodFor: [],
    distances: [],
    coordinates: hotel.coordinates ?? { lat: 0, lng: 0 },
    bookingUrl: hotel.bookingUrl,
  };

  const hotelSchema = lodgingSchema({
    path: `/stay/${id}`,
    name: hotel.name,
    description: info?.description,
    images: [hotel.image, ...hotel.gallery],
    streetAddress: hotel.address,
    city: hotel.city,
    country: hotel.country,
    coordinates: hotel.coordinates,
    amenities: info?.amenities,
    priceFrom: rates ? { amount: rates.entryNightly, currency: rates.currency } : undefined,
  });

  // Breadcrumb: Home › [City] › Hotel. Link the city crumb only when it maps to
  // a known destination page.
  const cityKey = resolveDestination(hotel.city);
  const crumbs = [{ name: "Home", path: "/" }];
  if (cityKey && DESTINATIONS[cityKey]) {
    crumbs.push({ name: DESTINATIONS[cityKey].label.split(",")[0], path: `/city/${cityKey}` });
  }
  crumbs.push({ name: hotel.name, path: `/stay/${id}` });

  // "Compare with…" links to this hotel's head-to-head pages (curated hotels only).
  const catalogueHotel = getCatalogueHotelBySourceId(id);
  const comparisons = catalogueHotel ? relatedPairs(catalogueHotel, 6) : [];

  return (
    <div className="min-h-dvh bg-white text-[#222]">
      {/* Structured data — Hotel rich result */}
      <JsonLd data={[hotelSchema, breadcrumbSchema(crumbs)]} />
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-[#EBEBEB] bg-white">
        <div className="mx-auto flex max-w-[1100px] items-center justify-between gap-4 px-6 py-3.5">
          <Link href="/" aria-label="WhataHotel! home" className="shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="What a Hotel" className="h-8 w-auto" />
          </Link>
          <BackButton fallback="/" />
        </div>
      </header>

      <main className="mx-auto max-w-[1100px] px-6 py-6">
        {/* Title */}
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{hotel.name}</h1>
        <p className="mt-1 flex items-center gap-1.5 text-sm text-[#717171]">
          <MapPin className="size-4 text-[#FF385C]" />
          {[hotel.address, hotel.city, hotel.country].filter(Boolean).join(", ")}
        </p>

        {/* Gallery — all real photos, tap any to zoom */}
        <div className="mt-4 grid gap-2 sm:grid-cols-4 sm:grid-rows-2">
          <div className="relative aspect-[16/10] overflow-hidden rounded-2xl bg-[#eee] sm:col-span-2 sm:row-span-2 sm:aspect-auto">
            <ZoomableImage src={hotel.image} seed={hotel.sourceHotelId} alt={hotel.name} sizes="(max-width:640px) 100vw, 550px" />
          </div>
          {gallery.slice(0, 4).map((g, i) => (
            <div key={i} className="relative hidden aspect-[4/3] overflow-hidden rounded-xl bg-[#eee] sm:block">
              <ZoomableImage src={g} fallbackSrc={hotel.image} seed={`${hotel.sourceHotelId}-${i}`} alt={`${hotel.name} photo ${i + 2}`} sizes="270px" />
            </div>
          ))}
        </div>

        <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
          {/* Main — on mobile this comes AFTER the booking card (order-last) so
              rooms + rates are reachable right away; desktop keeps it on the left. */}
          <div className="order-last min-w-0 space-y-8 lg:order-none">
            {/* Luxury travel advisor — knows this hotel + destination inside out */}
            <section>
              <h2 className="mb-2 text-lg font-semibold">Ask your travel advisor</h2>
              <DockedAdvisor hotel={advisorHotel} />
            </section>

            {info?.description && (
              <section>
                <h2 className="mb-2 text-lg font-semibold">About</h2>
                <p className="text-sm leading-relaxed text-[#555]">{info.description}</p>
              </section>
            )}

            {perks.length > 0 && <PerksList perks={perks} />}

            {info?.amenities && info.amenities.length > 0 && (
              <section>
                <h2 className="mb-2 text-lg font-semibold">Amenities</h2>
                <div className="flex flex-wrap gap-2">
                  {info.amenities.slice(0, 24).map((a) => (
                    <span key={a} className="inline-flex items-center gap-1 rounded-full bg-black/[0.04] px-2.5 py-1 text-xs text-[#555]">
                      <Check className="size-3 text-[#FF385C]/80" strokeWidth={2} /> {a}
                    </span>
                  ))}
                </div>
              </section>
            )}

            {info?.restaurants && info.restaurants.length > 0 && (
              <section>
                <h2 className="mb-2 text-lg font-semibold">Dining</h2>
                <ul className="space-y-1.5">
                  {info.restaurants.map((r) => (
                    <li key={r} className="flex gap-2 text-sm text-[#555]">
                      <UtensilsCrossed className="mt-0.5 size-4 shrink-0 text-[#FF385C]/80" strokeWidth={1.5} /> {r}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {info?.roomTypes && info.roomTypes.length > 0 && (
              <section>
                <h2 className="mb-2 text-lg font-semibold">Room &amp; suite types</h2>
                <ul className="grid gap-1.5 sm:grid-cols-2">
                  {info.roomTypes.map((r) => (
                    <li key={r.desc} className="flex gap-2 text-sm text-[#333]">
                      <span className="mt-1.5 size-1 shrink-0 rounded-full bg-[#FF385C]" /> {r.desc}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {info?.attractions && info.attractions.length > 0 && (
              <section>
                <h2 className="mb-2 text-lg font-semibold">Nearby</h2>
                <div className="flex flex-wrap gap-2">
                  {info.attractions.map((a) => (
                    <span key={a} className="inline-flex items-center gap-1 rounded-full bg-black/[0.04] px-2.5 py-1 text-xs text-[#555]">
                      <MapPin className="size-3 text-[#FF385C]/80" strokeWidth={2} /> {a}
                    </span>
                  ))}
                </div>
              </section>
            )}

            {info?.policies && info.policies.length > 0 && (
              <section>
                <h2 className="mb-2 text-lg font-semibold">Good to know</h2>
                <ul className="space-y-1.5">
                  {info.policies.map((p) => (
                    <li key={p} className="text-sm leading-snug text-[#717171]">{p}</li>
                  ))}
                </ul>
              </section>
            )}

            {hotel.coordinates && (
              <section>
                <h2 className="mb-2 text-lg font-semibold">Location</h2>
                <div className="h-72 overflow-hidden rounded-2xl border border-[#EBEBEB]">
                  <CityMap
                    center={[hotel.coordinates.lat, hotel.coordinates.lng]}
                    hotels={[{ id: hotel.sourceHotelId, name: hotel.name, priceLabel: rates ? formatCurrency(rates.entryNightly, rates.currency) : hotel.name, lat: hotel.coordinates.lat, lng: hotel.coordinates.lng }]}
                  />
                </div>
              </section>
            )}

            {comparisons.length > 0 && (
              <section>
                <h2 className="mb-2 text-lg font-semibold">Compare {hotel.name} with…</h2>
                <ul className="grid gap-2 sm:grid-cols-2">
                  {comparisons.map((p) => {
                    const rival = p.a.id === catalogueHotel?.id ? p.b : p.a;
                    return (
                      <li key={p.path}>
                        <Link
                          href={p.path}
                          className="block rounded-xl border border-[#EBEBEB] px-4 py-3 text-sm hover:border-[#FF385C]/40"
                        >
                          <span className="text-[#FF385C]">vs</span> {rival.name}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </div>

          {/* Sidebar — booking card. First on mobile, right column on desktop. */}
          <aside className="order-first min-w-0 lg:order-none lg:sticky lg:top-20 lg:self-start">
            <div className="rounded-2xl border border-[#EBEBEB] bg-white p-5">
              <StayDatePicker checkIn={checkIn} checkOut={checkOut} />

              <StayBooking
                sourceHotelId={hotel.sourceHotelId}
                name={hotel.name}
                city={hotel.city}
                country={hotel.country}
                image={hotel.image}
                checkIn={checkIn}
                checkOut={checkOut}
                nights={nights}
                rooms={roomsForBooking}
              />
              {info?.tax && (
                <p className="mt-3 text-[11px] leading-snug text-[#9a9a9a]">
                  {info.tax.length > 160 ? info.tax.slice(0, 160) + "…" : info.tax}
                </p>
              )}
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}
