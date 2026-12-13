BEGIN;

ALTER TABLE "Post" ADD COLUMN "feedTags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE FUNCTION heshel_feed_tags(post_title TEXT, post_caption TEXT, post_categories TEXT[])
RETURNS TEXT[]
LANGUAGE SQL
IMMUTABLE
AS $function$
  SELECT ARRAY(
    SELECT DISTINCT tag
    FROM (
      SELECT lower(normalize(btrim(ltrim(btrim(category), '#')))) AS tag
      FROM unnest(post_categories) AS source(category)
      UNION ALL
      SELECT lower(normalize(parts[1])) AS tag
      FROM regexp_matches(
        coalesce(post_title, '') || E'\n' || coalesce(post_caption, ''),
        $pattern$(?<![[:alnum:]_ঀ-৿‌‍#])#([[:alnum:]_ঀ-৿‌‍]+)$pattern$,
        'g'
      ) AS matches(parts)
    ) AS tags
    WHERE tag <> ''
    ORDER BY tag
  )
$function$;

CREATE FUNCTION heshel_update_post_feed_tags()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  NEW."feedTags" := heshel_feed_tags(NEW."title", NEW."caption", NEW."categories");
  RETURN NEW;
END
$function$;

CREATE TRIGGER post_feed_tags
BEFORE INSERT OR UPDATE OF "title", "caption", "categories" ON "Post"
FOR EACH ROW EXECUTE FUNCTION heshel_update_post_feed_tags();

UPDATE "Post"
SET "feedTags" = heshel_feed_tags("title", "caption", "categories")
WHERE cardinality("categories") > 0 OR strpos(coalesce("title", '') || coalesce("caption", ''), '#') > 0;

CREATE INDEX "Post_feedTags_idx" ON "Post" USING GIN ("feedTags");

COMMIT;
