# นำเข้า OpenAPI เป็นฉบับร่าง Connector (FR-AI-04, MVP)

`POST /api/integration/connectors/import-openapi` รับ `{ spec }` (OpenAPI 3.x แบบ JSON) แล้วคืนฉบับร่าง Connector ไม่บันทึกและไม่เรียก API ใด ๆ

- ฉบับร่างเป็นโหมด `mock` เสมอ และไม่มี Auth: คนต้องใส่ Secret และสลับเป็น `live` เอง
- แต่ละ Operation ตั้งชื่อจาก `operationId` (แปลงเป็น snake_case) พร้อม Path, Query ที่ใช้ได้ และ Fixture จากตัวอย่างในเอกสาร (หรือค่าสมมติถ้าไม่มี) ข้อความในตัวอย่างผ่านการ Redact ข้อมูลส่วนบุคคลก่อน
- `warnings` บอกสิ่งที่ต้องตัดสินใจ เช่น ไม่มี server ที่ใช้ได้ มี Security Scheme ที่ต้องตั้งเอง Query ที่ชื่อไม่รองรับ
- `problems` คือผลตรวจด้วยกฎ Connector เดียวกับการบันทึกจริง (ว่างเมื่อบันทึกได้)
- รองรับสูงสุด 100 Operation และเอกสารไม่เกิน 2 MB ยังไม่รองรับ YAML

## ให้ AI เลือก Operation และตั้งชื่อ
`POST /api/ai/connector-draft` รับ `{ spec, request }` แล้วคืนฉบับร่างหลังผ่าน AI
- ระบบสร้างฉบับร่างเองก่อน AI เห็นเฉพาะ key, method, path และคำอธิบายสั้นของแต่ละ Operation (Redact แล้ว) ไม่เห็นตัวอย่างหรือ Fixture
- AI ตอบว่าเก็บหรือตัด Operation ไหนและตั้งชื่ออะไร (`connector-names@1`) โค้ดตรวจ (ต้องอ้าง Operation ที่มีจริง ชื่อไม่ซ้ำ ตัดหมดไม่ได้) แล้วนำไปใช้เอง ถ้าผิดส่งกลับให้ AI แก้ได้ 3 รอบ
- ใช้ Gateway เดิม งบรวมและรายบุคคล Usage และ Audit `ai.suggest_connector` ผลเป็นฉบับร่างเสมอ ไม่บันทึกและไม่เรียก API
