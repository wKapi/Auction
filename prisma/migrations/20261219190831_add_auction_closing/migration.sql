-- AlterTable
ALTER TABLE "Item" ADD COLUMN     "closedAt" TIMESTAMP(3),
ADD COLUMN     "winnerId" TEXT;

-- CreateIndex
CREATE INDEX "Item_closedAt_endsAt_idx" ON "Item"("closedAt", "endsAt");

-- AddForeignKey
ALTER TABLE "Item" ADD CONSTRAINT "Item_winnerId_fkey" FOREIGN KEY ("winnerId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
