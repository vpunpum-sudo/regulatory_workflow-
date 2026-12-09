# ADR-002 ภาษา Backend
- **สถานะ:** อนุมัติ (D02, 9 ธ.ค. 2569)
- **บริบท:** Frontend เป็น React/TypeScript, Prototype เป็น TypeScript
- **ทางเลือก:** TypeScript (Node.js) · Java (จำเป็นถ้าเลือก Flowable) · Go
- **การตัดสินใจ:** TypeScript บน Node.js 22 LTS ทั้ง Backend และ Frontend, `strict` เปิด, ESM
- **ผลที่ตามมา:** ทีมใช้ภาษาเดียว, Schema (JSON Schema/Zod) ใช้ร่วมกันได้ทั้ง Client/Server/AI; งาน CPU หนัก (เช่น GIS ขนาดใหญ่) อาจต้องแยก Service ภายหลัง
