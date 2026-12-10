# Phase 6 งาน 1b: ติดตามงานและจัดการข้อขัดข้อง (AT-11, AT-14, AT-17)

ที่มา: REQUIREMENTS FR-ENG-08, FR-EXC-01/02/04, FR-MON; UI_UX_SPEC O1 (Monitoring Dashboard), O2 (Exception Queue)

## สิ่งที่มี
- **SLA เตือนก่อนครบ:** งานเปลี่ยนสถานะ ok → warning → breached
  - เตือนเมื่อเหลือเวลา `slaWarnMs` (ค่าเริ่มต้นคือ 1 ใน 5 ของ `slaMs`) นับตามปฏิทินเดียวกับ SLA
  - ส่งอีเมลเตือนทีม (`task.sla_warning`) และแสดง "ใกล้ครบกำหนด" ในคิวงาน
- **Role ใหม่ `process_owner`:** เห็นและจัดการเฉพาะ Workflow ที่ทีมของตนเป็นเจ้าของ ส่วน `platform_admin` เห็นทั้งหมด
  - ผู้ใช้ Dev: `olga` (process_owner, ทีม platform)
  - Role นี้ใน REQUIREMENTS §1 ยังเป็น [ข้อเสนอ] ถ้าต้องการใช้ Role อื่นแทน แก้ที่ `src/iam/policy.ts` จุดเดียว
- **หน้า "ติดตามงาน"** (`#/ops`):
  - ภาพรวมต่อ Workflow: กำลังทำ, พักไว้, เสร็จ, ใกล้ครบ SLA, เกิน SLA, ข้อขัดข้อง, เวลาต่อขั้นตอน
  - งานค้างต่อทีม และอัตราการเรียกระบบภายนอกที่ล้มเหลวใน 24 ชม.
  - คิวข้อขัดข้อง: สาเหตุ จำนวนครั้งที่ลอง และการเรียกระบบภายนอกล่าสุดจาก Call Log (ข้อมูลลับถูกปิดไว้)
  - การจัดการข้อขัดข้อง: ลองใหม่, ข้ามพร้อมค่าที่กรอกเอง (ผ่าน Mapping ของขั้นตอนเหมือนคำตอบจริง), ยกเลิกงาน
  - เส้นทางของงาน: อยู่ขั้นไหน อยู่กับใคร กำหนดเมื่อไร ประวัติพร้อมเหตุผล
  - พักงาน, ทำต่อ, ยกเลิกงาน
- **ทุกคำสั่งต้องมีเหตุผล** และบันทึกใน Audit Log (`incident.retry|skip|cancel`, `instance.suspend|resume|cancel`)
  - ความพยายามที่ไม่มีสิทธิ์ถูกบันทึกเป็น deny
- **ข้อขัดข้องจาก Loop Guard:** "ลองใหม่" หมายถึงผู้รับผิดชอบยืนยันว่ารอบนี้ถูกต้อง ระบบจะนับรอบใหม่และเปิดขั้นตอนนั้นอีกครั้ง ส่วน "ข้าม" ใช้ไม่ได้

## API
| Method | Path | สิทธิ์ |
|---|---|---|
| GET | `/api/ops/dashboard` | ops.read |
| GET | `/api/ops/instances?workflow=&status=` | ops.read |
| GET | `/api/ops/instances/:id` | ops.read |
| POST | `/api/ops/instances/:id/suspend` · `resume` · `cancel` `{ reason }` | ops.manage |
| GET | `/api/ops/incidents?status=open|resolved&workflow=` | ops.read |
| GET | `/api/ops/incidents/:id` | ops.read |
| POST | `/api/ops/incidents/:id/retry` · `skip` · `cancel` `{ reason, output? }` | ops.manage |

Migration `018_ops.sql`:
- เพิ่มสถานะ `warning` ของ SLA และ Job ชนิด `sla_warn`
- เพิ่มคอลัมน์ผลการจัดการใน `rt.incidents`
- เพิ่ม Role `process_owner`

## Test
- `test/api/ops-api.test.ts` 4 กรณี:
  - SLA และ Dashboard
  - คิวข้อขัดข้อง
  - พัก/ทำต่อ/ยกเลิกงานที่มีงานคู่ขนานและ Timer
  - Loop Guard
- `test/iam/iam.test.ts`: เพิ่มกรณีสิทธิ์ของ process_owner
- `scripts/ops-e2e.ts` (อยู่ใน CI job `e2e`): olga จัดการข้อขัดข้องของ Mock ที่ตอบ HTTP 500 และพัก/ทำต่องาน

## หมายเหตุสำหรับเครื่องที่มีฐาน Keycloak เดิม
Realm มี Role และผู้ใช้ใหม่ ต้องลบฐาน `keycloak` แล้วเริ่ม Container ใหม่จึงจะ Import Realm อีกครั้ง
