# Phase 4: Webhook ขาเข้า, รอเหตุการณ์ และ Scheduled Integration

## สรุป
- **Node "รอเหตุการณ์" (`wait`):**
  - ใช้แบบ `{ type: 'wait', event: '<connector>.<event>', correlate: <JSON Logic> }`
  - เมื่องานมาถึง Node นี้ ระบบคำนวณ Key จาก `correlate` แล้วจอดงานไว้
  - งานไปต่อเมื่อมีเหตุการณ์ชื่อเดียวกันและ Key ตรงกันเข้ามา ข้อมูลของเหตุการณ์ถูกเก็บไว้ใต้รหัส Node
  - ใน Builder อยู่ที่ปุ่ม "+ รอเหตุการณ์"
- **Webhook ขาเข้า (FR-INT-02):** `POST /api/hooks/<connector>/<event>` ไม่ใช้การเข้าสู่ระบบของผู้ใช้ แต่ต้องมีลายเซ็นจากระบบต้นทาง
  - `x-signature: sha256=<hex>` คือ HMAC-SHA256 ของ `<x-timestamp>.<body>` ด้วย Secret ที่กำหนดใน `inbound.secret` ของ Connector (เก็บแบบเข้ารหัสเหมือน Secret อื่น)
  - `x-timestamp` ต้องห่างจากเวลาปัจจุบันไม่เกิน `toleranceSec` (ค่าเริ่มต้น 300 วินาที)
  - `x-delivery-id` ห้ามซ้ำภายใน Connector เดียวกัน ถ้าส่งซ้ำ ระบบตอบผลเดิม (`duplicate: true`) และไม่ทำอะไรซ้ำ
  - ถ้าลายเซ็นผิด หมดเวลา หรือ Body ถูกแก้ ระบบตอบ 401
- **ชนิดของเหตุการณ์ใน `inbound.events`:**
  - `deliver`: ส่งเหตุการณ์ไปให้งานที่รออยู่ โดย Key มาจาก `correlate` บน `{ body }`
  - `start`: เริ่มงานใหม่จาก Release ล่าสุดของ `workflow` (Inbound API สำหรับระบบอื่น)
    - `input` สร้างด้วยกฎ Mapping จาก `{ body }`
    - `businessKey` เป็น Expression
    - Idempotency key คือ `webhook:<connector>:<delivery-id>`
- **Scheduled Integration (FR-INT-05):**
  - กำหนดการสั่งได้ 2 แบบ: เริ่ม Workflow (`action: start`) หรือเรียก Connector (`action: call`)
  - ความถี่: ทุก N นาที (`everyMinutes`) หรือทุกวันตามเวลา (`dailyAt`, เวลาประเทศไทย)
  - `input` สร้างจาก `{ now }`
  - Worker ล็อกแถวด้วย SKIP LOCKED จึงรันหลาย Worker พร้อมกันได้ แต่ละรอบรันครั้งเดียว และการเริ่มงานใช้ Idempotency key `schedule:<key>:<เวลารอบ>`
  - ผลล่าสุดหรือ Error ถูกเก็บไว้ที่กำหนดการ
  - ถ้า Worker หยุดไปช่วงหนึ่ง จะไม่รันรอบที่ขาดย้อนหลัง แต่นับรอบถัดไปจากเวลาปัจจุบัน
- **หน้า "การเชื่อมต่อ":** มีส่วนกำหนดการ (ดูรอบถัดไปและผลล่าสุด, เพิ่มหรือแก้ได้)

## API
| Method | Path | หมายเหตุ |
|---|---|---|
| POST | `/api/hooks/:connector/:event` | ใช้ลายเซ็น HMAC ไม่ใช้ Token ของผู้ใช้ Body ไม่เกิน 256 KB |
| GET/PUT | `/api/integration/schedules[/:key]` | PUT `{ name, ownerTeam, spec, enabled? }` ทำได้เฉพาะทีมเจ้าของ |

## ทดสอบ
`test/integration/webhook.test.ts` ครอบคลุม:
- การตรวจ Node รอเหตุการณ์ และการไปต่อเฉพาะเหตุการณ์กับ Key ที่ตรงกัน
- ลายเซ็นผิด, ไม่มีลายเซ็น, เวลาเก่าเกิน, Body ถูกแก้ และเหตุการณ์ที่ไม่มีอยู่
- เริ่มงานด้วย Webhook แล้วให้งานไปต่อด้วย Webhook อีกตัว และการส่งซ้ำไม่เกิดผลซ้ำ
- เวลารอบถัดไปของกำหนดการ (รวมกรณีเวลาประเทศไทย), แต่ละรอบรันครั้งเดียว และการเก็บ Error

## ข้อจำกัดที่รู้อยู่
- เหตุการณ์ที่มาถึงก่อนงานจะถึง Node รอเหตุการณ์จะไม่ถูกเก็บไว้ (ระบบตอบ `instances: []` ให้ผู้ส่งรู้)
- Node รอเหตุการณ์ยังไม่มี Timeout ในตัว ถ้าต้องการ ให้ใช้ทางคู่ขนานกับ "รอเวลา"
- Inbound แบบ `start` เริ่ม Workflow ที่ทีมเจ้าของ Connector ระบุไว้ ยังไม่ได้ตรวจสิทธิ์ข้ามทีมที่ระดับ Workflow
