import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Ajv } from 'ajv';
import { areaM2, closeRing, featuresSchema, fmtArea, fmtLength, lengthM, measure, parseLatLon, pointSchema, totals, type FeatureCollection } from '../../src/ui/geo.js';
import { newField, rebuildSchema, type ScreenBody } from '../../src/ui/designer.js';
import { validateScreen, applySubmission } from '../../src/ui/screen.js';
import { ComponentRegistry } from '../../src/ui/registry.js';

const ajv = new Ajv({ strict: false });

test('geodesic length and area match known values', () => {
  // One degree of longitude on the equator ≈ 111.195 km (sphere radius 6371.0088 km).
  assert.ok(Math.abs(lengthM([[0, 0], [1, 0]]) - 111_195) < 50);
  // Bangkok: two points 0.01° apart in latitude ≈ 1.112 km.
  assert.ok(Math.abs(lengthM([[100.5, 13.75], [100.5, 13.76]]) - 1_112) < 5);
  // 0.01° × 0.01° square near Bangkok ≈ 1.112 km × 1.080 km.
  const ring = closeRing([[100.5, 13.75], [100.51, 13.75], [100.51, 13.76], [100.5, 13.76]]);
  assert.equal(ring.length, 5);
  assert.ok(Math.abs(areaM2(ring) - 1_112 * 1_080) / (1_112 * 1_080) < 0.01);
  assert.equal(lengthM([[100, 13]]), 0);
});

test('measure, totals and Thai formatting', () => {
  const fc: FeatureCollection = { type: 'FeatureCollection', features: [
    { type: 'Feature', properties: null, geometry: { type: 'Point', coordinates: [100.5, 13.75] } },
    { type: 'Feature', properties: null, geometry: { type: 'LineString', coordinates: [[100.5, 13.75], [100.5, 13.76]] } },
    { type: 'Feature', properties: null, geometry: { type: 'Polygon', coordinates: [closeRing([[100.5, 13.75], [100.51, 13.75], [100.51, 13.76]])] } },
  ] };
  assert.equal(measure(fc.features[0]!).kind, 'point');
  const t = totals(fc);
  assert.ok(t.lengthM > 1_100 && t.areaM2 > 500_000);
  assert.equal(fmtLength(350), '350.0 ม.');
  assert.equal(fmtLength(13_350), '13.35 กม.');
  assert.equal(fmtArea(800), '800.0 ตร.ม.');
  assert.match(fmtArea(16_000), /^10\.00 ไร่/);
});

test('coordinates typed as "lat, lon" become [lon, lat]; out of range is refused', () => {
  assert.deepEqual(parseLatLon('13.7563, 100.5018'), [100.5018, 13.7563]);
  assert.deepEqual(parseLatLon(' -33.9 151.2 '), [151.2, -33.9]);
  assert.equal(parseLatLon('100.5, 13.7'), null);
  assert.equal(parseLatLon('abc'), null);
});

test('schemas accept valid GeoJSON and refuse bad coordinates and disallowed geometry', () => {
  assert.ok(ajv.validate(pointSchema(), { type: 'Point', coordinates: [100.5, 13.7] }));
  assert.ok(!ajv.validate(pointSchema(), { type: 'Point', coordinates: [200, 13.7] }));
  const linesOnly = featuresSchema(['line'], 2);
  const line = { type: 'Feature', properties: null, geometry: { type: 'LineString', coordinates: [[100.5, 13.7], [100.6, 13.8]] } };
  assert.ok(ajv.validate(linesOnly, { type: 'FeatureCollection', features: [line] }));
  assert.ok(!ajv.validate(linesOnly, { type: 'FeatureCollection', features: [{ ...line, geometry: { type: 'Point', coordinates: [100.5, 13.7] } }] }), 'points not allowed');
  assert.ok(!ajv.validate(linesOnly, { type: 'FeatureCollection', features: [line, line, line] }), 'maxFeatures');
  assert.ok(!ajv.validate(linesOnly, { type: 'FeatureCollection', features: [{ ...line, geometry: { type: 'LineString', coordinates: [[100.5, 95]] } }] }), 'latitude range and 2 points');
});

test('a designed map field validates on the screen and gates submissions', () => {
  let body: ScreenBody = { nodeId: 'd_survey', dataSchema: { type: 'object', properties: {} }, fields: [], actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_d'] }] };
  body = { ...body, fields: [{ ...newField(body, 'eng.map_draw', 'แนวสาย', ['team_d']), config: { geometryTypes: ['line'] } }, newField({ ...body, fields: [{ path: 'd_survey.field_1' } as never] }, 'eng.map_point', 'จุด', ['team_d'])] };
  body = { ...body, dataSchema: rebuildSchema(body) };
  const screen = { ...body, key: 's', version: 1 };
  assert.doesNotThrow(() => validateScreen(screen, new ComponentRegistry()));
  const ok = applySubmission(screen, 'team_d', {}, { d_survey: {
    field_1: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: null, geometry: { type: 'LineString', coordinates: [[100.5, 13.7], [100.6, 13.8]] } }] },
    field_2: { type: 'Point', coordinates: [100.5, 13.7] },
  } });
  assert.ok(ok.ok, JSON.stringify(ok));
  const bad = applySubmission(screen, 'team_d', {}, { d_survey: { field_1: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: null, geometry: { type: 'Point', coordinates: [100.5, 13.7] } }] } } });
  assert.ok(!bad.ok);
});
