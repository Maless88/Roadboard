-- Task <-> GitHub issue/PR links (P3). Additive only, hand-written (no migrate dev / db push).

-- CreateTable
CREATE TABLE "task_external_links" (
    "id" TEXT NOT NULL,
    "task_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "repository_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_external_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "task_external_links_project_id_idx" ON "task_external_links"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "task_external_links_task_id_repository_id_kind_number_key" ON "task_external_links"("task_id", "repository_id", "kind", "number");

-- AddForeignKey
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "code_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_external_links" ADD CONSTRAINT "task_external_links_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
