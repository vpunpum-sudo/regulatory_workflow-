# สรุป Gate ปิด Phase 1 (M0: Go/No-go สถาปัตยกรรม)

วันที่: 9 ธ.ค. 2569 · ผู้จัดทำ: Claude (AI) · สถานะ: **[ข้อเสนอ] รอผู้ใช้อนุมัติ**
อ้างอิงเกณฑ์: `docs/spec/DEVELOPMENT_PLAN.md` §2 (Gate Phase 1 = Spec V1.0 อนุมัติ, ADR-001..008, POC-1..3 ผ่าน)

## 1. ข้อเสนอ
**ไป Phase 2 แบบมีเงื่อนไข (Conditional Go)** ด้วยสถาปัตยกรรมแนวทาง A (ADR-001) ตามที่ออกแบบไว้

เหตุผล: ความเสี่ยงที่ Phase 2 ต้องพึ่งพา (Engine, Recovery, สิทธิ์ต่อ Field) พิสูจน์ด้วยการรันจริงแล้ว; สิ่งที่ยังไม่ได้วัดคือคุณภาพของโมเดล AI ซึ่งเป็นงานของ Phase 5 และกลไกควบคุม AI (ตรวจ, Diff, มนุษย์อนุมัติ) พิสูจน์แล้ว จึงไม่ขวางการเริ่ม Phase 2

## 2. ผลเทียบเกณฑ์ Gate

| เกณฑ์ | สถานะ | หลักฐาน |
|---|---|---|
| ADR-001..008 | **ครบ** | `docs/adr/` (5 ข้ออนุมัติ, 3 ข้ออนุมัติแบบเปลี่ยนได้: D03 Hosting, D05 IdP, D06 AI) |
| POC-1 Engine | **ผ่าน** | `docs/poc/POC-1-engine.md` — Parallel/Join, Timer, Retry/Timeout, Kill -9 Worker แล้วกู้คืน, Fencing, Idempotency |
| POC-2 Dynamic UI | **ผ่าน** | `docs/poc/POC-2-dynamic-ui.md` — หน้าจอจาก Metadata, สิทธิ์ต่อ Field บังคับที่ Server, Responsive 3 ขนาด, Component Registry |
| POC-3 AI Change Set | **ผ่านเฉพาะกลไก · ยังไม่ได้วัดคุณภาพโมเดล** | `docs/poc/POC-3-ai-changeset.md` — ดู §3 |
| CI Pipeline | **ครบ** | `.github/workflows/ci.yml` (Typecheck + Test กับ PostgreSQL 16), ผ่านทุก PR (#3, #4) |
| Spec V1.0 อนุมัติ | **ยังไม่ครบ** | Spec อยู่ที่ V0.2.2: D01–D15 อนุมัติแล้ว แต่ส่วนที่ติดป้าย [ข้อเสนอ] ยังไม่ได้ยกเป็น V1.0 |
| Coding Standard, Environment Dev/Test | **บางส่วน** | มี TypeScript strict + CI + PostgreSQL local; ยังไม่มี Docker Compose ของ Dev/Test (Keycloak, Object Storage) |

ผลทดสอบรวมบน main: `npm test` → **69 tests, pass 69, fail 0** (Prototype 14, POC-1 18, POC-2 15, POC-3 22)

## 3. สิ่งที่ยังไม่ได้วัด และเหตุผล
| เรื่อง | ทำไมยังไม่ได้ทำ | ทำเมื่อไร |
|---|---|---|
| POC-3: โมเดลจริงต้องผ่าน Validator ≥ 80% ใน 20 ตัวอย่าง | ไม่มี Credential ของ Anthropic ในสภาพแวดล้อม Dev และห้ามใส่ Secret ใน Repo; ผู้ใช้เลือกปิด Phase 1 ก่อน (9 ธ.ค. 2569) | Script พร้อม (`scripts/poc3-eval.ts`); รันได้ทันทีเมื่อมีบัญชี Dev/Test · **ต้องผ่านก่อนเริ่ม Phase 5** |
| Temporal Backend จริง (ยืนยันว่าสลับได้) | ต้องมี Temporal Server; ตรวจแล้วเฉพาะ Interface Mapping | Spike 1 สัปดาห์ใน Phase 2 (ถ้าต้องการ) |
| Load/Performance ตาม NFR (D10) | ยังไม่มี Environment และปริมาณงานจริง | Phase 2 (Engine) และ Phase 6 (ทั้งระบบ) |
| Accessibility, Client-side Validation, Upload จริง | นอกขอบเขต POC | Phase 3 |

## 4. ความเสี่ยงที่เปลี่ยนไปหลัง Phase 1
| # | ความเสี่ยง | ก่อน | หลัง | หมายเหตุ |
|---|---|---|---|---|
| R2 | Engine Bug ด้าน Concurrency/Recovery | กลาง/สูง | **ลดลง** | POC-1 รวม Chaos Test (SIGKILL), Join Race, Fencing; ยังต้อง Property-based Test ใน Phase 2 |
| R5 | AI สร้าง Config ผิด | กลาง/กลาง | **คงเดิม** | กลไกกันพิสูจน์แล้ว (คำตอบผิดไม่ถูก Apply, AI Publish ไม่ได้) แต่อัตราสำเร็จของโมเดลยังไม่ทราบ |
| R6 | ข้อมูลรั่วผ่าน AI | ต่ำ–กลาง/สูง | **ลดลงบางส่วน** | Redaction + Gateway เป็นทางเดียว; Pattern-based ยังไม่ใช่การรับประกัน |
| R7 | สิทธิ์ตรวจไม่ครบ | กลาง/สูง | **ลดลง** | Server ตัดข้อมูลที่ซ่อน และปฏิเสธ Payload ปลอม; Phase 2 ต้องเพิ่ม Permission Test Matrix |
| R12 (ใหม่) | การตัดสินใจแบบ "เปลี่ยนได้" (D03/D05/D06/D10/D12) ค้างนานจนกลายเป็นค่าถาวรโดยไม่ได้ยืนยัน | — | กลาง/กลาง | กำหนดวันยืนยันในตาราง §6 |

## 5. Phase 2 ที่เสนอ (10–12 สัปดาห์)
ตาม DEVELOPMENT_PLAN §3 โดยต่อยอดจาก POC (ไม่เขียนใหม่):
1. Engine: ยก `src/runtime/` จาก POC เป็น Production-grade — Worker Loop + Graceful Shutdown + Metrics, Loop ผ่าน Join, Return ใน Parallel, Event Wait, Escalation, Property-based Test
2. Artifact/Version/Release Model + Lifecycle (รวม Screen Definition จาก POC-2 เก็บลงฐานข้อมูลพร้อม Version)
3. IAM: OIDC (Keycloak ใน Dev), Org Unit, Team, Role, Policy Check, Audit
4. Workflow Builder: Canvas, Inspector, Validation (ใช้ `validateGraph` ชุดเดียวกับ AI), Import/Export, Draft Lock
5. Task Inbox: My/Team Tasks, Claim, Reassign, Delegate, Comment, Attachment, Notification, SLA + Calendar
6. Environment Dev/Test ด้วย Docker Compose (PostgreSQL, Keycloak, Object Storage) — ไม่ Deploy และไม่เชื่อม Production
7. งานค้างจาก Phase 1: รัน POC-3 Eval เมื่อได้ Credential; ยกระดับ Spec เป็น V1.0

Gate ปิด Phase 2: Scenario A, B รันจาก Builder ได้, Engine Test Suite และ Crash-recovery Test ผ่าน

## 6. สิ่งที่ต้องการจากผู้ใช้
| # | เรื่อง | ต้องการเมื่อ |
|---|---|---|
| 1 | อนุมัติ Conditional Go เข้า Phase 2 (ข้อเสนอนี้) | ก่อนเริ่ม Phase 2 |
| 2 | อนุมัติให้ยก Spec V0.2.2 + ADR + ผล POC เป็น **Spec V1.0** (Claude จัดทำร่างให้ตรวจ) | สัปดาห์แรกของ Phase 2 |
| 3 | บัญชี/องค์กร Anthropic สำหรับ Dev/Test เพื่อรัน POC-3 Eval (D06) — ผู้ใช้ตั้งค่าเอง ไม่ส่ง Key ผ่านแชท | ก่อนเริ่ม Phase 5 (ยิ่งเร็วยิ่งดี) |
| 4 | ยืนยันทีมและงบจริง (D12: วางแผน 15 ล้านบาท + สำรอง 20%) | ก่อนเริ่ม Phase 2 |
| 5 | IdP จริงขององค์กร (D05) และเอกสาร/Sandbox ของ API ภายนอก (R9) | ระหว่าง Phase 2 |
| 6 | Hosting (D03) และปริมาณงานจริง (D10) กับฝ่าย IT | ก่อน Phase 6 |

ข้อจำกัดที่ยังมีผล: Dev/Test เท่านั้น, ข้อมูลสังเคราะห์, ห้าม Deploy หรือเชื่อม Production, ห้าม Commit Secret, ถามก่อน Merge
