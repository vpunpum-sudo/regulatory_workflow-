# สรุป Gate ปิด Phase 2 (M1: Demo Scenario A/B)

วันที่: 9 ธ.ค. 2569 · ผู้จัดทำ: Claude (AI) · สถานะ: **อนุมัติแล้ว** (ผู้ใช้เลือก "ปิด Phase 2 แล้วเริ่ม Phase 3" เมื่อ 9 ธ.ค. 2569; การตีความ Spec ใน §5 ใช้ตามที่เสนอไปก่อน)
อ้างอิงเกณฑ์: `docs/spec/DEVELOPMENT_PLAN.md` (Gate Phase 2 = Scenario A, B รันจาก Builder ได้, Engine Test Suite ผ่าน, Crash-recovery Test ผ่าน)

## 1. ข้อเสนอ
**ปิด Phase 2 และไป Phase 3 (Dynamic UI & Component Library) แบบมีเงื่อนไข** — เกณฑ์ Gate ผ่านครบทั้ง 3 ข้อ; งานที่ยังไม่ทำ (§3) ไม่ขวาง Phase 3 และส่วนใหญ่เป็นงานของ Phase 3 อยู่แล้ว

## 2. ผลเทียบเกณฑ์ Gate
| เกณฑ์ | สถานะ | หลักฐาน |
|---|---|---|
| Scenario A, B รันจาก Builder | **ผ่าน** | `docs/phase2/10-scenarios-a-b.md` — วาด A บน Canvas, นำเข้า B, อนุมัติ, รันจาก Inbox ผ่าน Browser จริงใน CI ทุก PR |
| Engine Test Suite | **ผ่าน** | Conformance, Property-based (400 รอบ), Loop/Return/Join (`loops-returns`), Calendar, Escalation |
| Crash-recovery Test | **ผ่าน** | `test/runtime/pg-runtime.test.ts` (SIGKILL Worker แล้วกู้คืน, Fencing) + Graceful Stop ของ Worker |
| CI | **ผ่าน** | Job `test` (Typecheck, Build Web, Test กับ PostgreSQL + Keycloak + Mailpit) และ Job `e2e` (Browser) |

ผลทดสอบบน main: `npm test` → **143 tests, pass 143, fail 0** · E2E: `ui-smoke` 5 ผู้ใช้ + `scenarios-e2e` 12 ขั้น

## 3. งานที่ส่งมอบใน Phase 2
| # | งาน | PR | เอกสาร |
|---|---|---|---|
| 1 | Spec V1.0 (ร่าง) + Docker Compose Dev/Test | #6 | `docs/dev-environment.md` |
| 2 | Engine ระดับ Production (Worker Loop, Metrics, Property-based Test) | #7 | `docs/phase2/01-engine-hardening.md` |
| 3 | OIDC IAM, Policy, Audit | #8 | `02-iam.md` |
| 4 | Artifact, Version, Review (SoD), Release | #9 | `03-artifacts-releases.md` |
| 5 | Task Inbox + HTTP API | #10 | `04-task-inbox-api.md` |
| 6 | Workflow Builder (Web) | #11 | `05-workflow-builder.md` |
| 7 | Notification ทางอีเมล (Outbox) | #12 | `06-notifications.md` |
| 8 | Business Calendar + Escalation | #13 | `07-business-calendar-escalation.md` |
| 9 | Loop ผ่าน Join, Return ในงานคู่ขนาน, Loop Guard | #14 | `08-loops-returns.md` |
| 10 | E2E ผ่าน Browser ใน CI | #15 | `09-e2e-ci.md` |
| 11 | Scenario A/B จาก Builder | #16 | `10-scenarios-a-b.md` |

## 4. ยังไม่ได้ทำ / ข้อจำกัด
| เรื่อง | ผลกระทบ | เสนอทำเมื่อ |
|---|---|---|
| ไฟล์แนบ (Object Storage) และ "แนบ PDF" ของ Scenario A | AT-10 ผ่านยกเว้นไฟล์แนบ | Phase 3 (Component `doc.file` + SeaweedFS ที่มีใน Compose แล้ว) |
| Screen Designer แบบลากวาง | หน้าจอออกแบบเป็นไฟล์แล้วนำเข้า | Phase 3 (เป็นเกณฑ์ Gate ของ Phase 3) |
| Event Wait / Webhook, LISTEN/NOTIFY ลด Latency | Workflow ยังรอเหตุการณ์จากระบบภายนอกไม่ได้ | Phase 4 (Integration) |
| Permission Test Matrix เต็มรูป, Load Test ตาม NFR (D10), Accessibility | มีเทสต์สิทธิ์หลัก ๆ แล้ว แต่ยังไม่ครบเมทริกซ์ | Phase 3–6 |
| AI Changeset ยังไม่รู้จัก Field ใหม่ (`return`, `onReturn`, `maxVisits`, `slaCalendar`, `escalateTo`) | AI ยังเสนอ Return/Escalation ไม่ได้ | Phase 5 |
| POC-3 Eval กับโมเดลจริง | ยังไม่ทราบอัตราสำเร็จของโมเดล | ต้องมี Credential ก่อน Phase 5 |

## 5. การตีความ Spec ที่ขอให้ยืนยัน
1. **นโยบายส่งกลับในงานคู่ขนาน ตั้งที่ "เส้นทางส่งกลับ"** แทน Approval Node (ARCHITECTURE §5.3) เพราะการตัดสินใจเกิดที่ทางเลือกหลัง Task; Return ออกจาก Parallel ได้ทีละชั้น
2. **ผู้ใช้ถูกสร้างเมื่อ Login ครั้งแรก (JIT)** ผู้ที่ยังไม่เคย Login จะยังไม่ได้รับอีเมลแจ้งเตือน — Production ควร Sync รายชื่อจาก IdP/HR (ผูกกับ D05)
3. **เวลาทำการ** จันทร์–ศุกร์ 08:30–16:30 เวลาไทย ค่าเดียวทั้งระบบ; วันหยุดใน Dev เป็นตัวอย่าง 3 วัน
4. **ขั้นตอนที่ไม่มีหน้าจอ** ได้หน้าจอพื้นฐาน "ทำเสร็จแล้ว ส่งต่อ" แทนการบังคับให้ทุกขั้นตอนต้องมีหน้าจอ

## 6. ความเสี่ยงหลัง Phase 2
| # | ความเสี่ยง | ก่อน | หลัง | หมายเหตุ |
|---|---|---|---|---|
| R2 | Engine Bug ด้าน Concurrency/Recovery | ลดลง | **ลดลงอีก** | Property-based Test พบและแก้ Bug Join จริง 1 กรณี; Loop/Return มีเทสต์ครบกรณีหลัก |
| R7 | สิทธิ์ตรวจไม่ครบ | ลดลง | **ลดลง** | Policy กลาง Deny-by-default + Audit; E2E ตรวจสิทธิ์ข้ามทีม |
| R12 | การตัดสินใจ "เปลี่ยนได้" ค้างนาน | กลาง/กลาง | **คงเดิม** | D05 IdP, D06 AI Credential, D10 ปริมาณงาน, D12 ทีม/งบ ยังเป็นสมมติฐาน |

## 7. สิ่งที่ต้องการจากผู้ใช้
| # | เรื่อง | ต้องการเมื่อ |
|---|---|---|
| 1 | อนุมัติปิด Phase 2 และเริ่ม Phase 3 (ข้อเสนอนี้) | ก่อนเริ่ม Phase 3 |
| 2 | ยืนยันการตีความ Spec 4 ข้อใน §5 | ระหว่าง Phase 3 |
| 3 | อนุมัติ Spec V1.0 (PR #6 เป็นร่างเพื่ออนุมัติ) | ยิ่งเร็วยิ่งดี |
| 4 | รายการวันหยุดและเวลาทำการจริงขององค์กร | ก่อนใช้งานจริง |
| 5 | งานค้างจาก Gate 1: Credential Anthropic (POC-3), IdP จริง (D05), ทีม/งบจริง (D12), Hosting (D03) และปริมาณงาน (D10) | ตามกำหนดเดิม |

ข้อจำกัดที่ยังมีผล: Dev/Test เท่านั้น, ข้อมูลสังเคราะห์, ห้าม Deploy หรือเชื่อม Production, ห้าม Commit Secret
