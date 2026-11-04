-- Listing on the website is opt-in again: new products start off the shop.
ALTER TABLE "products" ALTER COLUMN "onlineVisible" SET DEFAULT false;

-- Take every product without a photo off the website. Those with photos keep
-- their setting.
UPDATE "products" SET "onlineVisible" = false
WHERE "onlineVisible" = true
  AND NOT EXISTS (SELECT 1 FROM "product_images" i WHERE i."productId" = "products"."id");
