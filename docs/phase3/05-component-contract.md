# Phase 3 — Component manifest ครบ + Contract tests

## สรุป
- Manifest ของทุก Component (`src/ui/registry.ts`) ครบ 10 หัวข้อตาม COMPONENT_SPEC §2:
  Input/Output Schema (`binds`, `outputSchema`), Configuration Schema, Validation, Permission, Version (SemVer),
  Compatibility (platform/renderer/devices), Lifecycle, Error Handling (`errors`), Security (`network`, `secrets`, `sandbox`) และ `events`
- เพิ่ม `examples` ในทุก Manifest: config ตัวอย่าง, ค่าที่ถูกต้อง, ค่าที่ต้องถูกปฏิเสธ — ใช้เป็นข้อมูลของ Contract test
- `ComponentRegistry.register` ตรวจ Manifest ก่อนรับ (`manifestSchema` + ajv):
  รูปแบบ key/version, configSchema คอมไพล์ได้, `examples.config` ผ่าน configSchema,
  Component ภายนอก (`ext.*`) ต้องประกาศ `outputSchema`, UI Component ถือ Secret ไม่ได้ (ทำงานใน Browser),
  สถานะ deprecated ต้องมีวันที่
- Lifecycle มีผลจริง: Palette ของ Screen Designer แสดงเฉพาะ `published`; `deprecated` ยังใช้ได้กับหน้าจอเดิม;
  `retired` ทำให้ `validateScreen` ไม่ผ่าน พร้อมบอก Component ที่ใช้แทน

## Contract test (`src/ui/contract.ts`)
ชุดเดียวกันใช้กับทุก Component ทั้ง Core และ Component ใหม่ก่อน Publish (Scenario E):
1. Manifest ถูกต้อง
2. Schema ของค่า (จาก config ตัวอย่าง) มีชนิดที่อยู่ใน `binds`
3. ค่าตัวอย่างที่ถูกต้องผ่าน Schema และค่าที่ผิดไม่ผ่าน
4. หน้าจอ 1 ช่อง: หน้าจอ validate ผ่าน, สิทธิ์ edit/read ตรงตามบทบาท, Server รับค่าที่ถูกต้องและเก็บตามที่ส่ง,
   ปฏิเสธค่าที่ผิด, บทบาทที่อ่านได้อย่างเดียวเขียนไม่ได้ (Component อ่านอย่างเดียว เช่น `core.computed` ถูกปฏิเสธเสมอ)
5. Renderer วาดได้ทั้งโหมดแก้ไขและอ่าน ทั้งไทยและอังกฤษ ไม่ throw, แสดง Label, โหมดอ่านไม่มีช่องกรอก

`test/ui/contract.test.ts` รันชุดนี้กับ Component ทั้ง 11 ตัว และกับตัวอย่าง `ext.boq_calculator` (Scenario E)
รวมถึงกรณีที่ต้องถูกปฏิเสธ: Manifest ผิดรูปแบบ, ตัวอย่างไม่ตรงกับค่าที่เขียนจริง, deprecated/retired

## เรื่องที่ยังเปิด
- `security.network` ของแผนที่ยังเป็น Tile ของ OSM สำหรับ Dev/Test — Tile service ของ Production ยังรอตัดสินใจ
- `entry`/`integrity` (Bundle แยกของ Component) ยังไม่ทำ: Component ทั้งหมดเป็น First-party อยู่ใน Bundle หลัก
  ส่วน Component ภายนอกแบบ iframe sandbox เป็นงานระดับ FULL (D15)
