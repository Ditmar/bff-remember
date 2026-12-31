-- What people call each one in a household or an organization, and what someone
-- says about a thing without a paper that says it, such as when it was bought.

-- AlterTable
ALTER TABLE "memberships" ADD COLUMN "name" TEXT;

-- AlterTable
ALTER TABLE "memory_facts" DROP CONSTRAINT "memory_facts_source_check",
ADD CONSTRAINT "memory_facts_source_check" CHECK ("source" IN ('text', 'photo', 'document', 'audio', 'person'));
