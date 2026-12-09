import type { Device } from './types.js';

/**
 * Component manifest (COMPONENT_SPEC §2), reduced to what POC-2 needs: the JSON types a
 * component can bind to, its configuration schema and the devices it supports.
 */
export interface ComponentManifest {
  key: string;
  version: string;
  name: { th: string; en: string };
  /** JSON Schema `type` values (or "geojson-point") the bound field may have. */
  binds: string[];
  configSchema: Record<string, unknown>;
  devices: Device[];
}

const ALL: Device[] = ['desktop', 'tablet', 'mobile'];

export const coreComponents: ComponentManifest[] = [
  { key: 'core.text', version: '1.0.0', name: { th: 'ข้อความ', en: 'Text' }, binds: ['string'], devices: ALL,
    configSchema: { type: 'object', properties: { multiline: { type: 'boolean' }, placeholder: { type: 'string' } }, additionalProperties: false } },
  { key: 'core.number', version: '1.0.0', name: { th: 'ตัวเลข', en: 'Number' }, binds: ['number', 'integer'], devices: ALL,
    configSchema: { type: 'object', properties: { unit: { type: 'string' } }, additionalProperties: false } },
  { key: 'core.date', version: '1.0.0', name: { th: 'วันที่', en: 'Date' }, binds: ['string'], devices: ALL,
    configSchema: { type: 'object', properties: { calendar: { enum: ['buddhist', 'gregorian'] } }, additionalProperties: false } },
  { key: 'core.select', version: '1.0.0', name: { th: 'ตัวเลือก', en: 'Dropdown' }, binds: ['string'], devices: ALL,
    configSchema: { type: 'object', properties: { options: { type: 'array', items: { type: 'object', properties: { value: { type: 'string' }, label: { type: 'string' } }, required: ['value', 'label'] } } }, required: ['options'], additionalProperties: false } },
  { key: 'core.checkbox', version: '1.0.0', name: { th: 'ช่องทำเครื่องหมาย', en: 'Checkbox' }, binds: ['boolean'], devices: ALL,
    configSchema: { type: 'object', additionalProperties: false } },
  { key: 'doc.file', version: '1.0.0', name: { th: 'แนบไฟล์', en: 'File upload' }, binds: ['array'], devices: ALL,
    configSchema: { type: 'object', properties: { accept: { type: 'array', items: { type: 'string' } }, maxSizeMb: { type: 'number' } }, additionalProperties: false } },
  // Drawing on a map is not offered on phones in the MVP (UI_UX_SPEC §4).
  { key: 'eng.map_point', version: '1.0.0', name: { th: 'พิกัดบนแผนที่', en: 'Map point' }, binds: ['geojson-point'], devices: ['desktop', 'tablet'],
    configSchema: { type: 'object', properties: { basemap: { type: 'string' } }, additionalProperties: false } },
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
