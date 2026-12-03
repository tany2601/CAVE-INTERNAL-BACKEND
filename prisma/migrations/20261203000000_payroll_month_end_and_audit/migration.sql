-- Commission paid together with the salary at month end: how it was paid.
ALTER TABLE "StaffPayout" ADD COLUMN "via" "SalaryVia";

-- Which month a salary payment is for.
ALTER TABLE "SalaryPayment" ADD COLUMN "forMonth" TEXT;

-- A trail of money records an admin removed.
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "branchId" TEXT,
    "detail" JSONB NOT NULL,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AuditLog_at_idx" ON "AuditLog"("at");
CREATE INDEX "AuditLog_entity_entityId_idx" ON "AuditLog"("entity", "entityId");
