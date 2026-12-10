# Phase 5 งานที่ 4: Simulation และชุดทดสอบ Regression

## Simulation Namespace
การจำลองรัน Workflow ฉบับใดก็ได้ (ฉบับร่างหรือที่เผยแพร่แล้ว) ตั้งแต่ต้นจนจบ โดยไม่แตะงานจริง:

| เรื่อง | วิธี |
|---|---|
| แยกจากข้อมูลจริง | ทุกอย่างรันบนการเชื่อมต่อเดียวใน Transaction เดียวที่ **Rollback เสมอ** (`src/sim/sandbox.ts`). Transaction ของ Runtime เองกลายเป็น Savepoint จึงทำงานเหมือนจริง ไม่มีงาน, Event หรือ Call Log เหลืออยู่ และไม่มีใครเห็นระหว่างรัน |
| Virtual Clock | เวลาจำลองเริ่มวันจันทร์ 09:00 น. เวลาไทย และเดินเฉพาะตอนสั่ง `advance` ส่วนการ Retry ของ Service จะเลื่อนเวลาให้อัตโนมัติ |
| Mock Users | ขั้น `complete` ระบุทีม (`as`) ระบบตรวจว่างานเป็นของทีมนั้นจริง และตรวจข้อมูลตามกฎของหน้าจอเหมือนตอนใช้งานจริง |
| Mock API | Connector ทุกตัว แม้ตั้งเป็น Live ก็ตอบจาก Fixture เท่านั้น (`mockOnly`) จึงไม่มีอะไรออกนอกเครื่อง ในกรณีทดสอบยังกำหนดคำตอบของ Service แต่ละขั้นเองได้ |
| Error Injection | `unavailable` และ `timeout` ทำให้ Engine Retry ส่วน `reject` ทำให้เกิด Incident และกำหนด `times` ได้ เช่น ล่ม 2 ครั้งแล้วกลับมา |
| Assertion | ตรวจสถานะ, ผล, งานที่เปิดอยู่, ขั้นตอนที่ผ่านหรือไม่ผ่าน, ค่าข้อมูล และจำนวน Incident ได้ทั้งระหว่างทางและตอนจบ |
| Deterministic | กรณีเดิมบนแบบเดิมได้รายงานเดิมทุกครั้ง |

ตัวอย่างกรณีทดสอบ:
```json
{
  "name": "API ล่ม 2 ครั้งแล้วกลับมา",
  "mocks": { "quote_api": [{ "error": "unavailable", "times": 2 }, { "body": { "price": 1250 } }] },
  "steps": [
    { "do": "complete", "node": "a_request", "as": "team_a", "data": { "a_request": { "subject": "..." } } },
    { "do": "expect", "openTasks": ["b_review"] },
    { "do": "advance", "hours": 2 }
  ],
  "expect": { "status": "completed", "data": { "quote.price": 1250 } }
}
```

## ชุดทดสอบ Regression
- กรณีทดสอบเก็บไว้ต่อ Workflow ใน `design.sim_cases`
- ผลการรันแต่ละครั้งเก็บไว้ต่อฉบับใน `design.sim_runs`
- หน้า Builder มีปุ่ม **ทดสอบจำลอง** ใช้ทดลองรัน, บันทึกกรณี และรันทั้งชุด
- หน้า "รออนุมัติ" มีส่วน **ทดสอบจำลอง (Regression)** ใช้ดูผลล่าสุด และกดรันชุดทดสอบกับฉบับที่ขออนุมัติได้
- การแก้**หน้าจอ**: ระบบรันชุดทดสอบของทุก Workflow ที่เผยแพร่แล้วซึ่งใช้หน้าจอนั้น โดยใช้หน้าจอฉบับใหม่แทน

![ทดสอบจำลองใน Builder](img/simulation.png)
![Regression ในหน้ารออนุมัติ: Scenario D ทำให้กรณีเดิมไม่ผ่าน](img/regression-review.png)

## API
- `POST /api/versions/:id/simulate {case}`: ทดลองรันกรณีเดียว ไม่บันทึกผล
- `GET` และ `PUT` `/api/workflows/:key/sim-cases`, `DELETE /api/workflows/:key/sim-cases/:name`
- `POST /api/versions/:id/regression`: รันทั้งชุด
- `GET /api/versions/:id/regression`: ผลล่าสุดต่อกรณี

## ข้อจำกัด
- ระบบยังไม่รันชุดทดสอบให้อัตโนมัติตอนส่งขออนุมัติ ผู้ออกแบบหรือผู้อนุมัติต้องกดรันเอง
- Handler ที่ไม่ใช่ Connector ต้องมี Mock ในกรณีทดสอบ ถ้าไม่มี ระบบจะแจ้งเป็น Incident

## โค้ดและเทสต์
- `src/sim/sandbox.ts`, `simulator.ts`, `service.ts`
- `db/migrations/015_simulation.sql`
- `web/src/pages/SimulationPanel.tsx`
- `test/sim/simulator.test.ts` และ `test/api/simulation-api.test.ts`
- `scripts/sim-e2e.ts` (อยู่ใน `scripts/e2e.sh`)
