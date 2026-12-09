# ADR-006 AI Provider
- **สถานะ:** อนุมัติแบบเปลี่ยนได้ (D06) — ผู้ใช้มอบให้ทีมเลือกค่าเริ่มต้น 9 ธ.ค. 2569
- **การตัดสินใจ:**
  - ทุกการเรียก AI ผ่าน **AI Gateway** ภายใน (Interface `AiProvider`) ที่ทำ Redaction ของ Secret/ข้อมูลส่วนบุคคล, บันทึก Usage, บังคับ Budget และตรวจผลลัพธ์ด้วย JSON Schema
  - Provider เริ่มต้น: **Anthropic Claude API** ใช้ Structured Output/Tool Use; ชื่อโมเดลกำหนดผ่าน Config
  - Dev/Test และ POC-3 ใช้ **ข้อมูลสังเคราะห์เท่านั้น**
  - [สมมติฐาน] ก่อนใช้ข้อมูลองค์กรจริง ต้องมีสัญญาที่ไม่นำข้อมูลไปฝึกโมเดลและเงื่อนไขการเก็บข้อมูลที่ฝ่ายกฎหมาย/IT รับได้ (หรือเปลี่ยนเป็นโมเดลภายใน)
- **ผลที่ตามมา:** Engine ไม่เรียก AI (ยกเว้น AI Processing Node ผ่าน Gateway); AI Service ไม่มีสิทธิ์ Publish
