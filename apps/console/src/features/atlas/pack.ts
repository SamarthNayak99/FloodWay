const bounds = [76.36, 9.38, 76.46, 9.48];
export const width = 1103,
  height = 1118;
type Source = {
  product_id: string;
  attribution: string;
  license: string;
  captured_at: string;
  available_at?: string | null;
  sha256: string;
};
type Manifest = {
  fixture: boolean;
  operational: false;
  bounds: number[];
  image_crs: string;
  shape: number[];
  before: Source;
  after: Source;
  optical?: Source;
  water: {
    inputs: Source[];
    description: string;
    candidate_pixels: number;
    unknown_pixels: number;
  };
  roads: {
    verified: false;
    description: string;
    latest_element_timestamp?: string;
  };
  route?: { verified: false; length_m: number };
  files: Record<string, string>;
};
export type Pack = {
  info: Manifest;
  before: string;
  after: string;
  optical?: string;
  water: string;
  roads: string;
  route?: string;
};
function validSource(record: Source) {
  return (
    record?.attribution &&
    record.product_id &&
    record.license &&
    /^[a-f0-9]{64}$/.test(record.sha256)
  );
}
function validate(m: Manifest) {
  if (
    m.operational !== false ||
    typeof m.fixture !== "boolean" ||
    m.image_crs !== "EPSG:3857" ||
    JSON.stringify(m.bounds) !== JSON.stringify(bounds) ||
    JSON.stringify(m.shape) !== JSON.stringify([height, width]) ||
    !validSource(m.before) ||
    !validSource(m.after) ||
    m.before.captured_at.slice(0, 10) !== "2018-07-28" ||
    m.after.captured_at.slice(0, 10) !== "2018-08-21" ||
    m.water.inputs.length !== 3 ||
    !m.water.inputs.every(validSource) ||
    m.water.inputs[0].sha256 !== m.before.sha256 ||
    m.water.inputs[1].sha256 !== m.after.sha256 ||
    !m.water.description ||
    !Number.isInteger(m.water.candidate_pixels) ||
    !Number.isInteger(m.water.unknown_pixels) ||
    m.roads.verified !== false ||
    !m.roads.description ||
    (m.route &&
      (m.route.verified !== false ||
        !Number.isFinite(m.route.length_m) ||
        m.route.length_m <= 0)) ||
    (m.optical &&
      (!validSource(m.optical) ||
        m.optical.captured_at.slice(0, 10) !== "2018-01-29"))
  )
    throw Error("Invalid atlas metadata");
}

type Feature = {
  properties: { verified: boolean };
  geometry: { type: string; coordinates: [number, number][] };
};
function geometry(bytes: ArrayBuffer) {
  const collection = JSON.parse(new TextDecoder().decode(bytes));
  if (collection.type !== "FeatureCollection" || !collection.features.length)
    throw Error("No geometry");
  // PNG images were reprojected to EPSG:3857. Use the same Mercator Y for line work.
  const [w, s, e, n] = bounds;
  const y = (lat: number) => Math.asinh(Math.tan((lat * Math.PI) / 180));
  return collection.features
    .map((feature: Feature) => {
      const { type, coordinates } = feature.geometry;
      if (
        type !== "LineString" ||
        feature.properties.verified !== false ||
        coordinates.length < 2
      )
        throw Error("Unexpected geometry");
      return (
        "M" +
        coordinates
          .map(([lon, lat]) => {
            if (
              !Number.isFinite(lon) ||
              !Number.isFinite(lat) ||
              lon < w ||
              lon > e ||
              lat < s ||
              lat > n
            )
              throw Error("Invalid map coordinate");
            return (
              (((lon - w) / (e - w)) * width).toFixed(2) +
              "," +
              (((y(n) - y(lat)) / (y(n) - y(s))) * height).toFixed(2)
            );
          })
          .join("L")
      );
    })
    .join("") as string;
}

export async function loadPack(
  signal: AbortSignal,
  urls: string[],
): Promise<Pack | null> {
  const get = (name: string) =>
    fetch("/atlas-data/" + name, {
      signal,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
    });
  const manifest = await get("manifest.json");
  if (
    manifest.status === 404 ||
    (manifest.ok && manifest.headers.get("content-type")?.includes("text/html"))
  )
    return null;
  if (!manifest.ok) throw Error("Manifest unavailable");
  const info: Manifest = await manifest.json();
  validate(info);
  async function bytes(name: string) {
    const res = await get(name);
    if (!res.ok) throw Error("Layer unavailable");
    const raw = await res.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", raw);
    const hash = Array.from(new Uint8Array(digest), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
    if (hash !== info.files[name]) throw Error("Changed layer");
    return raw;
  }
  async function png(name: string) {
    const data = await bytes(name + ".png");
    signal.throwIfAborted();
    const url = URL.createObjectURL(new Blob([data], { type: "image/png" }));
    urls.push(url);
    const image = new Image();
    image.src = url;
    await image.decode();
    if (image.naturalWidth !== width || image.naturalHeight !== height)
      throw Error("Incorrect layer dimensions");
    return url;
  }
  const [before, after, water, roads, route, optical] = await Promise.all([
    png("before"),
    png("after"),
    png("water"),
    bytes("roads.geojson").then(geometry),
    info.route ? bytes("route.geojson").then(geometry) : undefined,
    info.optical ? png("optical").catch(() => undefined) : undefined,
  ]);
  return { info, before, after, water, roads, route, optical };
}
