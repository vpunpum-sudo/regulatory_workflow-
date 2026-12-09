# Phase 2 · งานที่ 10: Scenario A และ B รันจาก Builder (เกณฑ์ปิด Phase 2)

วันที่: 9 ธ.ค. 2569 · สถานะ: เสร็จ · TEST_PLAN AT-01, AT-07, AT-10 · DEVELOPMENT_PLAN Phase 2

## Scenario
| | ลำดับงาน | ทดสอบอะไร |
|---|---|---|
| A (ลำดับ) | ทีม A ยื่นคำขอ → ทีม B ตรวจสอบ → ทีม C อนุมัติ (หรือส่งกลับให้ทีม A แก้) | ส่งต่อตามลำดับ, ข้อมูลครบทุกขั้น, ส่งกลับแก้ไข |
| B (คู่ขนาน) | ทีม A (ข้อมูลลูกค้า) และทีม D (สำรวจหน้างาน) ทำพร้อมกัน → ทีม C พิจารณา | C เริ่มเมื่อทั้งสองส่งแล้วเท่านั้น และเห็นข้อมูลทั้งสองชุด, SLA แบบเวลาทำการ |

นิยามอยู่ที่ `scenarios/definitions.ts`; ไฟล์นำเข้า (มี Checksum) อยู่ที่ `scenarios/files/` สร้างด้วย `npx tsx scripts/scenario-files.ts`

## ผลทดสอบผ่าน Browser จริง (`scripts/scenarios-e2e.ts`, รันใน CI Job `e2e`)
1. dana (Designer) **วาด Scenario A บน Canvas**: เพิ่มขั้นตอน ตั้งรหัส/ชื่อ/ทีม ผูกหน้าจอ ลากเส้นเชื่อม ตั้งทางค่าเริ่มต้นและทางส่งกลับพร้อมเงื่อนไข → บันทึก → ตรวจ (ไม่พบปัญหา) → ส่งขออนุมัติ — [ภาพ](img/scenario-a-builder.png)
2. dana **นำเข้า Scenario B ผ่าน Builder** → ตรวจ → ส่งขออนุมัติ — [ภาพ](img/scenario-b-builder.png)
3. erin (Approver) อนุมัติทั้งสอง → Release
4. alice กด **"เริ่มงานใหม่"** ใน Inbox → A → B → C อนุมัติ จบ — [ภาพหน้าจอทีม C](img/scenario-a-approve.png)
5. Scenario B: dave (ทีม D) ส่งก่อน → ทีม C ยังไม่มีงาน → alice ส่ง → carol เห็นข้อมูลทั้งสองทีมแล้วตัดสินใจ — [ภาพ](img/scenario-b-decide.png)
6. ไม่มีงานค้าง

ทดสอบระดับ Backend เพิ่ม (`test/scenarios/scenarios.test.ts` 4/4): Scenario A พร้อมส่งกลับ 1 รอบ, Server ปฏิเสธข้อมูลผิด, Scenario B (Join + สิทธิ์), ขั้นตอนที่ไม่มีหน้าจอ

## สิ่งที่เพิ่มเพื่อให้รันจาก Builder ได้
- Builder: แก้รหัสขั้นตอน (เส้นเชื่อมและการผูกหน้าจอตามไปด้วย), เลือกหน้าจอของขั้นตอน, วางขั้นตอนใหม่ไม่ทับกัน
- Inbox: แสดงชื่อขั้นตอนและ Workflow ของแต่ละงาน; ปุ่ม "เริ่มงานใหม่" แสดงเฉพาะ Workflow ที่ทีมของผู้ใช้เป็นผู้เริ่ม (`GET /api/workflows`)
- ขั้นตอนที่ยังไม่ผูกหน้าจอ ได้หน้าจอพื้นฐาน "ทำเสร็จแล้ว ส่งต่อ"
- Dev Realm: ทีม D และผู้ใช้ `dave`

## ข้อจำกัด
- หน้าจอยังออกแบบเป็นไฟล์แล้วนำเข้า (Screen Designer แบบลากวางอยู่ใน Phase 3)
- Scenario A ตาม TEST_PLAN มี "แนบ PDF" — ยังไม่ทำ เพราะ Component ไฟล์แนบ + Object Storage อยู่ใน Phase 3
