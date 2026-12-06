-- How commission is paid is now chosen for each branch (before, one setting covered every branch).
ALTER TABLE "Branch" ADD COLUMN "commissionAtMonthEnd" BOOLEAN NOT NULL DEFAULT false;

-- Keep what was chosen before: if month-end payment had been switched on for everyone, every branch starts with it on.
UPDATE "Branch" SET "commissionAtMonthEnd" = true
WHERE EXISTS (SELECT 1 FROM "AppSetting" WHERE "key" = 'payroll.settings' AND "value"->>'commissionAtMonthEnd' = 'true');
