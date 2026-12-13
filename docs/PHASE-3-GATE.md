# สรุป Gate ปิด Phase 3 (Dynamic UI & Component Library)

วันที่: 9 ธ.ค. 2569 · ผู้จัดทำ: Claude (AI) · สถานะ: **อนุมัติแล้ว** (ผู้ใช้เลือก "ปิด Phase 3 แล้วเริ่ม Phase 4" เมื่อ 9 ธ.ค. 2569)
อ้างอิงเกณฑ์: `docs/spec/DEVELOPMENT_PLAN.md` — Gate Phase 3 = "หน้าจอทุก Node ของ Scenario A/B/C สร้างจาก Builder, Component Contract Test ผ่าน"

## 1. ข้อเสนอ
**ปิด Phase 3 แบบมีเงื่อนไข และเริ่ม Phase 4 (Data Mapping & Integration)**
- เกณฑ์ Gate ผ่านทั้ง 2 ข้อ
- Component บางตัวใน Catalog MVP ยังไม่ได้ทำ (ดู §4) เสนอให้ทำคู่ขนานกับ Phase 4 เพราะไม่ขวางงาน Backend

## 2. ผลเทียบเกณฑ์ Gate
| เกณฑ์ | สถานะ | หลักฐาน |
|---|---|---|
| หน้าจอทุก Node ของ Scenario A/B/C สร้างจาก Builder | **ผ่าน** | `scripts/screens-gate-e2e.ts` ใน CI (ดู §2.1) |
| Component Contract Test | **ผ่าน** | `test/ui/contract.test.ts`: Component ทั้ง 11 ตัว + ตัวอย่าง `ext.boq_calculator` (`docs/phase3/05-component-contract.md`) |
| CI | **ผ่าน** | Job `test` และ Job `e2e` (Browser จริง) |

ผลทดสอบในเครื่อง:
- `npm test` 188/188 ผ่าน
- `scripts/e2e.sh` ผ่านครบ 33 ขั้น (ui-smoke, screens-gate, scenarios, designer)

### 2.1 วิธีที่ Gate ทดสอบ
ผู้ออกแบบ (dana) สร้างหน้าจอทั้ง 9 หน้าใน Screen Designer ผ่าน Browser ทีละช่อง:
1. ใช้ Palette, ตั้งชื่อช่อง, ป้ายชื่อไทย/อังกฤษ, Config ของ Component, ต้องกรอก, เงื่อนไขการแสดง, สิทธิ์ต่อทีม, ขนาดช่องต่ออุปกรณ์ และดึงข้อมูลจากขั้นตอนก่อนหน้า
2. บันทึกและตรวจความถูกต้อง แล้วเทียบผลที่บันทึกกับ Definition ใน `scenarios/definitions.ts`: ช่อง, สิทธิ์, Layout, ปุ่ม และ Data schema ต้องตรงกันทุกช่อง
3. ส่งขออนุมัติ ผู้อนุมัติ (erin) เผยแพร่

หลังจากนั้น:
- **Scenario A และ B** รันจาก Inbox บนหน้าจอชุดนี้ (`scenarios-e2e.ts`)
- **Scenario C (ลดรูป)** รันจาก Inbox: ทีม A ส่งคำขอพร้อมพิกัด → ทีม B ออกแบบแนวสาย → ทีม C อนุมัติ โดยทีม C ไม่เห็นเบอร์โทร
- ระหว่างทาง ตรวจด้วยว่ากฎที่ตั้งใน Designer (ความยาวขั้นต่ำ, รูปแบบเบอร์โทร) ทำงานบนฟอร์มจริง

| หน้าจอ | ช่อง | | หน้าจอ | ช่อง | | หน้าจอ | ช่อง |
|---|---|---|---|---|---|---|---|
| scr_a_request | 8 | | scr_b_info | 2 | | scr_c_request | 4 |
| scr_a_review | 10 | | scr_b_survey | 3 | | scr_c_design | 8 |
| scr_a_approve | 11 | | scr_b_decide | 6 | | scr_c_approve | 8 |

`test/ui/designable.test.ts` ตรวจซ้ำในระดับ Unit ว่าทุกหน้าจอของ A/B/C แสดงได้ด้วย Designer:
- Schema ของทุกช่องตรงกับที่ Designer สร้างจาก Component + Config
- ช่องจากขั้นตอนก่อนหน้าเป็นสำเนาของช่องต้นทาง

![Designer: หน้าจอออกแบบแนวสาย](phase3/img/gate-scr_c_design.png)
![Scenario C: ทีม C อนุมัติ](phase3/img/gate-scenario-c-approve.png)

### 2.2 สิ่งที่แก้ระหว่างทำ Gate
- **Designer ตั้งกฎได้ครบ:**
  - `core.text` 1.1.0 เพิ่ม minLength และ pattern
  - `core.number` ส่ง min/max ไปที่ Schema ด้วย (ก่อนหน้านี้ตรวจเฉพาะฝั่ง Browser)
  - `core.table` 1.1.0 เพิ่ม min/max ต่อคอลัมน์ตัวเลข
  - กฎที่มาจาก Config เป็นของ Designer: ลบ Config ออก กฎใน Schema ก็หายด้วย
- **ตรวจฝั่ง Client:** ความยาวข้อความ, รูปแบบ, ช่วงตัวเลข (Server ตรวจซ้ำเสมอ)
- **ชื่อช่องแบบกลุ่ม:** ตั้งชื่อช่องเป็นกลุ่มได้ (เช่น `customer.name`, ลึกสุด 3 ระดับ) และห้ามซ้อนในช่องอื่น
- **บั๊กที่พบ:** รายการ "ข้อมูลจากขั้นตอนก่อนหน้า" แสดงช่องซ้ำเมื่อหลายหน้าจอเขียนช่องเดียวกัน ทำให้การเพิ่มช่องหนึ่งไปทับอีกช่อง แก้แล้ว
- **Scenario C:** เพิ่มหน้าจออนุมัติ (`scr_c_approve`) และ Workflow `scenario_c` ที่ส่งกลับให้ทีม B ได้

## 3. งานที่ส่งมอบใน Phase 3
| # | งาน | PR | เอกสาร |
|---|---|---|---|
| 1 | Screen Designer | #18 | `docs/phase3/01-screen-designer.md` |
| 2 | แนบไฟล์ (SeaweedFS) + ตัวดู PDF/รูปภาพ | #19 | `02-attachments.md` |
| 3 | Component แผนที่ (พิกัด, จุด/เส้น/รูปปิด, ระยะ/พื้นที่) | #20 | `03-map-components.md` |
| 4 | วันที่ พ.ศ., Radio, ตาราง, ช่องคำนวณ, Validation ฝั่ง Client, ไทย/EN | #20 | `04-basic-components.md` |
| 5 | Component manifest ครบ + Contract tests | #21 | `05-component-contract.md` |
| 6 | Gate: หน้าจอ A/B/C จาก Designer | PR นี้ | เอกสารนี้ |
| 7 | ไทย/EN ทั้งระบบ (ทุกหน้า) | #70, #73, #75, #78, #79, #80 | `12-i18n.md` |

## 4. ยังไม่ได้ทำ / ข้อจำกัด
| เรื่อง | ผลกระทบ | เสนอทำเมื่อ |
|---|---|---|
| ~~Annotation / วาดบนรูปและ PDF (Catalog MVP)~~ | ทำแล้วใน Phase 6 รายการ 1e (AT-35) | — |
| Document Versioning | ทำแล้ว 13 ธ.ค. 2569: `docs/phase3/11-file-versions.md` (Date & Time ทำแล้ว 13 ธ.ค. 2569: `docs/phase3/07-datetime.md`; Search & Filter: `08-table-search.md`; Template หน้าจอ: `09-screen-template.md`; Chart: `10-chart.md`) | คู่ขนาน Phase 4 |
| ~~เงื่อนไขการแสดงช่องแบบ Live บนฟอร์ม~~ | ทำแล้ว 13 ธ.ค. 2569 (`docs/phase3/06-live-conditions.md`) | — |
| Bundle แยก + Integrity hash, iframe sandbox ของ Component ภายนอก | Component ทั้งหมดยังเป็น First-party | ระดับ FULL (D15) |
| Permission Test Matrix เต็ม, Accessibility, Load test | มีเทสต์หลักแล้ว แต่ยังไม่ครบ | Phase 5–6 |

## 5. เรื่องที่รอการตัดสินใจ
1. **Tile service แผนที่ของ Production:** ตอนนี้ใช้ OSM เฉพาะ Dev/Test
2. **ช่องคำนวณใช้ JSON Logic แทน JSONata** [ขอยืนยัน]
3. **การสแกนไวรัสไฟล์แนบ:** เลือกเครื่องมือ เช่น ClamAV
4. **เรื่องค้างจาก Phase ก่อน:** อนุมัติ Spec V1.0 และรายการวันหยุดจริงขององค์กร
