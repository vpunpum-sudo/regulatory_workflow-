# Phase 3 — Dynamic UI และ Component Library (แผนงาน)

เริ่ม: 2026-12-09 หลังผู้ใช้อนุมัติปิด Phase 2 · ใช้ข้อมูลสังเคราะห์ใน Dev/Test เท่านั้น ไม่เชื่อมต่อ Production

| # | งาน | ผลที่ตรวจได้ |
|---|---|---|
| 1 | Screen Designer: Palette, Grid 12 คอลัมน์, Property panel, สิทธิ์ต่อทีม, Preview ตามทีมและอุปกรณ์ | E2E `designer-e2e.ts` ใน CI |
| 2 | แนบไฟล์ผ่าน SeaweedFS (S3 API) + ตัวดู PDF/รูปภาพ | Upload/Download ผ่าน API ตรวจสิทธิ์, Test กับ SeaweedFS จริงใน CI |
| 3 | Component แผนที่: พิกัด, จุด/เส้น/รูปปิด (GeoJSON), ระยะทาง | Unit test การคำนวณระยะ + E2E วาดบนแผนที่ |
| 4 | Component พื้นฐานเพิ่ม: วันที่ พ.ศ., Radio, ตาราง, ช่องคำนวณ, Validation ฝั่ง Client, i18n ไทย/อังกฤษ | Unit + E2E |
| 5 | Component manifest ครบตาม COMPONENT_SPEC + Contract tests ทุก Component | Test ตรวจ manifest ↔ renderer ↔ schema |
| 6 | Gate: หน้าจอของ Scenario A, B, C สร้างจาก Screen Designer แล้วรันผ่าน Inbox | E2E `screens-gate-e2e.ts` ใน CI · สรุปใน `docs/PHASE-3-GATE.md` |

สิ่งที่ต้องขออนุมัติก่อนทำ: Deploy, เชื่อม Production, Secret จริง, เปลี่ยนสถาปัตยกรรมหรือขอบเขต
