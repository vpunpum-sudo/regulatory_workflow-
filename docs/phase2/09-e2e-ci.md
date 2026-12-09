# Phase 2 · งานที่ 9: E2E ผ่าน Browser ใน CI

วันที่: 9 ธ.ค. 2569 · สถานะ: เสร็จ · DEVELOPMENT_PLAN (Quality Gate)

## สิ่งที่รันใน CI (Job `e2e`, ทุก PR และ main)
1. `docker compose up` เฉพาะ Postgres, Keycloak, Mailpit (Dev/Test)
2. `npm run migrate && npm run seed`
3. `scripts/e2e.sh`: เปิด API, Worker (Engine + Escalator + Notifier) และ Web แล้วรัน `scripts/ui-smoke.ts`
4. เก็บภาพหน้าจอและ Log เป็น Artifact ของ CI 7 วัน (ทั้งตอนผ่านและไม่ผ่าน)

## ขั้นตอนที่ทดสอบ (Login จริงผ่าน Keycloak)
| ขั้น | ผู้ใช้ | ตรวจอะไร |
|---|---|---|
| 1 | alice (ทีม A) | เริ่มงานและส่งต่อผ่าน API |
| 2 | bob (ทีม B) | Inbox → รับงาน → กรอกหน้าจอ → ส่ง |
| 3 | — | อีเมล "[งานใหม่]" ถึง bob และ carol ใน Mailpit |
| 4 | carol (ทีม C) | งานเข้าคิวของทีม C |
| 5 | dana (Designer) | เปิดฉบับร่าง เพิ่ม SLA บันทึก ตรวจ ส่งขออนุมัติ |
| 6 | erin (Approver) | เห็น Diff แล้วอนุมัติ → Release ใหม่ |

รันในเครื่อง: `docker compose up -d && npm run migrate && npm run seed && scripts/e2e.sh`

## สิ่งที่พบ
- ผู้ใช้ถูกสร้างเมื่อ Login ครั้งแรก (JIT) ผู้ที่ยังไม่เคย Login จึงยังไม่ได้รับอีเมลแจ้งเตือน — ใน E2E ให้ผู้ใช้ Login ก่อน; สำหรับ Production ควร Sync รายชื่อจาก IdP/HR (เช่น SCIM) เป็นเรื่องที่ต้องตัดสินใจร่วมกับ D05 (IdP)

## Dependency ใหม่
- `playwright` 1.63.0 (Apache-2.0) เป็น devDependency สำหรับ E2E เท่านั้น
