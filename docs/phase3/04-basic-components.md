# Phase 3.4 — Component พื้นฐานเพิ่ม, Validation ฝั่ง Client, i18n

| Component | ค่าที่เก็บ | สิ่งที่ทำ |
|---|---|---|
| `core.date` 1.0.0 (เพิ่ม `min`/`max`) | `YYYY-MM-DD` (ค.ศ. ตามมาตรฐาน) | แสดงวันที่แบบ **พ.ศ.** (`calendar: buddhist` ค่าเริ่มต้น) เช่น "31 ธันวาคม 2569" ทั้งตอนกรอกและตอนอ่าน |
| `core.radio` 1.0.0 | string (enum จาก options) | ปุ่มกลม แนวตั้งหรือแนวนอน (`inline`) |
| `core.table` 1.0.0 | array of object | ตารางกรอกหลายแถว คอลัมน์ข้อความ/ตัวเลข, `minRows`/`maxRows` (Schema สร้างจากคอลัมน์) |
| `core.computed` 1.0.0 | number | **ช่องคำนวณ** จากสูตร JSON Logic (`expression`, `decimals`, `unit`) — คำนวณสดบนหน้าจอ และ **Server คำนวณเองตอนส่งงาน** ไม่รับค่าจาก Client (ส่งมาจะถูกปฏิเสธ) |
| `core.text` / `core.number` | — | เพิ่ม `maxLength`, `placeholder` / `min`, `max`, `step`; ตอนอ่านแสดงตัวเลขมีจุลภาคและหน่วย |

- **สูตร**: ใช้ JSON Logic (มีอยู่แล้วในระบบสำหรับเงื่อนไข Workflow) แทน JSONata ที่ COMPONENT_SPEC เสนอ — ไม่เพิ่ม Dependency และใช้ภาษาเดียวกับเงื่อนไข **[ขอยืนยัน]**
- **Validation ฝั่ง Client**: ก่อนส่ง ตรวจช่องที่ต้องกรอกและจำนวนแถวขั้นต่ำ แสดงข้อความใต้ช่องนั้น (กรอบแดง) — Server ยังตรวจทุกอย่างซ้ำ และข้อผิดพลาดจาก Server ก็แสดงใต้ช่องเช่นกัน
- **i18n**: ปุ่ม ไทย/EN ที่หัวหน้าจอ เปลี่ยนป้ายชื่อช่อง/ปุ่มเป็นภาษาอังกฤษเมื่อผู้ออกแบบใส่ไว้ (`label.en`) และข้อความของ Component (เพิ่มแถว, ต้องกรอก ฯลฯ); เก็บต่อเบราว์เซอร์ · เมนูหลักของแอปยังเป็นภาษาไทย
- **Screen Designer**: ตั้งค่าแบบ JSON ได้สำหรับ `columns` และ `expression`, เลือกชนิดรูปแผนที่แบบ Checkbox
- Scenario A เพิ่ม: วันที่ต้องการ (พ.ศ.), ความเร่งด่วน (Radio), รายการที่ขอซื้อ (ตาราง), รวมเป็นเงิน (คำนวณ = Σ จำนวน × ราคา)

![Component พื้นฐาน](img/basic-components.png)

## ทดสอบ
- `test/ui/components.test.ts` (3): Schema จาก config, Server คำนวณและปฏิเสธค่าที่ส่งมา, Renderer (พ.ศ., Radio, ตาราง, ช่องคำนวณ, EN, ข้อความผิดพลาดใต้ช่อง)
- `test/scenarios/scenarios.test.ts`: ยอดรวม Scenario A คำนวณบน Server
- E2E: alice กดส่งก่อนกรอกครบ → เห็นข้อผิดพลาด → เลือก Radio, เพิ่ม 2 แถว → ยอดรวม 45,000 บาทขึ้นสด → carol เห็นวันที่ พ.ศ. และยอดรวม
