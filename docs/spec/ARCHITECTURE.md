# ARCHITECTURE

**AI Dynamic Workflow Platform** · V1.0 (ร่างเพื่ออนุมัติ) · 9 ธันวาคม 2569
สถานะ: แนวทาง A (D01), TypeScript (D02), PostgreSQL มาตรฐาน (D04), Expression Language (D14) **[อนุมัติ]** 9 ธ.ค. 2569 · รายละเอียดอื่นเป็น **[ข้อเสนอ]** เว้นแต่ระบุ [อนุมัติ] · ข้อมูล License ตรวจสอบเมื่อ 9 ธ.ค. 2569 (ดู §11 แหล่งอ้างอิง)

## 1. หลักการออกแบบ

1. **Metadata-driven:** Workflow, หน้าจอ, Schema, Mapping, Connector เป็นข้อมูล (JSON มี Schema) ไม่ใช่โค้ด [อนุมัติ]
2. **Design Time แยกจาก Runtime:** Runtime อ่านเฉพาะ Published Artifact ที่ Immutable [อนุมัติ]
3. **AI อยู่นอกเส้นทางวิกฤต:** Engine ไม่เรียก AI ยกเว้น AI Processing Node [อนุมัติ]
4. **Modular Monolith ก่อน:** แบ่งโมดูลตาม Bounded Context มี Interface ชัด แยก Service ภายหลังได้เมื่อมีเหตุผลด้าน Scale
5. **PostgreSQL เป็นแหล่งความจริงเดียว:** State, Event, Queue, Audit อยู่ใน Transaction เดียวกันได้ ลดปัญหา Dual-write
6. **Contract-first:** ทุก Component/Connector/Node Type มี Manifest + JSON Schema และ Contract Test
7. **Security by Default:** Deny by default, ตรวจสิทธิ์ที่ Server, Secret ไม่ออกจาก Server

## 2. โมดูลและขอบเขต (Bounded Contexts) [อนุมัติ: ต้องแยก 12 ส่วนตาม Brief ข้อ 17]

```mermaid
flowchart LR
  subgraph DT[Design Time]
    WD[Workflow Definition]
    UID[UI Definition]
    DS[Data Schema & Dictionary]
    DM[Data Mapping]
    CR[Component Registry]
    IC[Integration Config]
    AIS[AI Service]
    CHG[Change Mgmt: Validate / Impact / Simulate / Approve]
  end
  subgraph RT[Runtime]
    WR[Workflow Runtime / Engine]
    TM[Task Management]
    UR[UI Renderer]
    IG[Integration Gateway]
    NT[Notification]
  end
  SEC[Security & Permission / Policy]
  MON[Monitoring & Audit]
  STO[(Data Storage: PostgreSQL + Object Storage)]
  AIS -->|Change Set JSON| CHG
  WD & UID & DS & DM & IC --> CHG
  CR --> UID
  CHG -->|Release Bundle - Published| WR
  WR --> TM --> UR
  WR --> IG
  WR --> NT
  SEC -.-> DT & RT
  WR & IG & TM --> MON
  DT & RT --> STO
```

| โมดูล | เป็นเจ้าของข้อมูล | ห้ามทำ |
|---|---|---|
| Workflow Definition | Workflow, Version, Graph, Node Config | เรียก Engine โดยตรง |
| Workflow Runtime | Instance, Token, Timer, Job, Execution Event | แก้ Definition, เรียก AI (ยกเว้น AI Node ผ่าน AI Service) |
| UI Definition | Screen Schema, Layout, Template | เก็บข้อมูลธุรกิจ |
| UI Renderer (Frontend) | — (Stateless) | ตัดสินสิทธิ์เอง (แสดงตามที่ Server ส่งมาเท่านั้น) |
| Data Schema | Data Dictionary, Schema Version, Reference Data | — |
| Data Mapping | Mapping Version, Expression, Lineage | Side Effect |
| Component Registry | Component Manifest, Version, Bundle | แก้ Engine State |
| Integration Gateway | Connector Config, Secret Ref, Call Log | ให้ Client เรียก External โดยตรง |
| AI Service | Prompt Template, AI Session, Change Set Proposal, Usage | Publish, อ่าน Secret |
| Security & Permission | Role, Grant, Policy, Data Scope | — |
| Monitoring | Metrics, Projection, Audit Query | แก้ข้อมูลธุรกิจ |
| Data Storage | Instance Data (JSONB), Files | — |

## 3. ทางเลือกด้านสถาปัตยกรรม

### แนวทาง A — Custom Workflow Engine บน PostgreSQL (Modular Monolith) **[อนุมัติ D01]**
พัฒนา Engine เอง (ต่อยอด Prototype บน `main`) เป็น State Machine แบบ Token-based เก็บทุกอย่างใน PostgreSQL ใช้ Transactional Outbox + Job Queue บน Postgres (เช่น pg-boss หรือ Graphile Worker — ทั้งคู่ MIT) สำหรับ Timer/Retry/Async Step

### แนวทาง B — Custom Domain Layer + Temporal เป็น Durable Execution
แพลตฟอร์มแปล Workflow Definition (JSON) ไปเป็นการทำงานบน Temporal ผ่าน "Interpreter Workflow" ตัวเดียว Temporal จัดการ Timer, Retry, Recovery; Task/Form/Mapping/Version ยังต้องสร้างเองทั้งหมด

### แนวทาง C — BPMN Engine (Flowable, Java) + Builder UI ของเราเอง
Builder ของเราแปลง Graph เป็น BPMN 2.0 แล้วรันบน Flowable (Apache-2.0) ได้ Human Task, Timer, Gateway, CMMN/DMN มาพร้อม แต่ Stack เป็น Java/Spring และต้อง Mapping ระหว่าง Metadata ของเรากับ BPMN

### ตารางเปรียบเทียบ

| เกณฑ์ | A: Custom บน Postgres | B: Temporal | C: Flowable BPMN |
|---|---|---|---|
| License | ของเราเอง + MIT Libraries | MIT (Server และ SDK) | Apache-2.0 (Open Source Engine); ฟีเจอร์ Enterprise แยกขาย |
| ความยืดหยุ่นของ Semantics (Return, Join with data, Migration) | **สูงสุด** ออกแบบตรงความต้องการ | สูง แต่ต้องเขียน Interpreter และระวัง Determinism | กลาง ต้องเข้ากรอบ BPMN |
| Human Task / Form / Version | สร้างเอง | สร้างเอง (Temporal ไม่มี Human Task) | มี Human Task/Version ในตัว แต่ไม่ตรงกับ Dynamic UI ของเรา |
| Durable Timer / Retry / Recovery | สร้างเอง (ความเสี่ยงสูงสุดของแนวทางนี้) | **มีให้ ผ่านการพิสูจน์แล้ว** | มีให้ |
| Instance Migration ข้ามเวอร์ชัน | ออกแบบเองได้ตรงความต้องการ | ยาก (Workflow Versioning/Patching ของ Temporal เป็นระดับโค้ด) | มี Process Instance Migration แต่ข้อจำกัดตาม BPMN |
| ภาระ Operation | ต่ำ (Postgres + App) | กลาง–สูง (Temporal Cluster + Persistence + Visibility) | กลาง (JVM App + DB) |
| ภาษา/ทีม | TypeScript ทั้งระบบ | TypeScript (มี SDK) | Java + TypeScript (สองภาษา) |
| Simulation แบบ Virtual Clock | ทำได้ตรง (ควบคุม Clock เอง) | มี Time-skipping ใน Test Environment | จำกัด |
| Vendor Lock-in | ต่ำ | ต่ำ (Self-host ได้, MIT) | ต่ำ–กลาง |
| Scale สูงมาก (หลักล้าน Instance/วัน) | ต้อง Partition/ปรับจูน | **ดีที่สุด** | ดี |
| ค่าใช้จ่าย Infra เริ่มต้น | ต่ำ | กลาง (หรือ Temporal Cloud ตามปริมาณ) | ต่ำ–กลาง |
| เวลาพัฒนา Engine (ประมาณ) | 10–12 สัปดาห์ | 8–10 สัปดาห์ + เรียนรู้ | 6–8 สัปดาห์ + งาน Mapping/Customize |
| ความเสี่ยงหลัก | บั๊ก Concurrency/Recovery | ความซับซ้อน Interpreter + Ops | Impedance Mismatch กับ Metadata, สองภาษา |

### ตัวเลือกที่พิจารณาแล้ว **ไม่แนะนำ** เป็นแกนหลัก

| ตัวเลือก | เหตุผล (ข้อเท็จจริง ณ ธ.ค. 2569) |
|---|---|
| Camunda 8 Self-Managed | ตั้งแต่ 8.6 Zeebe/Operate/Tasklist ใช้ Camunda License v1 และใช้งาน Production ต้องซื้อ Enterprise Edition → ค่าใช้จ่ายและ Lock-in |
| n8n | Sustainable Use License: ใช้ภายในได้ แต่ Embed/White-label เป็นส่วนหนึ่งของแพลตฟอร์มเราต้องมีสัญญาเชิงพาณิชย์; SSO อยู่ในแผนเสียเงิน; เน้น Automation ไม่ใช่ Human Workflow |
| Windmill | AGPLv3 + ส่วน Proprietary; การนำส่วนของ Windmill ไปเปิดให้ผู้ใช้เป็นฟีเจอร์ของผลิตภัณฑ์ต้องมี Commercial License |
| สร้างบน Low-code SaaS (Power Apps ฯลฯ) | ขัดกับเป้าหมายแพลตฟอร์มของตนเองและ Lock-in สูง (ไม่ได้ประเมินเชิงลึก) |

**อาจใช้เป็นส่วนประกอบ:** n8n หรือเครื่องมือ Automation อื่นเป็น "ระบบภายนอก" ที่เชื่อมผ่าน Webhook ได้ โดยไม่ Embed

### เหตุผลที่แนะนำแนวทาง A
1. คุณค่าหลักของโครงการคือ **Human Workflow + Dynamic UI + Data Mapping + Version/Impact** ซึ่งไม่มี Engine สำเร็จรูปตัวใดให้ครบ ทุกแนวทางต้องสร้างส่วนนี้เองอยู่แล้ว
2. ปริมาณงานภายในองค์กร (สมมติฐาน 5,000 Instance/วัน) อยู่ในระดับที่ PostgreSQL รองรับได้สบาย
3. ควบคุม Semantics ที่ Brief ต้องการแบบละเอียดได้ (Return ใน Parallel, Join พร้อม Merge ข้อมูล, Migration, Simulation)
4. Ops เรียบง่าย (มีแค่ App + Postgres + Object Storage)
5. มี Prototype ที่วางรากฐานถูกทาง (Transaction, Idempotency, Immutability) อยู่แล้ว

**เงื่อนไข:** ต้องกำหนด `ExecutionBackend` Interface ตั้งแต่แรก และทำ **POC-1** ใน Phase 1 (Parallel + Timer + Crash Recovery) หาก POC ไม่ผ่านเกณฑ์ ให้เปลี่ยนเป็นแนวทาง B โดยไม่กระทบ Builder/UI/Mapping

## 4. Technology Stack ที่เสนอ

| ชั้น | เทคโนโลยี | License | เหตุผล | ทางเลือกสำรอง |
|---|---|---|---|---|
| Frontend | React + TypeScript + Vite | MIT | ระบบนิเวศใหญ่สุดสำหรับ Builder | — |
| Workflow Canvas | React Flow (`@xyflow/react`) | MIT (Pro เป็นบริการเสริม) | มาตรฐาน de facto ของ Node Editor บน React | bpmn-js (License เฉพาะ ต้องคงโลโก้ bpmn.io) |
| UI Component Kit | Mantine หรือ Ant Design | MIT | Component ครบ, รองรับ Theme | MUI (MIT) |
| Form Engine | Renderer ของเราเองบน JSON Schema + UI Schema (อ้างแนวคิด JSON Forms/RJSF) | MIT / Apache-2.0 | ควบคุม Permission/Layout/Component Registry ได้ | ใช้ JSON Forms ตรง ๆ |
| Layout Builder | react-grid-layout + dnd-kit | MIT | Responsive Grid ตาม C3 | Puck (MIT) |
| Validation | Ajv (JSON Schema) + Zod (ภายใน) | MIT | Schema เดียวใช้ทั้ง Client/Server/AI | — |
| Expression | JSON Logic ทั้ง Mapping, Condition และ Computed Field (ผู้ใช้ยืนยัน 9 ธ.ค. 2569) | MIT | ภาษาเดียวทั้งระบบ, เป็น JSON ล้วน ตรวจชนิดตอนออกแบบได้, ไม่ต้องรันโค้ดอิสระ | JSONata, CEL |
| Backend | Node.js 22 LTS + TypeScript, Fastify | MIT | ภาษาเดียวกับ Frontend + Prototype | NestJS |
| DB Access | Kysely หรือ SQL ตรง | MIT | ควบคุม SQL/Lock ได้ละเอียด (สำคัญสำหรับ Engine) | Drizzle (Apache-2.0) |
| Database | PostgreSQL 16+ | PostgreSQL License | JSONB, Transaction, SKIP LOCKED, Partition | — |
| Job Queue / Timer | pg-boss หรือ Graphile Worker | MIT | อยู่ใน Postgres เดียวกัน → Outbox ง่าย | DBOS Transact (MIT) |
| Object Storage | S3-compatible (Cloud S3 / Ceph RGW / อื่น) | ตามผู้ให้บริการ | ไฟล์ใหญ่, Versioning | MinIO (AGPLv3 — ต้องพิจารณา License) |
| Identity | OIDC กับ IdP องค์กร; ถ้าไม่มีใช้ Keycloak | Apache-2.0 | SSO/MFA มาตรฐาน | Supabase Auth |
| Authorization | Policy Engine ภายใน (RBAC + ABAC + Data Scope) | — | ต้องผูกกับ Node/Field | OpenFGA (Apache-2.0) |
| Secret | Vault-compatible / Cloud KMS + Envelope Encryption ใน DB | ตามที่เลือก | — | — |
| GIS | MapLibre GL JS + Turf.js | BSD-3 / MIT | Vector Map, วัดระยะ | OpenLayers (BSD-2) |
| PDF/Image | PDF.js + Konva | Apache-2.0 / MIT | Annotation Layer แยกจากต้นฉบับ | Fabric.js (MIT) |
| Network Graph | Cytoscape.js | MIT | — | — |
| Chart | Apache ECharts | Apache-2.0 | — | Recharts (MIT) |
| Observability | OpenTelemetry + Prometheus/Grafana | Apache-2.0 / AGPL (Grafana) | — | Cloud Monitoring |
| AI | AI Gateway ภายใน → LLM Provider ที่รองรับ Structured Output | ตามสัญญา | เปลี่ยน Provider ได้ | โมเดล Self-hosted |

**หมายเหตุ License ที่ต้องระวัง:** tldraw และ bpmn-js ใช้ License เฉพาะของผู้พัฒนา (ไม่ใช่ MIT); SurveyJS Creator เป็นเชิงพาณิชย์; MinIO เป็น AGPLv3 → ไม่ใช้โดยไม่ผ่าน Legal Review

### Supabase: ประเมินเป็นตัวเลือก (D04)
- **ข้อดี:** ได้ Postgres + Auth + Storage + Realtime เร็ว, ฐานเป็น Postgres จึงย้ายออกได้
- **ข้อเสีย:** Self-hosted ไม่มี Branching, Managed Backup/PITR, Management API และเป็น Community-supported; Studio รองรับโปรเจกต์เดียว; การใช้ RLS เป็นกลไกสิทธิ์หลักไม่เหมาะกับ Field-level/Node-level Permission ที่ซับซ้อน
- **ข้อเสนอ:** ออกแบบให้ใช้แค่ "PostgreSQL มาตรฐาน" ถ้าเลือก Supabase Cloud ให้ใช้ในฐานะ Managed Postgres (+ Storage ถ้าต้องการ) โดยไม่ผูก Business Logic กับ Supabase-specific API

## 5. Workflow Engine Design (แนวทาง A)

### 5.1 แนวคิด
- **Token-based Execution:** Instance มี Token อยู่ที่ Node; Parallel Split สร้างหลาย Token; Join รอ Token ตาม Policy
- **Command → Transaction:** ทุกคำสั่ง (Submit, Approve, Timer Fired, Integration Result) = 1 Transaction ที่: ตรวจสถานะ (Conditional UPDATE), เปลี่ยน State, เขียน Execution Event, เขียน Outbox Job
- **Side Effect นอก Transaction:** Worker ดึง Job (SKIP LOCKED) เรียก Integration/Notification ด้วย Idempotency Key แล้วส่งผลกลับเป็น Command
- **Durable Timer:** Timer เป็นแถวในตาราง `timers` (due_at) Worker ดึงเมื่อถึงเวลา; Recovery = เริ่ม Worker ใหม่ก็ทำงานต่อ
- **Determinism:** Condition/Mapping ใช้ Expression ที่ไม่มี Side Effect และอ่านเฉพาะ Instance Data + Context ที่บันทึกไว้

### 5.2 State
- Instance: `running`, `suspended`, `completed`, `cancelled`, `failed`
- Task: `created → ready → claimed → in_progress → submitted → completed` · แยก `returned`, `cancelled`, `expired`
- Job: `pending → running → succeeded | retry_wait | dead` (dead → Incident)

### 5.3 Join & Return Semantics
- Join Policy: `all`, `any`, `n_of_m`, พร้อม Merge Rule ของข้อมูล (by-namespace ต่อ Branch → ไม่ทับกัน)
- Return-for-revision: กำหนดต่อ Approval Node ว่าส่งกลับ Node ใด และนโยบายต่อ Branch ที่ยังค้าง: `cancel_siblings` (ค่าเริ่มต้น) หรือ `keep_siblings`
- Loop Guard: จำนวนรอบสูงสุดต่อ Node (ค่าเริ่มต้น 20) กัน Loop ไม่รู้จบ
- **[อนุมัติ: พบจาก Property-based Test, Phase 2]** Join แบบ `all` ห้ามรับ Edge ที่มาจากทางเลือกต่างกันของ Exclusive Gateway เดียวกันโดยตรง (Instance จะรอตลอดไป) ต้องรวมทางเลือกด้วย Merge (Exclusive ที่มี Default Edge เดียว) ก่อนเข้า Join — `validateGraph` ปฏิเสธตั้งแต่ตอนออกแบบ

### 5.4 Version & Migration
- Instance อ้าง `release_id` (Release Bundle ที่ตรึง Workflow + Screens + Mapping + Connector Version)
- Migration: Plan = { from_release, to_release, node_map, data_transform } → Validate → Simulation → อนุมัติ → ทำทีละ Instance พร้อม Event `instance.migrated`

### 5.5 ExecutionBackend Interface (ป้องกันการผูกติด)
`start(release, input)`, `signal(instance, command)`, `cancel`, `suspend/resume`, `query(instance)`, `scheduleTimer`, `onJob(type, handler)` — Builder/Task/UI คุยผ่าน Interface นี้เท่านั้น

## 6. Integration Gateway
- Connector = Config (Base URL, Auth Type, Secret Ref, Operations) + Operation (Request Template, Response Mapping, Retry Policy, Timeout)
- ทุก Call ผ่าน Gateway: Egress Allow-list, Rate Limit, Timeout, Retry (เฉพาะ Idempotent หรือมี Idempotency Key), Call Log ปกปิด Field ลับ
- Webhook ขาเข้า: Endpoint ต่อ Connector + HMAC Signature + Replay Protection (timestamp + nonce) → แปลงเป็น Command เข้า Engine
- Mock Mode: Connector มี Fixture (Request Matcher → Response/Error/Delay) ใช้ใน Simulation และ Dev
- Secret: เก็บแบบ Envelope Encryption (DEK เข้ารหัสด้วย KEK ใน KMS/Vault), UI แสดงแค่ `••••` และวันหมดอายุ, AI ไม่เห็นค่า Secret

## 7. AI Service
```mermaid
sequenceDiagram
  participant U as Designer
  participant AI as AI Service
  participant LLM as LLM Provider
  participant V as Validator
  participant C as Change Mgmt
  U->>AI: คำอธิบาย/เอกสาร + Draft ปัจจุบัน
  AI->>AI: Redact ข้อมูลลับ/ส่วนบุคคล, ใส่ Catalog ของ Component/Schema
  AI->>LLM: Prompt + Tool Schema (Structured Output)
  LLM-->>AI: Change Set (JSON)
  AI->>V: Validate (JSON Schema + Graph Rules + Permission)
  V-->>AI: ผล + Error
  AI-->>U: Diff + เหตุผล + Impact (ยังเป็น Draft)
  U->>C: Accept บางส่วน/ทั้งหมด → Draft
  Note over C: Publish ต้องผ่าน Validation, Simulation, Review, Approval โดยมนุษย์
```
- ผลลัพธ์ AI เป็น **Change Set** (รายการ Operation: addNode, updateField, addMapping …) ไม่ใช่โค้ด
- AI Service ไม่มีสิทธิ์เรียก Publish API (บังคับด้วย Service Identity ที่ไม่มี Permission นี้)
- Impact Analysis ส่วนหลักเป็น Deterministic (Dependency Graph) AI ใช้อธิบายและเสนอ Field/Mapping เพิ่ม
- AI Processing Node (Runtime) เรียกผ่าน Job Queue มี Timeout/Fallback (ส่งเป็น Human Task เมื่อ AI ล่ม)
- Provider Abstraction + Usage Log + Budget ต่อหน่วยงาน

## 8. Security Architecture
- AuthN: OIDC (Authorization Code + PKCE) กับ IdP; Service-to-service ด้วย Client Credentials
- AuthZ: Policy Decision ใน Server ทุก Request: `can(user, action, resource, context)` รองรับ Role, Team, Org Unit, Task Assignment, Field Classification
- Field-level: Server ตัด Field ที่ไม่มีสิทธิ์ออกจาก Response และปฏิเสธการเขียน Field ที่ไม่ได้ Editable ใน Node นั้น
- Document: เข้าถึงไฟล์ผ่าน Signed URL อายุสั้นหลังตรวจสิทธิ์; สแกนไวรัส; จำกัดชนิด/ขนาด
- Audit: ตาราง Append-only + Hash Chain (Tamper-evident) ส่งออกไป SIEM ได้
- Environment: Dev / Test / Simulation / Prod แยกฐานข้อมูลและ Secret; Prod Connector ใช้ได้เฉพาะใน Prod
- Encryption: TLS 1.2+; Encryption at Rest ระดับ Storage + Field Encryption สำหรับข้อมูลอ่อนไหว
- Backup: PITR ของ Postgres + Versioning ของ Object Storage; ทดสอบกู้คืนทุกไตรมาส

## 9. Deployment Topology (เบื้องต้น)
- Container: `web` (Static), `api` (Fastify), `worker` (Job/Timer, Scale แนวนอน), `postgres` (HA: Primary + Standby), Object Storage, IdP
- MVP: Docker Compose (Dev) → Kubernetes หรือ VM + Managed Postgres (Test/Prod) ตาม D03
- ไม่มีการ Deploy หรือเชื่อม Production จนกว่าจะได้รับอนุญาต [อนุมัติ]

## 10. Architecture Decision Records (ADR) ที่ต้องเขียนใน Phase 1
ADR-001 แนวทาง Engine (D01) · ADR-002 ภาษา Backend (D02) · ADR-003 Hosting (D03) · ADR-004 Supabase/Postgres (D04) · ADR-005 IdP (D05) · ADR-006 AI Provider (D06) · ADR-007 Expression Language (D14) · ADR-008 Tenant/Org Model (D09)

## 10.1 สิ่งที่พิสูจน์แล้วใน Phase 1 (V1.0)
- **Engine:** Token-based Execution บน PostgreSQL (`src/runtime/`), Command = 1 Transaction + Outbox Job, Lease + Fencing สำหรับ Worker, `ExecutionBackend` Interface + Conformance Suite (POC-1)
- **Dynamic UI:** Server สร้าง Projection ต่อ Role และตรวจทุก Submit (`src/ui/`) — Client ไม่ใช่จุดบังคับสิทธิ์ (POC-2)
- **AI Service:** AI Gateway เป็นทางเดียวไปยังโมเดล; AI ตอบเป็น Change Set ที่ผ่าน Validator ชุดเดียวกับการแก้ด้วยมือ; Publish ได้เฉพาะมนุษย์ผ่าน `approveAndPublish` (`src/ai/`, POC-3)
- รายละเอียดและข้อจำกัด: `docs/poc/`, สรุป: `docs/PHASE-1-GATE.md`

## 11. แหล่งอ้างอิง (ตรวจ 9 ธ.ค. 2569)
- Camunda 8 Licensing: https://docs.camunda.io/docs/reference/licenses/
- Temporal (MIT, self-host): https://temporal.io/llm-info · https://docs.temporal.io/self-hosted-guide
- Flowable Open Source (Apache-2.0, BPMN/CMMN/DMN): https://flowable.com/open-source
- n8n Sustainable Use License (สรุปโดยบุคคลที่สาม): https://www.activepieces.com/blog/n8n-license-fair-code-community-enterprise-2026
- Windmill LICENSE: https://raw.githubusercontent.com/windmill-labs/windmill/HEAD/LICENSE
- Supabase Self-hosting: https://supabase.com/docs/guides/self-hosting
- License ของ npm package (React Flow, pg-boss, Graphile Worker, DBOS, Temporal SDK, JSON Forms, RJSF, MapLibre, OpenLayers, PDF.js, Konva ฯลฯ) ตรวจจาก registry.npmjs.org ณ วันที่จัดทำ
