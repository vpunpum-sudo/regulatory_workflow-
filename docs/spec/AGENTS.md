# AGENTS

**AI Dynamic Workflow Platform** · V1.0 (ร่างเพื่ออนุมัติ) · 9 ธันวาคม 2569
คู่มือสำหรับผู้พัฒนาและ AI Agent ทุกตัว (Claude, Codex หรืออื่น ๆ) ที่ทำงานกับโครงการนี้ — ใช้เพื่อให้ทำงานต่อได้แม้เปลี่ยน AI หรือ Session [อนุมัติ: Brief ข้อ 21, 23]

## 1. ก่อนเริ่มงานทุกครั้ง
1. อ่านเอกสารตามลำดับ: PROJECT_OVERVIEW → REQUIREMENTS → ARCHITECTURE → DATABASE_SCHEMA → COMPONENT_SPEC → UI_UX_SPEC → DEVELOPMENT_PLAN → TEST_PLAN → AGENTS
2. อ่าน `docs/PROGRESS.md` (Progress Log) และ `docs/adr/` ล่าสุด
3. ตรวจสถานะ Repo (`git status`, branch, PR ที่เปิดอยู่) ก่อนแก้ไข
4. ตรวจว่างานที่จะทำอยู่ใน Phase/ขอบเขตที่ **อนุมัติแล้ว** หรือไม่

## 2. สิ่งที่ต้องได้รับการยืนยันจากผู้ใช้ก่อนทำ [อนุมัติ]
- เริ่มเขียนโปรแกรมใน Phase ใหม่
- เปลี่ยนสถาปัตยกรรม, Technology Stack, Database Schema หลัก, Permission Model หรือขอบเขต MVP
- เพิ่ม Dependency ที่ License ไม่ใช่ MIT/Apache-2.0/BSD/ISC/PostgreSQL
- Deploy ทุก Environment ที่ไม่ใช่เครื่อง Dev, เชื่อมต่อ Production หรือระบบภายนอกจริง
- Push/เปิด PR เข้า Repo เมื่อผู้ใช้ยังไม่อนุญาตสำหรับงานนั้น
- ลด/ตัดความต้องการหลัก — ถ้าพบข้อขัดแย้งให้แจ้งพร้อมทางเลือก ห้ามตัดเอง

## 3. กติกาการเขียนเอกสารและการตัดสินใจ
- ภาษาไทย ใช้ศัพท์เทคนิคภาษาอังกฤษ
- ติดป้าย **[อนุมัติ] / [ข้อเสนอ] / [สมมติฐาน] / [ตัดสินใจ Dxx]** ทุกข้อความสำคัญ
- การตัดสินใจทางสถาปัตยกรรมบันทึกเป็น ADR (`docs/adr/ADR-xxx-ชื่อ.md`: บริบท, ทางเลือก, การตัดสินใจ, ผลที่ตามมา, ผู้อนุมัติ, วันที่)
- เมื่อแก้เอกสารหนึ่ง ต้องตรวจความสอดคล้องกับอีก 8 ไฟล์ (ID ของ Requirement, Test, Decision ต้องตรงกัน) และเพิ่มประวัติเวอร์ชัน
- ข้อมูลเทคโนโลยี/License/ราคา ต้องตรวจจากแหล่งปัจจุบันและระบุวันที่ตรวจ ห้ามอ้างจากความจำ

## 4. กติกาการพัฒนา (เมื่อได้รับอนุมัติแล้ว)
- **Architecture Guardrails:** Runtime อ่านเฉพาะ Published Release; Engine ไม่เรียก AI (ยกเว้น AI Node ผ่าน AI Service); ตรวจสิทธิ์ที่ Server ทุก Endpoint; Secret ไม่ออกนอก Integration Gateway; Component ไม่แก้ Engine State
- ทุกคำสั่ง Engine = 1 Transaction + Conditional Update + Event + Outbox (ตามแบบ Prototype)
- เขียน Test ก่อน/พร้อมโค้ด; ทุก Requirement ID ต้องมี Test ID ที่ผูกกัน
- ไม่ลบหรือเขียนทับงานเดิมโดยพลการ; เปลี่ยน Schema ผ่าน Migration เท่านั้น
- ใช้ข้อมูลสังเคราะห์; ห้าม Commit Secret, ข้อมูลส่วนบุคคล, `.env`
- Branch: `feature/<phase>-<topic>`; Commit เล็กและอธิบายเหตุผล; PR ต้องอ้าง Requirement/Test ID
- Code Review โดยคนอย่างน้อย 1 คน; โค้ด Engine/Security ต้อง 2 คน

## 5. Progress Log (`docs/PROGRESS.md`)
บันทึกทุก Session ตามรูปแบบนี้:
```
## YYYY-MM-DD — <ผู้ทำ/AI + Session>
- Phase / งาน: 
- สิ่งที่ทำ: 
- ไฟล์ที่แก้: 
- คำสั่งทดสอบที่รัน + ผลจริง (คัดลอกผลสรุป): 
- ปัญหาค้าง / ความเสี่ยงใหม่: 
- การตัดสินใจที่รอ (Dxx): 
- จุดเริ่มงานถัดไป: 
```
**ห้ามรายงานว่าทดสอบผ่านถ้าไม่ได้รันจริง** และระบุชัดเมื่อข้ามขั้นตอนใด

## 6. ก่อนส่งมอบงานแต่ละชิ้น
- ตรวจ Traceability (Requirement ↔ Test), Regression, Security Checklist, เอกสารที่เกี่ยวข้อง
- อัปเดต Progress Log และ ADR
- แจ้งผู้ใช้: สิ่งที่เสร็จ, สิ่งที่ยังไม่เสร็จ, สิ่งที่ต้องตัดสินใจ

## 7. สถานะปัจจุบัน (9 ธ.ค. 2569)
- Spec V1.0 (ร่างเพื่ออนุมัติ) อยู่ที่ `docs/spec/`; การตัดสินใจ D01–D15 อนุมัติแล้ว (D03, D05, D06, D10, D12 เป็นค่าเริ่มต้นที่เปลี่ยนได้) — ดู `docs/adr/`
- **Phase 1 เริ่มแล้ว** (ผู้ใช้อนุญาต 9 ธ.ค. 2569): ADR-001..008, POC-1 Engine (`docs/poc/POC-1-engine.md`), POC-2 Dynamic UI (`docs/poc/POC-2-dynamic-ui.md`) และกลไก POC-3 AI Change Set (`docs/poc/POC-3-ai-changeset.md`) เสร็จ; การวัดผล POC-3 กับโมเดลจริง (≥ 80% ใน 20 ตัวอย่าง) ยังไม่ได้รัน เพราะยังไม่มี Credential สำหรับ Dev/Test
- **Phase 1 ปิดแล้ว** (`docs/PHASE-1-GATE.md`): ผู้ใช้อนุมัติ Conditional Go — **Phase 2 เริ่มแล้ว** (9 ธ.ค. 2569); POC-3 Eval กับโมเดลจริงยกไปทำก่อน Phase 5
- Runtime ใหม่อยู่ที่ `src/runtime/` + schema `rt`; Dynamic UI อยู่ที่ `src/ui/`; AI Gateway อยู่ที่ `src/ai/` (AI เสนอ Change Set เท่านั้น การ Publish ต้องผ่าน `approveAndPublish` โดยมนุษย์); Prototype เดิม `src/engine/` ยังอยู่เพื่ออ้างอิง จะเลิกใช้เมื่อ Runtime ครอบคลุมแทน
- อนุญาตเฉพาะ Dev/Test; ห้าม Deploy, ห้ามเชื่อม Production, ห้ามใช้ Secret หรือข้อมูลจริง
- Progress Log อยู่ที่ `docs/PROGRESS.md`
