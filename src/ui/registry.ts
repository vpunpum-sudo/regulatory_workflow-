import type { Device } from './types.js';

/**
 * Component manifest (COMPONENT_SPEC §2), reduced to what POC-2 needs: the JSON types a
 * component can bind to, its configuration schema and the devices it supports.
 */
export interface ComponentManifest {
  key: string;
  version: string;
  name: { th: string; en: string };
  /** JSON Schema `type` values (or the `x-kind` "geojson-point" / "geojson-features") the bound field may have. */
  binds: string[];
  configSchema: Record<string, unknown>;
  devices: Device[];
}

const ALL: Device[] = ['desktop', 'tablet', 'mobile'];

export const coreComponents: ComponentManifest[] = [
  { key: 'core.text', version: '1.0.0', name: { th: 'ข้อความ', en: 'Text' }, binds: ['string'], devices: ALL,
    configSchema: { type: 'object', properties: { multiline: { type: 'boolean' }, placeholder: { type: 'string' }, maxLength: { type: 'integer', minimum: 1 } }, additionalProperties: false } },
  { key: 'core.number', version: '1.0.0', name: { th: 'ตัวเลข', en: 'Number' }, binds: ['number', 'integer'], devices: ALL,
    configSchema: { type: 'object', properties: { unit: { type: 'string' }, min: { type: 'number' }, max: { type: 'number' }, step: { type: 'number' } }, additionalProperties: false } },
  { key: 'core.date', version: '1.0.0', name: { th: 'วันที่', en: 'Date' }, binds: ['string'], devices: ALL,
    configSchema: { type: 'object', properties: { calendar: { enum: ['buddhist', 'gregorian'] }, min: { type: 'string', format: 'date' }, max: { type: 'string', format: 'date' } }, additionalProperties: false } },
  { key: 'core.select', version: '1.0.0', name: { th: 'ตัวเลือก', en: 'Dropdown' }, binds: ['string'], devices: ALL,
    configSchema: { type: 'object', properties: { options: { type: 'array', items: { type: 'object', properties: { value: { type: 'string' }, label: { type: 'string' } }, required: ['value', 'label'] } } }, required: ['options'], additionalProperties: false } },
  { key: 'core.radio', version: '1.0.0', name: { th: 'ตัวเลือกแบบปุ่มกลม', en: 'Radio' }, binds: ['string'], devices: ALL,
    configSchema: { type: 'object', properties: { options: { type: 'array', items: { type: 'object', properties: { value: { type: 'string' }, label: { type: 'string' } }, required: ['value', 'label'] } }, inline: { type: 'boolean' } }, required: ['options'], additionalProperties: false } },
  { key: 'core.table', version: '1.0.0', name: { th: 'ตาราง', en: 'Table' }, binds: ['array'], devices: ALL,
    configSchema: { type: 'object', properties: {
      columns: { type: 'array', minItems: 1, items: { type: 'object', properties: { key: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' }, label: { type: 'string' }, type: { enum: ['text', 'number'] } }, required: ['key', 'label'], additionalProperties: false } },
      minRows: { type: 'integer', minimum: 0 }, maxRows: { type: 'integer', minimum: 1, maximum: 500 },
    }, required: ['columns'], additionalProperties: false } },
  { key: 'core.computed', version: '1.0.0', name: { th: 'ช่องคำนวณ', en: 'Computed field' }, binds: ['number', 'string', 'boolean'], devices: ALL,
    configSchema: { type: 'object', properties: { expression: { type: 'object' }, decimals: { type: 'integer', minimum: 0, maximum: 6 }, unit: { type: 'string' } }, required: ['expression'], additionalProperties: false } },
  { key: 'core.checkbox', version: '1.0.0', name: { th: 'ช่องทำเครื่องหมาย', en: 'Checkbox' }, binds: ['boolean'], devices: ALL,
    configSchema: { type: 'object', additionalProperties: false } },
  { key: 'doc.file', version: '1.0.0', name: { th: 'แนบไฟล์', en: 'File upload' }, binds: ['array'], devices: ALL,
    configSchema: { type: 'object', properties: { accept: { type: 'array', items: { type: 'string' } }, maxSizeMb: { type: 'number' } }, additionalProperties: false } },
  // Drawing on a map is not offered on phones in the MVP (UI_UX_SPEC §4).
  { key: 'eng.map_point', version: '1.1.0', name: { th: 'พิกัดบนแผนที่', en: 'Map point' }, binds: ['geojson-point'], devices: ['desktop', 'tablet'],
    configSchema: { type: 'object', properties: { basemap: { enum: ['osm', 'none'] } }, additionalProperties: false } },
  { key: 'eng.map_draw', version: '1.0.0', name: { th: 'วาดบนแผนที่ (จุด/เส้น/รูปปิด)', en: 'Map drawing' }, binds: ['geojson-features'], devices: ['desktop', 'tablet'],
    configSchema: { type: 'object', properties: {
      geometryTypes: { type: 'array', items: { enum: ['point', 'line', 'polygon'] }, uniqueItems: true },
      maxFeatures: { type: 'integer', minimum: 1, maximum: 200 },
      basemap: { enum: ['osm', 'none'] },
    }, additionalProperties: false } },
];

export class ComponentRegistry {
  private readonly byKey = new Map<string, ComponentManifest>();
  constructor(components: ComponentManifest[] = coreComponents) {
    for (const c of components) this.register(c);
  }
  /** Adding a component never touches the engine or existing screens (Scenario E). */
  register(c: ComponentManifest): void {
    if (this.byKey.has(c.key)) throw new Error(`component ${c.key} is already registered`);
    this.byKey.set(c.key, c);
  }
  get(key: string): ComponentManifest | undefined {
    return this.byKey.get(key);
  }
}
