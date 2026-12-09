# ADR-005 Identity Provider
- **สถานะ:** อนุมัติแบบเปลี่ยนได้ (D05) — ผู้ใช้มอบให้ทีมเลือกค่าเริ่มต้น 9 ธ.ค. 2569
- **การตัดสินใจ:**
  - แอปพลิเคชันรู้จักแค่ **OIDC** (Authorization Code + PKCE สำหรับผู้ใช้, Client Credentials สำหรับ Service) ไม่ผูกกับผู้ให้บริการรายใด
  - Dev/Test ใช้ **Keycloak** (Apache-2.0) ใน Container พร้อมผู้ใช้/ทีมสังเคราะห์
  - [สมมติฐาน] Production เชื่อม IdP เดิมขององค์กร (คาดว่า Microsoft Entra ID/AD) โดยตรงผ่าน OIDC หรือผ่าน Keycloak เป็น Broker; ทีม/สมาชิก Sync ผ่าน SCIM หรือ LDAP
- **ผลที่ตามมา:** เปลี่ยน IdP ได้ด้วย Config; ต้องยืนยัน IdP จริงก่อนเชื่อมผู้ใช้จริง
