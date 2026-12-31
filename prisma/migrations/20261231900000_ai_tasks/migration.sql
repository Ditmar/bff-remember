-- AlterTable
ALTER TABLE "ai_calls" ADD COLUMN     "step" INTEGER,
ADD COLUMN     "task_id" UUID;

-- CreateIndex
CREATE INDEX "ai_calls_task_id_idx" ON "ai_calls"("task_id");
