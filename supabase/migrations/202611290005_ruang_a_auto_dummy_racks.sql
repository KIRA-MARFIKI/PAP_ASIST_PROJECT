-- PaP Asist: Ruang A Dynamic Sequential Dummy Rack Backfill (A-01-XXX Fast Moving & A-02-XXX Slow Moving)
-- Idempotent, non-destructive migration on Supabase project cspymvmepudjexjjhrtd.
-- Keeps all 22 fixed Accessories & Apparel racks in public.warehouse_racks untouched.

-- 1. Index on (rack_code, is_dummy_rack) for fast collision detection & rack lookup at 1,000+ rows
CREATE INDEX IF NOT EXISTS idx_warehouse_parts_rack_dummy
  ON public.warehouse_parts (rack_code, is_dummy_rack);

-- 2. Backfill sequential A-01-001..A-01-XXX (Fast Moving) and A-02-001..A-02-XXX (Slow Moving)
-- ONLY for spareparts (item_group = 'sparepart') whose rack_code is currently missing ('-', '', or NULL).
-- Skips any A-01-* or A-02-* rack code already occupied in public.warehouse_parts.
DO $$
DECLARE
  v_rec RECORD;
  v_fast_seq integer := 1;
  v_slow_seq integer := 1;
  v_candidate text;
BEGIN
  -- a. Backfill Fast Moving Spareparts -> A-01-001, A-01-002, ...
  FOR v_rec IN
    SELECT part_code
    FROM public.warehouse_parts
    WHERE COALESCE(item_group, 'sparepart') = 'sparepart'
      AND category = 'fast'
      AND (rack_code IS NULL OR btrim(rack_code) = '' OR btrim(rack_code) = '-')
    ORDER BY official_name ASC, part_code ASC
  LOOP
    LOOP
      v_candidate := 'A-01-' || CASE
        WHEN v_fast_seq < 1000 THEN lpad(v_fast_seq::text, 3, '0')
        ELSE v_fast_seq::text
      END;
      v_fast_seq := v_fast_seq + 1;

      EXIT WHEN NOT EXISTS (
        SELECT 1
        FROM public.warehouse_parts
        WHERE upper(btrim(rack_code)) = v_candidate
      );
    END LOOP;

    UPDATE public.warehouse_parts
    SET rack_code = v_candidate,
        is_dummy_rack = true,
        updated_at = now()
    WHERE part_code = v_rec.part_code;
  END LOOP;

  -- b. Backfill Slow Moving Spareparts -> A-02-001, A-02-002, ...
  FOR v_rec IN
    SELECT part_code
    FROM public.warehouse_parts
    WHERE COALESCE(item_group, 'sparepart') = 'sparepart'
      AND category = 'slow'
      AND (rack_code IS NULL OR btrim(rack_code) = '' OR btrim(rack_code) = '-')
    ORDER BY official_name ASC, part_code ASC
  LOOP
    LOOP
      v_candidate := 'A-02-' || CASE
        WHEN v_slow_seq < 1000 THEN lpad(v_slow_seq::text, 3, '0')
        ELSE v_slow_seq::text
      END;
      v_slow_seq := v_slow_seq + 1;

      EXIT WHEN NOT EXISTS (
        SELECT 1
        FROM public.warehouse_parts
        WHERE upper(btrim(rack_code)) = v_candidate
      );
    END LOOP;

    UPDATE public.warehouse_parts
    SET rack_code = v_candidate,
        is_dummy_rack = true,
        updated_at = now()
    WHERE part_code = v_rec.part_code;
  END LOOP;
END;
$$;
