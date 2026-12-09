# Phase 2 · งานที่ 1: Engine ระดับ Production (ส่วนแรก)

วันที่: 9 ธ.ค. 2569 · สถานะ: เสร็จ (ส่วนแรก) · ต่อยอดจาก POC-1 (`src/runtime/`)

## สิ่งที่ทำ
| ไฟล์ | หน้าที่ |
|---|---|
| `src/runtime/worker-runner.ts` | `WorkerRunner`: Loop รอบ `ExecutionWorker` — Poll ต่อเนื่องเมื่อมีงาน, พักเมื่อว่าง, Exponential Backoff เมื่อ Error, `stop()` แบบ Graceful (ทำ Batch ที่ถือให้จบ ไม่เริ่มใหม่), Metrics |
| `src/runtime/worker-main.ts` | Process ของ Worker (`npm run worker`): SIGTERM/SIGINT → หยุดแบบ Graceful แล้วปิด Pool; `/metrics` (Prometheus) และ `/health` ที่ `127.0.0.1:$METRICS_PORT` |
| `src/runtime/definition.ts` | กฎ Validation ใหม่: Join `all` ห้ามรับทางเลือกของ Exclusive เดียวกันโดยตรง |
| `test/runtime/property.test.ts` | Property-based Test ด้วย fast-check (MIT) |
| `test/runtime/worker-runner.test.ts` | Test ของ Runner และ Process จริง (SIGTERM) |

## Property-based Test
สุ่ม Workflow ที่ถูกโครงสร้างจาก Sequence, Parallel Split/Join, Exclusive Choice + Merge ซ้อนกันได้ พร้อม Task, Service ที่ล้มครั้งแรก (Retry) และ Timer แล้วสุ่มค่าที่ใช้เลือกทาง ตรวจว่า:
- Instance จบ (`completed`), ไม่มี Token/Task ค้าง, ไม่มี Incident
- Task ที่ถูกสร้าง **ตรงกับ Reference Model ทุกตัวและตัวละครั้งเดียว**

ผล: ค่าเริ่มต้น 60 กรณีต่อการรัน (CI); รันที่ 400 กรณีในเครื่องผ่านทั้งหมด (`PROPERTY_RUNS=400`) · ทำซ้ำกรณีที่ล้มได้ด้วย `PROPERTY_SEED`

**สิ่งที่พบ:** กรณีย่อสุดที่ล้ม: Parallel 2 สาย โดยสายหนึ่งเป็น Exclusive 2 ทางที่ต่อเข้า Join `all` โดยตรง → Join รอ 3 Token แต่มาได้แค่ 2 → Instance ค้างตลอดไป เป็นปัญหาการออกแบบ Graph (เหมือน BPMN) จึงแก้ที่ Design-time Validation แทนการทำ OR-Join ที่ Runtime และบันทึกใน ARCHITECTURE §5.3

## ผลทดสอบ
`npm test` (PostgreSQL 16 ของ Docker Compose) → 76 tests, pass 76, fail 0

## งานที่เหลือของ Engine ใน Phase 2
Loop ผ่าน Join, Return ใน Parallel (`cancel_siblings` / `keep_siblings`), Loop Guard, Event Wait/Webhook, Escalation, Business Calendar, LISTEN/NOTIFY เพื่อลด Latency ของ Worker
