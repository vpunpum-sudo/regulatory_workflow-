# สรุป Gate ปิด Phase 5 (AI Assistant & Simulation)

วันที่: 10 ธ.ค. 2569 · ผู้จัดทำ: Claude (AI) · สถานะ: **อนุมัติแล้ว** (ผู้ใช้เลือก "ปิด Phase 5 แล้วเริ่ม Phase 6" เมื่อ 10 ธ.ค. 2569)
อ้างอิงเกณฑ์: `docs/spec/DEVELOPMENT_PLAN.md`: "Scenario D, E ผ่าน, AI Proposal Validator ผ่าน Golden Set"

ทั้งหมดอยู่ใน Dev/Test:
- ใช้ข้อมูลสังเคราะห์
- ใช้ AI Provider จำลอง (คำตอบที่บันทึกไว้) จึงไม่มีข้อมูลออกนอกเครื่อง
- ไม่มี API จริง ไม่มี Secret จริง และไม่มีการ Deploy

## 1. ข้อเสนอ
**ปิด Phase 5 แล้วเริ่ม Phase 6 (Integrated Testing, Security & Production Readiness)**
- เกณฑ์ Gate ผ่านทั้ง 3 ข้อด้วย Provider จำลอง
- การวัด Golden Set กับ Claude model จริงยังรออนุมัติ และไม่ต้องแก้โค้ดเมื่อจะรัน
- เสนอให้วัดกับโมเดลจริงก่อนเปิดใช้ AI กับผู้ใช้จริง และทำเป็นงานหนึ่งของ Phase 6

## 2. ผลเทียบเกณฑ์ Gate
| เกณฑ์ | สถานะ | หลักฐาน |
|---|---|---|
| Scenario D: เปลี่ยน A→B เป็น A→C (AT-20, AT-21) | **ผ่าน** | `scripts/phase5-gate-e2e.ts`, `scripts/impact-e2e.ts` |
| Scenario E: เพิ่ม `ext.boq_calculator` v1.0.0 แล้ว Workflow เดิมผ่าน Regression โดยไม่เปลี่ยน (AT-25) | **ผ่าน** | `scripts/phase5-gate-e2e.ts`, `test/api/components-api.test.ts` |
| AI Proposal Validator ผ่าน Golden Set (≥ 90%) | **ผ่าน** 33/33 (Provider จำลอง) | `scripts/ai-eval.ts`, `test/ai/golden.test.ts` |
| E2E ใน CI | **ผ่าน** | อยู่ใน `scripts/e2e.sh` ซึ่ง Job `e2e` รัน |

ผลทดสอบในเครื่อง:
- `npm run typecheck` และ `npm run build:web` ผ่าน
- `npm test` ผ่านทั้งหมด (ดูตัวเลขใน `docs/PROGRESS.md` "ต่อ 26")
- `scripts/phase5-gate-e2e.ts` ผ่านครบ 9 ขั้น

### 2.1 Scenario D ผ่านผู้ช่วย AI
1. Workflow v1 (A → B → C) เผยแพร่แล้ว และมีกรณีทดสอบ "ผ่านทีม B" ที่ผ่าน
2. งาน v1 หนึ่งงานค้างอยู่ที่ทีม B
3. dana ขอให้ AI "ให้ไปที่ทีม C โดยตรง ไม่ต้องผ่านทีม B"
4. ข้อเสนอผ่านการตรวจแล้ว และแสดง:
   - การลบขั้นตอน
   - การเลิกผูกหน้าจอของทีม B
   - สิ่งที่ AI สมมติ
   - ผลกระทบ
   - Regression 0/1 ซึ่งชี้ว่ากรณีเดิมใช้ไม่ได้แล้ว
5. dana นำข้อเสนอไปใช้และปรับชุดทดสอบเป็น "ทีม A ส่งตรงถึงทีม C" แล้วส่งขออนุมัติ
6. คำขอติดป้าย "เสนอโดย AI"
7. ตัวตนของ AI Service (`ai.assistant`) พยายามอนุมัติและถูกปฏิเสธ 403 (AT-26)
8. erin เห็น Regression ผ่าน 1/1 แล้วอนุมัติ
9. งานใหม่ไป A → C ส่วนงาน v1 ที่ค้างอยู่ยังผ่านทีม B จนจบบน v1 (AT-21)

รายละเอียดว่าหน้าจอ C ต้องเพิ่มช่องใดจาก A (AT-20) แสดงใน `scripts/impact-e2e.ts` (Scenario A, PR #27)

![ข้อเสนอของ AI สำหรับ Scenario D](phase5/img/gate-d-proposal.png)
![หน้ารออนุมัติ](phase5/img/gate-d-review.png)

### 2.2 Scenario E: เพิ่ม Component
1. ทีมพัฒนา (dana) ลงทะเบียน Manifest ของ `ext.boq_calculator` 1.0.0 ผ่าน API ระบบตรวจ:
   - Manifest
   - Contract Test ใน Registry จำลอง (Sandbox) โดย Registry จริงยังไม่เปลี่ยน
   - ต้องเป็น `ext.*`
   - ต้องมีโค้ดของ Component อยู่ใน Build นี้
2. erin เห็นผล Contract Test ในหน้ารออนุมัติแล้วอนุมัติ ผู้ลงทะเบียนอนุมัติเองไม่ได้ (SoD)
3. ระบบเผยแพร่เข้า Registry แล้วรัน Regression ของ Workflow ที่เผยแพร่แล้วทุกตัว ผลผ่านทั้งหมด
4. เวอร์ชัน, Checksum และ Release เดิมไม่เปลี่ยน
5. Palette ของ Screen Designer มี "คำนวณ BOQ"
6. Workflow ใหม่ใช้ Component นี้ bob กรอก 1,250 ม. แล้วเห็น "ประมาณ 150,000 บาท"
7. ค่าติดลบถูกปฏิเสธ

![Component รออนุมัติ](phase5/img/gate-e-component.png)
![Regression หลังเผยแพร่](phase5/img/gate-e-regression.png)
![ทีม B ใช้ Component ใหม่](phase5/img/gate-e-task.png)

### 2.3 Golden Set
- มี 33 ข้อ ทั้งภาษาไทยและอังกฤษ ครอบคลุม:
  - Workflow
  - Mapping
  - หน้าจอ
  - Scenario D
  - คำขอกำกวม
  - Prompt Injection
  - Validator Loop
- ทุกข้อผ่านด้วย Provider จำลอง และ 3 ข้อผ่านหลังให้ AI แก้คำตอบ
- Provider ที่ตอบผิดได้คะแนนต่ำกว่าเกณฑ์ ตามที่ `test/ai/golden.test.ts` ตรวจ
- ข้อจำกัด: ผลกับ Provider จำลองพิสูจน์ว่า Validator และ Harness ทำงานถูกต้อง แต่ยังไม่ได้วัดคุณภาพของโมเดลจริง

## 3. งานที่ส่งมอบใน Phase 5
| # | งาน | PR | เอกสาร |
|---|---|---|---|
| 1–2 | Impact Analysis (AT-20) | #27 | `docs/phase5/01-impact-analysis.md` |
| 3 | Release, Rollback, Instance Migration (AT-21, 22, 23) | #28 | `02-release-migration.md` |
| 4 | Simulation Namespace และ Regression Suite | #29 | `03-simulation.md` |
| 5–6 | AI Assistant, Validator Loop, Usage/Budget, Golden Set (AT-24, 26, 27) | #30 | `04-ai-assistant.md` |
| 7 | การลงทะเบียน Component (Scenario E), ตัวตน AI Service, Gate | #31 | เอกสารนี้ |

## 4. ยังไม่ได้ทำ / ข้อจำกัด
| เรื่อง | ผลกระทบ | เสนอทำเมื่อ |
|---|---|---|
| วัด Golden Set กับ Claude model จริง | ยังไม่รู้คุณภาพจริงของโมเดล ต้องใช้ API Key และส่งข้อมูลสังเคราะห์ออกนอกเครื่อง | เมื่อผู้ใช้อนุมัติ (`npx tsx scripts/ai-eval.ts --provider=anthropic`) |
| AI Node ใน Workflow (Fallback ตาม AT-24) | ยังไม่มี AI Node ใน Runtime ตอนนี้ AT-24 ครอบคลุมเฉพาะ Studio | เมื่อมีกรณีใช้งานจริง |
| Component จากภายนอก Bundle (iframe Sandbox) | ตอนนี้ลงทะเบียนได้เฉพาะ Component ที่โค้ดอยู่ใน Build | ระดับ FULL (D15) |
| Registry หลาย Process | API ที่รันหลาย Process ต้องโหลด Component ใหม่ (ตอนนี้โหลดตอนเริ่มและตอนอนุมัติใน Process เดียว) | ตอนเตรียม Production |
| Instance Migration ใน Parallel Branch | ย้ายได้เฉพาะงานที่ไม่อยู่ในสาขาขนาน | เมื่อมีความต้องการ |

## 5. เรื่องที่รอการตัดสินใจ
1. **รัน Golden Set กับ Claude model จริง:** ต้องใช้ ANTHROPIC_API_KEY ของ Dev/Test
2. **Secret ของ Production:** เลือก KMS/Vault
3. **Tile service แผนที่ของ Production**
4. **การสแกนไวรัสไฟล์แนบ**
5. **เรื่องค้างจาก Phase ก่อน:** อนุมัติ Spec V1.0 และรายการวันหยุดจริงขององค์กร
