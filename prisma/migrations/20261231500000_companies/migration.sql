-- AlterTable
ALTER TABLE "memberships" ADD COLUMN     "department_id" UUID,
ADD COLUMN     "sees_all" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "memories" ADD COLUMN     "customer_id" UUID;

-- CreateTable
CREATE TABLE "companies" (
    "space_id" UUID NOT NULL,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "permissions" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "companies_pkey" PRIMARY KEY ("space_id")
);

-- CreateTable
CREATE TABLE "departments" (
    "id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "unit_price" DECIMAL(16,4),
    "currency" TEXT NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "space_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "note" TEXT,
    "responsible_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_messages" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "from_customer" BOOLEAN NOT NULL,
    "text" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'manual',
    "recorded_by" UUID,

    CONSTRAINT "customer_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deals" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'request',
    "status_at" TIMESTAMPTZ(3) NOT NULL,
    "currency" TEXT NOT NULL,
    "delivery_on" DATE,
    "payment_on" DATE,
    "paid_at" TIMESTAMPTZ(3),
    "note" TEXT,
    "details" JSONB NOT NULL DEFAULT '{}',
    "message_id" UUID,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "deals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deal_lines" (
    "deal_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "product_id" UUID,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit_price" DECIMAL(16,4),

    CONSTRAINT "deal_lines_pkey" PRIMARY KEY ("deal_id","position")
);

-- CreateTable
CREATE TABLE "deal_events" (
    "id" UUID NOT NULL,
    "deal_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT,
    "by_user" UUID,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "note" TEXT,
    "message_id" UUID,

    CONSTRAINT "deal_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "departments_space_id_idx" ON "departments"("space_id");

-- CreateIndex
CREATE INDEX "products_space_id_idx" ON "products"("space_id");

-- CreateIndex
CREATE INDEX "customers_responsible_id_idx" ON "customers"("responsible_id");

-- CreateIndex
CREATE UNIQUE INDEX "customers_space_id_phone_key" ON "customers"("space_id", "phone");

-- CreateIndex
CREATE INDEX "customer_messages_customer_id_at_idx" ON "customer_messages"("customer_id", "at");

-- CreateIndex
CREATE INDEX "deals_customer_id_idx" ON "deals"("customer_id");

-- CreateIndex
CREATE INDEX "deal_lines_product_id_idx" ON "deal_lines"("product_id");

-- CreateIndex
CREATE INDEX "deal_events_deal_id_at_idx" ON "deal_events"("deal_id", "at");

-- CreateIndex
CREATE INDEX "memories_customer_id_idx" ON "memories"("customer_id");

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memories" ADD CONSTRAINT "memories_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "companies" ADD CONSTRAINT "companies_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_responsible_id_fkey" FOREIGN KEY ("responsible_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_messages" ADD CONSTRAINT "customer_messages_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_messages" ADD CONSTRAINT "customer_messages_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deals" ADD CONSTRAINT "deals_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deals" ADD CONSTRAINT "deals_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "customer_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deals" ADD CONSTRAINT "deals_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_lines" ADD CONSTRAINT "deal_lines_deal_id_fkey" FOREIGN KEY ("deal_id") REFERENCES "deals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_lines" ADD CONSTRAINT "deal_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_events" ADD CONSTRAINT "deal_events_deal_id_fkey" FOREIGN KEY ("deal_id") REFERENCES "deals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_events" ADD CONSTRAINT "deal_events_by_user_fkey" FOREIGN KEY ("by_user") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_events" ADD CONSTRAINT "deal_events_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "customer_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- The values that src/domain knows.
ALTER TABLE "deals" ADD CONSTRAINT "deals_status_check" CHECK ("status" IN ('request', 'quoted', 'agreed', 'delivered', 'lost'));
ALTER TABLE "deal_events" ADD CONSTRAINT "deal_events_kind_check" CHECK ("kind" IN ('created', 'status', 'edited', 'paid', 'unpaid'));
ALTER TABLE "deal_lines" ADD CONSTRAINT "deal_lines_amounts_check" CHECK ("quantity" > 0 AND ("unit_price" IS NULL OR "unit_price" >= 0));

-- A memory that goes to another space, for whatever reason, is no longer about a customer of the first one.
CREATE FUNCTION forget_other_customer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.customer_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM customers c WHERE c.id = NEW.customer_id AND c.space_id = NEW.space_id
  ) THEN
    NEW.customer_id := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER memories_customer BEFORE INSERT OR UPDATE OF space_id, customer_id ON "memories"
  FOR EACH ROW EXECUTE FUNCTION forget_other_customer();

-- Whoever leaves a company no longer looks after its customers.
CREATE FUNCTION release_customers() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE customers SET responsible_id = NULL WHERE space_id = OLD.space_id AND responsible_id = OLD.user_id;
  RETURN OLD;
END $$;
CREATE TRIGGER memberships_customers AFTER DELETE ON "memberships"
  FOR EACH ROW EXECUTE FUNCTION release_customers();

-- Whether someone sees the customers that others look after, so that what is saved about them is hidden in every query of
-- memories. Without a table of the company, as in `defaultPermissions`: everyone but the sellers. A test compares them.
CREATE FUNCTION sees_all_customers(role text, permissions jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT role IN ('owner', 'admin') OR COALESCE(permissions -> role ? 'see_all', role <> 'seller')
$$;
CREATE FUNCTION keep_sees_all() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.sees_all := sees_all_customers(NEW.role, (SELECT c.permissions FROM companies c WHERE c.space_id = NEW.space_id));
  RETURN NEW;
END $$;
CREATE TRIGGER memberships_sees_all BEFORE INSERT OR UPDATE OF role ON "memberships"
  FOR EACH ROW EXECUTE FUNCTION keep_sees_all();
CREATE FUNCTION spread_sees_all() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE memberships m SET sees_all = sees_all_customers(m.role, NEW.permissions)
  WHERE m.space_id = NEW.space_id AND m.sees_all <> sees_all_customers(m.role, NEW.permissions);
  RETURN NEW;
END $$;
CREATE TRIGGER companies_sees_all AFTER INSERT OR UPDATE OF permissions ON "companies"
  FOR EACH ROW EXECUTE FUNCTION spread_sees_all();
