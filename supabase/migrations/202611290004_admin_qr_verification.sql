-- PaP Asist: PC-to-Mobile QR Verification for Step 3 Mandatory Admin Onboarding
-- Idempotent migration on Supabase project cspymvmepudjexjjhrtd.

-- 1. Extend public.admin_profiles with QR session columns (keeping existing columns intact)
ALTER TABLE public.admin_profiles
  ADD COLUMN IF NOT EXISTS pending_qr_token_hash text,
  ADD COLUMN IF NOT EXISTS pending_qr_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS pending_qr_status text NOT NULL DEFAULT 'idle',
  ADD COLUMN IF NOT EXISTS pending_qr_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pending_qr_display_name text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'admin_profiles_pending_qr_status_check'
  ) THEN
    ALTER TABLE public.admin_profiles
      ADD CONSTRAINT admin_profiles_pending_qr_status_check
      CHECK (pending_qr_status IN ('idle', 'pending', 'verified', 'cancelled', 'expired'));
  END IF;
END;
$$;

-- 2. Update server-only RPC admin_complete_onboarding_profile so phone_wa is optional and all pending_qr_* columns are cleared
CREATE OR REPLACE FUNCTION public.admin_complete_onboarding_profile(
  p_user_id uuid,
  p_new_name text,
  p_new_email text,
  p_phone_wa text DEFAULT NULL,
  p_new_pin text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean_name text := trim(coalesce(p_new_name, ''));
  v_clean_email text := lower(trim(coalesce(p_new_email, '')));
  v_clean_phone text := NULLIF(trim(coalesce(p_phone_wa, '')), '');
  v_clean_pin text := trim(coalesce(p_new_pin, ''));
  v_updated public.admin_profiles%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID wajib diisi.';
  END IF;

  IF v_clean_name = '' THEN
    RAISE EXCEPTION 'Nama admin baru wajib diisi.';
  END IF;

  IF v_clean_email = '' THEN
    RAISE EXCEPTION 'Email baru wajib diisi.';
  END IF;

  IF v_clean_pin !~ '^[0-9]{12}$' THEN
    RAISE EXCEPTION 'PIN baru harus tepat 12 digit angka.';
  END IF;

  UPDATE public.admin_profiles
  SET full_name = v_clean_name,
      email = v_clean_email,
      phone_wa = COALESCE(v_clean_phone, phone_wa),
      pin_hash = extensions.crypt(v_clean_pin, extensions.gen_salt('bf')),
      must_change_credentials = false,
      onboarding_completed = true,
      onboarding_failed_attempts = 0,
      onboarding_locked_until = NULL,
      pending_new_email = NULL,
      pending_email_verified = false,
      pending_email_token_hash = NULL,
      pending_email_token_expires_at = NULL,
      pending_phone_wa = NULL,
      pending_wa_verified = false,
      pending_wa_otp_hash = NULL,
      pending_wa_otp_expires_at = NULL,
      pending_qr_token_hash = NULL,
      pending_qr_expires_at = NULL,
      pending_qr_status = 'idle',
      pending_qr_verified = false,
      pending_qr_display_name = NULL,
      updated_at = now()
  WHERE user_id = p_user_id
    AND is_active = true
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profil admin aktif tidak ditemukan.';
  END IF;

  RETURN jsonb_build_object(
    'user_id', v_updated.user_id,
    'full_name', v_updated.full_name,
    'email', v_updated.email,
    'role', v_updated.role,
    'must_change_credentials', v_updated.must_change_credentials,
    'onboarding_completed', v_updated.onboarding_completed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_complete_onboarding_profile(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_complete_onboarding_profile(uuid, text, text, text, text) TO service_role;
