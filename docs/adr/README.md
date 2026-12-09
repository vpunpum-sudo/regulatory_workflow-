# Architecture Decision Records

รูปแบบ: บริบท · ทางเลือก · การตัดสินใจ · ผลที่ตามมา · สถานะ/ผู้อนุมัติ · วันที่

| ADR | เรื่อง | สถานะ |
|---|---|---|
| [ADR-001](ADR-001-workflow-engine.md) | Workflow Engine: Custom บน PostgreSQL + ExecutionBackend Interface | อนุมัติ (D01), POC-1 ผ่าน |
| [ADR-002](ADR-002-backend-language.md) | ภาษา Backend: TypeScript | อนุมัติ (D02) |
| [ADR-003](ADR-003-hosting.md) | Hosting: Cloud-neutral containers, Dev/Test เท่านั้นในตอนนี้ | อนุมัติแบบเปลี่ยนได้ (D03) |
| [ADR-004](ADR-004-database.md) | PostgreSQL มาตรฐาน ไม่ผูก Supabase | อนุมัติ (D04) |
| [ADR-005](ADR-005-identity.md) | Identity: OIDC ผ่าน Keycloak | อนุมัติแบบเปลี่ยนได้ (D05) |
| [ADR-006](ADR-006-ai-provider.md) | AI: AI Gateway + Anthropic Claude API | อนุมัติแบบเปลี่ยนได้ (D06) |
| [ADR-007](ADR-007-expression-language.md) | Expression: JSON Logic (Condition) + JSONata (Mapping) | อนุมัติ (D14) |
| [ADR-008](ADR-008-tenancy.md) | Tenant เดียว + Org Unit + Data Scope | อนุมัติ (D09) |

"อนุมัติแบบเปลี่ยนได้" = ผู้ใช้มอบให้ทีมเลือกค่าเริ่มต้น (9 ธ.ค. 2569) โดยซ่อนไว้หลัง Interface เพื่อเปลี่ยนภายหลังได้ ต้องทบทวนก่อนขึ้น Production
