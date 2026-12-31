-- Per-user read-only GitHub token (P3). Additive only: generated with
-- `prisma migrate diff --from-schema-datasource --to-schema-datamodel --script`,
-- keeping just the statements for the new model (see docs/database-migrations.md).

-- CreateTable
CREATE TABLE "github_credentials" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_encrypted" TEXT NOT NULL,
    "github_login" TEXT NOT NULL,
    "validated_at" TIMESTAMP(3) NOT NULL,
    "version" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "github_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "github_credentials_user_id_key" ON "github_credentials"("user_id");

-- AddForeignKey
ALTER TABLE "github_credentials" ADD CONSTRAINT "github_credentials_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
