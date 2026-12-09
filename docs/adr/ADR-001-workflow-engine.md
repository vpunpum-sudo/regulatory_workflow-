# ADR-001 Workflow Engine

- **สถานะ:** อนุมัติ (D01, 9 ธ.ค. 2569) · POC-1 ผ่าน (ดู `docs/poc/POC-1-engine.md`)
- **ผู้อนุมัติ:** Verayut

## บริบท
Brief ข้อ 5 ต้องการ Engine ที่รองรับ Parallel, Join, รอเหตุการณ์, Timer/SLA, Retry/Timeout, ป้องกันการทำซ้ำ, กู้คืนหลังล่ม, Cancel/Suspend และประวัติย้อนหลัง โดยไม่ต้องพึ่ง AI ส่วนที่ยากที่สุดของแพลตฟอร์ม (Human Task, Dynamic UI, Data Mapping, Version/Impact) ไม่มี Engine สำเร็จรูปตัวใดให้มาครบ

## ทางเลือก
A) Custom Engine บน PostgreSQL · B) Temporal (MIT) · C) Flowable BPMN (Apache-2.0) — เปรียบเทียบใน `docs/spec/ARCHITECTURE.md` §3
Camunda 8 (ต้องมี Enterprise License สำหรับ Production), n8n และ Windmill (License จำกัดการ Embed) ไม่ใช้เป็นแกนหลัก

## การตัดสินใจ
ใช้ **A**: Engine แบบ Token บน PostgreSQL ทุกคำสั่งเป็น 1 Transaction ที่ล็อกแถว Instance ก่อน, บันทึก State + Event + Job ใน Transaction เดียว (Outbox), Side Effect ทำโดย Worker นอก Transaction พร้อม Idempotency Key, Job มี Lease + Fencing เพื่อกู้คืนเมื่อ Worker ล่ม

ส่วนอื่นของแพลตฟอร์มเรียก Engine ผ่าน `ExecutionBackend` / `ExecutionWorker` (`src/runtime/backend.ts`) เท่านั้น Interface นี้ไม่มีแนวคิดของ Database/Transaction/SQL

## การรองรับการเปลี่ยนเป็น Temporal (แนวทาง B)
| ExecutionBackend | Temporal |
|---|---|
| `publish(key, graph)` | เก็บ Graph ใน Definition Registry ของเรา (Temporal ไม่มีแนวคิดนี้); Interpreter Workflow อ่าน Graph ตาม Version |
| `start` | `client.workflow.start(interpreter, { workflowId: idempotencyKey ?? uuid, args: [definitionId, input] })` — workflowId ซ้ำ = กัน Start ซ้ำ |
| `completeTask` | Update (`executeUpdate`) หรือ Signal `taskCompleted` ที่ตรวจสถานะใน Workflow |
| `cancel` / `suspend` / `resume` | `handle.cancel()` / Signal `suspend`/`resume` (Interpreter หยุดรับงาน) |
| `getInstance` / `listTasks` | Query ของ Workflow (หรือ Projection ในฐานข้อมูลเราที่ Activity เขียน) |
| `history` | Projection ของ Event ที่ Interpreter เขียนผ่าน Activity (ไม่ใช้ Temporal Event History ตรง ๆ ใน UI) |
| `listIncidents` | Activity ที่ Retry ครบ → บันทึก Incident ผ่าน Activity |
| Timer / SLA | `workflow.sleep` / `condition(..., timeout)` |
| Service Node | Activity พร้อม RetryPolicy, `startToCloseTimeout`, Idempotency Key = `workflowId + activityId` |
| `ExecutionWorker.runOnce` | Temporal Worker (ทำงานต่อเนื่อง) |

ชุดทดสอบ `test/runtime/conformance.ts` ใช้เฉพาะ Interface จึงใช้ตรวจ Backend ทดแทนได้ทันที **ข้อจำกัด:** POC-1 ไม่ได้รัน Temporal จริง การตรวจนี้เป็นการ Map Interface และตรวจว่า Interface ไม่รั่วรายละเอียดของ PostgreSQL

## ผลที่ตามมา
- ต้องดูแลความถูกต้องของ Concurrency/Recovery เอง → มี Conformance + Crash Test เป็น Gate ทุก PR
- ข้อจำกัด POC ที่ต้องทำใน Phase 2: Loop ผ่าน Join, Return-for-revision ใน Parallel (cancel/keep siblings), Sub-workflow, Event Wait/Webhook, Boundary Event, Business Calendar, Instance Migration
- เกณฑ์เปลี่ยนไป B: ถ้าใน Phase 2 พบบั๊ก Concurrency/Recovery ที่แก้ไม่ได้ในเวลาที่สมเหตุสมผล หรือโหลดจริงเกิน ~50 เท่าของ NFR สมมติ
