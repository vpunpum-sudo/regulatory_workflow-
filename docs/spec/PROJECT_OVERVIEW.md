# PROJECT_OVERVIEW

**AI Dynamic Workflow Platform** · V1.0 (ร่างเพื่ออนุมัติ) · 9 ธันวาคม 2569

> **สถานะเอกสาร:** V1.0 ร่างเพื่ออนุมัติเป็น Baseline ของ Phase 2 (9 ธ.ค. 2569) — รวม Spec V0.2.2, ADR-001..008 และผล POC-1..3 (`docs/PHASE-1-GATE.md`); ผู้ใช้อนุมัติ Conditional Go เข้า Phase 2 แล้ว (9 ธ.ค. 2569) การตัดสินใจ D01–D15 อนุมัติตามข้อเสนอ (ดู §8) เนื้อหาที่ยังติดป้าย [ข้อเสนอ] คือรายละเอียดของ Phase 3 ขึ้นไป ซึ่งจะทบทวนก่อนเริ่ม Phase นั้น
>
> **สัญลักษณ์ที่ใช้ในเอกสารทั้ง 9 ไฟล์**
> - **[อนุมัติ]** = มาจาก Project Brief ที่ผู้ใช้กำหนด (ถือเป็นข้อกำหนดหลัก แก้ไม่ได้โดยไม่ขออนุมัติ)
> - **[ข้อเสนอ]** = ข้อเสนอของผู้ออกแบบ ยังไม่ได้อนุมัติเป็นรายข้อ
> - **[สมมติฐาน]** = สิ่งที่สมมติไว้เพื่อประมาณการ ต้องยืนยันด้วยข้อมูลจริง
> - **[ตัดสินใจ Dxx]** = ประเด็นการตัดสินใจ ดูข้อสรุปและสถานะในหัวข้อ 8
> - **[อนุมัติ-เปลี่ยนได้]** = ค่าเริ่มต้นที่ผู้ใช้มอบให้ทีมเลือก ต้องทบทวนก่อนใช้กับ Production

## 1. ที่มาและเป้าหมาย [อนุมัติ]

กระบวนการทำงานภายในองค์กรหลายส่วนยังเป็น Manual (Email, Excel, เอกสาร) แม้จะมี Workflow กำหนดไว้แล้ว ต้องการแพลตฟอร์มกลางที่ควบคุมกระบวนการ รับส่งข้อมูลระหว่างทีม เชื่อมระบบภายนอก และติดตามสถานะ

**หลักการสำคัญที่สุด:**
> Build a platform for building workflows and business applications, not a single fixed workflow application.
> AI assists with design, humans approve changes, and the Workflow Engine executes approved rules.

ผลที่ต้องการ:
- เมื่อกระบวนการเปลี่ยน ผู้ดูแลแก้ Workflow, หน้าจอ, ข้อมูล และการเชื่อมต่อได้เองโดยไม่ต้องพัฒนาใหม่ (ถ้าความสามารถนั้นมีในแพลตฟอร์มแล้ว)
- ไม่ผูกกับหน่วยงานหรือกระบวนการใดกระบวนการหนึ่ง ขยายไปหน่วยงานอื่นได้
- ใช้ Workflow ตัวอย่าง (Scenario A–E) พิสูจน์แพลตฟอร์มก่อน แล้วจึงนำ Workflow จริงเข้ามา

## 2. ขอบเขตความสามารถหลัก (13 โมดูล) [อนุมัติ]

| # | โมดูล | หน้าที่โดยย่อ | เอกสารรายละเอียด |
|---|---|---|---|
| M1 | Dynamic Workflow | ออกแบบ Workflow แบบ Visual (Node/Edge/Condition/Parallel/Join/Sub-workflow) | REQUIREMENTS §FR-WF, UI_UX_SPEC §3 |
| M2 | Dynamic User Interface | สร้างหน้าจอของแต่ละ Node จาก Metadata | REQUIREMENTS §FR-UI, COMPONENT_SPEC |
| M3 | Dynamic Data Mapping | Data Dictionary, Schema, Mapping, Lineage | REQUIREMENTS §FR-DM, DATABASE_SCHEMA §5 |
| M4 | Dynamic Integration | Connector, REST, Webhook, Secret | REQUIREMENTS §FR-INT, ARCHITECTURE §6 |
| M5 | Extensible Component Library | Component/Plugin ที่มีสัญญามาตรฐาน | COMPONENT_SPEC |
| M6 | AI Design Assistant | AI เสนอ Configuration, คนอนุมัติ | REQUIREMENTS §FR-AI, ARCHITECTURE §7 |
| M7 | Workflow Execution Engine | รัน Workflow ที่ Publish แล้วอย่างทนทาน | ARCHITECTURE §5 |
| M8 | Task Management | My Tasks, Team Queue, Delegation, SLA | REQUIREMENTS §FR-TASK |
| M9 | Exception Management | Error, Retry, Incident, Manual Recovery | REQUIREMENTS §FR-EXC |
| M10 | Workflow Simulation | จำลองโดยไม่กระทบ Production | REQUIREMENTS §FR-SIM, TEST_PLAN |
| M11 | Version Control | Draft → … → Published → Archived | REQUIREMENTS §FR-VER |
| M12 | Security & Permission | AuthN, RBAC/ABAC, Field-level, Audit | REQUIREMENTS §FR-SEC, ARCHITECTURE §8 |
| M13 | Monitoring & Analytics | Dashboard, SLA, Bottleneck, Audit Trail | REQUIREMENTS §FR-MON |

## 3. สถาปัตยกรรมที่เสนอ (สรุป) [ข้อเสนอ]

**[อนุมัติ D01]** เลือก **แนวทาง A: Modular Monolith + Custom Workflow Engine บน PostgreSQL** (ต่อยอดจาก Prototype ที่มีอยู่บน `main`) โดยออกแบบ Engine ผ่าน Interface ที่เปลี่ยนไปใช้ Temporal ได้ภายหลังหากจำเป็น รายละเอียดและการเปรียบเทียบกับทางเลือกอื่นอยู่ใน **ARCHITECTURE.md §3–4**

Technology Stack (D01, D02, D04 อนุมัติ; D03, D05 อนุมัติแบบเปลี่ยนได้ — ดู docs/adr/):
- Frontend: React + TypeScript, React Flow (`@xyflow/react`, MIT) สำหรับ Workflow Canvas
- Backend: Node.js + TypeScript (Modular Monolith), PostgreSQL 16+ เป็นฐานข้อมูลหลักและคิวงาน
- Identity: OIDC กับ IdP ขององค์กร (เช่น Entra ID) หรือ Keycloak (Apache-2.0)
- File: S3-compatible Object Storage
- AI: เรียกผ่าน AI Gateway ภายใน (Provider เปลี่ยนได้)

## 4. ขอบเขต MVP กับ Full Platform [ข้อเสนอ]

**MVP** (พิสูจน์แนวคิดแพลตฟอร์ม ใช้ Scenario A, B, D, E ครบ และ C แบบลดรูป):
- Workflow Builder: Node พื้นฐาน, Condition, Parallel Split/Join, Approval/Return, SLA, Sub-workflow แบบเรียกใช้
- Engine: Durable state, Timer/SLA, Retry/Timeout, Idempotency, Cancel/Suspend, Recovery, Audit
- UI Builder แบบ Grid Layout + Component พื้นฐาน + File + PDF/Image Viewer + Annotation พื้นฐาน + Map (Point/Line/Polygon)
- Data Dictionary, Form Schema, Mapping (Expression), Validation
- Connector REST (Auth, Mapping, Retry, Mock), Webhook ขาเข้า
- AI: สร้าง Draft Workflow/Form/Mapping เป็น JSON ที่ผ่าน Validator, อธิบาย Impact
- Impact Analysis แบบ Deterministic (Dependency Graph) + Before/After
- Simulation แบบ Path/Data/Permission พร้อม Mock API
- Version Lifecycle ครบ, ย้ายงานข้ามเวอร์ชันแบบ Manual ที่ควบคุมได้
- Task: My/Team Tasks, Claim, Reassign, Delegate, Comment, Attachment, Notification (Email + In-app)
- Monitoring พื้นฐาน: สถานะ, SLA, เวลาแต่ละขั้น, Error, Integration Status

**Full Platform** เพิ่ม: Engineering Drawing Viewer/Editor, Network Visualization, CAD Editor (ประเมินแยก), Dashboard Builder, Connector Builder จาก OpenAPI, Scheduled/Event-driven Integration ขั้นสูง, AI วิเคราะห์ Bottleneck จากข้อมูลจริง, AI สร้าง Test Case, Plugin ภายนอกแบบ Sandboxed, Multi-unit Rollout, Advanced Analytics, Bulk Instance Migration แบบอัตโนมัติ

## 5. แผนและการประมาณการ (สรุป) [ข้อเสนอ + สมมติฐาน]

| ระยะ | ช่วงเวลา (ประมาณ) | ผลลัพธ์ |
|---|---|---|
| Phase 1 Requirements & Architecture | 5–6 สัปดาห์ | Spec อนุมัติ, POC ความเสี่ยงสูง 3 เรื่อง |
| Phase 2 Engine & Workflow Builder | 10–12 สัปดาห์ | Scenario A, B รันได้จาก Builder |
| Phase 3 Dynamic UI & Component Library | 10–12 สัปดาห์ | หน้าจอจาก Metadata, Component ชุดแรก |
| Phase 4 Data Mapping & Integration | 8–10 สัปดาห์ | Scenario C (ลดรูป) + Mock API |
| Phase 5 AI Assistant & Simulation | 8–10 สัปดาห์ | Scenario D, E + Impact Analysis |
| Phase 6 Integrated Testing & Production Readiness | 6–8 สัปดาห์ | Security, Performance, DR, UAT |

MVP รวมประมาณ **10–13 เดือน** (รวมการทำซ้อนกันและ Buffer 15%) สำหรับทีมประมาณ 8–9 FTE ค่าแรงประมาณ 10–20 ล้านบาท [สมมติฐาน] รายละเอียดทรัพยากร ค่าใช้จ่าย และความเสี่ยงต่อระยะอยู่ใน **DEVELOPMENT_PLAN.md**

## 6. เกณฑ์ความสำเร็จ [อนุมัติ]

1. สร้าง Workflow ใหม่โดยไม่แก้ Source Code หากใช้ความสามารถที่มีอยู่
2. สร้างหน้าจอของแต่ละกล่องได้
3. กำหนดข้อมูลรับส่งระหว่างกล่องได้
4. เชื่อมต่อระบบภายนอกได้
5. รองรับการรับข้อมูลจากหลายทีม
6. เพิ่ม Component ใหม่โดยไม่ต้องรื้อระบบหลัก
7. เปลี่ยน Workflow และหน้าจอโดยไม่กระทบงานเวอร์ชันเดิม
8. ใช้งาน Workflow ปกติได้โดยไม่ต้องพึ่ง AI ตลอดเวลา
9. จำลองและตรวจสอบก่อนเปิดใช้งานจริงได้
10. ควบคุมสิทธิ์และตรวจสอบย้อนหลังได้
11. ขยายไปใช้งานกับหน่วยงานอื่นได้

แต่ละข้อผูกกับกรณีทดสอบใน **TEST_PLAN.md §2 (Traceability)**

## 7. สิ่งที่นำมาใช้ซ้ำจากงานเดิม

| แหล่ง | สิ่งที่ใช้ซ้ำ | สิ่งที่ไม่ใช้/ต้องเปลี่ยน |
|---|---|---|
| Prototype บน `main` (TypeScript + PostgreSQL, ~660 บรรทัด) | รูปแบบ 1 คำสั่ง = 1 Transaction, Conditional UPDATE กัน Race, ตาราง Idempotency Key, Trigger ห้ามแก้ Published Version, Event Log แบบ Append-only, ทดสอบกับ PostgreSQL จริง | ยังไม่มี Parallel/Join, Condition, Timer/SLA, Outbox, ทีม/สิทธิ์, Data Mapping, Lifecycle มีแค่ draft/published → ต้องขยาย Schema ใหม่ตาม DATABASE_SCHEMA.md |
| Draft V0.1 (9 ไฟล์) | รายการหน้าจอหลัก, Lifecycle ของ Component, กรณีทดสอบ T01–T16 (ขยายเป็นชุดใหม่), แนวคิด Outbox/Idempotency/Join Policy | แผน 24 สัปดาห์ (ประเมินว่าไม่สมจริงสำหรับขอบเขตนี้), ข้อความสั้นเกินกว่าจะใช้เป็น Spec พัฒนา |

## 8. การตัดสินใจ (D01–D15)

ผู้ใช้ (Verayut) ตรวจ Spec V0.2 แล้วและอนุมัติ "ตามที่แนะนำ" เมื่อ 9 ธ.ค. 2569 ต่อมาผู้ใช้มอบให้ทีมตัดสินใจข้อที่เหลือ (9 ธ.ค. 2569) จึงเลือกค่าเริ่มต้นเป็น **[อนุมัติ-เปลี่ยนได้]** ซ่อนไว้หลัง Interface และต้องทบทวนก่อนใช้กับ Production รายละเอียดใน `docs/adr/`

| ID | ประเด็น | ข้อสรุป | สถานะ | ยังต้องการ |
|---|---|---|---|---|
| D01 | แนวทางสถาปัตยกรรม | แนวทาง A: Custom Engine บน PostgreSQL + ExecutionBackend Interface (สลับ Temporal ได้ถ้า POC-1 ไม่ผ่าน) | **[อนุมัติ]** | ผล POC-1 ใน Phase 1 |
| D02 | ภาษา Backend | TypeScript (Node.js) ทั้งระบบ | **[อนุมัติ]** | — |
| D03 | Hosting และที่ตั้งข้อมูล | Cloud-neutral containers; ตอนนี้มีเฉพาะ Dev/Test (Docker Compose + CI); [สมมติฐาน] Production = Managed Container + Managed PostgreSQL ใน Region ประเทศไทย หรือ On-prem (ADR-003) | **[อนุมัติ-เปลี่ยนได้]** | ยืนยันกับ IT ก่อน Phase 6 |
| D04 | Supabase หรือ PostgreSQL ปกติ | PostgreSQL มาตรฐาน (managed หรือ self-host); Supabase ใช้ได้เฉพาะระยะ Dev โดยไม่ผูก Business Logic | **[อนุมัติ]** | — |
| D05 | Identity Provider | แอปรู้จักแค่ OIDC; Dev/Test ใช้ Keycloak; [สมมติฐาน] Production เชื่อม Entra ID/AD ขององค์กร (ADR-005) | **[อนุมัติ-เปลี่ยนได้]** | ยืนยัน IdP จริงก่อนเชื่อมผู้ใช้จริง |
| D06 | AI Provider และนโยบายข้อมูล | AI Gateway + Redaction; Provider เริ่มต้น Anthropic Claude API; ข้อมูลสังเคราะห์เท่านั้นจนกว่าสัญญาข้อมูลผ่าน (ADR-006) | **[อนุมัติ-เปลี่ยนได้]** | สัญญา/เงื่อนไขข้อมูลก่อนใช้ข้อมูลจริง |
| D07 | ขอบเขต Engineering ใน MVP | MVP: Map + Annotation; CAD Editor แยกเป็นโครงการย่อย | **[อนุมัติ]** | — |
| D08 | รูปแบบไฟล์แบบวิศวกรรม | เริ่ม PDF / DXF / GeoJSON; DWG ประเมินภายหลัง | **[อนุมัติ]** | — |
| D09 | การแยกหน่วยงาน | Tenant เดียว + Org Unit + Data Scope | **[อนุมัติ]** | — |
| D10 | NFR | ใช้ค่าใน REQUIREMENTS §3 เป็นเป้าหมายทำงาน (2,000 ผู้ใช้, 5,000 Instance/วัน, p95 < 500 ms, RPO 15 นาที/RTO 4 ชม.) | **[อนุมัติ-เปลี่ยนได้]** | ปริมาณงานจริง ก่อน Phase 6 |
| D11 | ช่องทางแจ้งเตือน | MVP: Email + In-app | **[อนุมัติ]** | — |
| D12 | ทีมพัฒนาและงบประมาณ | [สมมติฐาน] ทีมผสม: Tech Lead/Product Owner ฝั่งองค์กร + ทีมพัฒนา ~7 FTE (ภายในหรือจ้าง) ใช้ AI Coding Agent ช่วย; งบวางแผน MVP 15 ล้านบาท (กลางช่วง 10–20 ล้าน) + สำรอง 20% | **[อนุมัติ-เปลี่ยนได้]** ผู้ใช้ให้ใช้สมมติฐานนี้ไปก่อน (9 ธ.ค. 2569) | ทบทวนเมื่อทราบทีมและงบจริง |
| D13 | ย้ายงานข้ามเวอร์ชัน | MVP: ย้ายทีละรายการแบบ Manual พร้อม Node Mapping, Simulation และอนุมัติ | **[อนุมัติ]** | — |
| D14 | Expression Language | JSON Logic (Mapping, Condition, Computed Field) | **[อนุมัติ]** (เปลี่ยนจาก JSONata เมื่อ 9 ธ.ค. 2569 ตามที่ผู้ใช้เลือก) | — |
| D15 | Plugin บุคคลที่สามใน MVP | ไม่อนุญาต (เฉพาะทีมภายใน + Code Review) | **[อนุมัติ]** | — |

ผู้ใช้อนุญาตให้เริ่ม Phase 1 (POC + ADR) เมื่อ 9 ธ.ค. 2569 ยังไม่อนุญาตให้ Deploy หรือเชื่อม Production

## 9. ประวัติเอกสาร

| เวอร์ชัน | วันที่ | ผู้จัดทำ | สรุป |
|---|---|---|---|
| V0.1 | 9 ธ.ค. 2569 | AI (session ก่อนหน้า) | ร่างสั้น 9 ไฟล์ |
| V0.2 | 9 ธ.ค. 2569 | Claude (AI) | วิเคราะห์จาก Brief ใหม่ทั้งหมด, เปรียบเทียบสถาปัตยกรรม, ประมาณการใหม่ |
| V0.2.1 | 9 ธ.ค. 2569 | Claude (AI) | บันทึกการอนุมัติ D01–D15 ตามข้อเสนอ, นำเข้า Repo ที่ docs/spec/ |
| V0.2.2 | 9 ธ.ค. 2569 | Claude (AI) | เลือกค่าเริ่มต้น D03/D05/D06/D10/D12 ตามที่ผู้ใช้มอบหมาย, ADR-001..008, POC-1 |
| V1.0 (ร่าง) | 9 ธ.ค. 2569 | Claude (AI) | ปิด Phase 1: รวมผล POC-1..3 และ Gate (`docs/PHASE-1-GATE.md`), ผู้ใช้อนุมัติ Conditional Go, D12 ใช้สมมติฐานไปก่อน, ปรับ Schema/Architecture/Test Plan ให้ตรงกับสิ่งที่สร้างจริง |
