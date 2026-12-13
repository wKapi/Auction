-- Item."currentPrice": the price a new bid has to beat.
--
-- Added in three steps because the column is NOT NULL and existing auctions
-- already have rows. A plain ADD COLUMN ... NOT NULL would be rejected, so the
-- column arrives with a temporary default, gets backfilled from startingPrice,
-- and then loses the default — new rows must say what their price is.
ALTER TABLE "Item" ADD COLUMN "currentPrice" INTEGER NOT NULL DEFAULT 0;
UPDATE "Item" SET "currentPrice" = "startingPrice";
ALTER TABLE "Item" ALTER COLUMN "currentPrice" DROP DEFAULT;

-- CreateTable
CREATE TABLE "Bid" (
    "id" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "itemId" TEXT NOT NULL,
    "bidderId" TEXT NOT NULL,

    CONSTRAINT "Bid_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Bid_itemId_createdAt_idx" ON "Bid"("itemId", "createdAt");

-- CreateIndex
CREATE INDEX "Bid_bidderId_idx" ON "Bid"("bidderId");

-- AddForeignKey
ALTER TABLE "Bid" ADD CONSTRAINT "Bid_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bid" ADD CONSTRAINT "Bid_bidderId_fkey" FOREIGN KEY ("bidderId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
