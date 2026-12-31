-- What came or went by a channel, and not only what an employee wrote down.
ALTER TABLE "customer_messages"
    ADD COLUMN "delivery" TEXT,
    ADD COLUMN "buttons" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    -- Two can be of the same second: then, the one that arrived first.
    ADD COLUMN "arrival" BIGSERIAL NOT NULL,
    ADD CONSTRAINT "customer_messages_delivery_check" CHECK ("delivery" IN ('sent', 'delivered', 'read', 'failed'));
