# POC-2 Dynamic UI (Phase 1)

วันที่: 9 ธ.ค. 2569 · ผลลัพธ์: **ผ่าน** (ตามเกณฑ์ด้านล่าง) · เกณฑ์จาก `docs/spec/DEVELOPMENT_PLAN.md` (Phase 1)

## เป้าหมาย
พิสูจน์ว่าหน้าจอของแต่ละ Task สร้างจาก Metadata ได้โดยไม่ต้องเขียนโค้ดใหม่: JSON Schema (ข้อมูล) + Field Definition (UI) + สิทธิ์ต่อ Field ต่อ Role + Responsive Grid และ **Server เป็นผู้บังคับสิทธิ์** ไม่ใช่หน้าจอ

## หลักการที่พิสูจน์
- **Deny by default:** Role ที่ไม่ได้ระบุใน `access` มองไม่เห็น Field นั้น
- **ข้อมูลที่ซ่อนไม่ออกจาก Server:** `project()` ตัด Field ที่ hidden หรือไม่ผ่าน `visibleWhen` ออกพร้อมค่า ก่อนส่งให้หน้าจอ
- **Server ตรวจทุก Submit:** `applySubmission()` ตรวจ Field ที่ไม่รู้จัก, เขียน Field ที่ไม่มีสิทธิ์, Required (รวม Required ตามเงื่อนไข), และ JSON Schema; ส่งออกเฉพาะข้อมูลใต้ Namespace ของ Node ตัวเอง
- **Design-time Validation:** Field ที่แก้ได้ต้องอยู่ใต้ `<nodeId>.` (ทีม B แก้ข้อมูลของทีม A ไม่ได้ตั้งแต่ตอนออกแบบ), Component ต้องผูกกับชนิดข้อมูลที่รองรับ, Config ต้องผ่าน `configSchema` ของ Component, Grid ต้องไม่เกิน 12 คอลัมน์
- **Component Registry:** Component ใหม่ (เช่นของทีมวิศวกรรม) ลงทะเบียนด้วย Manifest (`binds`, `configSchema`, `devices`) ไม่ต้องแก้ Renderer หลัก (Scenario E)
- **Responsive:** Markup ชุดเดียว + CSS Grid 12 คอลัมน์ + CSS Custom Properties ต่ออุปกรณ์; Mobile เรียงเต็มความกว้างเป็นค่าเริ่มต้น; Component ที่ไม่รองรับมือถือ (เช่น แผนที่) แสดงข้อความแจ้งบนมือถือ

## สิ่งที่สร้าง
| ไฟล์ | หน้าที่ |
|---|---|
| `src/ui/types.ts` | `ScreenDefinition`, `FieldDef` (access ต่อ Role, `required` / `visibleWhen` เป็น JSON Logic, layout ต่ออุปกรณ์), `ScreenProjection` |
| `src/ui/registry.ts` | `ComponentRegistry` + Core Components (text, number, date พ.ศ./ค.ศ., select, checkbox, file, map point) |
| `src/ui/screen.ts` | `validateScreen`, `layoutFor`, `project`, `applySubmission` |
| `src/ui/task-screens.ts` | `TaskScreenService`: ผูก Screen กับ Node ของ Definition, เปิด/Submit Task ผ่าน `ExecutionBackend` |
| `src/ui/renderer.tsx` | React Renderer (Server-side render ได้), CSS Grid + Breakpoint 768/1200 px |
| `src/runtime/*` | เพิ่ม `getTask()` ใน `ExecutionBackend` |
| `test/ui/*` | Fixture Scenario C, Unit Test, Integration Test กับ PostgreSQL |
| `scripts/poc2-preview.ts` | สร้างภาพหน้าจอ 3 ขนาดด้วย Playwright |

## ผลการทดสอบ (รันจริง 9 ธ.ค. 2569)
| เกณฑ์ | Test | ผล |
|---|---|---|
| Screen ที่ถูกต้องผ่าน, Screen ผิดถูกปฏิเสธพร้อมรายการปัญหาครบ (Component ไม่รู้จัก, ผูกชนิดผิด, แก้ข้อมูลทีมอื่น, span > 12, config ผิด, path ไม่มีใน Schema) | design time | ผ่าน |
| ลงทะเบียน Component ใหม่แล้ว Screen ที่ใช้ผ่าน, Screen เดิมไม่กระทบ (Scenario E) | Scenario E | ผ่าน |
| ทีม B เห็นข้อมูลทีม A แบบอ่านอย่างเดียว, แก้เฉพาะของตัวเอง | projection | ผ่าน |
| ทีม C มองไม่เห็นเบอร์โทร และค่าไม่อยู่ใน JSON/HTML ที่ส่งออก | hidden | ผ่าน |
| Field แสดง/บังคับตามเงื่อนไข (ต้องขออนุญาต → ต้องกรอกเลขใบอนุญาต) | conditional | ผ่าน |
| ปลอม Payload แก้ข้อมูลทีม A / เพิ่ม Field แปลกปลอม / เขียน Field ที่ซ่อนอยู่ → ถูกปฏิเสธ | submission | ผ่าน |
| Required และ JSON Schema (ค่าติดลบ, ค่านอก enum) | submission | ผ่าน |
| Grid ต่ออุปกรณ์ (desktop 4+4+4, tablet 6+6, mobile 12) | layout | ผ่าน |
| End-to-end กับ Engine: Submit ปลอมถูกปฏิเสธ Task ยังเปิด; Submit ถูกต้อง Engine เดินต่อและข้อมูลทีม A ไม่เปลี่ยน | Scenario C | ผ่าน |

ภาพหน้าจอ (ข้อมูลสังเคราะห์): ทีม B [desktop](img/poc2-team_b-desktop.png) · [tablet](img/poc2-team_b-tablet.png) · [mobile](img/poc2-team_b-mobile.png); ทีม C [desktop](img/poc2-team_c-desktop.png) · [tablet](img/poc2-team_c-tablet.png) · [mobile](img/poc2-team_c-mobile.png)

## ข้อจำกัด / งาน Phase 2
- Renderer เป็นแบบ Server-side render สำหรับ POC; ยังไม่มี Client State, การแสดงผล Error ใต้ Field, Repeating Section/Table, Autosave Draft
- `visibleWhen` ประเมินที่ Server เมื่อ Submit; การซ่อน/แสดงทันทีบนหน้าจอต้องประเมิน JSON Logic ฝั่ง Client ด้วย (Logic ชุดเดียวกัน)
- Component แผนที่และไฟล์เป็นตัวแทน (Placeholder); การ Upload จริง, Virus Scan, Storage ทำใน Phase 2
- ยังไม่มี Screen Designer (Drag & Drop) และยังไม่มี Versioning ของ Screen ในฐานข้อมูล (ตอนนี้ผูกในหน่วยความจำ)
- ยังไม่ได้ทดสอบ Accessibility (WCAG) และภาษาอังกฤษของ Label

## วิธีรัน
```sh
npm test                               # รวม test/ui/*
npx tsx scripts/poc2-preview.ts        # ต้องมี Playwright + Chromium; เขียนภาพไปที่ docs/poc/img
```
