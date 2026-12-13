# PROGRESS LOG

รูปแบบการบันทึกอยู่ใน `docs/spec/AGENTS.md` §5

## 2026-12-09 — Claude (AI), project thread "Draft AI Dynamic Workflow Platform spec"
- Phase / งาน: ก่อน Phase 1 — วิเคราะห์ความต้องการและร่าง Project Specification
- สิ่งที่ทำ: วิเคราะห์ Brief, หาความต้องการที่ตกหล่น (G1–G18) และจุดขัดแย้ง (C1–C9), เปรียบเทียบสถาปัตยกรรม A/B/C (ตรวจ License จากเว็บ), ประมาณการใหม่, ร่าง Spec 9 ไฟล์ V0.2; ผู้ใช้ตรวจแล้วและอนุมัติ D01–D15 ตามข้อเสนอ
- ไฟล์ที่แก้: `docs/spec/*.md` (9 ไฟล์), `docs/PROGRESS.md`
- คำสั่งทดสอบที่รัน + ผลจริง: ไม่มี (งานเอกสารเท่านั้น ไม่ได้แก้โค้ด)
- ปัญหาค้าง / ความเสี่ยงใหม่: ดู DEVELOPMENT_PLAN §6
- การตัดสินใจที่รอรายละเอียด: D03 (Hosting), D05 (IdP), D06 (AI Provider), D10 (NFR จริง), D12 (ทีม/งบ)
- จุดเริ่มงานถัดไป: รอการยืนยันให้เริ่ม Phase 1 (POC-1 Engine, POC-2 Dynamic UI, POC-3 AI Change Set) และเขียน ADR-001..008

## 2026-12-09 — Claude (AI), project thread "Draft AI Dynamic Workflow Platform spec" (ต่อ)
- Phase / งาน: Phase 1 — ตัดสินใจที่เหลือ, ADR, POC-1 Engine
- สิ่งที่ทำ: ผู้ใช้มอบให้ตัดสินใจ D03/D05/D06/D10/D12 → เลือกค่าเริ่มต้นที่เปลี่ยนได้; เขียน ADR-001..008; สร้าง POC-1 (`src/runtime/`, schema `rt`) พร้อม `ExecutionBackend` Interface และ Conformance Suite; เพิ่ม CI
- ไฟล์ที่แก้: `db/migrations/002_runtime_poc.sql`, `src/runtime/*`, `test/runtime/*`, `test/helpers.ts` (ล้าง schema `rt` ด้วย), `package.json` (+json-logic-js MIT), `docs/adr/*`, `docs/poc/POC-1-engine.md`, `docs/spec/PROJECT_OVERVIEW.md`, `docs/spec/AGENTS.md`, `.github/workflows/ci.yml`, README
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck` ผ่าน; `npm test` (PostgreSQL 16 local) → tests 32, pass 32, fail 0
- ปัญหาค้าง / ความเสี่ยงใหม่: ยังไม่ได้รัน Temporal จริง (ตรวจเฉพาะ Interface Mapping); ยังไม่ได้ทดสอบโหลด
- การตัดสินใจที่รอ: ยืนยันกับ IT/กฎหมายก่อน Production (D03, D05, D06), ปริมาณงานจริง (D10), ทีม/งบจริง (D12)
- จุดเริ่มงานถัดไป: POC-2 Dynamic UI (JSON Schema + UI Schema + Field Permission + Responsive Grid) และ POC-3 AI Change Set; จากนั้น Gate สิ้น Phase 1

## 2026-12-09 — Claude (AI), project thread "Draft AI Dynamic Workflow Platform spec" (ต่อ 2)
- Phase / งาน: Phase 1 — POC-2 Dynamic UI และ POC-3 AI Change Set
- สิ่งที่ทำ: Screen Metadata + สิทธิ์ต่อ Field ที่ Server + Responsive Grid + Component Registry (POC-2); Change Set Schema, Apply/Validate/Diff, AI Gateway (Redaction, Budget, Usage), Anthropic Provider, Human approval, Eval Script 20 ข้อ (POC-3)
- ไฟล์ที่แก้: `src/ui/*`, `src/ai/*`, `src/runtime/backend.ts` + `pg-backend.ts` (+`getTask`), `test/ui/*`, `test/ai/*`, `scripts/poc2-preview.ts`, `scripts/poc3-eval.ts`, `docs/poc/POC-2-dynamic-ui.md`, `docs/poc/POC-3-ai-changeset.md`, `docs/poc/img/*`, `docs/spec/AGENTS.md`, README, `package.json` (+ajv, ajv-formats, react, react-dom, @anthropic-ai/sdk; MIT และ Apache-2.0), `tsconfig.json` (jsx)
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck` ผ่าน; `npm test` (PostgreSQL 16 local) → tests 69, pass 69, fail 0; `scripts/poc2-preview.ts` สร้างภาพ 6 ภาพ; `scripts/poc3-eval.ts` ไม่ได้รันกับโมเดลจริง (ไม่มี Credential, exit 2)
- ปัญหาค้าง / ความเสี่ยงใหม่: เกณฑ์ POC-3 (≥ 80% ใน 20 ตัวอย่าง) ยังไม่ได้วัด
- การตัดสินใจที่รอ: บัญชี Anthropic สำหรับ Dev/Test (D06) เพื่อรัน Eval
- จุดเริ่มงานถัดไป: รัน POC-3 Eval เมื่อมี Credential → Gate สิ้น Phase 1 (สรุปผล 3 POC และตัดสินใจเริ่ม Phase 2)

## 2026-12-09 — Claude (AI), project thread "Draft AI Dynamic Workflow Platform spec" (ต่อ 3)
- Phase / งาน: ปิด Phase 1 — สรุป Gate (M0)
- สิ่งที่ทำ: ผู้ใช้ให้สรุป Phase 1 โดยไม่รอ POC-3 Eval กับโมเดลจริง; เขียน `docs/PHASE-1-GATE.md` (ผลเทียบเกณฑ์, สิ่งที่ยังไม่ได้วัด, ความเสี่ยง, ข้อเสนอ Phase 2, สิ่งที่ต้องการจากผู้ใช้)
- ไฟล์ที่แก้: `docs/PHASE-1-GATE.md`, `docs/spec/AGENTS.md`, `docs/PROGRESS.md`
- คำสั่งทดสอบที่รัน + ผลจริง: ไม่ได้แก้โค้ด; ผลล่าสุดบน main: tests 69, pass 69, fail 0 (CI ของ PR #4 ผ่าน)
- ปัญหาค้าง / ความเสี่ยงใหม่: POC-3 Eval ยังไม่ได้รัน; Spec ยังไม่เป็น V1.0; R12 การตัดสินใจแบบเปลี่ยนได้ค้างนาน
- การตัดสินใจที่รอ: อนุมัติ Conditional Go, Spec V1.0, บัญชี Anthropic Dev/Test (D06), ทีม/งบจริง (D12)
- จุดเริ่มงานถัดไป: เมื่ออนุมัติ — ร่าง Spec V1.0 และเริ่ม Phase 2 (Engine production-grade, IAM, Builder, Task Inbox)

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform"
- Phase / งาน: Phase 2 เริ่ม — Spec V1.0 (ร่าง) และ Environment Dev/Test
- สิ่งที่ทำ: ผู้ใช้อนุมัติ Conditional Go, ใช้สมมติฐานทีม/งบ (D12) ไปก่อน, ให้ร่าง Spec V1.0 และให้ Merge งานของ AI เองเมื่อ CI ผ่าน (รายงานภายหลัง); ปรับ Spec 9 ไฟล์เป็น V1.0 (ร่างเพื่ออนุมัติ) ให้ตรงกับผล POC; เพิ่ม Docker Compose (PostgreSQL 16, Keycloak 26.7.1 + Realm สังเคราะห์, SeaweedFS S3, Mailpit)
- ไฟล์ที่แก้: `docs/spec/*.md`, `compose.yaml`, `dev/**`, `.env.example`, `docs/dev-environment.md`, README, `.github/workflows/ci.yml`
- คำสั่งทดสอบที่รัน + ผลจริง: `docker compose up -d --wait` ทุก Service Healthy; `npm test` บน PostgreSQL ของ Compose → 69/69 ผ่าน; ขอ Token (bob) ได้ `sub`, `groups: [/org/team_b]`, `roles: [task_worker]`, `aud: workflow-api`; S3 PUT 200, อ่านแบบไม่ยืนยันตัวตน 403
- ปัญหาค้าง: quay.io ถูกบล็อกในสภาพแวดล้อม AI จึงใช้ Image ของ Keycloak จาก Docker Hub (`keycloak/keycloak`)
- จุดเริ่มงานถัดไป: Engine production-grade (Worker loop, graceful shutdown, metrics, property-based test)

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ)
- Phase / งาน: Phase 2 — Engine ระดับ Production (ส่วนแรก)
- สิ่งที่ทำ: WorkerRunner (Loop, Backoff, Graceful Stop, Metrics), Worker Process + `/metrics` `/health`, Property-based Test (fast-check); พบ Join `all` รอตลอดไปเมื่อรับทางเลือกของ Exclusive โดยตรง → เพิ่มกฎใน `validateGraph`
- ไฟล์ที่แก้: `src/runtime/worker-runner.ts`, `src/runtime/worker-main.ts`, `src/runtime/definition.ts`, `test/runtime/property.test.ts`, `test/runtime/worker-runner.test.ts`, `package.json` (+fast-check MIT, script `worker`), `docs/phase2/01-engine-hardening.md`, `docs/spec/ARCHITECTURE.md` §5.3
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck` ผ่าน; `npm test` → 76/76 ผ่าน; Property 400 กรณีผ่าน
- จุดเริ่มงานถัดไป: Artifact/Version/Release Model + เก็บ Screen Definition ในฐานข้อมูล

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 2)
- Phase / งาน: Phase 2 — IAM
- สิ่งที่ทำ: Migration `iam` + `audit`; OIDC Verifier (jose, MIT); Directory Sync จาก Claims; Policy ศูนย์กลาง (Deny by default, SoD, Audit)
- ไฟล์ที่แก้: `db/migrations/003_iam.sql`, `src/iam/*`, `test/iam/iam.test.ts`, `test/helpers.ts` (ล้าง schema ใหม่), `.github/workflows/ci.yml` (Keycloak ใน CI), `docs/phase2/02-iam.md`, `package.json` (+jose)
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck` ผ่าน; IAM tests 25/25 ผ่าน (รวม Keycloak จริง)
- จุดเริ่มงานถัดไป: Artifact/Version/Release Model

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 3)
- Phase / งาน: Phase 2 — Artifact/Version/Release
- สิ่งที่ทำ: Schema `design` (artifacts, versions, draft_locks, change_requests, change_reviews, releases, release_items) พร้อม Trigger Immutability และ SoD; `ArtifactService` (create, newDraft, lock, saveDraft, validate, submit, review/publish, export/import); `TaskScreenService` ดึงหน้าจอจาก Release
- ไฟล์ที่แก้: `db/migrations/004_design.sql`, `src/design/artifacts.ts`, `src/ui/task-screens.ts`, `test/design/artifacts.test.ts`, `docs/phase2/03-artifacts-releases.md`
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck` ผ่าน; `npm test` → 110/110 ผ่าน
- จุดเริ่มงานถัดไป: HTTP API + Task Inbox (My/Team Tasks, Claim, Reassign, Delegate, Comment, SLA)

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 4)
- Phase / งาน: Phase 2 — HTTP API + Task Inbox
- สิ่งที่ทำ: Schema `work` (claims, routing, comments, view open_tasks), `rt.tasks.assignee_team`; `TaskInbox` (mine, team, claim, release, delegate, reroute, comments, open, complete); HTTP API (`node:http`, ไม่เพิ่ม Dependency) + `npm run api`; Policy `instance.start`
- ไฟล์ที่แก้: `db/migrations/005_work.sql`, `src/work/inbox.ts`, `src/api/*`, `src/runtime/{pg-backend,types}.ts`, `src/iam/policy.ts`, `test/api/inbox-api.test.ts`, `docs/phase2/04-task-inbox-api.md`
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck` ผ่าน; `npm test` → 112/112 ผ่าน; Smoke กับ Keycloak จริง 200/401
- จุดเริ่มงานถัดไป: Workflow Builder (Frontend: Canvas, Inspector, Validation, Import/Export, Draft Lock) + Design API

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 5)
- Phase / งาน: Phase 2 — Workflow Builder (Design API + หน้าเว็บ)
- สิ่งที่ทำ: Design API ครบวงจร (สร้าง/ล็อก/บันทึก/ตรวจ/ส่ง/Diff/อนุมัติ/ส่งออก/นำเข้า); หน้าเว็บ React + Vite + React Flow (MIT) + oidc-client-ts (Apache-2.0): Inbox, Builder (Canvas + Inspector), Reviews; `npm run seed`; `scripts/ui-smoke.ts`
- ไฟล์ที่แก้: `src/api/*`, `web/**`, `scripts/dev-seed.ts`, `scripts/ui-smoke.ts`, `test/api/design-api.test.ts`, `docs/phase2/05-workflow-builder.md`, `docs/phase2/img/*`, CI (Build Web)
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck` (Backend + Web) ผ่าน; `npm run build:web` ผ่าน; `npm test` → 113/113 ผ่าน; `ui-smoke` กับ Keycloak จริงผ่านครบ 4 บทบาท
- จุดเริ่มงานถัดไป: ปิดงานที่เหลือของ Phase 2 (Notification, Calendar/Escalation, Loop/Return ใน Parallel, E2E ใน CI) แล้วสรุป Gate Phase 2

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 6)
- Phase / งาน: Phase 2 — Notification ทางอีเมล (Mailpit)
- สิ่งที่ทำ: `db/migrations/006_notify.sql` (Outbox), `src/notify/{mailer,notifier}.ts` (nodemailer MIT-0), รันใน Worker, CI เปิด Mailpit
- คำสั่งทดสอบที่รัน + ผลจริง: `test/notify/notifier.test.ts` 6/6 ผ่าน (รวมส่งจริงไป Mailpit); ทดสอบ Worker จริงกับ `workflow_dev` ได้อีเมลงานใหม่ใน Mailpit
- จุดเริ่มงานถัดไป: Business Calendar + Escalation

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 7)
- Phase / งาน: Phase 2 — Business Calendar + Escalation
- สิ่งที่ทำ: `007_calendar_escalation.sql`, `src/runtime/calendar.ts`, `src/work/escalation.ts`, Field `slaCalendar`/`escalateTo` ใน Engine + Builder, Notifier ส่งเรื่องเกิน SLA ถึงทีมเดิม
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck`, `npm run build:web` ผ่าน; `npm test` → 132/132 ผ่าน (รวม Keycloak และ Mailpit)
- จุดเริ่มงานถัดไป: Loop/Return ใน Parallel

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 8)
- Phase / งาน: Phase 2 — Loop ผ่าน Join, Return ในงานคู่ขนาน, Loop Guard
- สิ่งที่ทำ: `008_loops_returns.sql` (rt.forks, fork_path/branch_path ของ Token, join_fired ต่อ Fork, rt.node_visits), Engine + Validation + Builder
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck`, `npm run build:web` ผ่าน; `npm test` → 139/139 ผ่าน
- จุดเริ่มงานถัดไป: E2E (Browser) ใน CI

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 9)
- Phase / งาน: Phase 2 — E2E ผ่าน Browser ใน CI
- สิ่งที่ทำ: `scripts/e2e.sh`, `scripts/ui-smoke.ts` (ตรวจอีเมลใน Mailpit, Login ล่วงหน้าเพราะ JIT), CI Job `e2e` + Artifact, `playwright` devDependency
- คำสั่งทดสอบที่รัน + ผลจริง: `scripts/e2e.sh` กับฐานข้อมูลใหม่ `workflow_e2e` ผ่านครบทุกขั้น
- จุดเริ่มงานถัดไป: Scenario A และ B จาก Builder

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 10)
- Phase / งาน: Phase 2 — Scenario A และ B รันจาก Builder (เกณฑ์ปิด Phase 2)
- สิ่งที่ทำ: `scenarios/`, `scripts/scenario-files.ts`, `scripts/scenarios-e2e.ts` (ใน CI), Builder (แก้รหัส, ผูกหน้าจอ, วางตำแหน่ง), Inbox "เริ่มงานใหม่", `GET /api/workflows`, หน้าจอพื้นฐาน, ทีม D + dave
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck`, `npm run build:web` ผ่าน; `npm test` → 143/143 ผ่าน; `scripts/scenarios-e2e.ts` กับฐานข้อมูลใหม่ผ่านครบ 12 ขั้น
- จุดเริ่มงานถัดไป: สรุป Gate Phase 2

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 11)
- Phase / งาน: สรุป Gate ปิด Phase 2
- สิ่งที่ทำ: `docs/PHASE-2-GATE.md` — เกณฑ์ Gate ผ่านครบ, เสนอปิด Phase 2 และเริ่ม Phase 3 แบบมีเงื่อนไข
- คำสั่งทดสอบที่รัน + ผลจริง: main หลัง PR #16 — `npm test` 143/143 ผ่าน, CI Job `test` และ `e2e` ผ่าน
- จุดเริ่มงานถัดไป: รอผู้ใช้อนุมัติ Gate Phase 2

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 12)
- Phase / งาน: Phase 3 — แผนงาน + Screen Designer
- สิ่งที่ทำ: `docs/phase3/00-plan.md`, `web/src/pages/ScreenDesigner.tsx`, `src/ui/designer.ts`, Renderer ใช้ Container query, `GET /api/teams`, `GET /api/screen-fields`, `scripts/designer-e2e.ts` ใน CI
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck`, `npm run build:web` ผ่าน; `npm test` → 150/150 ผ่าน; `scripts/designer-e2e.ts` ผ่านครบ 6 ขั้น
- จุดเริ่มงานถัดไป: แนบไฟล์ผ่าน SeaweedFS + ตัวดู PDF/รูปภาพ

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 13)
- Phase / งาน: Phase 3 — Screen Designer (PR #18), คู่มือรันในเครื่อง, แนบไฟล์ + ตัวดู PDF/รูปภาพ
- สิ่งที่ทำ: `src/files/` (S3 SigV4, FileService), Migration `009_files.sql`, API ไฟล์, ตัวดูไฟล์ใน Renderer, ช่องใบเสนอราคาใน Scenario A; เดโม Cloudflare หยุดตามคำขอผู้ใช้ (ไม่ merge, เก็บ patch ไว้)
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck`, `npm run build:web` ผ่าน; `npm test` 153/153 ผ่าน; `scripts/e2e.sh` ผ่านครบ
- จุดเริ่มงานถัดไป: Component แผนที่

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 14)
- Phase / งาน: Phase 3 — Component แผนที่ + Component พื้นฐานเพิ่ม
- สิ่งที่ทำ: `src/ui/geo.ts`, `src/ui/map.tsx` (MapLibre + Turf), `eng.map_point` 1.1.0, `eng.map_draw` 1.0.0, Scenario B วาดแนวสาย/พื้นที่; `core.radio`, `core.table`, `core.computed`, วันที่ พ.ศ., Validation ฝั่ง Client, ไทย/EN
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck`, `npm run build:web` ผ่าน; `npm test` 161/161 ผ่าน; `scripts/e2e.sh` ผ่านครบ
- จุดเริ่มงานถัดไป: Component manifest ครบ + Contract tests

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 15)
- Phase / งาน: Phase 3 — Component manifest ครบ + Contract tests
- สิ่งที่ทำ: Manifest ครบ 10 หัวข้อ + `examples`, `manifestSchema` ตรวจตอน register, Lifecycle มีผลกับ Palette/validateScreen, `src/ui/contract.ts`, `test/ui/contract.test.ts`, `docs/phase3/05-component-contract.md`
- คำสั่งทดสอบที่รัน + ผลจริง: `npm run typecheck` ผ่าน; `npm test` 177/177 ผ่าน
- จุดเริ่มงานถัดไป: Gate Phase 3 — สร้างหน้าจอ Scenario A/B/C จาก Builder

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 16)
- Phase / งาน: Phase 3 — Gate: หน้าจอ Scenario A/B/C สร้างจาก Screen Designer
- สิ่งที่ทำ:
  - `scripts/screens-gate-e2e.ts`: สร้าง 9 หน้าจอผ่าน Designer เทียบกับ Definition แล้วรัน Scenario C จาก Inbox
  - Scenario C ใน `scenarios/definitions.ts`
  - `test/ui/designable.test.ts`
  - กฎจาก Config: text minLength/pattern, number min/max, table column min/max
  - ชื่อช่องแบบกลุ่ม
  - แก้บั๊กรายการข้อมูลจากขั้นตอนก่อนหน้าที่ซ้ำ
  - `docs/PHASE-3-GATE.md`
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `npm run typecheck` และ `npm run build:web` ผ่าน
  - `npm test` 188/188 ผ่าน
  - `scripts/e2e.sh` ผ่านครบ
- จุดเริ่มงานถัดไป: ผู้ใช้อนุมัติปิด Phase 3 แล้ว — เริ่ม Phase 4 (Data Mapping & Integration)

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 17)
- Phase / งาน: Phase 4 — แผนงาน, Data Dictionary, Reference Data
- สิ่งที่ทำ:
  - เอกสาร: `docs/phase4/00-plan.md`, `01-shared-data.md`
  - Migration `010_data.sql`, `src/data/` (service, checks)
  - API `/api/data/*`, หน้า "ข้อมูลกลาง", ผูกช่องหน้าจอกับพจนานุกรม
  - Dropdown จากข้อมูลอ้างอิง
  - แก้ Spec D14 เป็น JSON Logic ตามที่ผู้ใช้เลือก
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `npm run typecheck` และ `npm run build:web` ผ่าน
  - `npm test` 191/191 ผ่าน
  - `scripts/data-e2e.ts` ผ่าน
- จุดเริ่มงานถัดไป: Mapping + Expression + Lineage

## 2026-12-09 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 18)
- Phase / งาน: Phase 4 งานที่ 2: Mapping, Expression, Lineage, ประวัติค่า, Projection
- สิ่งที่ทำ:
  - Migration `011_mapping.sql`
  - `src/data/expression.ts`, `mapping.ts`, `workflow-data.ts`
  - Runtime ใช้ Mapping และ Input กับ Handler
  - API Lineage และค้นหางาน
  - Mapping Editor ใน Builder และส่วนค้นหางานในหน้าข้อมูลกลาง
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `npm run typecheck` และ `npm run build:web` ผ่าน
  - `npm test` 198/198 ผ่าน
  - `scripts/e2e.sh` ทั้งชุด (รวม `mapping-e2e.ts`) ผ่าน
- จุดเริ่มงานถัดไป: Integration Gateway (REST Connector + Mock)

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 19)
- Phase / งาน: Phase 4 งานที่ 3: Integration Gateway
- สิ่งที่ทำ:
  - Migration `012_integration.sql` และโค้ดใน `src/integration/` (config, gateway, secrets, service)
  - Worker เรียก `integration:<connector>.<operation>`
  - หน้า "การเชื่อมต่อ"
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `npm run typecheck` และ `npm run build:web` ผ่าน
  - `npm test` 205/205 ผ่าน
  - `scripts/e2e.sh` ทั้งชุด (รวม `integration-e2e.ts`) ผ่าน
- จุดเริ่มงานถัดไป: Webhook ขาเข้า (HMAC), Event Wait, Inbound API

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 20)
- Phase / งาน: Phase 4 งานที่ 4–6: Webhook ขาเข้า, Node รอเหตุการณ์, Inbound API, Scheduled Integration และ Gate
- สิ่งที่ทำ:
  - Migration `013_events.sql`
  - `src/integration/inbound.ts` (HMAC, กันซ้ำ) และ `scheduler.ts`
  - Node ชนิด `wait` ใน Runtime และ Builder
  - ส่วนกำหนดการในหน้า "การเชื่อมต่อ"
  - Gate `scripts/phase4-gate-e2e.ts` และ `docs/PHASE-4-GATE.md`
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `npm run typecheck` และ `npm run build:web` ผ่าน
  - `npm test` 209/209 ผ่าน
  - `scripts/phase4-gate-e2e.ts` ผ่าน
- จุดเริ่มงานถัดไป: รอผู้ใช้อนุมัติปิด Phase 4

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 21)
- Phase / งาน: ปิด Phase 4 และเริ่ม Phase 5
- สิ่งที่ทำ:
  - ผู้ใช้อนุมัติปิด Phase 4 และบันทึกไว้ใน `docs/PHASE-4-GATE.md`
  - เขียนแผน `docs/phase5/00-plan.md`
- จุดเริ่มงานถัดไป: Phase 5 งานที่ 1 (Dependency Graph + Impact Analysis)

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 22)
- Phase / งาน: Phase 5 งานที่ 1: Dependency Graph และ Impact Analysis
- สิ่งที่ทำ:
  - `src/design/impact.ts`
  - API `/api/versions/:id/impact` และ `/api/dependents/:kind/:key`
  - ส่วนผลกระทบในหน้า "รออนุมัติ"
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `npm run typecheck` และ `npm run build:web` ผ่าน
  - `npm test` 215/215 ผ่าน
  - `scripts/impact-e2e.ts` ผ่าน
- จุดเริ่มงานถัดไป: งานที่ 2 Change Request ครบวงจร (Rollback, SoD, เวอร์ชันเดิมทำต่อ)

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 23)
- Phase / งาน: Phase 5 งานที่ 2–3: Rollback, ประวัติเวอร์ชัน, ย้ายงานข้ามเวอร์ชันทีละรายการ
- สิ่งที่ทำ:
  - Migration `014_migration.sql`
  - `src/design/migration.ts` และ `PgExecutionBackend.migrate()`
  - `ArtifactService.rollback()` และ `history()`
  - หน้า "ย้ายงาน" และส่วนประวัติในหน้าออกแบบ
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `npm run typecheck` และ `npm run build:web` ผ่าน
  - `npm test` 217/217 ผ่าน
  - `scripts/release-e2e.ts` ผ่าน
- จุดเริ่มงานถัดไป: งานที่ 4 Simulation Namespace + Regression Suite

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 24)
- Phase / งาน: Phase 5 งานที่ 4: Simulation Namespace และชุดทดสอบ Regression
- สิ่งที่ทำ:
  - `src/sim/` (Sandbox ที่ Rollback เสมอ, Simulator, SimulationService)
  - Migration `015_simulation.sql`
  - แผงทดสอบจำลองใน Builder และผล Regression ในหน้ารออนุมัติ
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `npm run typecheck` และ `npm run build:web` ผ่าน
  - `npm test` 223/223 ผ่าน
  - `scripts/sim-e2e.ts` ผ่าน
- จุดเริ่มงานถัดไป: งานที่ 5–6 AI Assistant + Golden Set (Provider จำลอง)

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 25)
- Phase / งาน: Phase 5 งานที่ 5–6: AI Assistant และ Golden Set (Provider จำลอง)
- สิ่งที่ทำ:
  - `src/ai/assistant.ts`: ข้อเสนอ, Validator Loop, Impact, Regression, นำไปใช้หรือไม่ใช้
  - Change Set ของหน้าจอและ Mapping
  - Prompt Template ที่มีเวอร์ชัน
  - Provider จำลองและตัวเลือก `AI_PROVIDER`
  - Golden Set 32 ข้อพร้อม Eval Harness
  - Migration `016_ai.sql`
  - แผง "ผู้ช่วย AI" ใน Builder และ Screen Designer
  - แก้ Builder ให้ไม่ขึ้นสถานะยังไม่บันทึกตอนเปิดหน้า และให้ Canvas พอดีหลังโหลดใหม่
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `npm run typecheck` และ `npm run build:web` ผ่าน
  - `npm test` 231/231 ผ่าน
  - `scripts/ai-eval.ts` 32/32 ผ่าน
  - `scripts/ai-e2e.ts` ผ่าน
- การตัดสินใจที่รอ: การรัน Golden Set กับโมเดลจริง ซึ่งต้องใช้ API Key และส่งข้อมูลสังเคราะห์ออกนอกเครื่อง
- จุดเริ่มงานถัดไป: งานที่ 7: Gate (Scenario D, E)

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 26)
- Phase / งาน: Phase 5 งานที่ 7: Gate (Scenario D, E)
- สิ่งที่ทำ:
  - การลงทะเบียน Component ผ่านการอนุมัติ:
    - `src/design/components.ts` และ Migration `017_components.sql`
    - Contract Test ใน Sandbox
    - เมื่ออนุมัติ ระบบรัน Regression ของทุก Workflow
  - เพิ่ม `ext.boq_calculator` ใน Build (`src/ui/extensions.ts`) และตัวแสดงผล
  - เพิ่ม Role `ai_service` ซึ่งอ่านได้อย่างเดียว (AT-26) และผู้ใช้ Dev `ai.assistant`
  - เพิ่มข้อ D01 ใน Golden Set
  - เพิ่ม `scripts/phase5-gate-e2e.ts` และ `docs/PHASE-5-GATE.md`
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `npm run typecheck` และ `npm run build:web` ผ่าน
  - `npm test` 237/237 ผ่าน
  - `scripts/ai-eval.ts` 33/33 ผ่าน
  - `scripts/phase5-gate-e2e.ts` ผ่าน 9 ขั้น
- หมายเหตุ: Realm ของ Keycloak มี Role และผู้ใช้เพิ่ม เครื่องที่มีฐาน Keycloak เดิมต้องลบฐาน `keycloak` แล้วเริ่ม Container ใหม่จึงจะ Import Realm อีกครั้ง
- การตัดสินใจที่รอ:
  - ผู้ใช้อนุมัติปิด Phase 5
  - การรัน Golden Set กับโมเดลจริง
- จุดเริ่มงานถัดไป: Phase 6 เมื่อได้รับอนุมัติ

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 27)
- Phase / งาน: ปิด Phase 5 (ผู้ใช้อนุมัติ) และเริ่ม Phase 6
- สิ่งที่ทำ:
  - บันทึก `docs/PHASE-5-GATE.md` เป็นอนุมัติแล้ว
  - เพิ่มแผน `docs/phase6/00-plan.md`
- คำสั่งทดสอบที่รัน + ผลจริง: ไม่มี (งานเอกสาร) ผลก่อนหน้านี้: PR #31 ผ่าน `test` และ `e2e` ใน CI
- จุดเริ่มงานถัดไป: Phase 6 งานที่ 1: ตาราง AT เทียบกับ Test

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 28)
- Phase / งาน: Phase 6 งาน 1 (ตาราง AT) รอบ 1a และ 1b
- สิ่งที่ทำ:
  - `docs/phase6/01-traceability.md`: ตาราง AT-01..36 เทียบ Test ที่รันใน CI
  - 1a (PR #33): AT-04 ตอบ 403 + Audit, AT-15 ครบ 50 ครั้ง, AT-29, AT-32 กวาดหา Secret ทุกตาราง
  - 1b: SLA เตือนก่อนครบ, Role `process_owner`, หน้า "ติดตามงาน", คิวข้อขัดข้องพร้อม Retry / Skip / Cancel, พัก/ทำต่อ/ยกเลิกงาน (`docs/phase6/02-operations.md`)
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `npm test` 242/242 ผ่าน (ก่อนเพิ่มกรณีสิทธิ์ใน iam.test.ts)
  - `scripts/ops-e2e.ts` ผ่าน 6 ขั้น
- การตัดสินใจที่รอ: Role Process Owner ใน REQUIREMENTS ยังเป็น [ข้อเสนอ]
- จุดเริ่มงานถัดไป: 1c Audit Hash Chain (AT-30)

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 29)
- Phase / งาน: Phase 6 งาน 1c: Audit Hash Chain (AT-30)
- สิ่งที่ทำ:
  - Migration `019_audit_chain.sql`: ตาราง `audit.chain` และฟังก์ชัน `audit.seal` / `audit.verify`
  - Worker ผนึก Audit ทุก 2 วินาที
  - Role `auditor` และผู้ใช้ Dev `ann`
  - หน้า Audit Log (`docs/phase6/03-audit-chain.md`)
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `test/iam/audit-chain.test.ts` 3/3 ผ่าน
  - `scripts/ops-e2e.ts` 7 ขั้น ผ่าน
- จุดเริ่มงานถัดไป: 1d Org Unit Data Scope (AT-31)

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 30)
- Phase / งาน: Phase 6 งาน 1e: Annotation (AT-35) และมือถือ (AT-36)
- สิ่งที่ทำ:
  - ชั้นหมายเหตุบน PDF/รูปแยกจากไฟล์ (`020_annotations.sql`) และหน้าต่าง Annotator (pdfjs-dist)
  - คิวงานบนมือถือแสดงรายการหรือแสดงงานอย่างใดอย่างหนึ่ง (`docs/phase6/04-annotation-mobile.md`)
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `test/files/files-api.test.ts` 4/4 ผ่าน
  - `scripts/annotate-mobile-e2e.ts` 5 ขั้น ผ่าน (รอบแรกพบหน้าคิวงานบีบกันบนมือถือ แก้แล้ว)
- การตัดสินใจที่รอ: วิธีที่หน่วยงานที่สองใช้ Template (AT-31)

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 31)
- Phase / งาน: Phase 6 งาน 2: Security ตาม OWASP ASVS L2 (ส่วนที่ตรวจอัตโนมัติ)
- สิ่งที่ทำ:
  - Deny-by-default ทุก Route, Security Headers, Rate limit ใน API (`src/api/server.ts`, `src/api/compose.ts`)
  - Test SQL ใช้ Parameter เสมอ และขั้น "Security check" ใน CI (npm audit, License, Secret scan)
  - รายงาน ASVS พร้อมช่องว่างก่อน Production (`docs/phase6/05-security-asvs.md`)
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `test/api/security.test.ts` 3/3 ผ่าน, `test/security/sql-static.test.ts` 2/2 ผ่าน
  - `scripts/security-check.ts` ผ่าน (0 ช่องโหว่, 89 Package, 258 ไฟล์)
- การตัดสินใจ: AT-31 ผู้ใช้เลือก "คัดลอก Template พร้อมจับคู่ทีม" (ทำในงาน 1d ถัดไป)
- การตัดสินใจที่รอ: KMS/Vault, สแกน Virus, Pen-test ภายนอก
- เพิ่มเติม งาน 1d (AT-31): คัดลอก Template พร้อมจับคู่ทีม และบังคับ Data Scope ตาม Org Unit (`docs/phase6/06-org-unit-template.md`)
  - `test/api/org-units-api.test.ts` ผ่าน, `scripts/org-unit-e2e.ts` 5 ขั้น ผ่าน

## 2026-12-10 — Claude (AI), project thread "Build Phase 2 workflow platform" (ต่อ 32)
- Phase / งาน: Phase 6 งาน 3–7 (Load test, Backup/DR, Observability, Runbook/คู่มือ/UAT, สรุป Gate)
- สิ่งที่ทำ:
  - `scripts/load-test.ts`: 450 ผู้ใช้พร้อมกัน และพุ่งสูง 750 งาน (`docs/phase6/07-load-test.md`)
  - `scripts/dr-drill.ts` (อยู่ใน e2e.sh): สำรอง กู้คืนไปฐานข้อมูลและ Bucket ใหม่ ตรวจครบ (AT-34) (`08-backup-dr.md`)
  - `src/obs/metrics.ts`: Metrics, Health, Request ID, Access Log แบบ JSON; `ops/observability/` (Alert 13 ตัว, Dashboard) (`09-observability.md`)
  - Runbook, คู่มือผู้ใช้, Checklist UAT (`10`–`12`) และ `docs/PHASE-6-GATE.md`
- คำสั่งทดสอบที่รัน + ผลจริง:
  - `npm test` 270/270 ผ่าน (รวม `test/obs/*` 6 ตัวใหม่)
  - load-test ผ่านทั้ง A, B, C; dr-drill ผ่านทุกขั้น; security-check ผ่าน
- การตัดสินใจที่รอ: ปิด Phase 6 ฝั่งในเครื่อง และรายการในข้อ 4 ของ `docs/PHASE-6-GATE.md`

## 2026-12-13 — Claude (AI), project thread "Auto keys and archive for workflows, screens"
- Phase / งาน: ปรับหน้า "ออกแบบ Workflow" (คีย์อัตโนมัติ, ไม่ต้องมีทีมเจ้าของ, เก็บถาวร/ลบ)
- สิ่งที่ทำ:
  - สร้าง key อัตโนมัติจากชื่อ (`src/design/keys.ts`); ชื่อไทยล้วนได้ key สั้นที่สุ่มให้; key ที่มีอยู่ไม่เปลี่ยน
  - ยกเลิกทีมเจ้าของ: การแก้ไขใช้บทบาทผู้ออกแบบ Workflow อย่างเดียว (`db/migrations/025_artifact_owner_optional.sql`); Org Unit ยังใช้แบ่งขอบเขตข้อมูล
  - เก็บถาวร/กู้คืน (Admin และ Process Owner) และลบเฉพาะที่ไม่เคยอนุมัติใช้งาน (`db/migrations/026_artifact_archive.sql`); ที่เก็บถาวรไม่แสดงตอนเริ่มงานใหม่, Webhook และตั้งเวลา; งานที่ค้างอยู่ทำต่อได้
- คำสั่งทดสอบที่รัน + ผลจริง: `npm test` ผ่านทั้งหมด ยกเว้นเทส S3 (SeaweedFS) ที่ต้องใช้ object store ของ Dev/Test
