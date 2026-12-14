BEGIN;

CREATE TABLE "PantryItem" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    CONSTRAINT "PantryItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PantryItem_userId_nameKey_key" ON "PantryItem"("userId", "nameKey");

CREATE FUNCTION pantry_ingredient_key(label TEXT) RETURNS TEXT
LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE AS $$
    WITH quantity_free AS (
        SELECT regexp_replace(
            lower(normalize(label, NFKC)),
            '^[[:space:]]*[0-9০-৯]+([0-9০-৯ .,/⁄–-]*[0-9০-৯])?[[:space:]]*(tablespoons?|teaspoons?|cups?|cloves?|pieces?|pinch(es)?|handfuls?|kilograms?|grams?|litres?|liters?|tbsp|tsp|kgs?|g|ml|l|কাপ|চা[[:space:]]*চামচ|টেবিল[[:space:]]*চামচ|চামচ|কোয়া|কোয়া|গ্রাম|কেজি|লিটার|টি|টা)?[[:space:]]*([[:punct:]]*[[:space:]]+|$|(?<=[0-9০-৯]))',
            ''
        ) AS value
    ), cleaned AS (
        SELECT trim(regexp_replace(
            regexp_replace(
                regexp_replace(value,
                    '([[:space:]]*,[[:space:]]*(chopped|sliced|diced|minced|grated|peeled|crushed|shredded)|[[:space:]]*\([[:space:]]*(chopped|sliced|diced|minced|grated|peeled|crushed|shredded|cut|washed|rinsed|soaked|drained|fried)([[:space:]][^()]*)?\))+[[:space:]]*$',
                    ''
                ),
                'দিতে হবে$|পরিমাণমতো$|স্বাদমতো$|[[:space:]]+to taste$', ''
            ),
            '[^[:alnum:]ঀ-৿]+', ' ', 'g'
        )) AS value
        FROM quantity_free
    ), ingredient AS (
        SELECT trim(regexp_replace(
            regexp_replace(value, '^((of|small|medium|large|chopped|sliced|diced|minced|grated|peeled|crushed|shredded)[[:space:]]+)+', ''),
            '[[:space:]]+(chopped|sliced|diced|minced|grated|peeled|crushed|shredded)$', ''
        )) AS value
        FROM cleaned
    )
    SELECT CASE value
        WHEN 'আলু' THEN 'potato' WHEN 'potatoes' THEN 'potato'
        WHEN 'রসুন' THEN 'garlic' WHEN 'garlic cloves' THEN 'garlic'
        WHEN 'টমেটো' THEN 'tomato' WHEN 'tomatoes' THEN 'tomato'
        WHEN 'পেঁয়াজ' THEN 'onion' WHEN 'পেয়াজ' THEN 'onion' WHEN 'onions' THEN 'onion'
        WHEN 'চাল' THEN 'rice'
        WHEN 'বাসমতি চাল' THEN 'basmati rice'
        WHEN 'গাজর' THEN 'carrot' WHEN 'carrots' THEN 'carrot'
        WHEN 'ছোলা' THEN 'chickpea' WHEN 'chickpeas' THEN 'chickpea'
        WHEN 'ময়দা' THEN 'flour' WHEN 'all purpose flour' THEN 'flour' WHEN 'plain flour' THEN 'flour'
        WHEN 'চালের গুঁড়া' THEN 'rice flour' WHEN 'চালের গুঁড়ো' THEN 'rice flour'
        WHEN 'ডিম' THEN 'egg' WHEN 'eggs' THEN 'egg'
        WHEN 'দুধ' THEN 'milk'
        WHEN 'লবণ' THEN 'salt'
        WHEN 'জলপাই তেল' THEN 'olive oil' WHEN 'অলিভ অয়েল' THEN 'olive oil'
        WHEN 'আদা' THEN 'ginger'
        WHEN 'চিংড়ি' THEN 'prawn' WHEN 'shrimp' THEN 'prawn' WHEN 'shrimps' THEN 'prawn' WHEN 'prawns' THEN 'prawn'
        WHEN 'beans' THEN 'bean' WHEN 'lentils' THEN 'lentil'
        WHEN 'noodles' THEN 'noodle' WHEN 'lemons' THEN 'lemon' WHEN 'limes' THEN 'lime'
        WHEN 'green chillies' THEN 'green chili' WHEN 'green chilies' THEN 'green chili'
        WHEN 'green chilli' THEN 'green chili' WHEN 'কাঁচা মরিচ' THEN 'green chili'
        ELSE value
    END FROM ingredient;
$$;

CREATE FUNCTION pantry_ingredient_labels(source JSONB) RETURNS TEXT[]
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
    labels TEXT[];
    original TEXT;
BEGIN
    IF jsonb_typeof(source) = 'string' THEN
        original := source #>> '{}';
        IF left(ltrim(original), 1) = '[' THEN
            BEGIN
                source := original::jsonb;
            EXCEPTION WHEN invalid_text_representation THEN
                RETURN ARRAY[btrim(original)];
            END;
        ELSE
            RETURN ARRAY[btrim(original)];
        END IF;
    END IF;
    IF jsonb_typeof(source) <> 'array' THEN
        RETURN ARRAY[]::TEXT[];
    END IF;
    SELECT coalesce(array_agg(label ORDER BY ordinal) FILTER (WHERE label <> ''), ARRAY[]::TEXT[])
    INTO labels
    FROM (
        SELECT ordinal, btrim(CASE jsonb_typeof(item)
            WHEN 'string' THEN item #>> '{}'
            WHEN 'object' THEN coalesce(nullif(btrim(item->>'text'), ''), concat_ws(' ', item->>'quantity', item->>'unit', item->>'name'))
            ELSE ''
        END) AS label
        FROM jsonb_array_elements(source) WITH ORDINALITY AS ingredient(item, ordinal)
    ) labelled;
    RETURN labels;
END;
$$;

ALTER TABLE "Post" ADD COLUMN "pantryIngredientKeys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE FUNCTION sync_post_pantry_ingredients() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    NEW."pantryIngredientKeys" := CASE WHEN NEW."postType" = 'RECIPE' THEN ARRAY(
        SELECT pantry_ingredient_key(label)
        FROM unnest(pantry_ingredient_labels(NEW."ingredients")) WITH ORDINALITY AS ingredient(label, ordinal)
        ORDER BY ordinal
    ) ELSE ARRAY[]::TEXT[] END;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "Post_sync_pantry_ingredients"
BEFORE INSERT OR UPDATE OF "ingredients", "postType" ON "Post"
FOR EACH ROW EXECUTE FUNCTION sync_post_pantry_ingredients();

UPDATE "Post"
SET "pantryIngredientKeys" = ARRAY(
    SELECT pantry_ingredient_key(label)
    FROM unnest(pantry_ingredient_labels("Post"."ingredients")) WITH ORDINALITY AS ingredient(label, ordinal)
    ORDER BY ordinal
)
WHERE "postType" = 'RECIPE' AND "ingredients" IS NOT NULL;

CREATE INDEX "Post_pantryIngredientKeys_idx" ON "Post" USING GIN ("pantryIngredientKeys");

COMMIT;
