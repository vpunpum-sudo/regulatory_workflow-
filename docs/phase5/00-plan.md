# Phase 5 — AI Assistant และ Simulation (แผนงาน)

เริ่ม: 10 ธ.ค. 2569 หลังผู้ใช้อนุมัติปิด Phase 4
Gate (จาก `docs/spec/DEVELOPMENT_PLAN.md`): **Scenario D, E ผ่าน และ AI Proposal Validator ผ่าน Golden Set**

กติกาเดิมยังใช้ทั้งหมด:
- Dev/Test เท่านั้น และใช้ข้อมูลสังเคราะห์
- ไม่ Deploy และไม่เชื่อม Production
- ไม่ใช้ Secret จริง

| # | งาน | ผลที่ตรวจได้ |
|---|---|---|
| 1 | Dependency Graph และ Impact Analysis แบบ Deterministic: Workflow ↔ หน้าจอ ↔ ช่อง ↔ Mapping ↔ Data Dictionary ↔ Connector พร้อม Before/After Diff ในหน้าคำขอเปลี่ยนแปลง | Unit + API Test (AT-20) | **เสร็จ**
| 2 | Change Request / Release ครบวงจร: Review, SoD (AT-28), Rollback เป็นเวอร์ชันใหม่ (AT-23), Instance เดิมทำต่อบนเวอร์ชันเดิม (AT-21) | API Test + E2E | **เสร็จ**
| 3 | Instance Migration ทีละรายการ: Node Map + Data Transform → Validate → Simulation → อนุมัติ → ย้าย พร้อม Audit (AT-22) | API Test + E2E | **เสร็จ**
| 4 | Simulation Namespace: Virtual Clock, Mock Users, Mock API (Fixture เดิมของ Connector), Error Injection, Assertion, Regression Suite | Test + E2E | **เสร็จ**
| 5 | AI Assistant: Prompt Template, Change Set สำหรับ Workflow/หน้าจอ/Mapping, Validator Loop, Usage/Budget, AI ล่มแล้วงานปกติไม่สะดุด (AT-24, AT-26, AT-27) | Test ด้วย Provider จำลอง (Deterministic) | **เสร็จ** (Provider จำลอง)
| 6 | Golden Set: ชุดคำขอ → Change Set ที่คาดหวัง + Eval Harness (เกณฑ์ Valid ≥ 90%) | รันกับ Provider จำลองใน CI | **เสร็จ** 33/33 (โมเดลจริงรออนุมัติ)
| 7 | Gate: Scenario D (เปลี่ยนเส้นทาง A→B เป็น A→C) และ Scenario E (เพิ่ม Component `ext.boq_calculator` แล้ว Regression ของ Workflow เดิมผ่าน) | E2E ใน CI | **เสร็จ** (`docs/PHASE-5-GATE.md`)

สิ่งที่ต้องขออนุมัติก่อนทำ:
- เรียกโมเดล AI จริง: ต้องใช้ API Key จริง และส่งข้อมูลออกนอกเครื่อง
  - งาน 5–6 จะทำกับ Provider จำลองก่อน
  - การวัด Golden Set กับโมเดลจริงจะขออนุมัติแยก
- Deploy, เชื่อม Production, Secret จริง และการเปลี่ยนสถาปัตยกรรมหรือขอบเขต
