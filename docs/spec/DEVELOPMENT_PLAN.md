# DEVELOPMENT_PLAN

**AI Dynamic Workflow Platform** · V1.0 (ร่างเพื่ออนุมัติ) · 9 ธันวาคม 2569
สถานะ: **[ข้อเสนอ + สมมติฐาน]** · ประมาณการอิงแนวทาง A ใน ARCHITECTURE.md · ไม่ยึดกรอบเวลาเดิม (24 สัปดาห์ใน V0.1) [อนุมัติ: ให้ประเมินใหม่ได้]

## 1. สมมติฐานการประมาณการ
- [สมมติฐาน] ทีมหลัก 7 คน (ตาราง §4) ทำงานเต็มเวลา มีประสบการณ์ TypeScript/React/PostgreSQL
- [สมมติฐาน] ใช้ AI Coding Assistant ช่วยพัฒนา คาดว่าเพิ่มผลิตภาพราว 15–25% (รวมไว้ในตัวเลขแล้ว) — ไม่ลดงาน Design/Review/Test
- [สมมติฐาน] ได้ข้อตัดสินใจ D01–D06 ภายใน Phase 1 (ได้แล้ว: D01, D02, D04 อนุมัติ; D03, D05, D06 อนุมัติแบบเปลี่ยนได้); Environment Dev/Test ใช้ Keycloak แทน IdP จริงจนกว่าจะได้ D05 จริง
- [สมมติฐาน] MVP ไม่รวม CAD Editor, Engineering Drawing (DWG), Plugin ภายนอก
- ช่วงเวลาเป็นช่วงความเชื่อมั่นประมาณ 70% (ต่ำ–สูง) ยังไม่ใช่ข้อผูกพัน

## 2. ภาพรวม Phase

| Phase | ระยะเวลา | ทับซ้อน | Gate (เกณฑ์ผ่านเข้า Phase ถัดไป) |
|---|---|---|---|
| 1 Requirements & Architecture | 5–6 สัปดาห์ | — | Spec V1.0 อนุมัติ, ADR-001..008, POC-1..3 ผ่าน |
| 2 Engine & Workflow Builder | 10–12 สัปดาห์ | — | Scenario A, B รันจาก Builder ได้, Engine Test Suite ผ่าน, Crash-recovery Test ผ่าน |
| 3 Dynamic UI & Component Library | 10–12 สัปดาห์ | เริ่มซ้อน Phase 2 ได้ 4 สัปดาห์ (Frontend) | หน้าจอทุก Node ของ Scenario A/B/C สร้างจาก Builder, Component Contract Test ผ่าน |
| 4 Data Mapping & Integration | 8–10 สัปดาห์ | ซ้อน Phase 3 ได้ 4 สัปดาห์ (Backend) | Scenario C (ลดรูป) รันกับ Mock API และ Test API |
| 5 AI Assistant & Simulation | 8–10 สัปดาห์ | Simulation เริ่มซ้อน Phase 4 ได้ | Scenario D, E ผ่าน, AI Proposal Validator ผ่าน Golden Set |
| 6 Integrated Testing, Security & Production Readiness | 6–8 สัปดาห์ | — | TEST_PLAN Release Criteria ครบ, Pen-test ไม่มี High/Critical ค้าง, DR Test ผ่าน, UAT ลงนาม |

**รวม MVP:** ถ้าทำเรียงกัน 47–58 สัปดาห์; หักช่วงทำซ้อนกันราว 10–12 สัปดาห์ = 37–46 สัปดาห์ บวก Buffer 15% (วันหยุด, รอการตัดสินใจ, ระบบภายนอก) ⇒ **ประมาณ 10–13 เดือน**
**Full Platform:** เพิ่มอีก 6–9 เดือนหลัง MVP (ขึ้นกับขอบเขต Engineering/CAD ตาม D07)

**สถานะ (9 ธ.ค. 2569):** Phase 1 ปิดแล้วแบบ Conditional Go (`docs/PHASE-1-GATE.md`); Phase 2 เริ่ม 9 ธ.ค. 2569 โดยผู้ใช้อนุมัติ งานค้างที่ยกมา: POC-3 Eval กับโมเดลจริง (ต้องผ่านก่อน Phase 5)

## 3. รายละเอียดแต่ละ Phase

### Phase 1 — Requirements & System Architecture (5–6 สัปดาห์)
- ยืนยัน D01–D15, NFR (D10), ขอบเขต MVP
- **POC-1 Engine:** Parallel Split/Join + Durable Timer + Kill Worker ระหว่างทำงานแล้วกู้คืน (ต่อยอด Prototype) → ตัดสิน A หรือ B
- **POC-2 Dynamic UI:** Render หน้าจอจาก JSON Schema + UI Schema + Permission ต่อ Field + Responsive Grid
- **POC-3 AI Change Set:** ให้ LLM สร้าง Workflow JSON จากคำอธิบาย Scenario A/B แล้วผ่าน Validator ≥ 80% ใน 20 ตัวอย่าง
- ADR-001..008, Coding Standard, CI Pipeline, Environment Dev/Test
- **ความเสี่ยง:** ตัดสินใจล่าช้า → ทั้งโครงการเลื่อน · **ลด:** Decision Log + Deadline ต่อประเด็น

### Phase 2 — Workflow Engine & Workflow Builder (10–12 สัปดาห์)
- Engine: Token Model, Command/Outbox, Timer, Retry, Idempotency, Cancel/Suspend, Event Log, Incident
- Artifact/Version/Release Model + Lifecycle + Immutability Trigger
- IAM: OIDC Login, Org Unit, Team, Role, Policy Check พื้นฐาน, Audit
- Builder: Canvas, Node Inspector, Validation, Import/Export, Draft Lock
- Task: My/Team Tasks, Claim, Reassign, Delegate, Comment, Attachment, Notification (Email/In-app), SLA + Calendar
- **ความเสี่ยง:** Concurrency/Recovery Bug (สูง) · **ลด:** Property-based Test, Chaos Test (Kill Worker), Code Review 2 คนสำหรับ Engine

### Phase 3 — Dynamic UI & Component Library (10–12 สัปดาห์)
- Component Manifest + Registry + Lifecycle, Renderer, Screen Designer, Preview, Template
- Component ชุด MVP (COMPONENT_SPEC §5): Basic, Document (Upload, PDF/Image Viewer, Annotation), Engineering (Map, Coordinate, Point/Line/Polygon, Distance)
- Field-level Permission ทั้ง Client/Server, i18n ไทย/อังกฤษ
- **ความเสี่ยง:** Scope Engineering Component ขยาย (สูง) · **ลด:** ล็อกขอบเขตตาม D07/D08, Time-box ต่อ Component

### Phase 4 — Data Mapping & Integration (8–10 สัปดาห์)
- Data Dictionary, Schema Version, Reference Data, Mapping Editor, Expression Engine, Lineage, Projection
- Integration Gateway: REST, Auth, Webhook, Retry/Timeout, Egress Allow-list, Secret (Envelope Encryption), Mock Fixture, Call Log, Scheduled Integration
- Inbound API เริ่ม Instance
- **ความเสี่ยง:** API ภายนอกจริงไม่มีเอกสาร/ไม่มี Test Env (สูง) · **ลด:** ขอ API Spec และ Sandbox ตั้งแต่ Phase 1; ใช้ Mock ก่อน

### Phase 5 — AI Assistant & Simulation (8–10 สัปดาห์)
- Dependency Graph + Impact Analysis (Deterministic) + Before/After Diff
- Simulation Namespace, Virtual Clock, Mock Users/API, Error Injection, Assertion, Regression Suite
- Change Request / Release Flow ครบ (Review, SoD, Approval, Rollback, Instance Migration ทีละรายการ)
- AI Gateway, Redaction, Prompt Template, Change Set Generator (Workflow/Screen/Mapping), Validator Loop, Usage/Budget
- **ความเสี่ยง:** คุณภาพผลลัพธ์ AI ไม่สม่ำเสมอ (กลาง) · **ลด:** Golden Set Evaluation, ให้ AI ทำงานบน Catalog/Schema ที่จำกัด, ทุกผลผ่าน Validator

### Phase 6 — Integrated Testing, Security & Production Readiness (6–8 สัปดาห์)
- E2E Scenario A–E, Performance/Load ตาม NFR, Security Test (OWASP ASVS L2), Pen-test ภายนอก, DR/Backup Restore Test
- Monitoring Dashboard, Platform Observability, Runbook, คู่มือผู้ใช้/ผู้ดูแล
- UAT กับหน่วยงานนำร่อง, แผน Rollout — **ไม่ Deploy Production จนกว่าได้รับอนุมัติ** [อนุมัติ]

## 4. ทรัพยากร

| บทบาท | FTE | Phase ที่หนัก |
|---|---|---|
| Tech Lead / Architect | 1 | ทุก Phase |
| Backend Engineer (Engine/Integration) | 2 | 2, 4 |
| Frontend Engineer (Builder/Renderer) | 2 | 2, 3 |
| Frontend/GIS Specialist | 0.5–1 | 3 |
| AI Engineer | 0.5 → 1 ใน Phase 5 | 1, 5 |
| QA / Test Automation | 1 | 2–6 |
| DevOps / Security | 0.5 | 1, 6 |
| BA / UX Designer | 0.5–1 | 1, 3 |
| Product Owner / Process Owner (ฝั่งองค์กร) | 0.3 | Review ทุก Gate |

รวมประมาณ **8–9 FTE** (ทีมหลัก 7 + บทบาทบางส่วน)

## 5. ค่าใช้จ่าย (ประมาณการระดับ Order-of-magnitude)

**แรงงาน:** 8.5 FTE × 10–13 เดือน ≈ **85–110 Person-Month** สำหรับ MVP
- [สมมติฐาน] อัตราเฉลี่ย 120,000–180,000 บาท/Person-Month (ต้องยืนยันตามตลาดและรูปแบบจ้าง)
- ⇒ ประมาณ **10–20 ล้านบาท** สำหรับ MVP (ช่วงกว้างเพราะยังไม่ทราบทีมจริง D12)

**Infrastructure (ต่อเดือน, Test + Prod ขนาด NFR สมมติ):**
| รายการ | ช่วงประมาณ |
|---|---|
| Compute (API/Worker/Web) | 15,000–50,000 บาท |
| Managed PostgreSQL HA + Backup | 15,000–40,000 บาท |
| Object Storage + Backup | 2,000–10,000 บาท |
| Monitoring/Logging | 5,000–20,000 บาท |
| AI Usage (Design Time + AI Node) | 5,000–50,000 บาท (ขึ้นกับการใช้งาน, ควบคุมด้วย Budget) |

**License:** แนวทาง A ใช้ Open Source (MIT/Apache/BSD) เป็นหลัก ไม่มีค่า License บังคับ; ค่าที่อาจเกิด: Pen-test ภายนอก, Library DWG เชิงพาณิชย์ (ถ้าเลือก), Map Tile/Basemap Service, IdP (ถ้ายังไม่มี)

**เปรียบเทียบ:** แนวทาง B เพิ่มงาน Ops ของ Temporal Cluster (หรือค่า Temporal Cloud); แนวทาง C ต้องมีทักษะ Java เพิ่ม; Camunda 8 มีค่า Enterprise License สำหรับ Production

## 6. ความเสี่ยงหลักและแนวทางลด

| # | ความเสี่ยง | โอกาส | ผลกระทบ | แนวทางลด |
|---|---|---|---|---|
| R1 | Scope Creep: Brief ใหญ่มาก (13 โมดูล) | สูง | สูง | MVP ชัดเจน, Change Control, Capability Catalog |
| R2 | Engine Bug ด้าน Concurrency/Recovery | กลาง | สูง | POC-1, Property/Chaos Test, ExecutionBackend Interface (สลับ Temporal ได้) |
| R3 | Engineering/CAD ใหญ่เกินคาด | สูง | สูง | แยก CAD ออกจาก MVP, ตัดสิน D07/D08 ใน Phase 1 |
| R4 | Dynamic Schema ทำให้รายงานช้า/ซับซ้อน | กลาง | กลาง | Projection + Index, ทดสอบโหลดเร็ว |
| R5 | AI สร้าง Config ผิด/ไม่สม่ำเสมอ | กลาง | กลาง | Validator, Human Approval, Golden Set |
| R6 | ข้อมูลรั่วผ่าน AI | ต่ำ–กลาง | สูง | Redaction, ZDR Provider/โมเดลภายใน, Log, Policy (D06) |
| R7 | สิทธิ์ซับซ้อน ตรวจไม่ครบ | กลาง | สูง | Policy ศูนย์กลาง, Permission Test Matrix อัตโนมัติ |
| R8 | ผู้ดูแลระบบไม่ใช้ Builder เอง (ยากเกินไป) | กลาง | สูง | UX Test กับผู้ใช้จริงตั้งแต่ Phase 2, Template, AI ช่วย |
| R9 | ระบบภายนอกไม่พร้อม | สูง | กลาง | Mock ก่อน, Contract Test |
| R10 | บุคลากรเปลี่ยน/เปลี่ยน AI ผู้พัฒนา | กลาง | กลาง | Spec 9 ไฟล์ + ADR + Progress Log (AGENTS.md) |
| R11 | Instance Migration ทำข้อมูลเสีย | ต่ำ | สูง | Simulation ก่อน, ทำทีละรายการ, Audit, Backup ก่อนย้าย |

## 7. Milestone สำหรับการตัดสินใจของผู้บริหาร
- M0 (สิ้น Phase 1): Go/No-go สถาปัตยกรรม + งบ
- M1 (สิ้น Phase 2): Demo Scenario A/B
- M2 (สิ้น Phase 4): Demo Scenario C
- M3 (สิ้น Phase 5): Demo Scenario D/E + AI
- M4 (สิ้น Phase 6): อนุมัติ Rollout หน่วยงานนำร่อง

## 8. Progress Log
บันทึกใน `docs/PROGRESS.md` (เมื่อได้รับอนุมัติให้เพิ่มลง Repo) ตามรูปแบบใน AGENTS.md §5
