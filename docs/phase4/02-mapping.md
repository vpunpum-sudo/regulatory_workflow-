# Phase 4: Data Mapping, Expression, Lineage และ Projection

## สรุป
- **ภาษา Expression:** JSON Logic (D14) ใช้ภาษาเดียวทั้ง Condition, Computed Field และ Mapping (`src/data/expression.ts`)
  - ฟังก์ชันแปลงชนิดที่เพิ่มเข้ามา:
    - `to_number` รับ "1,250" ได้
    - `to_integer`, `to_string`, `to_boolean`
    - `to_date` รับ ISO และ d/m/yyyy ถ้าปีเป็น พ.ศ. จะแปลงเป็น ค.ศ.
    - `trim`, `upper`, `lower`, `round`, `coalesce`, `date_diff_days`
  - ใช้ได้เฉพาะ Operator ที่อยู่ในรายการอนุญาต ไม่มีการรันโค้ดอิสระ
- **Mapping บนขั้นตอน (FR-DM-03/04/09):**
  - Node แบบ `task` และ `service` มี `mapping` ได้ กฎแต่ละข้อคือ `{ target, expr, type?, required?, onConflict? }`
  - กฎทำงานหลังผลของขั้นตอนถูกเก็บไว้ใต้รหัสขั้นตอนแล้ว
  - target เป็น path เช่น `customer.phone` และเขียนทับผลของขั้นตอนอื่นไม่ได้
  - ถ้ามีค่าเดิมที่ไม่ตรงกัน `onConflict` เลือกได้ 3 แบบ: `overwrite` (ค่าเริ่มต้น), `keep` หรือ `fail`
- **Input ของงานอัตโนมัติ:**
  - Node แบบ `service` มี `input` ได้ Handler จะได้รับเฉพาะ Object ที่กฎ input สร้าง ไม่ได้รับข้อมูลทั้งงาน
  - เป็นการเตรียมไว้สำหรับ Integration Gateway
- **ตรวจตอนออกแบบ (FR-DM-05):** ตอน "ตรวจความถูกต้อง", ส่งขออนุมัติ และ Publish ระบบตรวจว่า:
  - Operator อยู่ในรายการอนุญาต
  - path ที่อ่านมีขั้นตอนก่อนหน้าผลิตจริง
  - คำนวณกับข้อความต้องแปลงด้วย `to_number` ก่อน
  - ชนิดของผลลัพธ์ตรงกับชนิดของ target ใน Data Dictionary
  - เมื่อ Publish ระบบฝังชนิดจากพจนานุกรมลงในกฎ ทำให้ Definition ที่รันอยู่ไม่เปลี่ยนตามพจนานุกรมภายหลัง
- **ตรวจตอนทำงาน:**
  - ถ้าค่าไม่ตรงชนิด, ขาดค่าที่ `required` หรือเกิดข้อขัดแย้งแบบ `fail`:
    - งานของคน: ระบบไม่รับการส่งงาน (400) และไม่บันทึกอะไรเลย
    - งานอัตโนมัติ: ระบบสร้าง Incident ทันทีโดยไม่ลองซ้ำ เพราะลองใหม่ก็ไม่หาย
- **Lineage และประวัติค่า (FR-DM-07/08):**
  - ทุกค่าที่ Mapping เขียนจะบันทึกลง `rt.instance_data_history` (ค่าเดิม, ค่าใหม่, ขั้นตอน, ผู้ทำ)
  - และบันทึกลง `rt.data_lineage` ว่ามาจาก path ใด ผ่าน Expression ใด ใน Workflow เวอร์ชันใด
- **Projection (FR-DM-11):**
  - `graph.projection` ระบุ path ที่จะเก็บเป็นคอลัมน์ชนิดข้อความ, ตัวเลข และวันที่ใน `rt.instance_fields` สำหรับค้นหาและทำรายงาน
- **สิทธิ์ระดับ Field (FR-DM-06):**
  - ค่าที่พจนานุกรมจัดเป็นข้อมูลส่วนบุคคลหรือข้อมูลลับ แสดงเฉพาะทีมเจ้าของ คนอื่นเห็นเป็น `•••`
  - การค้นหาด้วยฟิลด์ที่ตัวเองไม่มีสิทธิ์เห็นจะถูกปฏิเสธ (403) และบันทึก Audit
- **Mapping Editor ใน Workflow Builder:**
  - เลือกขั้นตอนแล้วเพิ่มกฎ: เลือก target (มีรายการจากพจนานุกรม), เลือกแหล่งข้อมูล (มีชนิดและที่มากำกับ) และเลือกการแปลงค่า หรือเขียน Expression เอง
  - ถ้าไม่ได้เลือกขั้นตอนใด จะเลือกฟิลด์สำหรับค้นหาได้
- **หน้า "ข้อมูลกลาง":** มีส่วน "ค้นหางานจากข้อมูล" (ค่าตรงกัน หรือช่วงตัวเลข/วันที่) และดูที่มาของข้อมูลกับประวัติการเปลี่ยนค่าได้

![Mapping Editor](img/mapping-editor.png)

![ค้นหาและที่มาของข้อมูล](img/mapping-lineage.png)

## API
| Method | Path | หมายเหตุ |
|---|---|---|
| GET | `/api/versions/:id/data-sources` | ข้อมูลที่ Mapping ของ Workflow ฉบับนี้อ่านได้ พร้อมชนิดและที่มา |
| GET | `/api/instances/:id/data` | Lineage และประวัติค่าของงาน (ผู้ออกแบบและผู้อนุมัติ) |
| GET | `/api/data/search?workflow=&path=&eq=&from=&to=` | ค้นงานจากฟิลด์ที่ Projection ไว้ |

## ทดสอบ
- `test/data/expression.test.ts`: ฟังก์ชันแปลงชนิด, การตรวจชนิด, กฎ Conflict และการตรวจ Workflow
- `test/data/mapping-api.test.ts`: Mapping ตอนทำงาน, Input ของ Handler, ประวัติ, Lineage, Projection, การปิดค่าข้อมูลส่วนบุคคล และ Incident เมื่อผลไม่ตรงชนิด
- `scripts/mapping-e2e.ts` (อยู่ใน `scripts/e2e.sh`): ใช้ Browser จริงตั้งแต่ออกแบบกฎ ระบบจับชนิดผิดได้ ผู้ใช้ส่งงานผ่าน Inbox จนถึงค้นหาและดู Lineage

## ข้อจำกัดที่รู้อยู่
- เปลี่ยนรหัสขั้นตอนแล้ว path ในกฎ Mapping ไม่เปลี่ยนตาม แต่การตรวจความถูกต้องจะแจ้งว่า path นั้นไม่มีแล้ว
- ข้อมูลตอนเริ่มงาน (`input`) ยังไม่มี Schema จึงตรวจได้แค่ว่าเป็น Object
