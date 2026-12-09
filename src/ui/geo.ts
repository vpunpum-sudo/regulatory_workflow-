import turfArea from '@turf/area';
import turfLength from '@turf/length';

/**
 * Geometry for the map components (COMPONENT_SPEC §5 Engineering): GeoJSON in EPSG:4326,
 * coordinates [longitude, latitude]. Schemas bound coordinates to valid ranges; measurements use
 * Turf (geodesic length and area on the WGS84 sphere).
 */

export type GeometryType = 'point' | 'line' | 'polygon';
export type Position = [number, number];
export type Geometry =
  | { type: 'Point'; coordinates: Position }
  | { type: 'LineString'; coordinates: Position[] }
  | { type: 'Polygon'; coordinates: Position[][] };
export interface Feature { type: 'Feature'; geometry: Geometry; properties: { label?: string } | null }
export interface FeatureCollection { type: 'FeatureCollection'; features: Feature[] }

const position = { type: 'array', items: [{ type: 'number', minimum: -180, maximum: 180 }, { type: 'number', minimum: -90, maximum: 90 }], minItems: 2, maxItems: 2 };

export const pointSchema = () => ({
  'x-kind': 'geojson-point',
  type: 'object',
  properties: { type: { const: 'Point' }, coordinates: position },
  required: ['type', 'coordinates'],
});

const GEOMETRY: Record<GeometryType, Record<string, unknown>> = {
  point: { type: 'object', properties: { type: { const: 'Point' }, coordinates: position }, required: ['type', 'coordinates'] },
  line: { type: 'object', properties: { type: { const: 'LineString' }, coordinates: { type: 'array', items: position, minItems: 2, maxItems: 500 } }, required: ['type', 'coordinates'] },
  polygon: {
    type: 'object',
    properties: { type: { const: 'Polygon' }, coordinates: { type: 'array', items: { type: 'array', items: position, minItems: 4, maxItems: 500 }, minItems: 1, maxItems: 1 } },
    required: ['type', 'coordinates'],
  },
};

/** Schema of a map drawing: a FeatureCollection limited to the allowed geometry types. */
export function featuresSchema(types: GeometryType[] = ['point', 'line', 'polygon'], maxFeatures = 50) {
  return {
    'x-kind': 'geojson-features',
    type: 'object',
    properties: {
      type: { const: 'FeatureCollection' },
      features: {
        type: 'array',
        maxItems: maxFeatures,
        items: {
          type: 'object',
          properties: { type: { const: 'Feature' }, geometry: { anyOf: types.map((t) => GEOMETRY[t]) }, properties: { type: ['object', 'null'] } },
          required: ['type', 'geometry'],
        },
      },
    },
    required: ['type', 'features'],
  };
}

/** Geodesic length of a line in metres. */
export const lengthM = (coords: Position[]) => (coords.length < 2 ? 0 : turfLength({ type: 'LineString', coordinates: coords } as never, { units: 'kilometers' }) * 1000);

/** Geodesic area of a polygon ring in square metres. */
export const areaM2 = (ring: Position[]) => (ring.length < 4 ? 0 : turfArea({ type: 'Polygon', coordinates: [ring] } as never));

export function measure(f: Feature): { kind: GeometryType; lengthM?: number; areaM2?: number; perimeterM?: number } {
  const g = f.geometry;
  if (g.type === 'Point') return { kind: 'point' };
  if (g.type === 'LineString') return { kind: 'line', lengthM: lengthM(g.coordinates) };
  return { kind: 'polygon', areaM2: areaM2(g.coordinates[0]!), perimeterM: lengthM(g.coordinates[0]!) };
}

export function totals(fc: FeatureCollection) {
  let length = 0;
  let area = 0;
  for (const f of fc.features) {
    const m = measure(f);
    length += m.lengthM ?? 0;
    area += m.areaM2 ?? 0;
  }
  return { lengthM: length, areaM2: area };
}

const nf = (n: number, d = 0) => n.toLocaleString('th-TH', { maximumFractionDigits: d, minimumFractionDigits: d });
export const fmtLength = (m: number) => (m >= 1000 ? `${nf(m / 1000, 2)} กม.` : `${nf(m, 1)} ม.`);
export const fmtArea = (m2: number) => (m2 >= 1_600 ? `${nf(m2 / 1_600, 2)} ไร่ (${nf(m2)} ตร.ม.)` : `${nf(m2, 1)} ตร.ม.`);
export const fmtPoint = ([lon, lat]: Position) => `${lat.toFixed(6)}, ${lon.toFixed(6)}`;

/** Parses "lat, lon" (the order people read off a map); null if out of range. */
export function parseLatLon(text: string): Position | null {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return [lon, lat];
}

/** Closes a polygon ring (first point repeated at the end). */
export const closeRing = (pts: Position[]): Position[] => (pts.length && (pts[0]![0] !== pts.at(-1)![0] || pts[0]![1] !== pts.at(-1)![1]) ? [...pts, pts[0]!] : pts);
