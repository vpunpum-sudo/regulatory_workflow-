# Phase 5 งานที่ 5–6 — AI Assistant และ Golden Set

ทำกับ Provider จำลองเท่านั้น (Deterministic) ไม่มีข้อมูลออกนอกเครื่อง การรัน Golden Set กับโมเดลจริงต้องขออนุมัติแยก

## ขั้นตอนการทำงาน
1. ผู้ออกแบบพิมพ์สิ่งที่ต้องการเปลี่ยนในแผง "ผู้ช่วย AI" ของ Builder หรือ Screen Designer (ทำได้เฉพาะฉบับร่าง)
2. ระบบ Redact คำขอ (อีเมล, เบอร์, เลขบัตรประชาชน, เลขบัตรเครดิตที่ผ่าน Luhn, ชื่อบุคคลหลังคำนำหน้า, Secret) และข้อความทุกค่าใน Workflow/หน้าจอที่ส่งไปด้วย (เก็บชื่อ Key ไว้) แล้วส่งให้ Provider พร้อม Prompt Template ที่มีเวอร์ชัน (`workflow-change@2`, `screen-change@1`)
3. AI ตอบเป็น Change Set และระบบตรวจด้วยกฎเดียวกับการแก้เอง:
   - Schema
   - Graph หรือกฎหน้าจอ
   - Data Check
4. ถ้าไม่ผ่าน ระบบส่งปัญหากลับให้ AI แก้ (Validator Loop) ได้สูงสุด 3 รอบ
5. ข้อเสนอที่ผ่านแล้วแสดงพร้อม:
   - รายการเปลี่ยนแปลง (Diff)
   - สิ่งที่ AI สมมติ
   - Impact Analysis
   - ผล Regression Suite ของ Workflow ที่รันกับข้อเสนอนั้น โดยไม่บันทึกผล
6. ผู้ออกแบบกด "นำไปใช้กับฉบับร่าง" หรือ "ไม่ใช้"
   - ฉบับร่างยังเป็นร่าง
   - เมื่อส่งขออนุมัติ คำขอจะติดป้าย "เสนอโดย AI" และต้องให้ผู้อนุมัติอีกคนตรวจตาม SoD เดิม

## Change Set
- Workflow (`src/ai/changeset.ts`):
  - เพิ่มคำสั่ง `add_mapping` และ `remove_mapping` สำหรับ Data Mapping บน Task, Service และ Wait
  - ถ้าลบ Task ที่ผูกหน้าจอ ระบบเลิกผูกหน้าจอนั้นและแจ้งในรายการเปลี่ยนแปลง
  - Node ใหม่ได้ตำแหน่งบน Canvas ใกล้ขั้นตอนก่อนหน้า
- หน้าจอ (`src/ai/screen-changeset.ts`): `add_field`, `remove_field`, `update_field`, `set_access`

## Acceptance Test
| AT | ผล | ตรวจที่ |
|---|---|---|
| AT-24 AI ล่มหรือเกินโควตา งานปกติไม่สะดุด | ข้อเสนอขึ้นสถานะ "AI ใช้งานไม่ได้" หรือ "ครบโควตาแล้ว" และบันทึกด้วยมือได้ตามปกติ เมื่อเกินโควตาจะไม่เรียก Provider เลย | `test/api/ai-api.test.ts`, `scripts/ai-e2e.ts` |
| AT-26 AI เผยแพร่เองไม่ได้ | ข้อเสนอไม่แก้ฉบับร่างจนกว่าคนจะกดนำไปใช้ ไม่มี Route ให้ AI ส่งหรือเผยแพร่ และผู้ที่นำไปใช้อนุมัติงานตัวเองไม่ได้ (403) | `test/api/ai-api.test.ts` |
| AT-27 Change Set ที่ไม่ถูกต้องถูกปฏิเสธ | ตอบผิด 3 รอบแล้วขึ้นสถานะ invalid และนำไปใช้ไม่ได้ (409) ฉบับร่างไม่เปลี่ยน | `test/api/ai-api.test.ts` |
| ข้อเสนอเก่า | ถ้าฉบับร่างเปลี่ยนหลัง AI เสนอ จะนำไปใช้ไม่ได้ (409) | `test/api/ai-api.test.ts` |

## ให้ AI เสนอกรณีทดสอบ (FR-AI-07)
- `POST /api/versions/:id/ai/test-cases` (สิทธิ์แก้ Workflow) ส่งผ่าน Gateway, Redact และงบ Token เดียวกับข้อเสนอ
- Template `sim-cases@1` AI ตอบเป็นรายการ Simulation Case (JSON text) ระบบตรวจรูปแบบ แล้วรันแต่ละกรณีใน Sandbox (Virtual Clock, Mock) ถ้าผิดจะส่งกลับให้ AI แก้ได้สูงสุด 3 รอบ
- ผลเป็นฉบับร่างเท่านั้น ไม่บันทึกอะไร แต่ละกรณีบอกว่าผ่านหรือไม่กับเวอร์ชันนี้ คนเลือกบันทึกเองผ่าน API กรณีทดสอบเดิม
- บันทึก Usage และ Audit `ai.suggest_cases`

## Usage, Budget และ Audit
- `design.ai_usage` เก็บทุกการเรียก Provider:
  - Token ขาเข้าและขาออก
  - ผล
  - Template
  - จำนวน Redaction
- งบ Token ต่อเดือนตั้งด้วย `AI_MONTHLY_TOKEN_BUDGET` (ค่าเริ่มต้น 2,000,000)
- โควตาส่วนบุคคล (FR-AI-12) ตั้งด้วย `AI_USER_MONTHLY_TOKEN_BUDGET` (ไม่ตั้ง = ใช้เฉพาะงบรวม) เมื่อผู้ใช้ครบโควตาจะไม่เรียก Provider และขึ้นสถานะ "ครบโควตา" แผง AI แสดงยอดของตนเอง
- `design.ai_proposals` เก็บคำขอหลัง Redact, Change Set และผลตรวจ
- Audit บันทึก `ai.propose` และ `ai.apply`

## Provider (`AI_PROVIDER`)
- `off` (ค่าเริ่มต้น): AI ปิด
- `recorded`: ใช้คำตอบที่บันทึกไว้ใน Golden Set ใช้ใน CI และ E2E
- `anthropic`: โมเดลจริง ต้องมี Credential และต้องได้รับอนุมัติจากเจ้าของโครงการก่อน

## หน้าตั้งค่า AI Agent (เมนู "AI Agent", เฉพาะ platform_admin)
ตั้ง Provider, โมเดล, โควตา token ต่อเดือน (ทั้งระบบ / ต่อคน) ดูการใช้งานเดือนนี้ และกดทดสอบการเชื่อมต่อได้จากเว็บ (`GET/PUT/DELETE /api/admin/ai`, `POST /api/admin/ai/test`)
- ค่า `AI_PROVIDER`, `AI_MODEL`, `AI_MONTHLY_TOKEN_BUDGET`, `AI_USER_MONTHLY_TOKEN_BUDGET` ยังเป็น **ค่าเริ่มต้น**; ค่าที่บันทึกในหน้านี้ (เก็บใน `iam.platform_settings` คีย์ `ai_config`) ใช้ทับทันทีโดยไม่ต้องรีสตาร์ท และ "กลับไปใช้ค่าจาก Environment" จะลบค่าที่บันทึกไว้
- **API key ใส่ได้จากหน้านี้** (`PUT/DELETE /api/admin/ai/key`): เก็บเข้ารหัส AES-256-GCM แบบ envelope ด้วย `Keyring` เดียวกับ Secret ของ Connector (ต้องตั้ง `INTEGRATION_KEK`) ใน `iam.platform_settings` คีย์ `ai_api_key`; เป็น write-only: ไม่ส่งกลับเบราว์เซอร์ ไม่อยู่ใน Audit Log หรือข้อความ error (เห็นเพียงที่มา `saved|environment|none` และ 4 ตัวท้ายของคีย์ที่บันทึก); ลำดับความสำคัญ: คีย์ที่บันทึกในหน้านี้ > `ANTHROPIC_API_KEY` ใน Environment (เป็น fallback เมื่อลบคีย์ที่บันทึก); ถ้าไม่มี `INTEGRATION_KEK` จะเก็บคีย์ในหน้านี้ไม่ได้และใช้ Environment แทน; ถ้า KEK เปลี่ยนจนถอดรหัสไม่ได้ จะแจ้งให้ใส่คีย์ใหม่
- Audit: `ai.key.set` / `ai.key.remove` (บอกเพียงว่าแทนที่หรือไม่ ไม่มีค่าคีย์)
- เปลี่ยนเป็น `anthropic` ต้องมีคีย์ (บันทึกในหน้านี้หรือใน Environment) และต้องติ๊กยืนยันว่าเจ้าของอนุมัติแล้ว (ADR-006); ค่าเริ่มต้นยังเป็น `off`
- ทุกการแก้ไข/รีเซ็ต/ทดสอบ บันทึกใน Audit Log (`ai.settings.update|reset|test`) พร้อมค่าก่อน-หลัง; การทดสอบกับโมเดลจริงนับ token ใน `ai_usage`

## Golden Set (`src/ai/golden/`)
- มี 33 ข้อ ทั้งภาษาไทยและอังกฤษ:
  - โครงสร้าง Workflow 20 ข้อ (ชุดเดิมของ POC-3) และ Scenario D 1 ข้อ
  - Mapping 2 ข้อ
  - Validator Loop 2 ข้อ
  - หน้าจอ 8 ข้อ
- รวมถึงคำขอกำกวมที่ต้องถามกลับ และ Prompt Injection
- แต่ละข้อมีผลที่คาดหวังและโค้ดตรวจผลลัพธ์
- Eval Harness (`src/ai/eval.ts`, `scripts/ai-eval.ts`) ใช้ Template, Validator และ Repair Prompt ชุดเดียวกับระบบจริง
- เกณฑ์ผ่าน: ≥ 90%

ผลกับ Provider จำลอง:
- ผ่าน 33/33 (100%)
- 3 ข้อผ่านหลังให้ AI แก้คำตอบ (L01, L02, S08)
- Provider ที่ตอบผิดได้คะแนนต่ำกว่าเกณฑ์ ตาม `test/ai/golden.test.ts`

รันกับโมเดลจริง (รออนุมัติ): `npx tsx scripts/ai-eval.ts --provider=anthropic`

แก้ไขระหว่างทำ:
- ฟังก์ชัน `reaches` ใน `scripts/poc3-eval.ts` เดิมคำนวณเส้นทางผิด จึงแก้แล้ว

## ภาพ
- `img/ai-proposal.png`: ข้อเสนอที่ผ่านการตรวจ พร้อม Diff และผลกระทบ
- `img/ai-applied.png`: หลังนำไปใช้ จะเห็นขั้นตอน f_budget บน Canvas
- `img/ai-unavailable.png`: คำขอที่ AI ตอบไม่ได้
- `img/ai-review.png`: คำขอเปลี่ยนแปลงที่ติดป้าย "เสนอโดย AI"
