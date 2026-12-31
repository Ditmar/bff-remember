-- Undoes the migration of the same name, before the one of households. The customers,
-- products and orders are lost; the memories stay, without their customer.
BEGIN;
DROP TRIGGER "companies_sees_all" ON "companies";
DROP FUNCTION spread_sees_all();
DROP TRIGGER "memberships_sees_all" ON "memberships";
DROP FUNCTION keep_sees_all();
DROP FUNCTION sees_all_customers(text, jsonb);
DROP TRIGGER "memberships_customers" ON "memberships";
DROP FUNCTION release_customers();
DROP TRIGGER "memories_customer" ON "memories";
DROP FUNCTION forget_other_customer();
ALTER TABLE "memories" DROP COLUMN "customer_id";
ALTER TABLE "memberships" DROP COLUMN "department_id", DROP COLUMN "sees_all";
DROP TABLE "deal_events", "deal_lines", "deals", "customer_messages", "customers", "products", "departments", "companies";
COMMIT;
