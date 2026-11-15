-- AlterTable
ALTER TABLE "Branch" ADD COLUMN     "invoicePrefix" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Branch_invoicePrefix_key" ON "Branch"("invoicePrefix");

-- CreateTable: every branch now has its own invoice series (starting from 1 for each branch)
CREATE TABLE "BranchInvoiceCounter" (
    "branchId" TEXT NOT NULL,
    "fy" TEXT NOT NULL,
    "last" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "BranchInvoiceCounter_pkey" PRIMARY KEY ("branchId","fy")
);

-- AddForeignKey
ALTER TABLE "BranchInvoiceCounter" ADD CONSTRAINT "BranchInvoiceCounter_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The one shared counter is replaced by the per-branch ones
DROP TABLE "InvoiceCounter";

-- CreateTable
CREATE TABLE "DatabaseResetLog" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "adminId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "branchId" TEXT,
    "branchName" TEXT,
    "deleted" JSONB NOT NULL,

    CONSTRAINT "DatabaseResetLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DatabaseResetLog_at_idx" ON "DatabaseResetLog"("at");
