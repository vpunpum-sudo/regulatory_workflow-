# ADR-003 Hosting และ Environment
- **สถานะ:** อนุมัติแบบเปลี่ยนได้ (D03) — ผู้ใช้มอบให้ทีมเลือกค่าเริ่มต้น 9 ธ.ค. 2569
- **บริบท:** ยังไม่ทราบนโยบาย IT ขององค์กร; Brief ห้ามเชื่อม Production โดยไม่อนุญาต
- **การตัดสินใจ:**
  - ตอนนี้มีเฉพาะ **Dev และ Test**: Docker Compose บนเครื่องนักพัฒนา และ CI (GitHub Actions + PostgreSQL Service)
  - ระบบออกแบบให้ **Cloud-neutral**: Container (OCI), PostgreSQL มาตรฐาน, Object Storage ผ่าน S3 API, Identity ผ่าน OIDC, Config ผ่าน Environment Variable
  - [สมมติฐาน] เป้าหมาย Production: Managed Kubernetes/Container Service + Managed PostgreSQL ใน Region ประเทศไทย (เก็บข้อมูลในประเทศเพื่อความปลอดภัยด้าน PDPA) หรือ On-premise ถ้านโยบายองค์กรกำหนด
- **ผลที่ตามมา:** ไม่ผูกกับผู้ให้บริการ; ต้องยืนยันกับ IT ก่อน Phase 6 (ก่อนสร้าง Environment Production ใด ๆ)
- **ห้าม:** สร้าง/เชื่อม Production หรือใช้ Secret จริงจนกว่าจะได้รับอนุญาต
