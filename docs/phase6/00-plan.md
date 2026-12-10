# Phase 6 — Integrated Testing, Security & Production Readiness (แผนงาน)

เริ่ม: 10 ธ.ค. 2569 หลังผู้ใช้อนุมัติปิด Phase 5
Gate (จาก `docs/spec/DEVELOPMENT_PLAN.md`):
- เกณฑ์ปล่อยระบบใน TEST_PLAN §5 ครบ
- Pen-test ไม่มี High/Critical ค้าง
- DR Test ผ่าน
- UAT ลงนาม

กติกาเดิมยังใช้ทั้งหมด:
- Dev/Test เท่านั้น และใช้ข้อมูลสังเคราะห์
- ไม่ Deploy และไม่เชื่อม Production
- ไม่ใช้ Secret จริง
- ทดสอบในเครื่องก่อน แล้วค่อยทำระบบจริงใน Cloudflare ทีเดียว

## งานที่ทำในเครื่องได้ (ทำต่อเนื่องได้เลย)
สถานะ 10 ธ.ค. 2569: งาน 1–7 เสร็จในเครื่องแล้ว ดูสรุปใน `docs/PHASE-6-GATE.md`
| # | งาน | ผลที่ตรวจได้ |
|---|---|---|
| 1 | ตาราง AT-01..AT-31 เทียบกับ Test ที่มีจริง เติมส่วนที่ขาด และรัน Scenario A–E ต่อกันในชุดเดียว | รายงาน Traceability และ CI |
| 2 | Security: เทียบ OWASP ASVS L2 แบบอัตโนมัติ ได้แก่ Security Header, CSRF/CORS, Rate Limit, ทดสอบสิทธิ์ทุก Route แบบ Deny-by-default, `npm audit`/License, Audit Hash Chain (AT-30) และตรวจ Secret ในโค้ด | Test + รายงาน |
| 3 | Performance/Load ในเครื่องตาม NFR ค่าสมมติ (NFR-01..04) | สคริปต์ Load + รายงาน p95 |
| 4 | Backup/Restore และ DR Drill ในเครื่อง (PostgreSQL + Object Storage) วัด RPO/RTO เทียบ NFR-06 | สคริปต์ + รายงาน |
| 5 | Observability: Metrics, Health, Log มาตรฐาน, Dashboard ตัวอย่าง, Alert Rule | เอกสาร + ภาพ |
| 6 | Runbook ผู้ดูแล, คู่มือผู้ใช้ (ผู้ออกแบบ/ผู้อนุมัติ/ผู้ปฏิบัติงาน), Checklist UAT | เอกสาร |
| 7 | Gate Phase 6 ฝั่งที่ทำในเครื่องได้ และรายการที่ต้องใช้ระบบจริง | `docs/PHASE-6-GATE.md` |

## งานที่ต้องให้ผู้ใช้หรือองค์กรตัดสินใจหรือทำ
- **ค่าจริงของ NFR (D10):** ตอนนี้ใช้ค่าสมมติ
- **Pen-test ภายนอก:** ต้องมีผู้ทดสอบอิสระและระบบที่ Deploy แล้ว
- **UAT และลงนาม:** หน่วยงานนำร่องและ Process Owner
- **การวัด Golden Set กับ Claude model จริง:** ต้องใช้ API Key
- **ระบบจริงบน Cloudflare:**
  - การ Deploy
  - Secret (KMS/Vault)
  - Tile service ของแผนที่
  - เครื่องมือสแกนไวรัส
  - ทั้งหมดต้องขออนุมัติก่อน
