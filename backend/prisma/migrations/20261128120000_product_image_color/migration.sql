-- A photo can be tagged with the colour it shows, so the website swaps the
-- gallery when a shopper picks a colour.
ALTER TABLE "product_images" ADD COLUMN "color" TEXT;
