# Phase 6 งาน 1c: Audit Log ตรวจการแก้ไขได้ (AT-30)

ที่มา: REQUIREMENTS FR-SEC "Audit Log (Tamper-evident)", Role Auditor (§1), UI_UX_SPEC O4

## ทำงานอย่างไร
- `audit.log` ยังเป็น Append-only ด้วย Trigger (แก้หรือลบแถวตรงใน DB ถูกปฏิเสธ)
- Worker ผนึกแถวที่ Commit แล้วลง `audit.chain` ทุกไม่กี่วินาที (`audit.seal`) ด้วยสูตร `hash(n) = sha256(hash(n-1) || digest(แถว))`
  - การผนึกทำหลัง Commit นอก Transaction ของแอป จึงไม่ทำให้คำสั่งของผู้ใช้ต้องรอกัน
- `audit.verify()` คำนวณห่วงโซ่ใหม่ทั้งหมด แล้วบอกปัญหารายแถว:
  - changed: เนื้อหาถูกแก้
  - missing: แถวที่ผนึกแล้วหายไป
  - broken: ห่วงโซ่ขาด
  - unsealed: ยังไม่ผนึกเกิน 5 นาที
- **ข้อจำกัด:** ผู้ที่มีสิทธิ์ Superuser สามารถเขียนห่วงโซ่ใหม่ทั้งเส้นได้ จึงต้องเก็บ Head Hash ไว้นอกฐานข้อมูลเป็นระยะ
  - Production: WORM Storage หรือระบบ Log กลาง
  - ต้องกำหนดตอน Deploy (งาน 4 และ 5)

## สิทธิ์และหน้าจอ
- Role ใหม่ `auditor` อ่าน Audit Log และตรวจห่วงโซ่ได้อย่างเดียว `platform_admin` ทำได้เช่นกัน
- ทุกการอ่านถูกบันทึกใน Audit
- ผู้ใช้ Dev: `ann` (auditor)
- หน้า "Audit Log" (`#/audit`):
  - ค้นหาตาม Action, ผู้ใช้, ทรัพยากร
  - ปุ่ม "ตรวจห่วงโซ่ Hash" แสดงผลและ Head Hash
- API:
  - `GET /api/audit?action=&actor=&resourceType=&resourceId=&before=&limit=`
  - `GET /api/audit/verify`

## Test
- `test/iam/audit-chain.test.ts`:
  - ผนึกทีละชุด
  - UPDATE/DELETE ถูก Trigger ปฏิเสธ
  - แก้แถวโดยปิด Trigger แล้วตรวจพบที่แถวนั้น
  - ลบแถวแล้วตรวจพบ
  - ปลอม Hash ของแถวแล้วห่วงโซ่ขาดที่แถวถัดไป
  - สิทธิ์อ่าน
- `scripts/ops-e2e.ts` ขั้นสุดท้าย: ann เห็นคำสั่งของ olga พร้อมเหตุผล และห่วงโซ่ถูกต้อง
