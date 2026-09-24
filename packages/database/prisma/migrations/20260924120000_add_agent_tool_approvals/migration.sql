-- Additive only: agent tool-permission approvals (HITL). Touches no raw-SQL table.

-- CreateTable
CREATE TABLE "agent_tool_approvals" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "agent_slug" TEXT NOT NULL DEFAULT '',
    "project_id" TEXT,
    "tool_name" TEXT NOT NULL,
    "tool_input" JSONB NOT NULL,
    "input_summary" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMP(3),
    "decided_by_user_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_tool_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agent_tool_approvals_user_id_status_idx" ON "agent_tool_approvals"("user_id", "status");
