# REQUIREMENTS

**AI Dynamic Workflow Platform** · V1.0 (ร่างเพื่ออนุมัติ) · 9 ธันวาคม 2569
สัญลักษณ์: [อนุมัติ] = จาก Brief · [ข้อเสนอ] · [สมมติฐาน] · [เพิ่ม] = ความต้องการที่พบว่าตกหล่น เสนอให้เพิ่ม · ระดับ: **MVP** / **FULL**

## 1. ผู้ใช้และบทบาท [อนุมัติ + ข้อเสนอ]

| บทบาท | หน้าที่ | หมายเหตุ |
|---|---|---|
| Platform Admin | ตั้งค่าระบบ, Org Unit, Connector กลาง, Component Registry | [อนุมัติ] |
| Workflow Designer (ผู้สร้าง) | สร้าง/แก้ Draft Workflow, UI, Mapping | [อนุมัติ] |
| Reviewer (ผู้ตรวจสอบ) | ตรวจ Draft, ผล Validation/Simulation/Impact | [อนุมัติ] |
| Approver (ผู้อนุมัติ Publish) | อนุมัติ Publish/Rollback | [อนุมัติ] ต้องไม่ใช่คนเดียวกับผู้สร้างใน Version เดียวกัน (Separation of Duties) [เพิ่ม] · [เปลี่ยน 13 ธ.ค. 2569] ผู้ดูแลระบบเผยแพร่ได้โดยไม่ต้องมีบทบาทผู้อนุมัติ (บันทึก Audit ว่า adminOverride) · [เปลี่ยน 13 ธ.ค. 2569] ผู้ดูแลระบบเปิดให้อนุมัติงานตัวเองได้ (ค่าตั้งต้น: เปิด ตามที่เจ้าของระบบขอ) ทุกครั้งบันทึกใน Audit Log ว่า “อนุมัติตัวเอง” ปิดเมื่อใดกลับไปบังคับ SoD |
| Process Owner | เจ้าของกระบวนการของหน่วยงาน, ดู Dashboard, จัดการ Exception | [ข้อเสนอ] |
| Team Lead | จัดคิว มอบหมาย โอนงานในทีม | [ข้อเสนอ] |
| End User | ทำงานในกล่องที่ได้รับมอบหมาย | [อนุมัติ] |
| Auditor | อ่าน Audit Log อย่างเดียว | [เพิ่ม] |
| Integration Admin | จัดการ Secret/Connector ที่มีสิทธิ์สูง | [เพิ่ม] |
| System Actor | Engine, Scheduler, Webhook ภายนอก (มีตัวตนใน Audit) | [เพิ่ม] |

## 2. ข้อกำหนดเชิงหน้าที่ (Functional Requirements)

### FR-WF Dynamic Workflow Builder [อนุมัติ]
| ID | ข้อกำหนด | ระดับ |
|---|---|---|
| FR-WF-01 | สร้าง เพิ่ม ลบ แก้ไข Node บน Visual Editor (Drag & Drop) | MVP |
| FR-WF-02 | เชื่อม Node ด้วย Edge มีทิศทาง พร้อม Label/Condition | MVP |
| FR-WF-03 | กำหนดทีม/ผู้รับผิดชอบต่อ Node (ทีม, บทบาท, บุคคล, Expression เช่น "หัวหน้าของผู้ยื่น") | MVP |
| FR-WF-04 | Conditional Branch (Exclusive) พร้อม Default Branch บังคับ | MVP |
| FR-WF-05 | Parallel Split และ Join (All / Any / N-of-M) | MVP |
| FR-WF-06 | รับข้อมูลจากหลายทีม/หลาย Node ก่อนเริ่มงาน (Join + Data Merge Rule) | MVP |
| FR-WF-07 | Approval Node: Approve / Reject / Return-for-revision ไป Node ที่กำหนด | MVP |
| FR-WF-08 | SLA ต่อ Node และต่อ Instance, Business Calendar (วันหยุด/เวลาทำการ) [เพิ่ม] | MVP |
| FR-WF-09 | กำหนด Input/Output Contract ของ Node (อ้าง Data Schema) | MVP |
| FR-WF-10 | Sub-workflow (เรียก Workflow อื่นแบบ Pinned Version) | MVP |
| FR-WF-11 | Workflow Template และ Clone Workflow เดิม | MVP |
| FR-WF-12 | Node ประเภท: Start, Human Task, Approval, Service/Integration, Script-free Transform, Timer/Wait, Event Wait (รอ Webhook/Message), Notification, AI Processing, Sub-workflow, Gateway (Exclusive/Parallel/Join), End | MVP (AI Processing = FULL) |
| FR-WF-13 | Validation ขณะออกแบบ: Node ลอย, ทางตัน, Loop ไม่มีทางออก, Join ไม่มีคู่ Split, Contract ไม่ครบ | MVP |
| FR-WF-14 | Boundary Event: Timeout/Escalation/Error บน Node | MVP |
| FR-WF-15 | Import/Export Workflow Definition (JSON) เพื่อย้ายข้าม Environment [เพิ่ม] | MVP |
| FR-WF-16 | ป้องกันการแก้ Draft พร้อมกันหลายคน (Lock หรือ Optimistic Concurrency) [เพิ่ม] | MVP |

### FR-ENG Workflow Execution Engine [อนุมัติ]
| ID | ข้อกำหนด | ระดับ |
|---|---|---|
| FR-ENG-01 | ควบคุมสถานะและลำดับตาม Published Version ที่ตรึงไว้ | MVP |
| FR-ENG-02 | สร้างและส่งต่องานอัตโนมัติ | MVP |
| FR-ENG-03 | ประมวลผลเงื่อนไขแบบ Deterministic (ไม่มี Side Effect) | MVP |
| FR-ENG-04 | ทำงานพร้อมกันหลาย Branch | MVP |
| FR-ENG-05 | รอข้อมูล/เหตุการณ์/เวลา (Durable Timer) | MVP |
| FR-ENG-06 | Approval และ Return-for-revision (รวมการจัดการ Branch ขนานที่ยังค้าง) | MVP |
| FR-ENG-07 | แจ้งเตือนตามเหตุการณ์ | MVP |
| FR-ENG-08 | SLA: เตือนก่อนครบ, Escalate เมื่อเกิน | MVP |
| FR-ENG-09 | Retry (Exponential Backoff), Timeout, Error Handling แยก Transient/Permanent | MVP |
| FR-ENG-10 | Exactly-once ของการเปลี่ยนสถานะ + Idempotency ของ Side Effect (At-least-once delivery + Idempotency Key) | MVP |
| FR-ENG-11 | กู้คืนหลังระบบหยุด: ไม่มีงานหาย, Timer ที่เลยเวลาทำงานต่อ | MVP |
| FR-ENG-12 | Cancel / Suspend / Resume ระดับ Instance และ Task พร้อมเหตุผล | MVP |
| FR-ENG-13 | ประวัติย้อนหลังครบทุก Transition (Event Log Append-only) | MVP |
| FR-ENG-14 | ทำงานได้โดยไม่เรียก AI (ยกเว้น AI Processing Node) | MVP |
| FR-ENG-15 | Admin Override: แก้ข้อมูล/ย้าย Token ของ Instance ที่ติดปัญหา พร้อม Audit [เพิ่ม] | MVP |
| FR-ENG-16 | API สำหรับระบบภายนอกเริ่ม Instance / ส่ง Event เข้ามา [เพิ่ม] | MVP |

### FR-UI Dynamic UI Builder [อนุมัติ]
| ID | ข้อกำหนด | ระดับ |
|---|---|---|
| FR-UI-01 | ออกแบบหน้าจอ Drag & Drop, เพิ่ม/ลบ Component | MVP |
| FR-UI-02 | จัดตำแหน่งและขนาดบน **Responsive Grid** (12 คอลัมน์, กำหนดต่อ Breakpoint) — ดูข้อขัดแย้ง C3 | MVP |
| FR-UI-03 | Bind Component กับ Field ใน Data Schema | MVP |
| FR-UI-04 | Editable / Read-only / Hidden ต่อ Field ต่อ Node ต่อ Role | MVP |
| FR-UI-05 | Required, Validation (ชนิด, ช่วง, Regex, Cross-field) | MVP |
| FR-UI-06 | Conditional Visibility/Required | MVP |
| FR-UI-07 | ปุ่มและ Action (Submit, Save Draft, Approve, Return, เรียก Integration) | MVP |
| FR-UI-08 | สิทธิ์ระดับหน้าจอและข้อมูล บังคับฝั่ง Server | MVP |
| FR-UI-09 | Preview ตาม Role และขนาดจอ ด้วยข้อมูลตัวอย่าง | MVP |
| FR-UI-10 | Screen Template / Section Template ใช้ซ้ำ | MVP |
| FR-UI-11 | Desktop / Tablet / Mobile ตามความเหมาะสมของ Component (Component ประกาศเองว่ารองรับขนาดใด) | MVP |
| FR-UI-12 | ภาษาไทย/อังกฤษ, รูปแบบวันที่ พ.ศ./ค.ศ. [เพิ่ม] | MVP |
| FR-UI-13 | Accessibility (WCAG 2.2 AA สำหรับ Component พื้นฐาน) [เพิ่ม] | FULL |

### FR-CMP Component Library [อนุมัติ] — รายละเอียดใน COMPONENT_SPEC.md
| ID | ข้อกำหนด | ระดับ |
|---|---|---|
| FR-CMP-01 | Registry กลาง พร้อม Manifest มาตรฐาน (Input/Output/Config Schema, Validation, Permission, Version, Compatibility, Lifecycle, Error, Security) | MVP |
| FR-CMP-02 | เพิ่ม Component ใหม่โดยไม่แก้ Engine และไม่กระทบ Workflow เดิม (Pin Version) | MVP |
| FR-CMP-03 | Basic Components ชุดแรก | MVP |
| FR-CMP-04 | Document: Upload/Download, PDF/Image Viewer, Versioning, Annotation พื้นฐาน | MVP |
| FR-CMP-05 | Engineering: Map Viewer, Coordinate Input, Point/Line/Polygon, Distance | MVP |
| FR-CMP-06 | Engineering: Network Visualization, Engineering Drawing Viewer | FULL |
| FR-CMP-07 | CAD Editor / BOQ Calculator / เครื่องมือวิเคราะห์โครงข่าย | FULL (ประเมินแยก) |
| FR-CMP-08 | Automation: API Connector, Transform, Condition, Notification, Email, Approval, Scheduled Task | MVP |
| FR-CMP-09 | Chart / Dashboard Builder | FULL (MVP มี Chart พื้นฐาน) |

### FR-DM Dynamic Data Mapping [อนุมัติ]
| ID | ข้อกำหนด | ระดับ |
|---|---|---|
| FR-DM-01 | Central Data Dictionary (Field กลาง, ชนิด, คำอธิบาย, เจ้าของ, ความลับ) | MVP |
| FR-DM-02 | Dynamic Data Schema แบบมีเวอร์ชัน (ไม่สร้างตารางใหม่ต่อ Workflow) | MVP |
| FR-DM-03 | Input/Output Mapping และ Field Mapping แบบ Visual + Expression | MVP |
| FR-DM-04 | Data Transformation และ Type Conversion | MVP |
| FR-DM-05 | Validation ตอน Design (Type Compatibility) และ Runtime | MVP |
| FR-DM-06 | Data Ownership และ Data Permission (ระดับ Field) | MVP |
| FR-DM-07 | Data Lineage: Field นี้มาจาก Node/ระบบใด เวอร์ชันใด | MVP (ระดับ Field-to-Field) |
| FR-DM-08 | Data Versioning ของค่าใน Instance (ประวัติการแก้) | MVP |
| FR-DM-09 | รับข้อมูลจากหลาย Node/ระบบ พร้อมกฎ Merge/Conflict | MVP |
| FR-DM-10 | ใช้ข้อมูลอ้างอิงกลาง (Master/Reference Data เช่น ลูกค้า, พื้นที่) ข้าม Workflow [เพิ่ม] | MVP |
| FR-DM-11 | Reporting Projection: สกัด Field สำคัญเป็นคอลัมน์เพื่อค้นหา/รายงาน [เพิ่ม] | MVP |

### FR-INT Dynamic Integration [อนุมัติ]
| ID | ข้อกำหนด | ระดับ |
|---|---|---|
| FR-INT-01 | REST API Connector (Method, Header, Query, Body Template) | MVP |
| FR-INT-02 | Webhook ขาเข้า (ตรวจ Signature/HMAC) และขาออก | MVP |
| FR-INT-03 | Authentication: API Key, Basic, OAuth2 Client Credentials, mTLS | MVP (mTLS = FULL) |
| FR-INT-04 | Request/Response Mapping + Transformation | MVP |
| FR-INT-05 | Scheduled Integration | MVP |
| FR-INT-06 | Event-driven Integration (Message Broker) | FULL |
| FR-INT-07 | Retry, Timeout, Circuit Breaker, Rate Limit | MVP (Circuit Breaker = FULL) |
| FR-INT-08 | Integration Monitoring (Call Log ปกปิดข้อมูลลับ) | MVP |
| FR-INT-09 | Mock API Testing (Fixture ต่อ Connector) | MVP |
| FR-INT-10 | Secret Management ฝั่ง Server, ไม่ส่งถึง Client/AI | MVP |
| FR-INT-11 | Connector Builder จาก OpenAPI Spec | FULL |
| FR-INT-12 | SOAP / Database / File (SFTP) Connector | FULL [เพิ่ม — ระบบองค์กรเดิมมักต้องใช้] |
| FR-INT-13 | Egress Allow-list: Connector เรียกได้เฉพาะ Host ที่อนุมัติ (กัน SSRF) [เพิ่ม] | MVP |

### FR-AI AI Design Assistant [อนุมัติ]
| ID | ข้อกำหนด | ระดับ |
|---|---|---|
| FR-AI-01 | สร้าง Workflow, Node, Condition จากภาษาธรรมชาติหรือเอกสารเดิม | MVP |
| FR-AI-02 | ออกแบบหน้าจอและเลือก Component | MVP |
| FR-AI-03 | กำหนด Input/Output และ Data Mapping | MVP |
| FR-AI-04 | เสนอการเชื่อมต่อ API และวิเคราะห์เอกสาร API (OpenAPI/PDF) | FULL (MVP: OpenAPI) |
| FR-AI-05 | ตรวจความสมบูรณ์และอธิบายผลกระทบ | MVP |
| FR-AI-06 | เสนอการปรับปรุงกระบวนการ, วิเคราะห์ Bottleneck | FULL |
| FR-AI-07 | สร้างกรณีทดสอบ (Simulation Scenario) | FULL |
| FR-AI-08 | ผลลัพธ์เป็น Structured Configuration (JSON) ที่ผ่าน Schema Validator ก่อนแสดง | MVP |
| FR-AI-09 | AI ไม่มีสิทธิ์ Publish; ทุกข้อเสนอเป็น Draft/Change Set ที่คนต้อง Accept | MVP |
| FR-AI-10 | ระบบหลักทำงานได้เมื่อ AI ล่ม | MVP |
| FR-AI-11 | บันทึก Prompt/Response/ผู้ขอ/ต้นทุน (ปกปิดข้อมูลลับ) [เพิ่ม] | MVP |
| FR-AI-12 | Budget/Quota ต่อผู้ใช้/หน่วยงาน [เพิ่ม] | MVP |

### FR-IMP Automatic Impact Analysis [อนุมัติ]
| ID | ข้อกำหนด | ระดับ |
|---|---|---|
| FR-IMP-01 | Dependency Graph: Node ↔ Field ↔ Screen ↔ Mapping ↔ Integration ↔ Permission | MVP |
| FR-IMP-02 | เมื่อเปลี่ยน Edge/Node/Schema คำนวณรายการผลกระทบแบบ Deterministic | MVP |
| FR-IMP-03 | เสนอ Field/Component/Mapping ที่ต้องเพิ่ม (Rule-based ก่อน, AI ช่วยอธิบาย/เติม) | MVP |
| FR-IMP-04 | แสดง Before/After (Diff ทั้ง Graph, Screen, Mapping) | MVP |
| FR-IMP-05 | ไม่แตะส่วนที่ไม่มีผลกระทบ (Minimal Change Set) | MVP |
| FR-IMP-06 | เชื่อมกับ Simulation และ Approval ก่อน Publish | MVP |
| FR-IMP-07 | ผลกระทบต่อ Instance ที่ทำงานอยู่ (ถ้าจะย้ายเวอร์ชัน) | MVP |

### FR-VER Version Control & Change Management [อนุมัติ]
| ID | ข้อกำหนด | ระดับ |
|---|---|---|
| FR-VER-01 | Version ของ Workflow, UI Schema, Data Schema, Mapping, Component, Integration Config, Business Rule | MVP |
| FR-VER-02 | Lifecycle: Draft → Validation → Simulation → Review → Approval → Published → Archived (+ Rejected กลับ Draft) | MVP |
| FR-VER-03 | Published แก้ไม่ได้ (บังคับที่ DB) | MVP |
| FR-VER-04 | Instance ตรึงกับ Version ที่เริ่ม | MVP |
| FR-VER-05 | Version Comparison และ Change History | MVP |
| FR-VER-06 | Rollback = Publish เวอร์ชันเก่าซ้ำเป็นเวอร์ชันใหม่ (ดู C2) | MVP |
| FR-VER-07 | Instance Migration ข้ามเวอร์ชันแบบควบคุม (Node Mapping + Data Migration + อนุมัติ) | MVP (ทีละรายการ), FULL (Bulk) |
| FR-VER-08 | Release Bundle: Publish หลาย Artifact ที่เกี่ยวข้องพร้อมกัน (Workflow + Screens + Mapping + Connector) [เพิ่ม] | MVP |
| FR-VER-09 | Promote ข้าม Environment (Dev → Test → Prod) ด้วย Release Bundle [เพิ่ม] | MVP |

### FR-TASK Task Management [อนุมัติ]
My Tasks, Team Tasks, Task Queue (Claim/Unclaim), Assignment, Reassignment, Delegation (ช่วงวันที่ลา), Priority, Due Date, SLA, Approval, Reject/Return, Comment (@mention), Attachment, Notification, Task History, มุมมอง "งานอยู่ขั้นไหน อยู่กับใคร ต้องทำอะไรต่อ" (Instance Timeline) — **MVP ทั้งหมด**; Bulk Action และ Out-of-office อัตโนมัติ = FULL [เพิ่ม]

### FR-EXC Exception Management [อนุมัติ (ชื่อในข้อ 3) — รายละเอียดเพิ่มเติม]
| ID | ข้อกำหนด | ระดับ |
|---|---|---|
| FR-EXC-01 | Incident เมื่อ Retry ครบ: แสดงสาเหตุ, Payload (ปกปิด), Stack | MVP |
| FR-EXC-02 | Action: Retry, Skip พร้อมค่า Manual, Return, Cancel — ทุก Action ต้องมีเหตุผลและ Audit | MVP |
| FR-EXC-03 | Compensation / Reconciliation สำหรับ Side Effect ภายนอก | FULL (MVP: Manual Reconciliation) |
| FR-EXC-04 | Exception Queue แยกต่อ Process Owner | MVP |

### FR-SIM Simulation & Testing [อนุมัติ]
ข้อมูลจำลอง, ผู้ใช้/ทีมจำลอง, Mock API, ตรวจเส้นทาง, ข้อมูลรับส่ง, เงื่อนไข, สิทธิ์, หน้าจอ, จำลอง Error/Timeout, ตรวจผลกระทบเวอร์ชัน — **MVP** · Simulation ต้องแยก Data Store/Namespace และใช้ Connector แบบ Mock เท่านั้น (ห้ามเรียก Production Endpoint) · เวลาเร่งได้ (Virtual Clock) [เพิ่ม] · Regression Suite ของ Scenario ต่อ Workflow [เพิ่ม]

### FR-SEC Security & Governance [อนุมัติ]
Authentication (SSO/OIDC + MFA ผ่าน IdP), RBAC, Team-based, Workflow, Task, Field-level, Document Permission, API Security (OAuth2/JWT, Rate Limit), Secret Management, Audit Log (Tamper-evident), Encryption in transit (TLS 1.2+) & at rest, Backup & Recovery, Data Retention, Environment Separation, AI Data Privacy — **MVP** · ตรวจสิทธิ์ที่ Server ทุกคำขอ · Separation of Duties ระหว่างผู้สร้าง/ผู้ตรวจ/ผู้อนุมัติ · PDPA: ระบุ Field ข้อมูลส่วนบุคคล, Masking, สิทธิ์ขอลบ/ขอดู [เพิ่ม] · สแกนไวรัสไฟล์แนบ [เพิ่ม]

### FR-MON Monitoring & Analytics [อนุมัติ]
จำนวนงานรวม/ตามสถานะ, กำลังทำ, ค้าง, เกิน SLA, เวลาต่อขั้น, เวลารอระหว่างทีม, Workload, Bottleneck, Error Rate, Integration Status, Workflow Performance, Audit Trail — **MVP** (Dashboard สำเร็จรูป) · Dashboard Builder, AI Insight = FULL · Platform Observability (Log/Metric/Trace ของระบบเอง) [เพิ่ม] MVP

## 3. ข้อกำหนดไม่เชิงหน้าที่ (NFR) [สมมติฐาน — ต้องยืนยัน D10]

| ID | หัวข้อ | ค่าเป้าหมายสมมติ |
|---|---|---|
| NFR-01 | ผู้ใช้ทั้งหมด / พร้อมกัน | 2,000 / 300 |
| NFR-02 | Instance ใหม่ต่อวัน | 5,000 (Peak 5x) |
| NFR-03 | Latency API ปกติ (p95) | < 500 ms; เปิดหน้าจองาน < 2 วินาที |
| NFR-04 | Engine: เวลาจาก Submit ถึงสร้าง Task ถัดไป (p95) | < 2 วินาที |
| NFR-05 | Availability | 99.5% เวลาทำการ |
| NFR-06 | RPO / RTO | 15 นาที / 4 ชั่วโมง |
| NFR-07 | Retention Audit / Instance Data | 10 ปี / ตามนโยบายเอกสาร (ต้องยืนยัน) |
| NFR-08 | ขนาดไฟล์แนบสูงสุด | 200 MB ต่อไฟล์ (แบบวิศวกรรมอาจใหญ่กว่า) |
| NFR-09 | Browser | Chrome/Edge/Safari 2 เวอร์ชันล่าสุด |
| NFR-10 | Maintainability | Test Coverage Engine ≥ 90% branch; ADR ทุกการตัดสินใจสถาปัตยกรรม |

## 4. ความต้องการที่ตกหล่น (Gap Analysis) [เพิ่ม]

| # | ประเด็นที่ Brief ยังไม่ระบุ | ทำไมสำคัญ | ข้อเสนอ |
|---|---|---|---|
| G1 | โครงสร้างองค์กร/หน่วยงาน และการแยกข้อมูลระหว่างหน่วยงาน | "ขยายไปหน่วยงานอื่น" ต้องรู้ว่าแยกแค่ไหน | Org Unit + Data Scope (D09) |
| G2 | Identity Provider และการ Sync ทีม/ผู้ใช้ | สิทธิ์และ Assignment พึ่งข้อมูลนี้ | OIDC + SCIM/LDAP Sync (D05) |
| G3 | Business Calendar สำหรับ SLA | SLA ไทยต้องนับวันหยุดราชการ/บริษัท | ปฏิทินต่อ Org Unit |
| G4 | ปริมาณงานและ NFR | ออกแบบ Capacity/ค่าใช้จ่ายไม่ได้ | ค่าสมมติ §3 (D10) |
| G5 | Inbound API ให้ระบบอื่นเริ่มงาน | Scenario C ต้องรับ/ส่งกับระบบภายนอก | FR-ENG-16 |
| G6 | การย้าย Config ข้าม Environment | Environment Separation ต้องมีวิธี Promote | FR-VER-09 |
| G7 | Admin แก้ Instance ที่ติดปัญหา | งานจริงจะมีกรณีข้อมูลผิด | FR-ENG-15 |
| G8 | Separation of Duties ใน Publish | Brief ระบุแยกบทบาท แต่ไม่ระบุว่าคนเดียวทำหลายบทบาทได้หรือไม่ | ห้ามอนุมัติงานตัวเอง → [เปลี่ยน 13 ธ.ค. 2569] เป็นค่าตั้งระบบ `allow_self_approval` (เปิดไว้) อนุมัติตัวเองได้และบันทึก Audit |
| G9 | การค้นหาและรายงานข้ามงาน | ข้อมูลเป็น Dynamic Schema ค้นหายาก | Reporting Projection (FR-DM-11) |
| G10 | Master/Reference Data | "ลดการกรอกซ้ำ" ต้องมีข้อมูลกลาง | FR-DM-10 |
| G11 | PDPA / ข้อมูลส่วนบุคคล | กฎหมายไทย | Field Classification + Masking |
| G12 | การนำเข้าข้อมูลเดิมจาก Excel/Email | การเปลี่ยนผ่านจากระบบ Manual | Import Tool (FULL) |
| G13 | ภาษาและรูปแบบวันที่ไทย | ผู้ใช้ไทย | FR-UI-12 |
| G14 | ความปลอดภัยของ Plugin/Component ที่เพิ่มภายหลัง | โค้ดใหม่ทำงานในระบบ | Review + Sandbox (D15) |
| G15 | รูปแบบไฟล์ Engineering | DWG เป็นรูปแบบปิด ต้องใช้ License | D08 |
| G16 | การแก้ Draft พร้อมกัน | Admin หลายคน | FR-WF-16 |
| G17 | Mobile: Responsive Web พอหรือต้องการ Native/Offline | ทีมภาคสนามอาจไม่มีสัญญาณ | MVP = Responsive Web; Offline = FULL (ต้องตัดสินใจ) |
| G18 | การลงนามอิเล็กทรอนิกส์ในการอนุมัติ | งานกำกับดูแลอาจต้องใช้ | ระบุความต้องการ (ยังไม่อยู่ใน Scope) |

## 5. ความต้องการที่อาจขัดแย้งกัน และทางเลือก

| # | ความขัดแย้ง | ทางเลือก | ข้อเสนอ |
|---|---|---|---|
| C1 | "แก้ทุกอย่างโดยไม่เขียนโค้ด" vs "ความสามารถใหม่ต้องเป็น Component" | Brief ระบุเงื่อนไข "หากความสามารถมีอยู่แล้ว" ไว้แล้ว จึงไม่ขัดกันโดยตรง แต่ต้องตั้งความคาดหวังว่า **ทุกความสามารถใหม่ (เช่น CAD) = งานพัฒนา** | ทำ Capability Catalog ให้ผู้ใช้เห็นว่าอะไรทำได้โดยไม่เขียนโค้ด |
| C2 | "Published แก้ไม่ได้" vs "Rollback" | (ก) Rollback = Publish ซ้ำเป็นเวอร์ชันใหม่ (ข) สลับ Pointer เวอร์ชัน Active | (ก) — รักษา Immutability และ Audit |
| C3 | "จัดตำแหน่งและขนาด Drag & Drop อิสระ" vs "Desktop/Tablet/Mobile" | (ก) Absolute Layout แยกต่อ Device (ข) Responsive Grid + Override ต่อ Breakpoint | (ข) — ลดภาระดูแล 3 Layout |
| C4 | "งานเดิมใช้เวอร์ชันเดิม" vs "ย้ายงานข้ามเวอร์ชัน" | ต้องมี Migration Plan (Node Mapping + Data Transform) ที่ Validate ได้ | อนุญาตเฉพาะเมื่อ Node ปัจจุบันมีคู่ในเวอร์ชันใหม่ |
| C5 | "Dynamic Schema ไม่ต้องสร้างฐานข้อมูลใหม่" vs "Analytics/ค้นหาที่ดี" | JSONB อย่างเดียว / ตารางต่อ Workflow / Hybrid | Hybrid: JSONB + Projection Columns/Index |
| C6 | "AI วิเคราะห์เอกสาร Workflow เดิม" vs "AI Data Privacy" | ส่งเอกสารให้ AI ภายนอก / โมเดลภายใน / Redaction | AI Gateway + Redaction + Provider ที่ไม่เก็บข้อมูล (D06) |
| C7 | Return-for-revision ใน Parallel Flow | เมื่อ C ส่งกลับ A ขณะ D ยังทำอยู่: ยกเลิก D / รอ D / ให้ D ทำต่อ | กำหนดเป็น Policy ต่อ Node (Cancel Siblings / Keep) |
| C8 | Component ใหม่ "ไม่กระทบ Workflow เดิม" vs แก้บั๊ก Component เดิม | Pin Version (ปลอดภัยแต่ไม่ได้ Fix) / Auto Patch | SemVer: Patch อัปเดตอัตโนมัติได้เมื่อผ่าน Contract Test; Minor/Major ต้อง Publish ใหม่ |
| C9 | "Engineering: เครื่องมือวาดและแก้ไขแบบ" vs ระยะเวลา/งบ | CAD เต็มรูปแบบ = ผลิตภัณฑ์ขนาดใหญ่ | MVP = Markup/Annotation + GIS Drawing; CAD Editor ประเมินเป็นโครงการย่อย (D07) |

## 6. ความเป็นไปได้ทางเทคนิค (Feasibility)

| ความสามารถ | ความเป็นไปได้ | ความยาก | หมายเหตุ |
|---|---|---|---|
| Visual Workflow Builder | สูง | กลาง | React Flow (MIT) รองรับ Node/Edge/Custom Node ครบ |
| Durable Engine (Parallel/Join/Timer/Retry/Recovery) | สูง | **สูง** | เทคนิคเป็นที่รู้จัก (State Machine + Outbox + Job Queue) แต่ต้องทดสอบหนัก |
| Dynamic UI จาก Metadata | สูง | กลาง | JSON Schema + UI Schema เป็นแนวทางมาตรฐาน |
| Data Mapping + Lineage | สูง | กลาง | Expression Engine (JSON Logic + ฟังก์ชันแปลงชนิด) + Dependency Graph |
| Integration REST/Webhook/Mock | สูง | กลาง | — |
| AI สร้าง Config | สูง | กลาง | ใช้ Structured Output + Schema Validation; คุณภาพขึ้นกับ Prompt/ตัวอย่าง |
| Impact Analysis | สูง (Deterministic) / กลาง (คำแนะนำ AI) | สูง | ต้องออกแบบ Dependency Graph ตั้งแต่ Schema |
| Simulation แยก Production | สูง | กลาง | ใช้ Engine เดียวกันใน Simulation Namespace + Mock Adapter |
| Instance Migration | กลาง | **สูง** | ทำแบบจำกัดก่อน |
| GIS Point/Line/Polygon | สูง | กลาง | MapLibre GL (BSD-3) / OpenLayers (BSD-2) |
| PDF Annotation | สูง | กลาง | PDF.js (Apache-2.0) + Annotation Layer เก็บแยกจากต้นฉบับ |
| Engineering Drawing (DXF) Viewer | กลาง | สูง | มี Library เปิด; DWG ต้องพึ่ง Library เชิงพาณิชย์หรือ Conversion Service |
| CAD Editor เต็มรูปแบบ | **ต่ำ ในกรอบ MVP** | สูงมาก | แนะนำแยกโครงการ / ใช้ซอฟต์แวร์ CAD เดิมเชื่อมผ่าน Integration |
| Plugin จากภายนอกแบบ Sandboxed | กลาง | สูง | iframe sandbox + postMessage (UI), Worker แยก Process (Server) |
