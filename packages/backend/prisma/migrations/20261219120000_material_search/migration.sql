ALTER TABLE file_search_text ADD COLUMN locations jsonb;

-- Index visible TipTap text only, never attributes, marks, URLs or editor state.
CREATE FUNCTION sx_page_text(node jsonb) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 WITH RECURSIVE nodes(val,path) AS (
   SELECT node,ARRAY[]::bigint[]
   UNION ALL
   SELECT item,path||n FROM nodes CROSS JOIN LATERAL
     jsonb_array_elements(CASE WHEN jsonb_typeof(val->'content')='array' THEN val->'content' ELSE '[]'::jsonb END)
     WITH ORDINALITY AS items(item,n)
 )
 SELECT CASE WHEN jsonb_typeof(node)='string' THEN node #>> '{}'
   ELSE coalesce(string_agg(val->>'text',' ' ORDER BY path),'') END
 FROM nodes WHERE val->>'type'='text' AND jsonb_typeof(val->'text')='string'
$$;
-- Fold Cyrillic explicitly on installations using the C locale.
CREATE FUNCTION sx_words(body text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT to_tsvector('pg_catalog.simple'::regconfig,regexp_replace(
   translate(lower(left(body,250000)),'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯІЎё','абвгдеежзийклмнопрстуфхцчшщъыьэюяіўе'),
   '[^abcdefghijklmnopqrstuvwxyz0123456789абвгдежзийклмнопрстуфхцчшщъыьэюяіў]+',' ','g'))
$$;
CREATE INDEX pages_sx_visible_words ON pages USING gin (sx_words(title || ' ' || sx_page_text(content)))
 WHERE NOT is_deleted AND NOT is_memory AND type='PAGE';
CREATE INDEX file_search_sx_words ON file_search_text USING gin (sx_words(body)) WHERE state='ok';
CREATE INDEX attachments_sx_words ON attachments USING gin (sx_words(filename || ' ' || coalesce(description,'')));
