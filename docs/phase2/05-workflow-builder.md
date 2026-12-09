# Phase 2 · งานที่ 5: Workflow Builder (Design API + หน้าเว็บ)

วันที่: 9 ธ.ค. 2569 · สถานะ: เสร็จ (รุ่นแรก) · REQUIREMENTS FR-WF, FR-TASK, FR-VER · UI_UX_SPEC S2, S3, S10

## หน้าเว็บ (`web/`, React + Vite + React Flow, Login ด้วย OIDC PKCE)
| หน้า | ผู้ใช้ | ทำอะไรได้ |
|---|---|---|
| งานของฉัน | `task_worker` | คิวของทีม/งานที่รับ, รับงาน, คืนงาน, ส่งต่อ, เปิดหน้าจอของ Task (Field ตามสิทธิ์), ส่งงาน (Server ตรวจ, แสดง Error ราย Field), Comment |
| ออกแบบ Workflow | `workflow_designer` | รายการ Workflow/หน้าจอ, สร้างใหม่, เปิดฉบับร่างจากฉบับใช้งาน, Canvas (ลากวาง, เชื่อมเส้น, ลบ), Inspector (ทีม, SLA, Handler, Timer, Join, เงื่อนไข JSON Logic, ทางค่าเริ่มต้น), บันทึก (ล็อก + Optimistic Concurrency), ตรวจความถูกต้อง, ส่งขออนุมัติ, ส่งออก/นำเข้าไฟล์ |
| รออนุมัติ | `change_approver` | คำขอที่รอ พร้อม Diff เทียบฉบับใช้งาน, อนุมัติและเผยแพร่ / ไม่อนุมัติพร้อมเหตุผล |

ผู้ที่ไม่มีสิทธิ์ไม่เห็นเมนู และ Server ปฏิเสธเสมอแม้เรียก API ตรง

ภาพหน้าจอ (ข้อมูลสังเคราะห์, ถ่ายจาก `scripts/ui-smoke.ts` ที่ Login ผ่าน Keycloak จริง):
[Inbox ทีม B](img/inbox-team-b.png) · [Inbox ทีม C](img/inbox-team-c.png) · [Builder](img/builder.png) · [รออนุมัติ](img/reviews.png)

## Design API (เพิ่มใน `src/api/server.ts`)
`GET /api/artifacts` · `POST /api/artifacts` · `POST /api/artifacts/import` · `POST /api/artifacts/:kind/:key/drafts` · `GET|PUT /api/versions/:id` · `POST|DELETE /api/versions/:id/lock` · `POST /api/versions/:id/validate` · `POST /api/versions/:id/submit` · `GET /api/versions/:id/export` · `GET /api/change-requests` · `GET /api/change-requests/:id/diff` · `POST /api/change-requests/:id/review`

## วิธีรันทั้งระบบ (Dev/Test)
```sh
docker compose up -d --wait
npm run migrate && npm run seed     # ทีมตาม Realm + Workflow Scenario C พร้อมหน้าจอ
npm run api &  npm run worker &  npm run web
# เปิด http://localhost:5173 แล้ว Login ด้วย alice / bob / carol / dana / erin / admin.dev (รหัส dev-only-password)
npx tsx scripts/ui-smoke.ts         # ทดสอบผ่าน Browser จริง + เก็บภาพ
```

## ผลทดสอบ
- `test/api/design-api.test.ts`: สร้าง → ล็อก → บันทึก (Row Version เก่าได้ 409) → ตรวจ → ส่ง → ผู้ส่งอนุมัติเองไม่ได้ (403) → อนุมัติ → รายการ → ส่งออก/นำเข้า → ฉบับร่างได้ทีละฉบับ
- `scripts/ui-smoke.ts` (Browser จริง + Keycloak จริง): bob รับงานและส่งงานผ่านหน้าจอ → งานไปคิวทีม C → dana เปิดฉบับร่าง เพิ่ม SLA 72 ชม. บันทึก ตรวจ ส่ง → erin เห็น Diff `~ แก้ไขขั้นตอน b_design: slaMs` และอนุมัติ → Release ใหม่
- CI: Typecheck ทั้ง Backend และ Web + Build Web + Test ทั้งหมด
- รวม `npm test` → 113/113 ผ่าน

## ข้อจำกัด / งานต่อ
- Screen Designer (ลากวาง Field) ยังไม่มี — หน้าจอแก้ได้ผ่านไฟล์นำเข้า/ส่งออก; Component แผนที่และไฟล์แนบยังเป็นตัวแทน (Phase 3)
- ยังไม่มีปุ่ม "เริ่มงานใหม่" ในหน้าเว็บ (เริ่มผ่าน API ได้)
- Notification, Business Calendar, Escalation, Attachment จริง, Undo/Redo บน Canvas, Accessibility Test
- `ui-smoke` ยังไม่รันใน CI (ต้องเปิด API + Web + Browser) — จะเพิ่มเป็น E2E Job
