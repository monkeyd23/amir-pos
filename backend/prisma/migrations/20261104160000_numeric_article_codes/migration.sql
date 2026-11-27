-- Article codes become sequential numbers: 001, 002, … in the order products
-- were created, padded to three digits and growing past 999 as 1000.
CREATE SEQUENCE "article_code_seq" AS integer MINVALUE 1;

CREATE OR REPLACE FUNCTION new_article_code() RETURNS text
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  n text := nextval('article_code_seq')::text;
BEGIN
  -- lpad would CUT a longer number to three characters, so pad only up to it.
  RETURN lpad(n, greatest(3, length(n)), '0');
END
$$;

-- Clear the old codes first: a five-digit old code could equal a new one
-- partway through and trip the unique index.
UPDATE "products" SET "articleCode" = 'x' || "id";

UPDATE "products" p SET "articleCode" = lpad(n.rn::text, greatest(3, length(n.rn::text)), '0')
FROM (SELECT "id", row_number() OVER (ORDER BY "id") AS rn FROM "products") n
WHERE p."id" = n."id";

-- The next product continues from the last number handed out. On an empty
-- table the sequence starts at 1 (setval refuses 0, below MINVALUE).
SELECT setval('article_code_seq', greatest(1, (SELECT count(*) FROM "products")), (SELECT count(*) FROM "products") > 0);
