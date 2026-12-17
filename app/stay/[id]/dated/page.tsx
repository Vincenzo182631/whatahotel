import type { Metadata } from "next";
import { StayView, stayMetadata } from "../../_shared/stay-view";

/**
 * /stay/<id>?checkIn=&checkOut= (the middleware rewrites dated requests here; the
 * address bar keeps the normal URL). Rendered live, because the rooms and rates
 * depend on the dates. The canonical stays /stay/<id>.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Params = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ checkIn?: string; checkOut?: string }>;
};

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  return stayMetadata((await params).id);
}

export default async function DatedStayPage({ params, searchParams }: Params) {
  const { id } = await params;
  const { checkIn = "", checkOut = "" } = await searchParams;
  return <StayView id={id} checkIn={checkIn} checkOut={checkOut} />;
}
