export type Place = {
  id: string;
  name: string;
  kind: string;
  lat: number;
  lon: number;
};
export type District = {
  simulated: true;
  clock: string;
  locations: Place[];
  edges: { id: string; source: string; target: string; boundary: boolean }[];
  vehicles: { id: string; capacity: number; location: string }[];
  inventory: { water_kits?: number };
  requests: {
    id: string;
    destination: string;
    kits: number;
    priority: number;
  }[];
  version: number;
  statuses: Record<string, string>;
  evidence?: {
    edge_id: string;
    warning: boolean;
    observer: string;
    source: string;
    captured_at: string;
    ingested_at: string;
    reason: string;
  }[];
  reservations: Record<string, { kits: number; truck_id: string }>;
  deliveries: Record<
    string,
    {
      state: string;
      truck_id: string | null;
      location: string | null;
      plans: (Route & { version: number; truck_id: string })[];
      received: number;
    }
  >;
};

export type Route = { minutes: number; edges: string[] };
export async function api<T>(
  token: string,
  path: string,
  body?: object,
): Promise<T> {
  const response = await fetch("/v1/" + path, {
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}
export async function getDistrict(
  token: string,
  command?: object,
): Promise<District> {
  const data = await api<District>(
    token,
    command ? "actions" : "district",
    command,
  );
  if (
    data.simulated !== true ||
    !Array.isArray(data.locations) ||
    !Array.isArray(data.edges) ||
    !Array.isArray(data.vehicles) ||
    !Array.isArray(data.requests) ||
    !data.inventory ||
    (data.inventory.water_kits !== undefined &&
      !Number.isFinite(data.inventory.water_kits)) ||
    !Number.isFinite(Date.parse(data.clock))
  )
    throw new Error("Invalid study");
  return data;
}
