import type { Metadata } from "next";
import { StayView, stayMetadata } from "../_shared/stay-view";

/**
 * /stay/<id> with no dates: the hotel itself (photos, perks, dining, map). Built
 * on first visit, then served from Vercel's cache and refreshed in the
 * background at most once an hour. It used to rebuild on every visit, including
 * every crawler hit on the 368 hotel pages.
 *
 * With ?checkIn=&checkOut= the middleware sends the request to ./dated, which
 * renders the same page live with that stay's rooms and rates.
 */
export const revalidate = 3600;
export const maxDuration = 30;
export function generateStaticParams() {
  return []; // build each hotel on demand
}

type Params = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  return stayMetadata((await params).id);
}

export default async function StayPage({ params }: Params) {
  return <StayView id={(await params).id} cached />;
}
