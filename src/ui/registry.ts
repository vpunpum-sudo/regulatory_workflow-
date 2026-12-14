import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';
import type { Device } from './types.js';

/**
 * Component manifest: the standard contract of COMPONENT_SPEC §2 for UI components. It covers
 * the ten topics of the brief: input/output schema (`binds`, `outputSchema`), configuration
 * schema, validation, permissions, version, compatibility, lifecycle, errors and security.
 * Each manifest also carries `examples`, used by the contract tests (src/ui/contract.ts).
 */
export interface ComponentManifest {
  key: string;
  /** SemVer. Patch: bug fix, same schemas. Minor: backward-compatible config/output. Major: schema change. */
  version: string;
  name: { th: string; en: string };
  kind: 'ui';
  category: 'basic' | 'document' | 'engineering' | 'extension';
  /** JSON Schema `type` values (or the `x-kind` "geojson-point" / "geojson-features" / "static") the bound field may have. */
  binds: string[];
  configSchema: Record<string, unknown>;
  /**
   * JSON Schema of the value the component writes. Core components derive it from their
   * configuration (schemaForComponent in designer.ts); an extension must declare it.
   */
  outputSchema?: Record<string, unknown>;
  /** Named checks the component applies on the client; the server always re-validates against the data schema. */
  validation: { rules: string[] };
  permissions: { requires: Array<'field.read' | 'field.write' | 'file.upload' | 'file.read'>; dataClassMax: 'public' | 'internal' | 'confidential' | 'restricted' };
  compatibility: { platform: string; renderer: string; devices: Device[] };
  lifecycle: { status: 'registered' | 'validated' | 'published' | 'deprecated' | 'retired'; deprecatedAt: string | null; replacement: string | null };
  errors: Array<{ code: string; recoverable: boolean; userMessage: { th: string; en: string } }>;
  security: { network: string[]; secrets: string[]; sandbox: 'first-party' | 'iframe' };
  events: Array<'change' | 'validate' | 'upload' | 'draw'>;
  /** Contract-test data: a valid configuration, values the component may write, and values it must not. */
  examples: { config: Record<string, unknown>; valid: unknown[]; invalid: unknown[] };
}

/** JSON Schema of a manifest. `register` checks every component against it. */
export const manifestSchema = {
  type: 'object',
  required: ['key', 'version', 'name', 'kind', 'category', 'binds', 'configSchema', 'validation', 'permissions', 'compatibility', 'lifecycle', 'errors', 'security', 'events', 'examples'],
  additionalProperties: false,
  properties: {
    key: { type: 'string', pattern: '^(core|doc|eng|ext)\\.[a-z][a-z0-9_]{0,62}$' },
    version: { type: 'string', pattern: '^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)$' },
    name: { type: 'object', required: ['th', 'en'], additionalProperties: false, properties: { th: { type: 'string', minLength: 1 }, en: { type: 'string', minLength: 1 } } },
    kind: { const: 'ui' },
    category: { enum: ['basic', 'document', 'engineering', 'extension'] },
    binds: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: ['string', 'number', 'integer', 'boolean', 'array', 'object', 'geojson-point', 'geojson-features', 'static'] } },
    configSchema: { type: 'object', required: ['type'], properties: { type: { const: 'object' } } },
    outputSchema: { type: 'object' },
    validation: { type: 'object', required: ['rules'], additionalProperties: false, properties: { rules: { type: 'array', items: { type: 'string', pattern: '^[a-z][a-zA-Z0-9_.]*$' } } } },
    permissions: {
      type: 'object', required: ['requires', 'dataClassMax'], additionalProperties: false,
      properties: {
        requires: { type: 'array', uniqueItems: true, items: { enum: ['field.read', 'field.write', 'file.upload', 'file.read'] } },
        dataClassMax: { enum: ['public', 'internal', 'confidential', 'restricted'] },
      },
    },
    compatibility: {
      type: 'object', required: ['platform', 'renderer', 'devices'], additionalProperties: false,
      properties: {
        platform: { type: 'string', minLength: 1 }, renderer: { type: 'string', minLength: 1 },
        devices: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: ['desktop', 'tablet', 'mobile'] } },
      },
    },
    lifecycle: {
      type: 'object', required: ['status', 'deprecatedAt', 'replacement'], additionalProperties: false,
      properties: {
        status: { enum: ['registered', 'validated', 'published', 'deprecated', 'retired'] },
        deprecatedAt: { type: ['string', 'null'], format: 'date' },
        replacement: { type: ['string', 'null'] },
      },
    },
    errors: {
      type: 'array',
      items: {
        type: 'object', required: ['code', 'recoverable', 'userMessage'], additionalProperties: false,
        properties: {
          code: { type: 'string', pattern: '^[A-Z][A-Z0-9_]*$' }, recoverable: { type: 'boolean' },
          userMessage: { type: 'object', required: ['th', 'en'], additionalProperties: false, properties: { th: { type: 'string' }, en: { type: 'string' } } },
        },
      },
    },
    security: {
      type: 'object', required: ['network', 'secrets', 'sandbox'], additionalProperties: false,
      properties: {
        network: { type: 'array', items: { type: 'string' } },
        secrets: { type: 'array', items: { type: 'string' } },
        sandbox: { enum: ['first-party', 'iframe'] },
      },
    },
    events: { type: 'array', uniqueItems: true, items: { enum: ['change', 'validate', 'upload', 'draw'] } },
    examples: {
      type: 'object', required: ['config', 'valid', 'invalid'], additionalProperties: false,
      properties: { config: { type: 'object' }, valid: { type: 'array', minItems: 1 }, invalid: { type: 'array', minItems: 1 } },
    },
  },
} as const;

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats.default(ajv);
ajv.addKeyword({ keyword: 'x-kind', schemaType: 'string' });
const checkManifest = ajv.compile(manifestSchema);

// ---------------------------------------------------------------- core components

const ALL: Device[] = ['desktop', 'tablet', 'mobile'];
const LARGE: Device[] = ['desktop', 'tablet'];
type Core = Pick<ComponentManifest, 'key' | 'version' | 'name' | 'category' | 'binds' | 'configSchema' | 'examples'>
  & Partial<Omit<ComponentManifest, 'compatibility'>> & { devices?: Device[] };

/** Defaults shared by the first-party components; each entry states only what differs. */
function core(c: Core): ComponentManifest {
  const { devices = ALL, ...rest } = c;
  return {
    kind: 'ui',
    validation: { rules: [] },
    permissions: { requires: ['field.read', 'field.write'], dataClassMax: 'confidential' },
    lifecycle: { status: 'published', deprecatedAt: null, replacement: null },
    errors: [],
    security: { network: [], secrets: [], sandbox: 'first-party' },
    events: ['change', 'validate'],
    ...rest,
    compatibility: { platform: '>=1.0 <2.0', renderer: '>=1.0', devices },
  };
}

const optionsSchema = { type: 'array', items: { type: 'object', properties: { value: { type: 'string' }, label: { type: 'string' } }, required: ['value', 'label'] } };
/** Key of a Reference Dataset whose current records become the options (Phase 4). */
// Strict Ajv wants each branch to name the properties it requires.
const optionsOrReference = [{ properties: { options: {} }, required: ['options'] }, { properties: { reference: {} }, required: ['reference'] }];
const referenceSchema = { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' };
const yesNo = { options: [{ value: 'yes', label: 'ใช่' }, { value: 'no', label: 'ไม่ใช่' }] };
const point = (lon: number, lat: number) => ({ type: 'Point', coordinates: [lon, lat] });
const fc = (...geometries: unknown[]) => ({ type: 'FeatureCollection', features: geometries.map((geometry) => ({ type: 'Feature', geometry, properties: null })) });
const BASEMAP_UNAVAILABLE = { code: 'BASEMAP_UNAVAILABLE', recoverable: true, userMessage: { th: 'ไม่สามารถโหลดแผนที่ได้ ยังกรอกพิกัดเป็นตัวเลขได้', en: 'The map could not be loaded; coordinates can still be typed.' } };
// Dev/Test basemap. The production tile service is still to be decided (docs/phase3/03-map-components.md).
const DEV_TILES = ['tile.openstreetmap.org'];

export const coreComponents: ComponentManifest[] = [
  // 1.1.0: minLength and pattern (backward-compatible config).
  core({ key: 'core.text', version: '1.1.0', name: { th: 'ข้อความ', en: 'Text' }, category: 'basic', binds: ['string'],
    configSchema: { type: 'object', properties: {
      multiline: { type: 'boolean' }, placeholder: { type: 'string' },
      minLength: { type: 'integer', minimum: 0 }, maxLength: { type: 'integer', minimum: 1 }, pattern: { type: 'string', format: 'regex' },
    }, additionalProperties: false },
    validation: { rules: ['required', 'minLength', 'maxLength', 'pattern'] },
    examples: { config: { minLength: 2, maxLength: 20, pattern: '^[^<>]*$' }, valid: ['ถนนพหลโยธิน', 'ab'], invalid: [12, null, 'ก', 'a<b>', 'x'.repeat(21)] } }),
  // Multi-line text (notes, reasons, addresses). Same value as core.text; shown as a resizable box.
  core({ key: 'core.textarea', version: '1.0.0', name: { th: 'ข้อความหลายบรรทัด', en: 'Multi-line text' }, category: 'basic', binds: ['string'],
    configSchema: { type: 'object', properties: {
      rows: { type: 'integer', minimum: 2, maximum: 20 }, placeholder: { type: 'string' },
      minLength: { type: 'integer', minimum: 0 }, maxLength: { type: 'integer', minimum: 1 },
    }, additionalProperties: false },
    validation: { rules: ['required', 'minLength', 'maxLength'] },
    examples: { config: { rows: 4, maxLength: 50 }, valid: ['บรรทัดที่ 1\nบรรทัดที่ 2', 'ok'], invalid: [12, null, 'x'.repeat(51)] } }),
  // Formatted inputs: the browser and the server apply the same rules (src/ui/formats.ts).
  core({ key: 'core.email', version: '1.0.0', name: { th: 'อีเมล', en: 'Email' }, category: 'basic', binds: ['string'],
    configSchema: { type: 'object', properties: { placeholder: { type: 'string' } }, additionalProperties: false },
    validation: { rules: ['required', 'format.email'] },
    examples: { config: {}, valid: ['somchai@example.go.th'], invalid: ['somchai', 'a@b', 12, null] } }),
  core({ key: 'core.phone', version: '1.0.0', name: { th: 'เบอร์โทรศัพท์', en: 'Phone number' }, category: 'basic', binds: ['string'],
    configSchema: { type: 'object', properties: { placeholder: { type: 'string' } }, additionalProperties: false },
    validation: { rules: ['required', 'format.phone'] },
    examples: { config: {}, valid: ['0812345678', '021234567', '+66812345678'], invalid: ['081-234-5678', '12345', '0812345678901', 812345678, null] } }),
  core({ key: 'core.url', version: '1.0.0', name: { th: 'ลิงก์เว็บไซต์ (URL)', en: 'Web link (URL)' }, category: 'basic', binds: ['string'],
    configSchema: { type: 'object', properties: { placeholder: { type: 'string' } }, additionalProperties: false },
    validation: { rules: ['required', 'format.url'] },
    examples: { config: {}, valid: ['https://example.go.th/path?q=1', 'http://example.com'], invalid: ['example.com', 'javascript:alert(1)', 'ftp://example.com', 12] } }),
  core({ key: 'core.national_id', version: '1.0.0', name: { th: 'เลขบัตรประชาชน', en: 'National ID' }, category: 'basic', binds: ['string'],
    configSchema: { type: 'object', properties: {}, additionalProperties: false },
    validation: { rules: ['required', 'format.thaiNationalId'] },
    // Personal data: the designer warns to limit access (dictionary classification).
    permissions: { requires: ['field.read', 'field.write'], dataClassMax: 'restricted' },
    examples: { config: {}, valid: ['1101700230678'], invalid: ['1101700230679', '110170023067', '1-1017-00230-67-3', 1101700230678, null] } }),
  core({ key: 'core.number', version: '1.0.0', name: { th: 'ตัวเลข', en: 'Number' }, category: 'basic', binds: ['number', 'integer'],
    configSchema: { type: 'object', properties: { unit: { type: 'string' }, min: { type: 'number' }, max: { type: 'number' }, step: { type: 'number' } }, additionalProperties: false },
    validation: { rules: ['required', 'number', 'min', 'max'] },
    examples: { config: { unit: 'เมตร', min: 0, max: 5000 }, valid: [0, 12.5, 1500], invalid: ['12', null, [1], -1, 5001] } }),
  core({ key: 'core.date', version: '1.0.0', name: { th: 'วันที่', en: 'Date' }, category: 'basic', binds: ['string'],
    configSchema: { type: 'object', properties: { calendar: { enum: ['buddhist', 'gregorian'] }, min: { type: 'string', format: 'date' }, max: { type: 'string', format: 'date' } }, additionalProperties: false },
    validation: { rules: ['required', 'date.iso'] },
    examples: { config: { calendar: 'buddhist' }, valid: ['2026-12-31', '2027-01-01'], invalid: ['31/12/2569', '2026-13-01', 20261231] } }),
  // Date and time of day, stored as ISO 8601 with the Thai offset (+07:00), shown in Thai time.
  core({ key: 'core.datetime', version: '1.0.0', name: { th: 'วันที่และเวลา', en: 'Date and time' }, category: 'basic', binds: ['string'],
    configSchema: { type: 'object', properties: { calendar: { enum: ['buddhist', 'gregorian'] } }, additionalProperties: false },
    validation: { rules: ['required', 'datetime.iso'] },
    examples: { config: { calendar: 'buddhist' }, valid: ['2026-12-31T09:30:00+07:00', '2027-01-01T00:00:00Z'], invalid: ['2026-12-31', '31/12/2569 09:30', '2026-12-31T25:00:00+07:00', 20261231] } }),
  // 1.1.0: options may come from a Reference Dataset (config.reference) instead of a fixed list.
  core({ key: 'core.select', version: '1.1.0', name: { th: 'ตัวเลือก', en: 'Dropdown' }, category: 'basic', binds: ['string'],
    configSchema: { type: 'object', properties: { options: optionsSchema, reference: referenceSchema }, anyOf: optionsOrReference, additionalProperties: false },
    validation: { rules: ['required', 'enum'] },
    examples: { config: yesNo, valid: ['yes', 'no'], invalid: ['maybe', 1] } }),
  // Several choices from a list (checkbox group); options fixed or from a Reference Dataset, like core.select.
  core({ key: 'core.multiselect', version: '1.0.0', name: { th: 'เลือกได้หลายข้อ', en: 'Multi-select' }, category: 'basic', binds: ['array'],
    configSchema: { type: 'object', properties: {
      options: optionsSchema, reference: referenceSchema, inline: { type: 'boolean' },
      minSelected: { type: 'integer', minimum: 0 }, maxSelected: { type: 'integer', minimum: 1 },
    }, anyOf: optionsOrReference, additionalProperties: false },
    validation: { rules: ['required', 'enum', 'minSelected', 'maxSelected'] },
    examples: { config: { ...yesNo, maxSelected: 2 }, valid: [[], ['yes'], ['yes', 'no']], invalid: [['maybe'], 'yes', ['yes', 'yes'], [1]] } }),
  core({ key: 'core.radio', version: '1.1.0', name: { th: 'ตัวเลือกแบบปุ่มกลม', en: 'Radio' }, category: 'basic', binds: ['string'],
    configSchema: { type: 'object', properties: { options: optionsSchema, reference: referenceSchema, inline: { type: 'boolean' } }, anyOf: optionsOrReference, additionalProperties: false },
    validation: { rules: ['required', 'enum'] },
    examples: { config: { ...yesNo, inline: true }, valid: ['yes', 'no'], invalid: ['maybe', false] } }),
  // 1.1.0: number columns take min / max. 1.2.0: searchable (a search box that filters the rows on screen).
  // 1.3.0: repeating group: column types date / select / checkbox, required columns, display as cards.
  core({ key: 'core.table', version: '1.3.0', name: { th: 'ตาราง', en: 'Table' }, category: 'basic', binds: ['array'],
    configSchema: { type: 'object', properties: {
      columns: { type: 'array', minItems: 1, items: { type: 'object', properties: { key: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' }, label: { type: 'string' }, type: { enum: ['text', 'number', 'date', 'select', 'checkbox'] }, min: { type: 'number' }, max: { type: 'number' }, required: { type: 'boolean' }, options: optionsSchema }, required: ['key', 'label'], additionalProperties: false } },
      minRows: { type: 'integer', minimum: 0 }, maxRows: { type: 'integer', minimum: 1, maximum: 500 },
      searchable: { type: 'boolean' }, display: { enum: ['table', 'cards'] },
    }, required: ['columns'], additionalProperties: false },
    validation: { rules: ['minRows', 'maxRows', 'number'] },
    examples: {
      config: { columns: [{ key: 'item', label: 'รายการ', type: 'text' }, { key: 'qty', label: 'จำนวน', type: 'number', min: 0 }], minRows: 1, maxRows: 3 },
      valid: [[{ item: 'สายไฟ', qty: 2 }], [{ item: 'ตู้' }, { qty: 1 }]],
      invalid: [[], [{ item: 'สายไฟ', qty: 'สอง' }], [{ qty: -1 }], [{ other: 1 }], [{}, {}, {}, {}]],
    } }),
  core({ key: 'core.computed', version: '1.0.0', name: { th: 'ช่องคำนวณ', en: 'Computed field' }, category: 'basic', binds: ['number', 'string', 'boolean'],
    configSchema: { type: 'object', properties: { expression: { type: 'object' }, decimals: { type: 'integer', minimum: 0, maximum: 6 }, unit: { type: 'string' } }, required: ['expression'], additionalProperties: false },
    // Read-only: the server computes the value; a submitted value is rejected.
    permissions: { requires: ['field.read'], dataClassMax: 'confidential' },
    events: [],
    examples: { config: { expression: { '*': [2, 3] }, decimals: 2 }, valid: [6, 0.5], invalid: ['6'] } }),
  // Bar chart of a table on the screen (config.source): read-only, never stored.
  core({ key: 'core.chart', version: '1.0.0', name: { th: 'กราฟแท่ง', en: 'Bar chart' }, category: 'basic', binds: ['array'],
    configSchema: { type: 'object', properties: {
      source: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}(\\.[a-z][a-z0-9_]{0,62}){1,3}$' },
      category: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' },
      value: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' },
      unit: { type: 'string' },
    }, required: ['source', 'category', 'value'], additionalProperties: false },
    permissions: { requires: ['field.read'], dataClassMax: 'confidential' },
    events: [],
    examples: { config: { source: 'n.items', category: 'item', value: 'qty', unit: 'ชิ้น' }, valid: [[{ item: 'สายไฟ', qty: 2 }], []], invalid: ['สายไฟ', { item: 'สายไฟ' }] } }),
  // Team chosen from the teams of the organisation; stores the team key. (A user picker is not offered: there is no user directory API.)
  core({ key: 'core.team_picker', version: '1.0.0', name: { th: 'เลือกทีม', en: 'Team picker' }, category: 'basic', binds: ['string'],
    configSchema: { type: 'object', additionalProperties: false },
    validation: { rules: ['required', 'team.key'] },
    examples: { config: {}, valid: ['licensing', 'team_a'], invalid: ['Licensing', 'a b', 12, null] } }),
  // Hand-drawn signature, stored as a small PNG data URL.
  core({ key: 'core.signature', version: '1.0.0', name: { th: 'ลายเซ็น', en: 'Signature' }, category: 'basic', binds: ['string'], devices: ALL,
    configSchema: { type: 'object', properties: { height: { type: 'integer', minimum: 80, maximum: 400 } }, additionalProperties: false },
    validation: { rules: ['required', 'signature.png'] },
    errors: [{ code: 'SIGNATURE_TOO_LARGE', recoverable: true, userMessage: { th: 'ลายเซ็นใหญ่เกินไป ลองเซ็นใหม่ให้เล็กลง', en: 'The signature is too large; sign again smaller.' } }],
    examples: { config: { height: 120 }, valid: ['data:image/png;base64,iVBORw0KGgo='], invalid: ['data:text/html;base64,PGI+', 'https://x.test/a.png', 12, null] } }),
  // Layout-only components: they show text or structure, hold no data and are never submitted.
  // Their schema node is `{ type: 'null', 'x-kind': 'static' }`; the label is the text shown.
  core({ key: 'core.heading', version: '1.0.0', name: { th: 'หัวข้อ', en: 'Heading' }, category: 'basic', binds: ['static'],
    configSchema: { type: 'object', properties: { size: { enum: ['small', 'medium', 'large'] } }, additionalProperties: false },
    permissions: { requires: ['field.read'], dataClassMax: 'public' }, events: [],
    examples: { config: { size: 'large' }, valid: [null], invalid: ['x', 1] } }),
  core({ key: 'core.divider', version: '1.0.0', name: { th: 'เส้นคั่น', en: 'Divider' }, category: 'basic', binds: ['static'],
    configSchema: { type: 'object', additionalProperties: false },
    permissions: { requires: ['field.read'], dataClassMax: 'public' }, events: [],
    examples: { config: {}, valid: [null], invalid: ['x', 1] } }),
  core({ key: 'core.help', version: '1.0.0', name: { th: 'ข้อความอธิบาย', en: 'Help text' }, category: 'basic', binds: ['static'],
    configSchema: { type: 'object', properties: { tone: { enum: ['info', 'warning'] } }, additionalProperties: false },
    permissions: { requires: ['field.read'], dataClassMax: 'public' }, events: [],
    examples: { config: { tone: 'warning' }, valid: [null], invalid: ['x', 1] } }),
  // Groups the fields after it, up to the next section, in a box that can be collapsed.
  // Picture from a web address (https only), with a text alternative.
  core({ key: 'core.image', version: '1.0.0', name: { th: 'รูปภาพ', en: 'Image' }, category: 'basic', binds: ['static'],
    configSchema: { type: 'object', properties: { url: { type: 'string', pattern: '^https://[^\\s]+$' }, alt: { type: 'string' }, maxHeight: { type: 'integer', minimum: 40, maximum: 800 } }, additionalProperties: false },
    permissions: { requires: ['field.read'], dataClassMax: 'public' }, events: [],
    security: { network: ['*'], secrets: [], sandbox: 'first-party' },
    examples: { config: { url: 'https://example.go.th/a.png', alt: 'แผนผัง' }, valid: [null], invalid: ['x', 1] } }),
  core({ key: 'core.section', version: '1.0.0', name: { th: 'กลุ่มที่ย่อได้', en: 'Collapsible section' }, category: 'basic', binds: ['static'],
    configSchema: { type: 'object', properties: { collapsible: { type: 'boolean' }, collapsed: { type: 'boolean' } }, additionalProperties: false },
    permissions: { requires: ['field.read'], dataClassMax: 'public' }, events: [],
    examples: { config: { collapsible: true, collapsed: true }, valid: [null], invalid: ['x', 1] } }),
  core({ key: 'core.checkbox', version: '1.0.0', name: { th: 'ช่องทำเครื่องหมาย', en: 'Checkbox' }, category: 'basic', binds: ['boolean'],
    configSchema: { type: 'object', additionalProperties: false },
    examples: { config: {}, valid: [true, false], invalid: ['true', 1] } }),
  // 1.1.0: versions (upload a new version of a file; earlier versions stay readable).
  core({ key: 'doc.file', version: '1.1.0', name: { th: 'แนบไฟล์', en: 'File upload' }, category: 'document', binds: ['array'],
    configSchema: { type: 'object', properties: { accept: { type: 'array', items: { type: 'string' } }, maxSizeMb: { type: 'number' }, versions: { type: 'boolean' } }, additionalProperties: false },
    validation: { rules: ['file.type', 'file.size', 'file.owner'] },
    permissions: { requires: ['field.read', 'field.write', 'file.upload', 'file.read'], dataClassMax: 'confidential' },
    errors: [
      { code: 'FILE_TYPE_NOT_ALLOWED', recoverable: true, userMessage: { th: 'ชนิดไฟล์นี้ไม่รองรับ (PDF, PNG, JPEG, WebP)', en: 'This file type is not allowed (PDF, PNG, JPEG, WebP).' } },
      { code: 'FILE_TOO_LARGE', recoverable: true, userMessage: { th: 'ไฟล์ใหญ่เกินกำหนด', en: 'The file is too large.' } },
    ],
    events: ['change', 'validate', 'upload'],
    examples: { config: { accept: ['application/pdf', 'image/png'], maxSizeMb: 10 }, valid: [[], ['0b6f3c1e-1f2a-4c5b-9d8e-7a6b5c4d3e2f']], invalid: ['file.pdf', [1]] } }),
  // Drawing on a map is not offered on phones in the MVP (UI_UX_SPEC §4).
  core({ key: 'eng.map_point', version: '1.1.0', name: { th: 'พิกัดบนแผนที่', en: 'Map point' }, category: 'engineering', binds: ['geojson-point'], devices: LARGE,
    configSchema: { type: 'object', properties: { basemap: { enum: ['osm', 'none'] } }, additionalProperties: false },
    validation: { rules: ['geometry.valid', 'crs.epsg4326'] },
    errors: [BASEMAP_UNAVAILABLE],
    security: { network: DEV_TILES, secrets: [], sandbox: 'first-party' },
    examples: { config: { basemap: 'none' }, valid: [point(100.5018, 13.7563)], invalid: [point(200, 13), { type: 'Point', coordinates: [100.5] }, [100.5, 13.7]] } }),
  core({ key: 'eng.map_draw', version: '1.0.0', name: { th: 'วาดบนแผนที่ (จุด/เส้น/รูปปิด)', en: 'Map drawing' }, category: 'engineering', binds: ['geojson-features'], devices: LARGE,
    configSchema: { type: 'object', properties: {
      geometryTypes: { type: 'array', items: { enum: ['point', 'line', 'polygon'] }, uniqueItems: true },
      maxFeatures: { type: 'integer', minimum: 1, maximum: 200 },
      basemap: { enum: ['osm', 'none'] },
    }, additionalProperties: false },
    validation: { rules: ['geometry.valid', 'crs.epsg4326', 'maxFeatures'] },
    errors: [BASEMAP_UNAVAILABLE],
    security: { network: DEV_TILES, secrets: [], sandbox: 'first-party' },
    events: ['change', 'validate', 'draw'],
    examples: {
      config: { geometryTypes: ['line', 'polygon'], maxFeatures: 2, basemap: 'none' },
      valid: [fc(), fc({ type: 'LineString', coordinates: [[100.5, 13.7], [100.51, 13.71]] }, { type: 'Polygon', coordinates: [[[100.5, 13.7], [100.51, 13.7], [100.51, 13.71], [100.5, 13.7]]] })],
      invalid: [fc(point(100.5, 13.7)), fc({ type: 'LineString', coordinates: [[100.5, 13.7]] }), { type: 'FeatureCollection' }],
    } }),
];

// ---------------------------------------------------------------- registry

export class ComponentRegistry {
  private readonly byKey = new Map<string, ComponentManifest>();
  constructor(components: ComponentManifest[] = coreComponents) {
    for (const c of components) this.register(c);
  }

  /**
   * Adding a component never touches the engine or existing screens (Scenario E). The manifest
   * must match the manifest schema, its configuration schema must compile and its example
   * configuration must satisfy it.
   */
  register(c: ComponentManifest): void {
    if (this.byKey.has(c.key)) throw new Error(`component ${c.key} is already registered`);
    const problems = manifestProblems(c);
    if (problems.length) throw new Error(`component ${(c as { key?: unknown }).key ?? '?'} has an invalid manifest:\n- ${problems.join('\n- ')}`);
    this.byKey.set(c.key, c);
  }

  get(key: string): ComponentManifest | undefined {
    return this.byKey.get(key);
  }

  /** Components the designer palette offers: published only (deprecated ones stay usable on existing screens). */
  palette(): ComponentManifest[] {
    return [...this.byKey.values()].filter((c) => c.lifecycle.status === 'published');
  }
}

/** Static checks of a manifest (shape, schemas, example config). Empty when it is valid. */
export function manifestProblems(c: ComponentManifest): string[] {
  if (!checkManifest(c)) return (checkManifest.errors ?? []).map((e) => `${e.instancePath || '(manifest)'} ${e.message ?? 'is invalid'}`);
  const problems: string[] = [];
  try {
    if (!ajv.validate(c.configSchema, c.examples.config)) problems.push(`examples.config does not match configSchema: ${ajv.errorsText(ajv.errors)}`);
  } catch (err) {
    problems.push(`configSchema is not valid JSON Schema: ${(err as Error).message}`);
  }
  if (c.outputSchema) {
    try {
      ajv.compile(c.outputSchema);
    } catch (err) {
      problems.push(`outputSchema is not valid JSON Schema: ${(err as Error).message}`);
    }
  }
  if (c.key.startsWith('ext.') && !c.outputSchema) problems.push('an extension component must declare outputSchema');
  if (c.lifecycle.status === 'deprecated' && !c.lifecycle.deprecatedAt) problems.push('a deprecated component needs lifecycle.deprecatedAt');
  if (c.security.secrets.length) problems.push('a UI component runs in the browser and cannot hold secrets (use an action through context.invokeAction)');
  return problems;
}
