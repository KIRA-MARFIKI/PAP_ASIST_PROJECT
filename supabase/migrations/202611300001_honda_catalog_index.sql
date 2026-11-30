-- Migration: Permanent Honda Cengkareng Catalog Index Table & Sync State Tracker
-- Enables full-site indexing of hondacengkareng.com products, compatibility lists, substitute part codes, and ABS/CBS variants.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS public.honda_catalog_index (
  part_code text PRIMARY KEY,
  display_part_code text NOT NULL,
  title text NOT NULL,
  official_name text NOT NULL,
  category_name text,
  price integer,
  photo_url text,
  product_url text NOT NULL,
  compatible_models jsonb NOT NULL DEFAULT '[]'::jsonb,
  substitute_codes text[] NOT NULL DEFAULT '{}'::text[],
  variant_tags text[] NOT NULL DEFAULT '{}'::text[],
  variant_notes text,
  motor_segments text[] NOT NULL DEFAULT '{}'::text[],
  search_text text NOT NULL,
  scraped_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.honda_catalog_sync_state (
  id text PRIMARY KEY DEFAULT 'default',
  last_product_page integer DEFAULT 0,
  total_pages integer,
  total_indexed integer DEFAULT 0,
  discovered_motor_links jsonb DEFAULT '[]'::jsonb,
  last_synced_at timestamptz,
  status text
);

INSERT INTO public.honda_catalog_sync_state (id, last_product_page, total_indexed, status)
VALUES ('default', 0, 0, 'idle')
ON CONFLICT (id) DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_honda_catalog_index_search_trgm
  ON public.honda_catalog_index USING gin (search_text extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_honda_catalog_index_substitutes_gin
  ON public.honda_catalog_index USING gin (substitute_codes);

CREATE INDEX IF NOT EXISTS idx_honda_catalog_index_variants_gin
  ON public.honda_catalog_index USING gin (variant_tags);

CREATE INDEX IF NOT EXISTS idx_honda_catalog_index_official_name
  ON public.honda_catalog_index (official_name);

ALTER TABLE public.honda_catalog_index ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.honda_catalog_sync_state ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'honda_catalog_index'
      AND policyname = 'Allow public read on honda_catalog_index'
  ) THEN
    CREATE POLICY "Allow public read on honda_catalog_index"
      ON public.honda_catalog_index
      FOR SELECT
      TO anon, authenticated
      USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'honda_catalog_sync_state'
      AND policyname = 'Allow public read on honda_catalog_sync_state'
  ) THEN
    CREATE POLICY "Allow public read on honda_catalog_sync_state"
      ON public.honda_catalog_sync_state
      FOR SELECT
      TO anon, authenticated
      USING (true);
  END IF;
END $$;
