-- A short, permanent code per article: shop.sabihasethnic.com/a/<code> lands on
-- the product page however the product is later renamed.
--
-- Five characters from digits 2-9 and consonants (no vowels, so a code never
-- spells a word; no 0/1, which read as O/I): 28^5, about 17 million codes.
CREATE FUNCTION new_article_code() RETURNS text
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  alphabet constant text := '23456789BCDFGHJKMNPQRSTVWXYZ';
  code text;
BEGIN
  LOOP
    code := '';
    FOR i IN 1..5 LOOP
      code := code || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM "products" WHERE "articleCode" = code);
  END LOOP;
  RETURN code;
END
$$;

ALTER TABLE "products" ADD COLUMN "articleCode" VARCHAR(8);

-- One row at a time, so each new code is checked against the ones before it.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT "id" FROM "products" ORDER BY "id" LOOP
    UPDATE "products" SET "articleCode" = new_article_code() WHERE "id" = r."id";
  END LOOP;
END
$$;

ALTER TABLE "products" ALTER COLUMN "articleCode" SET NOT NULL,
  ALTER COLUMN "articleCode" SET DEFAULT new_article_code();

CREATE UNIQUE INDEX "products_articleCode_key" ON "products"("articleCode");
