# ADR-004 ฐานข้อมูล
- **สถานะ:** อนุมัติ (D04, 9 ธ.ค. 2569)
- **การตัดสินใจ:** PostgreSQL 16+ มาตรฐาน เป็นแหล่งความจริงเดียวของ State, Queue (ตาราง `rt.jobs`), Event และ Audit; เขียน SQL ตรง/Query Builder ไม่ผูก Supabase-specific API; ไม่ใช้ RLS เป็นกลไกสิทธิ์หลัก (สิทธิ์ตรวจใน Application Policy Layer)
- **Supabase:** ใช้ได้ในฐานะ Managed PostgreSQL ถ้าต้องการ (เป็น Postgres ปกติ ย้ายออกได้)
- **Queue:** POC-1 ใช้ตาราง Job ของเราเอง (`FOR UPDATE SKIP LOCKED` + Lease) แทน pg-boss/Graphile Worker เพื่อให้เขียน State + Job ใน Transaction เดียวและทำ Fencing ได้ตรงความต้องการ; ทบทวนอีกครั้งใน Phase 2 หากต้องการฟีเจอร์ Queue เพิ่ม
- **ผลที่ตามมา:** Migration เป็นไฟล์ SQL เรียงเลขใน `db/migrations/`; Schema `rt` ของ POC จะพัฒนาต่อเป็น Runtime Schema ตาม `docs/spec/DATABASE_SCHEMA.md`
