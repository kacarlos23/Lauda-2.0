-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SYNC_CONFLICT_REVIEW';

-- CreateEnum
CREATE TYPE "SyncChangeOperation" AS ENUM ('UPSERT', 'REMOVE');

-- CreateEnum
CREATE TYPE "SyncOperationStatus" AS ENUM ('APPLIED', 'CONFLICT', 'BLOCKED', 'INVALID');

-- CreateEnum
CREATE TYPE "SyncConflictStatus" AS ENUM ('OPEN', 'RESOLVED_KEEP_CURRENT', 'RESOLVED_APPLY_PROPOSAL', 'RESOLVED_MERGE', 'DISMISSED');

-- CreateEnum
CREATE TYPE "SyncConflictReason" AS ENUM ('REVISION_MISMATCH', 'TARGET_DELETED', 'UNIQUE_COLLISION');

-- CreateEnum
CREATE TYPE "SyncResolutionDecision" AS ENUM ('KEEP_CURRENT', 'APPLY_PROPOSAL', 'APPLY_MERGE');

-- AlterTable
ALTER TABLE "User" ADD COLUMN "syncRevision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Instrument" ADD COLUMN "syncRevision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Ministry" ADD COLUMN "syncRevision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Schedule" ADD COLUMN "syncRevision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "WorshipOrder" ADD COLUMN "syncRevision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "ScheduleAssignment" ADD COLUMN "syncRevision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Song" ADD COLUMN "syncRevision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "SongTag" ADD COLUMN "syncRevision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Artist" ADD COLUMN "syncRevision" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "SyncTenantCursor" (
    "tenantId" TEXT NOT NULL,
    "sequence" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SyncTenantCursor_pkey" PRIMARY KEY ("tenantId")
);

-- CreateTable
CREATE TABLE "SyncChange" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sequence" BIGINT NOT NULL,
    "collection" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "operation" "SyncChangeOperation" NOT NULL,
    "revision" TEXT NOT NULL,
    "ministryId" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyncOperationReceipt" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "commandType" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "status" "SyncOperationStatus" NOT NULL,
    "resultRevisions" JSONB,
    "conflictId" TEXT,
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SyncOperationReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyncConflict" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "ministryId" TEXT,
    "commandType" TEXT NOT NULL,
    "reason" "SyncConflictReason" NOT NULL,
    "status" "SyncConflictStatus" NOT NULL DEFAULT 'OPEN',
    "conflictRevision" INTEGER NOT NULL DEFAULT 1,
    "baseRevisions" JSONB NOT NULL,
    "serverRevisions" JSONB NOT NULL,
    "baseSnapshot" JSONB,
    "serverSnapshot" JSONB,
    "proposedSnapshot" JSONB NOT NULL,
    "changedFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "resolvedById" TEXT,
    "resolutionDecision" "SyncResolutionDecision",
    "resolutionId" TEXT,
    "resolutionNote" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SyncConflict_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SyncChange_tenantId_sequence_key" ON "SyncChange"("tenantId", "sequence");
CREATE INDEX "SyncChange_tenantId_collection_resourceId_idx" ON "SyncChange"("tenantId", "collection", "resourceId");
CREATE INDEX "SyncChange_occurredAt_idx" ON "SyncChange"("occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "SyncOperationReceipt_tenantId_userId_operationId_key" ON "SyncOperationReceipt"("tenantId", "userId", "operationId");
CREATE INDEX "SyncOperationReceipt_tenantId_createdAt_idx" ON "SyncOperationReceipt"("tenantId", "createdAt");
CREATE INDEX "SyncOperationReceipt_expiresAt_idx" ON "SyncOperationReceipt"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "SyncConflict_receiptId_key" ON "SyncConflict"("receiptId");
CREATE UNIQUE INDEX "SyncConflict_tenantId_resolutionId_key" ON "SyncConflict"("tenantId", "resolutionId");
CREATE INDEX "SyncConflict_tenantId_status_createdAt_idx" ON "SyncConflict"("tenantId", "status", "createdAt");
CREATE INDEX "SyncConflict_tenantId_resourceType_resourceId_idx" ON "SyncConflict"("tenantId", "resourceType", "resourceId");

-- AddForeignKey
ALTER TABLE "SyncTenantCursor" ADD CONSTRAINT "SyncTenantCursor_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SyncChange" ADD CONSTRAINT "SyncChange_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SyncOperationReceipt" ADD CONSTRAINT "SyncOperationReceipt_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SyncOperationReceipt" ADD CONSTRAINT "SyncOperationReceipt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SyncConflict" ADD CONSTRAINT "SyncConflict_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SyncConflict" ADD CONSTRAINT "SyncConflict_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "SyncOperationReceipt"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SyncConflict" ADD CONSTRAINT "SyncConflict_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SyncConflict" ADD CONSTRAINT "SyncConflict_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
