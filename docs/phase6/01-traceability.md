# Phase 6 งาน 1: ตาราง AT-01..36 เทียบกับ Test ที่รันจริง

ที่มา: `docs/spec/TEST_PLAN.md` §3 (AT-01..AT-36). ตรวจ ณ 10 ธ.ค. 2569 บน main หลัง PR #31
"รันใน CI" = อยู่ใน `npm test` (job `test`) หรือ `scripts/e2e.sh` (job `e2e`) ทุก PR

สถานะ
- **ผ่าน**: มี Test ที่ตรวจสิ่งที่ AT ระบุครบ และรันใน CI
- **ผ่านบางส่วน**: มี Test แต่ยังขาดบางข้อของ "ผลที่คาด" (ระบุว่าขาดอะไร)
- **ยังไม่มี**: ยังไม่มีฟีเจอร์หรือ Test

| AT | เรื่อง | สถานะ | หลักฐาน (Test / Script) | ที่ขาด |
|---|---|---|---|---|
| AT-01 | สร้าง Workflow ผ่าน Builder | ผ่าน | `scripts/scenarios-e2e.ts` (วาด Scenario A บน Canvas → Publish → รันจาก Inbox) | |
| AT-02 | Validation ขณะออกแบบ | ผ่าน | `test/runtime/conformance.ts` "rejects invalid graphs at publish time", `test/pg.test.ts` "invalid graphs are rejected", `test/runtime/property.test.ts` join บนทางเลือก | |
| AT-03 | สร้างหน้าจอ Drag & Drop + Preview 3 Breakpoint | ผ่าน | `scripts/designer-e2e.ts`, `scripts/screens-gate-e2e.ts`, `test/ui/designer.test.ts` | |
| AT-04 | Field-level Permission ฝั่ง Server | ผ่าน | `test/api/inbox-api.test.ts` (ส่ง Field ที่อ่านได้อย่างเดียวผ่าน API → 403 + Audit deny), `test/ui/screen.test.ts` | |
| AT-05 | Mapping ชนิดข้อมูลไม่ตรง | ผ่าน | `test/data/expression.test.ts` typeOf, `test/data/mapping-api.test.ts` "design time…", `scripts/mapping-e2e.ts` | |
| AT-06 | Lineage | ผ่าน | `test/data/mapping-api.test.ts` "…history, lineage and projection", `scripts/mapping-e2e.ts` | |
| AT-07 | Scenario B Parallel + Join All | ผ่าน | `test/scenarios/scenarios.test.ts` (AT-07), `scripts/scenarios-e2e.ts` | |
| AT-08 | Join N-of-M | ผ่าน | `test/runtime/conformance.ts` "n_of_m join fires once…" | |
| AT-09 | Return ใน Parallel | ผ่าน | `test/runtime/loops-returns.test.ts` cancel_siblings / keep_siblings | |
| AT-10 | Scenario A + เอกสาร | ผ่าน | `test/scenarios/scenarios.test.ts` (AT-10), `test/files/files-api.test.ts`, `scripts/scenarios-e2e.ts` | |
| AT-11 | SLA เกิน | ผ่าน | `test/api/ops-api.test.ts` (เตือนก่อนครบ → เกิน, Dashboard), `test/work/escalation.test.ts`, `test/runtime/calendar.test.ts`, `scripts/ops-e2e.ts` | |
| AT-12 | Scenario C ลดรูป | ผ่าน | `scripts/phase4-gate-e2e.ts`, `scripts/ui-smoke.ts`, `test/integration/gateway.test.ts` masked call log | |
| AT-13 | Timeout + Retry | ผ่าน | `test/runtime/conformance.ts` retries / timeout, `test/integration/gateway.test.ts` idempotency key | |
| AT-14 | Retry ครบ → Incident | ผ่าน | `test/api/ops-api.test.ts` (Retry / Skip พร้อมค่าที่กรอก / Cancel ต้องมีเหตุผล + Audit), `scripts/ops-e2e.ts`, `test/runtime/conformance.ts` | |
| AT-15 | Concurrent Submit | ผ่าน | `test/runtime/conformance.ts` "AT-15: two users complete one task 50 times at once…" | |
| AT-16 | Crash Recovery | ผ่าน | `test/runtime/pg-runtime.test.ts` SIGKILL กลางการเรียก, Timer ที่ครบขณะไม่มี Worker, fencing | |
| AT-17 | Cancel / Suspend / Resume | ผ่าน | `test/api/ops-api.test.ts` (Instance ที่มี Parallel + Timer: Timer ไม่ทำงานขณะพัก, ยกเลิกแล้วไม่มี Token/Task/Job ค้าง), `scripts/ops-e2e.ts` | |
| AT-18 | Simulation แยก Production | ผ่าน | `test/sim/simulator.test.ts` "a live connector answers from its fixtures…", "…leaves nothing behind" | |
| AT-19 | Simulation Error Injection | ผ่าน | `test/sim/simulator.test.ts` "mock answers, injected errors…" | |
| AT-20 | Scenario D Impact | ผ่าน | `test/design/impact.test.ts`, `test/api/impact-api.test.ts`, `scripts/impact-e2e.ts`, `scripts/phase5-gate-e2e.ts` | |
| AT-21 | Publish V2 ขณะ V1 ทำงาน | ผ่าน | `test/design/artifacts.test.ts` (AT-21), `scripts/release-e2e.ts` | |
| AT-22 | Migration ทีละรายการ | ผ่าน | `test/api/migration-api.test.ts` (AT-22), `scripts/release-e2e.ts` | |
| AT-23 | Rollback | ผ่าน | `test/design/artifacts.test.ts` (AT-23), `scripts/release-e2e.ts` | |
| AT-24 | AI ล่ม | ผ่าน (Studio) | `test/api/ai-api.test.ts` (AT-24), `scripts/ai-e2e.ts` | AI Node ใน Runtime ยังไม่มี (บันทึกไว้ใน PHASE-5-GATE) |
| AT-25 | Scenario E เพิ่ม Component | ผ่าน | `test/api/components-api.test.ts` (AT-25), `scripts/phase5-gate-e2e.ts` | |
| AT-26 | AI พยายาม Publish | ผ่าน | `test/iam/iam.test.ts`, `test/api/components-api.test.ts`, `test/api/ai-api.test.ts` | |
| AT-27 | AI เสนอ Config ผิด Schema | ผ่าน | `test/api/ai-api.test.ts` (AT-27), `test/ai/changeset.test.ts` | |
| AT-28 | Separation of Duties | ผ่าน | `test/design/artifacts.test.ts` "the author cannot approve…", migration และ component review | |
| AT-29 | เข้าถึงไฟล์โดยตรง | ผ่าน | `test/files/files-api.test.ts` "…who may read": ไม่มี URL หรือ Key ของ Object Store ใน Response, ไม่มี Token → 401, ไม่มีสิทธิ์ → 403/404 | ระบบไม่ออก URL ที่หมดอายุได้เลย ทางเดียวคือผ่าน API ที่ตรวจ Token ทุกครั้ง; Object Store ต้องไม่เปิดออกนอก Network ภายใน (ตรวจตอน Deploy) |
| AT-30 | Audit Tamper | ผ่าน | `test/iam/audit-chain.test.ts` (Trigger ปฏิเสธ; แก้/ลบแถวโดยปิด Trigger แล้ว Hash Chain ตรวจพบที่แถวนั้น), `scripts/ops-e2e.ts` | Head Hash ต้องเก็บนอกฐานข้อมูลตอน Deploy |
| AT-31 | หน่วยงานที่สอง | ผ่าน | `test/api/org-units-api.test.ts`, `scripts/org-unit-e2e.ts` | คัดลอก Template พร้อมจับคู่ทีม (`docs/phase6/06-org-unit-template.md`); Design อ่านข้ามหน่วยงานได้โดยตั้งใจ |
| AT-32 | Secret ไม่รั่ว | ผ่าน | `test/integration/gateway.test.ts` "AT-32: no secret value in any API response or stored row" (กวาดทุกตาราง), masked call log; AI redaction ใน `test/api/ai-api.test.ts` | Log ของ Process ตรวจในงาน 5 (Observability) |
| AT-33 | Webhook Replay | ผ่าน | `test/integration/webhook.test.ts` "…replay protection", "repeats change nothing" | |
| AT-34 | Backup/Restore | ผ่านในเครื่อง | `scripts/dr-drill.ts` (กู้ไปฐานข้อมูลและ Bucket ใหม่: แถวทุกตารางเท่ากัน, ไฟล์ตรง sha256, Audit Head Hash เดียวกัน, ทำงานต่อได้, 1.9 วินาที) | `docs/phase6/08-backup-dr.md`; RPO 15 นาทีต้องใช้ PITR/WAL บนระบบจริง และซ้อมซ้ำที่ขนาดจริง |
| AT-35 | Annotation ไม่ทำลายต้นฉบับ | ผ่าน | `test/files/files-api.test.ts` "AT-35", `scripts/annotate-mobile-e2e.ts` (วาดบน PDF, เปิดใหม่, Hash เดิม) | |
| AT-36 | Mobile | ผ่าน | `scripts/annotate-mobile-e2e.ts` (Scenario A บน Pixel 7, แผนที่แจ้งว่าใช้บนมือถือไม่ได้) | |

## สรุป
- เริ่มต้น: ผ่าน 24 ข้อ, ผ่านบางส่วน 8 ข้อ, ยังไม่มี 4 ข้อ (รวม 36)
- หลังรอบ 1a (AT-04, 15, 29, 32): ผ่าน 28, ผ่านบางส่วน 4, ยังไม่มี 4
- หลังรอบ 1b (AT-11, 14, 17): ผ่าน 31, ผ่านบางส่วน 1 (AT-30), ยังไม่มี 4 (AT-31, 34, 35, 36)
- หลังรอบ 1c (AT-30): ผ่าน 32, ยังไม่มี 4
- หลังรอบ 1e (AT-35, 36): ผ่าน 34, ยังไม่มี 2 (AT-31 รอคำตอบเรื่องวิธีใช้ Template, AT-34 อยู่ในงาน 4)
- หลังรอบ 1d (AT-31): ผ่าน 35, ยังไม่มี 1 (AT-34 อยู่ในงาน 4)
- ข้อที่ต้องสร้างฟีเจอร์เพิ่ม (อยู่ใน Spec อยู่แล้ว ไม่ใช่ขยาย Scope):
  1. Operations API + หน้าจอ: รายการ Instance, Suspend / Resume / Cancel, Incident Retry / Skip / Cancel พร้อมเหตุผล, SLA เตือนก่อนครบ + Dashboard (AT-11, 14, 17)
  2. Audit Hash Chain + ตัวตรวจ (AT-30)
  3. Org Unit Data Scope (AT-31)
  4. Annotation บน PDF/รูป แยกจากต้นฉบับ (AT-35)
- ข้อที่แก้เล็กหรือเพิ่ม Test: AT-04 (403 + Audit), AT-15 (50 ครั้ง), AT-29, AT-32 (กวาดหา Secret), AT-36 (E2E มือถือ)
- AT-34 ทำในงาน 4

## ลำดับที่จะทำ
1. AT-04, AT-15, AT-29, AT-32 (Test และแก้เล็ก)
2. Operations: Instance / Incident / SLA (AT-11, 14, 17)
3. Audit Hash Chain (AT-30)
4. Org Unit Data Scope (AT-31)
5. Annotation (AT-35) และ E2E มือถือ (AT-36)
6. Scenario A–E ต่อกันในรอบเดียว

ตารางนี้จะปรับสถานะทุกครั้งที่ปิดข้อ

## Scenario A–E ในรอบเดียว (งาน 1f)
CI job `e2e` (`scripts/e2e.sh`) รันทุก Scenario ต่อกันบนฐานข้อมูลเดียว ผู้ใช้จริงจาก Keycloak, Worker และ Mailpit ชุดเดียวกัน ไม่ล้างข้อมูลระหว่างกัน:

| ลำดับ | Script | Scenario |
|---|---|---|
| 1 | `ui-smoke.ts` | C (ลดรูป ผ่าน API และหน้าจอ) |
| 2 | `screens-gate-e2e.ts` | หน้าจอของ A, B, C สร้างใน Screen Designer และรัน C |
| 3 | `scenarios-e2e.ts` | A (วาดบน Canvas), B (Import) รันจาก Inbox |
| 4 | `phase4-gate-e2e.ts` | C เต็ม (Mock API + Test API + Webhook) |
| 5 | `phase5-gate-e2e.ts` | D (A→B เป็น A→C ผ่าน AI Assistant) และ E (`ext.boq_calculator`) |
| 6 | `ops-e2e.ts`, `annotate-mobile-e2e.ts` | งานปฏิบัติการ, Audit, Annotation, มือถือ บน Scenario A |

ผลที่ใช้เป็นหลักฐานคือ CI run ของ PR ล่าสุดที่ merge (ทุก PR ต้องผ่าน `e2e` ก่อน merge)

## Security ASVS L2 (งาน 2)
รายงานและหลักฐานต่อหมวด: `docs/phase6/05-security-asvs.md`
Test ที่เพิ่ม: `test/api/security.test.ts` (ทุก Route ปฏิเสธเมื่อไม่มี Token, Headers, Rate limit), `test/security/sql-static.test.ts`, ขั้น "Security check" ใน CI

- หลังรอบงาน 4 (AT-34): ผ่านครบ 36 ในเครื่อง; ที่เหลือคือสิ่งที่ต้องทำบนระบบจริง (ดู Gate)
