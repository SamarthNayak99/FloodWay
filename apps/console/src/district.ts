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
  custody_policy?: string;
  locations: Place[];
  edges: {
    id: string;
    source: string;
    target: string;
    boundary: boolean;
    minutes?: number;
    bridge?: boolean;
  }[];
  vehicles: { id: string; capacity: number; location: string }[];
  inventory: { water_kits?: number };
  requests: {
    id: string;
    destination: string;
    kits: number;
    priority: number;
    followup_of?: string;
  }[];
  version: number;
  statuses: Record<string, string>;
  evidence?: {
    edge_id: string;
    action?: string;
    expires_at?: string | null;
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
      outstanding?: number;
      remaining?: string[];
      loaded?: boolean;
      followup_id?: string;
    }
  >;
};

export type Route = { minutes: number; edges: string[] };
export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly reason?: string,
  ) {
    super(String(status));
  }
}
export async function api<T>(
  token: string,
  path: string,
  body?: object,
  signal?: AbortSignal,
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
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(12000)])
      : AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new RequestError(response.status, detail?.reason);
  }
  return response.json();
}
export async function getDistrict(
  token: string,
  command?: object,
  signal?: AbortSignal,
  endpoint?: string,
): Promise<District> {
  const data = await api<District>(
    token,
    endpoint ?? (command ? "actions" : "district"),
    command,
    signal,
  );
  if (
    data.simulated !== true ||
    !Number.isSafeInteger(data.version) ||
    data.version < 1 ||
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
