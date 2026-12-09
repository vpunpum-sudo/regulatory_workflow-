# Phase 2 · งานที่ 4: HTTP API และ Task Inbox

วันที่: 9 ธ.ค. 2569 · สถานะ: เสร็จ (ส่วน Backend/API) · REQUIREMENTS FR-TASK

## หลักการ
- Engine สร้างและปิด Task เท่านั้น; การจัดการงาน (รับงาน, ส่งต่อ, ย้ายทีม, Comment) อยู่ใน Schema `work` แยกจาก Engine
- ทีมของ Task มาจาก `assignee` ของ Node (เก็บใน `rt.tasks.assignee_team`) และผู้ดูแลระบบย้ายทีมได้ (`work.routing`) โดยต้องระบุเหตุผล
- ต้อง **รับงาน (Claim)** ก่อนส่งงาน; ส่งต่อ (Delegate) ได้เฉพาะคนในทีมเดียวกันที่มี Role `task_worker`
- ส่งงานผ่านหน้าจอของ Release เสมอ → Server ตรวจสิทธิ์ต่อ Field ทุกครั้ง (POC-2)
- ทุก Request ต้องมี OIDC Bearer Token; ทุก Action ผ่าน Policy ศูนย์กลาง; ทุกการกระทำกับ Task ลง Audit

## Endpoint
| Method | Path | หน้าที่ |
|---|---|---|
| GET | `/api/me` | ผู้ใช้, Role, ทีม |
| GET | `/api/tasks` · `?view=team` | งานของฉัน · คิวของทีม (เกิน SLA ขึ้นก่อน แล้วเรียงตามกำหนดส่ง) |
| GET | `/api/tasks/:id/screen` | หน้าจอของ Task ตามสิทธิ์ (Field ที่ซ่อนไม่ถูกส่งมา) |
| POST | `/api/tasks/:id/claim` · `/release` | รับงาน · คืนงานเข้าคิว |
| POST | `/api/tasks/:id/delegate` `{username}` | ส่งต่อให้คนในทีม |
| POST | `/api/tasks/:id/reroute` `{team, reason}` | ย้ายไปทีมอื่น (`platform_admin`) |
| GET/POST | `/api/tasks/:id/comments` | Comment |
| POST | `/api/tasks/:id/complete` `{data}` | ส่งงานผ่านหน้าจอ |
| POST | `/api/workflows/:key/instances` `{input, idempotencyKey?}` | เริ่มงานจาก Release ล่าสุด (กันเริ่มซ้ำด้วย Idempotency Key) |

Error: 401 ไม่มี/Token ผิด · 403 ไม่มีสิทธิ์ · 404 ไม่พบ · 409 สถานะไม่ตรง (เช่นยังไม่ได้รับงาน, งานปิดแล้ว) · 422 ข้อมูลผิด (มีรายการ Field)

## วิธีรัน (Dev/Test)
```sh
docker compose up -d --wait && npm run migrate
npm run api      # http://127.0.0.1:3001, ตรวจ Token กับ Keycloak ของ Compose
npm run worker   # Timer และ Service Step
```

## ผลทดสอบ
- `test/api/inbox-api.test.ts`: Scenario C ผ่าน API ทั้งเส้น — คิวแยกทีม, Claim/ส่งงาน, ส่งต่อในทีม, หน้าจอตามสิทธิ์, ปลอม Payload ได้ 422 พร้อม Field, Comment, ผู้ดูแลย้ายทีม, Audit ครบ, เริ่มงานซ้ำด้วย Key เดิมได้ Instance เดิม
- ทดลองจริงกับ Keycloak: Token ของ bob → `/api/me` ได้ 200; ไม่มี Token ได้ 401
- รวมทั้ง Repo: `npm test` → 112/112 ผ่าน

## ยังไม่ทำ
Notification (Email ผ่าน Mailpit / In-app), Business Calendar ของ SLA, Escalation อัตโนมัติ, Attachment (Object Storage), หน้าจอ Inbox (Frontend) — ทำต่อพร้อม Builder UI
