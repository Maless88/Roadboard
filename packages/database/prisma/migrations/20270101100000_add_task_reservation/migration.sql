-- AlterTable
ALTER TABLE "tasks" ADD COLUMN     "reserved_at" TIMESTAMP(3),
ADD COLUMN     "reserved_until" TIMESTAMP(3),
ADD COLUMN     "reserved_by_label" TEXT,
ADD COLUMN     "reserved_by_user_id" TEXT,
ADD COLUMN     "reserved_by_token_id" TEXT;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_reserved_by_user_id_fkey" FOREIGN KEY ("reserved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_reserved_by_token_id_fkey" FOREIGN KEY ("reserved_by_token_id") REFERENCES "mcp_tokens"("id") ON DELETE SET NULL ON UPDATE CASCADE;
