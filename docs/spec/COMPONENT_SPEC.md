# COMPONENT_SPEC

**AI Dynamic Workflow Platform** · V1.0 (ร่างเพื่ออนุมัติ) · 9 ธันวาคม 2569
สถานะ: **[ข้อเสนอ]** (Manifest พื้นฐาน `binds` / `configSchema` / `devices` พิสูจน์แล้วใน POC-2: `src/ui/registry.ts`) · ความต้องการต้นทาง: Brief ข้อ 7 [อนุมัติ], REQUIREMENTS §FR-CMP

## 1. ประเภทของ Component
| ประเภท | ทำงานที่ | ตัวอย่าง |
|---|---|---|
| **UI Component** | Browser (Renderer) | Text Input, Data Table, PDF Viewer, Map |
| **Action Component** | Server (Worker) | API Connector, Transform, Email, AI Processing |
| **Node Type** | Engine (กำหนดพฤติกรรม Node) | Human Task, Approval, Timer, Sub-workflow |
| **Composite** | ทั้งสองฝั่ง | Approval (ปุ่ม + Action), Scheduled Task |

**กฎหลัก:** Component **ห้ามแก้ Engine State โดยตรง** ทำได้แค่คืน Output ตาม Schema หรือส่ง Action ผ่าน API ที่ตรวจสิทธิ์แล้ว [ข้อเสนอ — จาก V0.1]

## 2. Component Manifest (สัญญามาตรฐาน)
ครอบคลุม 10 หัวข้อที่ Brief กำหนด [อนุมัติ]: Input Schema, Output Schema, Configuration Schema, Validation, Permission, Version, Compatibility, Lifecycle, Error Handling, Security

```json
{
  "key": "core.map_drawing",
  "name": { "th": "วาดบนแผนที่", "en": "Map Drawing" },
  "kind": "ui",
  "version": "1.2.0",
  "category": "engineering",
  "configSchema": { "type": "object", "properties": {
      "geometryTypes": { "type": "array", "items": { "enum": ["point","line","polygon"] } },
      "basemap": { "type": "string" }, "maxFeatures": { "type": "integer", "default": 50 } } },
  "inputSchema":  { "$ref": "geojson#/FeatureCollection" },
  "outputSchema": { "$ref": "geojson#/FeatureCollection" },
  "validation": { "rules": ["geometry.valid", "crs.epsg4326"] },
  "permissions": { "requires": ["field.write"], "dataClassMax": "confidential" },
  "compatibility": { "platform": ">=1.0 <2.0", "renderer": ">=1.0", "devices": ["desktop","tablet"] },
  "lifecycle": { "status": "published", "deprecatedAt": null, "replacement": null },
  "errors": [{ "code": "BASEMAP_UNAVAILABLE", "recoverable": true, "userMessage": { "th": "ไม่สามารถโหลดแผนที่ได้" } }],
  "security": { "network": ["tiles.internal.example"], "secrets": [], "sandbox": "first-party" },
  "events": ["change", "validate"],
  "entry": { "ui": "bundles/core.map_drawing@1.2.0/index.js", "integrity": "sha256-…" }
}
```

### 2.1 Runtime Interface (UI Component)
`render(props: { value, config, readOnly, permissions, locale, device, context })` → เรียก `onChange(value)`, `onValidate(errors)`; ไม่มีสิทธิ์เรียก API ภายนอกเอง ต้องผ่าน `context.invokeAction(actionKey, input)` ที่ Server ตรวจสิทธิ์

### 2.2 Runtime Interface (Action Component)
`execute(input, config, ctx: { idempotencyKey, secrets(ref), logger, deadline })` → `{ output } | throw TransientError | PermanentError`; ต้อง Idempotent เมื่อได้ `idempotencyKey` เดิม

## 3. Versioning & Compatibility
- **SemVer:** Patch = แก้บั๊ก ไม่เปลี่ยน Schema · Minor = เพิ่ม Config/Output แบบ Backward-compatible · Major = เปลี่ยน Schema
- Workflow/Screen **Pin** Component Version ใน Release Bundle
- Patch อัปเดตอัตโนมัติได้ **เฉพาะ** เมื่อผ่าน Contract Test กับทุก Release ที่ใช้อยู่ และผู้ดูแลเปิด Policy ไว้ (C8); Minor/Major ต้องสร้าง Release ใหม่
- Registry ตรวจ Compatibility ก่อนให้เลือกใช้ และแจ้ง Impact เมื่อ Deprecate

## 4. Lifecycle
`Registered → Validated (Schema/Lint) → Sandbox Tested (Contract + Security Scan) → In Review → Approved → Published → Deprecated → Retired`
- Retired ทำได้เมื่อไม่มี Release ที่ Active ใช้อยู่
- การเพิ่ม Component ใหม่ = งานพัฒนา (ทีมภายใน) แต่ **ไม่ต้องแก้ Engine และไม่กระทบ Workflow เดิม** [อนุมัติ]

## 5. Component Catalog และระดับ

| หมวด | Component | ระดับ | Library ที่เสนอ (License) |
|---|---|---|---|
| Basic | Text, Number, Date & Time (พ.ศ./ค.ศ.), Dropdown, Checkbox, Radio, Button | MVP | Mantine/AntD (MIT) |
| Basic | Data Table, Search & Filter | MVP | TanStack Table (MIT) |
| Basic | Calculation & Formula (Read-only Computed Field) | MVP | JSON Logic (MIT) |
| Basic | Chart | MVP (พื้นฐาน) | ECharts (Apache-2.0) |
| Basic | Dashboard (ใน Screen) | FULL | — |
| Document | File Upload/Download, Document Versioning | MVP | — |
| Document | PDF Viewer, Image Viewer, Document Preview | MVP | PDF.js (Apache-2.0) |
| Document | Annotation, Drawing บนรูป/PDF | MVP (เส้น, รูปทรง, ข้อความ, ไฮไลต์) | Konva (MIT) |
| Engineering | Map Viewer, Coordinate Input, Point/Line/Polygon, Distance | MVP | MapLibre GL (BSD-3) + Turf (MIT) |
| Engineering | Network Visualization | FULL | Cytoscape.js (MIT) |
| Engineering | Engineering Drawing Viewer (DXF) | FULL | ต้องประเมิน Library (D08) |
| Engineering | Engineering Drawing Viewer (DWG) | FULL | ต้องใช้ Library เชิงพาณิชย์หรือ Conversion (D08) |
| Engineering | CAD Editor, BOQ Calculator, Network Analysis | FULL / โครงการย่อย | ประเมินแยก (D07) |
| Automation | API Connector, Data Transformation, Conditional Logic | MVP | — |
| Automation | Notification, Email, Approval, Scheduled Task | MVP | — |
| Automation | AI Processing | FULL (มี POC ใน Phase 5) | ผ่าน AI Gateway |

## 6. Security ของ Component
- **First-party (MVP):** โค้ดผ่าน Code Review + SAST + Dependency Scan, Bundle มี Integrity Hash, CSP เข้มงวด
- **Third-party (FULL, D15):** UI ใน `iframe sandbox` สื่อสารด้วย `postMessage` ตาม Interface §2.1; Action รันใน Process/Container แยก, Network ตาม Allow-list ใน Manifest, ไม่มีสิทธิ์อ่าน Secret ยกเว้น Ref ที่ประกาศ
- ไฟล์: จำกัดชนิด/ขนาด, สแกนไวรัส, ไม่ Render HTML จากไฟล์ผู้ใช้
- AI Processing: Input Policy (Field Classification สูงสุดที่ส่งได้), Output Validation ตาม Schema, Timeout, Budget, Fallback เป็น Human Task

## 7. ตัวอย่างการเพิ่ม Component (Scenario E)
1. ทีมพัฒนาสร้าง `ext.boq_calculator` ตาม Manifest + Contract Test
2. Register → Validate → Sandbox Test → Review → Approve → Publish v1.0.0
3. Designer เห็นใน Palette, ใช้กับ Workflow ใหม่
4. Regression: Release ที่มีอยู่ทั้งหมดผ่าน Contract/Regression Test ไม่มีการเปลี่ยน Release เดิม (AT-25)
