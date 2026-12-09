# Phase 3.1 — Screen Designer

เปิดจาก Builder: หน้า "Workflow และหน้าจอ" → "สร้างหน้าจอใหม่" (key, ชื่อ, รหัสขั้นตอน, ทีมที่ทำขั้นตอน) หรือกดหน้าจอที่มีอยู่

## ส่วนประกอบ
- **Palette (ซ้าย)**: Component ทั้งหมดใน Registry (บอกถ้าไม่รองรับมือถือ) และ "ข้อมูลจากขั้นตอนก่อนหน้า" = ช่องของหน้าจออื่นที่ Publish แล้ว (`GET /api/screen-fields`) เพิ่มเป็นแบบอ่านอย่างเดียว พร้อม Schema เดิม
- **Preview (กลาง)**: ใช้ Renderer ตัวจริง ดูได้ "ทุกช่อง" หรือมุมมองของแต่ละทีม (`project()` ตัวเดียวกับ Server) และ 3 ขนาดจอ: คอมพิวเตอร์/แท็บเล็ต/มือถือ Renderer เปลี่ยนจาก Media query เป็น **Container query** จึงจัด Layout ตามความกว้างกรอบ Preview ได้ถูกต้อง กรอบย่อ (zoom) ให้พอดีจอ · คลิกช่องเพื่อเลือก · ใส่ข้อมูลตัวอย่างเป็น JSON ได้
- **Property panel (ขวา)**: ชื่อช่อง, ป้ายชื่อไทย/อังกฤษ, Config ที่สร้างจาก `configSchema` ของ Component (ตารางตัวเลือกสำหรับ Dropdown), ต้องกรอก, แสดงเมื่อ (JSON Logic), สิทธิ์ต่อทีม (แก้ไข/อ่าน/ซ่อน — ช่องของขั้นตอนอื่นแก้ไขไม่ได้), ขนาดช่องต่ออุปกรณ์, เลื่อนขึ้น/ลง, ลบ · ไม่ได้เลือกช่อง = แก้ปุ่มของหน้าจอ

## หลักการ
- `dataSchema` สร้างจากช่องอัตโนมัติ (`src/ui/designer.ts` → `rebuildSchema`) คงข้อจำกัดเดิม (เช่น maxLength) ถ้าชนิดไม่เปลี่ยน
- บันทึก, ตรวจ, ส่งอนุมัติ ใช้ API เดิมของ Builder (Lock, rowVersion, Change request) — หน้าจอที่ Publish แล้วสร้างฉบับร่างใหม่ได้จากรายการ
- API ใหม่: `GET /api/teams`, `GET /api/screen-fields` (สิทธิ์ `workflow.read`)

## ทดสอบ
- `test/ui/designer.test.ts` (6), `test/api/design-api.test.ts` เพิ่ม 1
- `scripts/designer-e2e.ts` (ใน CI job `e2e`): สร้างหน้าจอ → เพิ่ม 3 Component + ตั้งค่า → เพิ่มข้อมูลขั้นก่อน → บันทึก/ตรวจ → Preview ตามทีมตรงสิทธิ์ → มือถือ

![ออกแบบ](img/designer-design.png)
![มุมมองทีม D](img/designer-preview-team-d.png)
![มือถือ](img/designer-preview-mobile.png)
