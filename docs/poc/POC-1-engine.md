# POC-1 Workflow Engine (Phase 1)

วันที่: 9 ธ.ค. 2569 · ผลลัพธ์: **ผ่าน** (ตามเกณฑ์ด้านล่าง) · ADR: [ADR-001](../adr/ADR-001-workflow-engine.md)

## เป้าหมาย
พิสูจน์ความเสี่ยงสูงสุดของแนวทาง A ก่อนลงทุน Phase 2: Parallel Split/Join, Durable Timer, Retry/Timeout, การกู้คืนเมื่อ Worker ล่ม, การกันทำซ้ำ และตรวจว่า `ExecutionBackend` Interface สลับไป Temporal ได้

## สิ่งที่สร้าง
| ไฟล์ | หน้าที่ |
|---|---|
| `db/migrations/002_runtime_poc.sql` | Schema `rt`: definitions (Immutable), instances, tokens, join_fired, tasks, jobs (Outbox + Timer + Lease), incidents, events (Append-only) |
| `src/runtime/backend.ts` | `ExecutionBackend` / `ExecutionWorker` Interface (ไม่มีแนวคิด Database) |
| `src/runtime/types.ts` | Node: start, task (SLA), service (retry/backoff/timeout), timer, exclusive, parallel, join (all / n_of_m), end |
| `src/runtime/definition.ts` | Validation ของ Graph + ประเมิน Condition ด้วย JSON Logic |
| `src/runtime/pg-backend.ts` | `PgExecutionBackend` และ `PgExecutionWorker` |
| `src/runtime/clock.ts` | System/Manual Clock (Virtual Clock สำหรับทดสอบและ Simulation) |
| `test/runtime/conformance.ts` | ชุดทดสอบที่ใช้แค่ Interface (ใช้ตรวจ Backend ทดแทนได้) |
| `test/runtime/pg-runtime.test.ts`, `crash-worker.ts` | Conformance บน PostgreSQL + DB Guards + Crash Recovery |
| `.github/workflows/ci.yml` | CI: Typecheck + Test กับ PostgreSQL 16 |

Prototype เดิม (`src/engine/`, schema `public`) ไม่ถูกแก้ และ Test เดิมยังผ่าน

## ผลการทดสอบ (รันจริง 9 ธ.ค. 2569, PostgreSQL 16, Node 22)
`npm test` → **tests 32, pass 32, fail 0** (Prototype 14 + POC-1 18)

| เกณฑ์ | Test | ผล |
|---|---|---|
| Scenario A ลำดับ + ส่งกลับแก้ไขตามเงื่อนไข + ส่งข้อมูลต่อ | Scenario A | ผ่าน |
| Scenario B Join รอครบสองทีม, C เห็นข้อมูลทั้งสอง | Scenario B | ผ่าน |
| Join ไม่ปล่อยซ้ำเมื่อสอง Branch เสร็จพร้อมกัน (10 รอบ) | concurrent completion | ผ่าน |
| Join แบบ N-of-M และ Token ที่มาช้า | n_of_m | ผ่าน |
| Complete Task เดียวกันพร้อมกัน 20 ครั้ง สำเร็จ 1 | duplicate completions | ผ่าน |
| Idempotency Key กัน Start ซ้ำ | idempotency | ผ่าน |
| Durable Timer ไม่ทำงานก่อนเวลา และทำงานเมื่อถึงเวลา | durable timer | ผ่าน |
| Retry + Exponential Backoff | service retry | ผ่าน |
| Retry ครบ → Incident, Instance รอ | retries exhausted | ผ่าน |
| Timeout ของ Service | service timeout | ผ่าน |
| SLA Breach | SLA | ผ่าน |
| Suspend/Resume/Cancel | suspend/resume/cancel | ผ่าน |
| Instance เดิมใช้ Version เดิม, ใหม่ใช้ Version ใหม่ (Scenario D) | versions | ผ่าน |
| Published Definition / Event แก้ไม่ได้ที่ระดับ DB | database guards | ผ่าน |
| Worker ที่เสีย Lease ทำงานให้จบไม่ได้ (Fencing) | fencing | ผ่าน |
| Kill -9 Worker Process ระหว่างเรียกระบบภายนอก → Worker อื่นทำต่อ, ผลภายนอกเกิดครั้งเดียว | SIGKILL | ผ่าน |
| Timer ที่ครบกำหนดระหว่างระบบหยุด ทำงานเมื่อ Worker กลับมา | downtime timer | ผ่าน |

**Mutation Check:** ปิด Fencing แล้ว Test Fencing ล้มเหลวตามคาด (Test จับปัญหาได้จริง). ลองเอา `FOR UPDATE` ของ Instance ออก Test Join Race ยังผ่าน เพราะการเขียน `rt.instances.data` ในคำสั่งเดียวกันล็อกแถวเดียวกันอยู่แล้ว การล็อกแบบ Explicit ยังคงไว้เพื่อไม่พึ่งผลข้างเคียงนี้

## Temporal Swap Check
- Interface ไม่มี Type หรือ Method ที่อ้าง Database/Transaction; Map ทุก Method ไป Temporal ได้ (ตารางใน ADR-001)
- Conformance Suite ใช้เฉพาะ Interface + Harness (`drain`, `advance`) ซึ่ง Temporal Test Environment มี Time-skipping รองรับ
- **ยังไม่ได้ทำ:** ไม่ได้สร้างหรือรัน Temporal Backend จริง (ต้องใช้ Temporal Server); ถ้าต้องการยืนยันเพิ่ม ให้ทำ Spike 1 สัปดาห์ใน Phase 2

## ข้อจำกัด / งาน Phase 2
- ยังไม่รองรับ: Loop ผ่าน Join, Return ใน Parallel พร้อมนโยบาย cancel/keep siblings, Sub-workflow, Event Wait/Webhook, Boundary Event, Business Calendar, Escalation, Assignment/Claim/Delegation, IAM + `org_unit_id`, Instance Migration
- Instance Data เก็บใต้ชื่อ Node (Namespace ต่อ Node) ยังไม่มี Schema Validation/Mapping
- Worker เป็นแบบเรียก `runOnce()`; ต้องเพิ่ม Loop/Graceful Shutdown/Metrics
- ยังไม่ได้ทดสอบโหลด (NFR-02/04) — ทำใน Phase 2

## วิธีรัน
```sh
npm ci
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/workflow_test
npm run typecheck && npm test
```
