# Phase 6 งาน 5: Observability (Metrics, Health, Log, Alert)

โค้ด: `src/obs/metrics.ts`, `src/api/server.ts` (Request ID, Access Log), `src/api/main.ts`
ตัวอย่างพร้อมใช้: `ops/observability/alerts.yml` (Prometheus), `ops/observability/dashboard.json` (Grafana)
Test: `test/obs/metrics.test.ts`, `test/obs/rules.test.ts` (Alert และ Dashboard ใช้เฉพาะ Metric ที่ระบบมีจริง และทุก Alert ชี้หัวข้อ Runbook ที่มีอยู่)

## Port ภายใน (ไม่เปิดให้ผู้ใช้)
| Process | Port | Path |
|---|---|---|
| API | `API_METRICS_PORT` (ค่าเริ่มต้น 9465) | `/metrics`, `/health` (Process ทำงานอยู่), `/ready` (ติดต่อฐานข้อมูลได้) |
| Worker | `METRICS_PORT` (ค่าเริ่มต้น 9464) | `/metrics`, `/health` |

ทั้งสองฟังบน 127.0.0.1 เท่านั้น ที่ Production ต้องให้ระบบเฝ้าระวังเข้าถึงได้ภายใน Network เดียวกัน ห้ามเปิดออกอินเทอร์เน็ต
API สาธารณะไม่มี Route `/metrics` (มี Test ยืนยัน)
Load Balancer ควรใช้ `/ready` ของ API

## Metric สำคัญ
| กลุ่ม | Metric | ใช้ดูอะไร |
|---|---|---|
| ปริมาณและความเร็ว | `workflow_api_requests_total{method,route,status}`, `workflow_api_request_duration_seconds` (Histogram), `workflow_api_in_flight` | NFR-03 (p95 < 500 ms) และอัตราผิดพลาด |
| ความปลอดภัย | `workflow_api_unauthenticated_total`, `workflow_api_rate_limited_total` | การเดารหัส, Token หมดอายุพร้อมกัน, ผู้ใช้ถูกจำกัดอัตรา |
| สถานะของงาน | `workflow_tasks_open{sla}`, `workflow_instances{status}` | งานค้างและเกิน SLA |
| ข้อยกเว้น | `workflow_incidents_open`, `workflow_incident_oldest_seconds` | ข้อขัดข้องรอ Process Owner |
| Engine | `workflow_jobs{status}`, `workflow_jobs_overdue_seconds` | Worker ตามทันหรือไม่ (NFR-04) |
| อีเมล | `workflow_outbox{status}`, `workflow_outbox_oldest_seconds` | อีเมลแจ้งงานค้างส่ง |
| Audit | `workflow_audit_unsealed`, `workflow_audit_unsealed_oldest_seconds` | ผู้ผนึก Hash Chain ทำงานอยู่หรือไม่ (AT-30) |
| Worker | `workflow_worker_up`, `workflow_worker_jobs_total`, `workflow_worker_errors_total` | สุขภาพ Worker |
| ฐานข้อมูล | `workflow_db_pool_connections{state}` | Connection เต็มหรือไม่ |

กฎของ Label: ใช้ชื่อ Route แบบ Template (`/api/tasks/:id/claim`) ไม่ใช้ Path จริง, Path ที่ไม่รู้จักรวมเป็น `unmatched`, ไม่มีชื่อผู้ใช้ Token หรือค่าจากคำขอใน Label ใด (มี Test)
Gauge ของสถานะงานอ่านจากฐานข้อมูลทุก 5 วินาทีเป็นอย่างมาก ไม่ทำให้การ Scrape หนัก

## Log มาตรฐาน
บรรทัดละ JSON ออก stdout (ปิดได้ด้วย `LOG_REQUESTS=off`):
```
{"level":"info","msg":"request","requestId":"…","method":"POST","route":"/api/tasks/:id/complete","status":200,"ms":14,"user":"<uuid ผู้ใช้>"}
```
- มี Request ID ทุกคำตอบ (Header `x-request-id`) ผู้ใช้แจ้งปัญหาพร้อม ID แล้วค้นหาบรรทัดเดียวกันได้ ระบบรับ ID จากผู้เรียกได้ถ้ารูปแบบถูกต้อง (ตัวอักษร ตัวเลข `_` `-` ยาว 8–64) ไม่เช่นนั้นสร้างใหม่
- ไม่บันทึก Body, Query String, Token, ชื่อ-นามสกุล หรืออีเมล (ใช้ UUID ของผู้ใช้เท่านั้น)
- Error ภายในส่งออกให้ผู้ใช้เป็น "internal error" เท่านั้น รายละเอียดอยู่ใน Log ฝั่งเซิร์ฟเวอร์
- Worker ใช้รูปแบบ JSON เดียวกัน (`level`, `worker`, `part`, `msg`)
- การกระทำของผู้ใช้ที่ต้องตรวจย้อนหลังอยู่ใน Audit Log (ตรวจแก้ไขได้) ไม่ใช่ใน Log ของ Process

## Alert (`ops/observability/alerts.yml`)
| Alert | เงื่อนไข | ระดับ |
|---|---|---|
| WorkflowApiDown | API ไม่ตอบ 2 นาที | critical |
| WorkflowWorkerDown | Worker หยุด 2 นาที | critical |
| WorkflowApiErrors | 5xx เกิน 2% นาน 5 นาที | critical |
| WorkflowJobsBacklog | Job ที่ถึงเวลารอเกิน 2 นาที | critical |
| WorkflowAuditNotSealed | Audit ไม่ถูกผนึกเกิน 10 นาที | critical |
| WorkflowApiSlow | p95 เกิน 500 ms นาน 10 นาที | warning |
| WorkflowDatabasePoolWaiting | มีคำขอรอ Connection เกิน 5 นาที | warning |
| WorkflowSignInFailuresSpike | 401 เกิน 5 ต่อวินาที | warning |
| WorkflowRateLimited | 429 ต่อเนื่อง | warning |
| WorkflowDeadJobs | Job ล้มเหลวครบจำนวนครั้งแล้ว | warning |
| WorkflowIncidentWaiting | ข้อขัดข้องรอเกิน 1 ชั่วโมง | warning |
| WorkflowEmailStuck | อีเมลรอส่งเกิน 10 นาที | warning |
| WorkflowSlaBreachedMany | งานเกิน SLA มากกว่า 20 งานนาน 30 นาที | info |

ค่าเกณฑ์ตามค่า NFR สมมติ (D10) ปรับเมื่อองค์กรยืนยันค่าจริง

## Dashboard
`ops/observability/dashboard.json` นำเข้า Grafana ได้ (ต้องมี Prometheus Data Source) 10 Panel: ปริมาณและ p95 ของ API, งานตาม SLA, Instance ตามสถานะ, ข้อขัดข้อง, คิว Job, อีเมล, Audit ที่ยังไม่ผนึก, 401/429, Worker และ Connection ฐานข้อมูล
ใน Dev ไม่มี Prometheus หรือ Grafana จึงยังไม่มีภาพหน้าจอ Dashboard ตรวจแล้วว่า Query ทุกตัวใช้เฉพาะ Metric ที่ระบบ Expose จริง (Test `rules.test.ts`) แต่ยังไม่ได้รันบน Grafana จริง

## สิ่งที่ยังต้องทำบนระบบจริง
- เลือกระบบเก็บ Log กลางและกำหนดอายุการเก็บ (Audit Log เก็บในฐานข้อมูลอยู่แล้ว ตาม NFR-07)
- ติดตั้ง Prometheus (หรือเทียบเท่า) และช่องทางแจ้งเตือน (LINE, อีเมล, ฯลฯ) ผู้รับเวรเป็นของหน่วยงาน
- Metric ของ Worker เก็บเฉพาะตัวประมวลผล Job หลัก ตัวผนึก Audit, ตัว Escalate SLA และตัวส่งอีเมลมีสถานะสะท้อนผ่าน Gauge จากฐานข้อมูลแทน (เช่น `workflow_audit_unsealed_oldest_seconds`)
- ค่า Alert และ Dashboard ต้องปรับตามปริมาณจริงหลังเปิดใช้
- Alert เรื่องอายุของ Backup ต้องมาจากระบบสำรองข้อมูลจริง (ยังไม่มีในระบบนี้)
