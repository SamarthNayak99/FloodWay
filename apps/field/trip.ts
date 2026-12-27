import type { District, Entry } from "./queue";

export type Request = District["requests"][number];
type Edge = District["edges"][number];

export function place(data: District, id?: string | null) {
  if (!id) return "Unknown location";
  return data.locations?.find((site) => site.id === id)?.name ?? id;
}

export function segmentName(data: District, edge: Edge) {
  if (!edge.source) return edge.id;
  return place(data, edge.source) + " → " + place(data, edge.target);
}

export function searchRoads(data: District, query: string) {
  const needle = query.trim().toLowerCase();
  return data.edges.filter((edge) =>
    (edge.id + " " + segmentName(data, edge)).toLowerCase().includes(needle),
  );
}

export function receiptAmount(value: string, limit: number) {
  if (!/^[0-9]+$/.test(value)) return null;
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount > 0 && amount <= limit
    ? amount
    : null;
}

type Next =
  | { action: "depart" }
  | { action: "position"; target: string }
  | { action: "receipt"; limit: number; followUp: boolean }
  | { action: "outbox" }
  | { action: "wait" };

// The server remains the authority on movement. Never infer arrival from an
// unknown edge, or expose a second receipt after a legacy partial delivery.
export function nextAction(
  data: District,
  order: Request,
  items: Entry[],
): Next {
  const trip = data.deliveries[order.id];
  if (!trip || trip.truck_id !== data.vehicles[0]?.id)
    return { action: "wait" };
  if (
    items.some(
      ({ draft }) =>
        draft.action === "receipt" && draft.request_id === order.id,
    )
  ) {
    return { action: "outbox" };
  }
  if (trip.state === "approved") return { action: "depart" };
  if (trip.state === "dispatched" && trip.remaining.length) {
    const next = data.edges.find((edge) => edge.id === trip.remaining[0]);
    if (next) return { action: "position", target: next.target };
  }
  if (!trip.remaining.length && trip.location === order.destination) {
    if (trip.state === "dispatched")
      return { action: "receipt", limit: order.kits, followUp: false };
    if (
      data.custody_policy === "truck-v1" &&
      trip.state === "partial" &&
      trip.loaded &&
      trip.outstanding &&
      trip.outstanding > 0
    ) {
      return { action: "receipt", limit: trip.outstanding, followUp: true };
    }
  }
  return { action: "wait" };
}

export function exerciseTime(clock: string) {
  const value = Date.parse(clock);
  if (!Number.isFinite(value)) return "Time unavailable";
  // Indian Standard Time is UTC+05:30, independent of the device's time zone.
  const date = new Date(value + 330 * 60_000).toISOString();
  return date.slice(11, 16) + " IST";
}
