# ADR-007 Expression Language
- **สถานะ:** อนุมัติ (D14, 9 ธ.ค. 2569)
- **การตัดสินใจ:** **JSON Logic** (`json-logic-js`, MIT) สำหรับ Condition ของ Gateway/Visibility/Validation และ **JSONata** (MIT) สำหรับ Data Mapping/Transformation
- **เหตุผล:** เป็นข้อมูล (JSON) ที่ AI สร้างและ Validator ตรวจได้, ไม่รันโค้ดอิสระ, ไม่มี Side Effect, ผลลัพธ์ Deterministic
- **ใช้แล้วใน POC-1:** Exclusive Gateway ประเมินเงื่อนไขด้วย JSON Logic กับข้อมูลของ Instance (`src/runtime/definition.ts`)
- **ผลที่ตามมา:** ต้องจำกัดชุด Operator ที่อนุญาตและเขียน Editor/Autocomplete ใน Phase 2/4
