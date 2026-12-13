# TEST_PLAN

**AI Dynamic Workflow Platform** · V1.0 (ร่างเพื่ออนุมัติ) · 9 ธันวาคม 2569
สถานะ: **[ข้อเสนอ]** สำหรับ Phase 2 ขึ้นไป · Phase 1 รันจริงแล้ว 69 Test (Prototype, POC-1 Engine รวม Chaos Test, POC-2 Dynamic UI, POC-3 AI Change Set) ใน CI ทุก PR — ดู `docs/poc/`

## 1. กลยุทธ์การทดสอบ

| ระดับ | ขอบเขต | เครื่องมือที่เสนอ | เกณฑ์ |
|---|---|---|---|
| Unit | Expression, Validator, Graph Rules, Policy | Vitest | Engine/Policy ≥ 90% Branch Coverage |
| Engine Integration | Engine กับ PostgreSQL จริง | Vitest + Postgres (Testcontainers/CI Service) | ทุก Transition ใน State Model มี Test |
| Property-based | ลำดับคำสั่งแบบสุ่ม (Submit/Timer/Cancel พร้อมกัน) ต้องคง Invariant | fast-check | 10,000 รอบ/Build กลางคืน |
| Chaos / Recovery | Kill Worker/DB Failover ระหว่างทำงาน | Script + Docker | ไม่มีงานหาย/ซ้ำ |
| Contract | Component Manifest, Connector, AI Change Set Schema | Ajv + Test Harness | ทุก Component/Connector |
| E2E | Scenario A–E ผ่านหน้าจอจริง | Playwright | ผ่าน 100% ก่อน Release |
| Permission Matrix | Role × Action × Resource × Field | สร้าง Test อัตโนมัติจาก Policy | ไม่มี Allow ที่ไม่คาดหวัง |
| Performance | ตาม NFR-01..04 | k6 | p95 ผ่านที่ 1.5x โหลดสมมติ |
| Security | OWASP ASVS L2, SAST, Dependency Scan, Pen-test | Semgrep/CodeQL, npm audit, ผู้ทดสอบภายนอก | ไม่มี High/Critical ค้าง |
| AI Evaluation | Golden Set ของคำขอ → Change Set | Eval Harness | Valid ≥ 90%, ผู้ตรวจยอมรับ ≥ 70% |
| Accessibility | Workspace | axe-core | ไม่มี Violation ระดับ Serious |
| DR | Backup/Restore | Runbook | ผ่าน RPO/RTO (NFR-06) |

**Engine Invariants (ต้องเป็นจริงเสมอ):**
I1 แต่ละ Token มี Active Task ไม่เกิน 1 · I2 Transition หนึ่งเกิดครั้งเดียวต่อคำสั่ง (Idempotent) · I3 Join ไม่ปล่อยก่อนครบ Policy · I4 Instance อ้าง Release ที่ Published เท่านั้น · I5 Event Log ไม่ถูกแก้/ลบ · I6 Timer ที่ถึงเวลาจะทำงานภายใน 60 วินาทีหลังระบบกลับมา · I7 Side Effect ภายนอกมี Idempotency Key เสมอ

## 2. Traceability: เกณฑ์ความสำเร็จ → กรณีทดสอบ

| เกณฑ์ความสำเร็จ (PROJECT_OVERVIEW §6) | กรณีทดสอบ |
|---|---|
| 1 สร้าง Workflow ใหม่โดยไม่แก้โค้ด | AT-01, AT-02 |
| 2 สร้างหน้าจอแต่ละกล่อง | AT-03, AT-04 |
| 3 กำหนดข้อมูลรับส่ง | AT-05, AT-06 |
| 4 เชื่อมระบบภายนอก | AT-12, AT-13, AT-14 |
| 5 รับข้อมูลหลายทีม | AT-07, AT-08 |
| 6 เพิ่ม Component ไม่รื้อระบบ | AT-25 |
| 7 เปลี่ยน Workflow ไม่กระทบเวอร์ชันเดิม | AT-20, AT-21, AT-22 |
| 8 ไม่พึ่ง AI ตลอดเวลา | AT-24 |
| 9 จำลองก่อนเปิดใช้ | AT-18, AT-19 |
| 10 ควบคุมสิทธิ์ ตรวจย้อนหลัง | AT-26 – AT-30 |
| 11 ขยายหน่วยงานอื่น | AT-31 |

## 3. Acceptance Tests

| ID | กรณี | ขั้นตอนโดยย่อ | ผลที่คาดหวัง |
|---|---|---|---|
| AT-01 | สร้าง Workflow ใหม่ผ่าน Builder | สร้าง Scenario A บน Canvas → Release → Publish | รันได้ ไม่มีการแก้โค้ด/Deploy |
| AT-02 | Validation ขณะออกแบบ | สร้าง Node ลอย, Branch ไม่มี Default, Join ไม่มี Split | ถูกบล็อกพร้อมตำแหน่งปัญหา |
| AT-03 | สร้างหน้าจอด้วย Drag & Drop | วาง Component, Binding, Required, Visibility Rule | Preview ถูกต้องทั้ง 3 Breakpoint |
| AT-04 | Field-level Permission | Field ที่ Read-only ใน Node B ถูกส่งค่ามาแก้ผ่าน API | Server ปฏิเสธ (403) และ Audit |
| AT-05 | Mapping ชนิดข้อมูลไม่ตรง | Map text → number | แจ้ง Type Mismatch ตอนออกแบบ |
| AT-06 | Lineage | ดู Field ใน Node C | แสดงที่มาจาก Node A / Connector |
| AT-07 | Scenario B Parallel + Join All | A และ D ทำพร้อมกัน | C เริ่มเมื่อทั้งคู่ Submit เท่านั้น; เห็นข้อมูลทั้งสองชุด |
| AT-08 | Join N-of-M | 2 ใน 3 Branch เสร็จ | Join ปล่อย, Branch ที่เหลือจัดการตาม Policy |
| AT-09 | Return ใน Parallel | C ส่งกลับ A ขณะ D ยังทำ (policy=cancel_siblings) | Task D ถูกยกเลิกพร้อมเหตุผล; รอบใหม่สร้างถูกต้อง |
| AT-10 | Scenario A Sequential + เอกสาร | A กรอก+แนบ PDF → B → C อนุมัติ | ข้อมูลครบ, ประวัติครบ |
| AT-11 | SLA เกิน | ใช้ Virtual Clock ข้ามเวลา (ข้ามวันหยุดตามปฏิทิน) | เตือนก่อนครบ, Escalate เมื่อเกิน, แสดงใน Dashboard |
| AT-12 | Scenario C ลดรูป | A ส่งพิกัด → B ดึงข้อมูลโครงข่าย (Mock) วาดเส้น คำนวณระยะ → C อนุมัติ → ส่งระบบภายนอก (Mock) | ข้อมูลไปถึงปลายทางถูก Format; Call Log ปกปิดข้อมูลลับ |
| AT-13 | API Timeout + Retry | Mock หน่วง > Timeout 2 ครั้งแล้วสำเร็จ | สำเร็จครั้งที่ 3, ฝั่งปลายทางได้รับผล 1 ครั้ง (Idempotency) |
| AT-14 | Retry ครบ → Incident | Mock Error 500 ตลอด | เกิด Incident; Retry/Skip/Cancel ได้พร้อมเหตุผล |
| AT-15 | Concurrent Submit | ผู้ใช้ 2 คน Submit Task เดียวกันพร้อมกัน 50 ครั้ง | สำเร็จ 1 ครั้ง, ที่เหลือ Conflict ไม่มี Event ซ้ำ |
| AT-16 | Crash Recovery | Kill Worker ระหว่างส่ง Integration และระหว่าง Timer | กลับมาแล้วงานเดินต่อ ไม่หาย/ไม่ซ้ำ |
| AT-17 | Cancel / Suspend / Resume | ทำกับ Instance ที่มี Parallel | ทุก Token/Task/Timer เปลี่ยนสถานะสอดคล้อง |
| AT-18 | Simulation แยก Production | รัน Simulation ที่ Connector ชี้ Prod | ระบบบังคับใช้ Mock; ไม่มีแถวใหม่ใน Runtime Production |
| AT-19 | Simulation Error Injection | ฉีด Timeout/403 | เห็นเส้นทาง Error ตามที่ออกแบบ |
| AT-20 | Scenario D เปลี่ยนเส้นทาง A→B เป็น A→C | สร้างเวอร์ชันใหม่ | Impact แสดง: หน้าจอ C ต้องเพิ่ม Field จาก A, Mapping ที่ต้องเพิ่ม, ไม่แตะหน้าจอที่ไม่กระทบ; มี Before/After |
| AT-21 | Publish V2 ขณะ V1 ทำงาน | มี Instance V1 ค้างที่ B | Instance เดิมทำต่อบน V1; Instance ใหม่ใช้ V2 |
| AT-22 | Migration ทีละรายการ | ย้าย Instance V1 ไป V2 ด้วย Node Map | ต้อง Simulation + อนุมัติก่อน; Audit ครบ |
| AT-23 | Rollback | Rollback V2 → V1 | สร้าง V3 = เนื้อหา V1; V2 ยัง Immutable |
| AT-24 | AI ล่ม | ปิด AI Provider | Workflow ปกติทำงานครบ; AI Node ไป Fallback; Studio แจ้ง AI ไม่พร้อม |
| AT-25 | Scenario E เพิ่ม Component | Register `ext.boq_calculator` v1.0 → ใช้ใน Workflow ใหม่ | Workflow เดิมทั้งหมดผ่าน Regression โดยไม่เปลี่ยน |
| AT-26 | AI พยายาม Publish | เรียก Publish API ด้วย Identity ของ AI Service | ถูกปฏิเสธ |
| AT-27 | AI เสนอ Config ผิด Schema | ป้อน Change Set ผิด | ไม่แสดงเป็นข้อเสนอที่ใช้ได้; แจ้ง Error |
| AT-28 | Separation of Duties | ผู้สร้างพยายามอนุมัติ Release ตัวเอง | ถูกปฏิเสธ เมื่อปิด `allow_self_approval`; เมื่อเปิด อนุมัติได้และ Audit Log มี `selfApproved: true` |
| AT-29 | เข้าถึงไฟล์โดยตรง | ใช้ URL ไฟล์ที่หมดอายุ/ไม่มีสิทธิ์ | ถูกปฏิเสธ |
| AT-30 | Audit Tamper | แก้แถวใน audit_log ตรงใน DB | Trigger ปฏิเสธ; ตรวจ Hash Chain พบ |
| AT-31 | หน่วยงานที่สอง | สร้าง Org Unit ใหม่ ใช้ Template เดิม | ข้อมูลไม่ข้ามหน่วยงาน, ไม่ต้องแก้โค้ด |
| AT-32 | Secret ไม่รั่ว | ตรวจ Response API, Log, AI Prompt | ไม่พบค่า Secret |
| AT-33 | Webhook Replay | ส่ง Webhook เดิมซ้ำ | ประมวลผลครั้งเดียว |
| AT-34 | Backup/Restore | กู้คืนไป Environment ใหม่ | ข้อมูลครบตาม RPO, ภายใน RTO |
| AT-35 | Annotation ไม่ทำลายต้นฉบับ | วาดบน PDF แล้วเปิดใหม่ | Annotation แสดง, ไฟล์ต้นฉบับ Hash เดิม |
| AT-36 | Mobile | ทำ Task Scenario A บนมือถือ | ใช้ได้ครบ; Component ที่ไม่รองรับ Mobile แสดงข้อความชัดเจน |

## 4. ข้อมูลทดสอบ
ใช้ข้อมูลสังเคราะห์ทั้งหมด ห้ามใช้ข้อมูลจริงหรือข้อมูลส่วนบุคคลจริงใน Dev/Test/Simulation; Fixture ของ Scenario A–E เก็บเป็น Artifact ใน Repo

## 5. เกณฑ์ปล่อยระบบ (Release Criteria)
- AT ที่เป็น MVP ผ่าน 100%; Engine Invariants ผ่าน Property/Chaos Test
- ไม่มีข้อบกพร่อง Critical/High ด้าน Security หรือข้อมูลสูญหาย
- Performance ผ่าน NFR (ค่าที่ยืนยันแล้ว D10)
- DR Test ผ่าน
- UAT ลงนามโดย Process Owner และอนุมัติ Rollout โดยผู้มีอำนาจ
- ไม่รายงานว่าผ่านถ้าไม่ได้รันจริง (ดู AGENTS.md)
