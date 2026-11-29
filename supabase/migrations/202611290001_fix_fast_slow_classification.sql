-- PaP Asist: Clean Fast Moving vs Slow Moving Classification & Pure-Numeric Substitution Fix
-- Idempotent migration on public.warehouse_parts (preserves all 584 real warehouse rows).

-- 1. Correct the 24 False Positives (fast -> slow) in public.warehouse_parts
UPDATE public.warehouse_parts
SET category = 'slow',
    updated_at = now()
WHERE part_code IN (
  -- Ignition Coils (matched substring "OIL" inside "COIL")
  '30500KVB901',
  '30510K1AN01',
  '30510K93N01',
  -- Internal Engine Cam Chain Guide (matched broad "CHAIN")
  '14670035032',
  -- Metal Clutch Housings / Outer Comp Clutch (matched broad "CLUTCH")
  '22100K0JN01',
  '22100K16900',
  '22100K2FN11',
  '22100KVB900',
  '22100KVY900',
  '22110KWB931',
  -- Metal Front Brake Discs / Rotors (matched broad "BRAKE")
  '45251KTMN01',
  '45351K81N31',
  '45351K93N01',
  -- Brake Lever Brackets & Parking Brake Lock Lever (matched broad "BRAKE")
  '53172K0JN00',
  '53172K1AN00',
  '53172K25910',
  '53172K81N30',
  '53185K0JN00',
  -- Brake Springs, Rear Brake Cams, and Hydraulic Brake Hoses (matched broad "BRAKE")
  '53199KVG910',
  '43151329001',
  '43141K2FNC0',
  '43141KTM850',
  '43310K07901',
  '43310K45N01'
)
AND category <> 'slow';

-- 2. Correct the 8 False Negatives (slow -> fast) in public.warehouse_parts
UPDATE public.warehouse_parts
SET category = 'fast',
    updated_at = now()
WHERE part_code IN (
  -- Honda Genuine Brake Grease 5gr (MASTER CYL & CLPR SPCL)
  'HGB5GR',
  -- Automotive Mini & Blade Fuses
  '9820030750',
  '9820040500',
  '9820041500',
  '9820042000',
  '9820042500',
  -- Starter Motor Carbon Brush Sets
  '31201KPH881',
  '32101GW3780'
)
AND category <> 'fast';

-- Enrich HGB5GR aliases with workshop terms so mechanics can find it easily
UPDATE public.warehouse_parts
SET aliases = (
      SELECT ARRAY(
        SELECT DISTINCT unnest(
          COALESCE(aliases, ARRAY[]::text[]) ||
          ARRAY['hgb5gr', 'brake grease', 'gemuk rem', 'grease kaliper']
        )
      )
    ),
    updated_at = now()
WHERE part_code = 'HGB5GR';

-- 3. Fix the Pure-Numeric 11-Digit Substitution Row (45517166007 -> 45517166006)
UPDATE public.warehouse_parts
SET substituted_by = '45517166006',
    official_name = 'Kode Pengganti: 45517166006',
    aliases = (
      SELECT ARRAY(
        SELECT DISTINCT unnest(
          COALESCE(aliases, ARRAY[]::text[]) ||
          ARRAY['45517166007', '45517166006']
        )
      )
    ),
    updated_at = now()
WHERE part_code = '45517166007'
  AND official_name = '45517166006';
