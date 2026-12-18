ALTER TABLE "Product" ADD COLUMN "bolmaProductId" TEXT;
CREATE UNIQUE INDEX "Product_bolmaProductId_key" ON "Product"("bolmaProductId");
