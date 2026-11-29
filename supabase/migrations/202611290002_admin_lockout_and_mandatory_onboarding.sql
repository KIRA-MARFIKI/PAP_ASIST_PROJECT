-- PaP Asist: Server-Side 3x Login Lockout, Mandatory 4-Step Admin Onboarding, Email Verification & WhatsApp OTP
-- Idempotent migration on Supabase project cspymvmepudjexjjhrtd.

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- 1. Extend public.admin_profiles with mandatory onboarding, email verification, WA OTP, and 3x onboarding lockout columns
ALTER TABLE public.admin_profiles
  ADD COLUMN IF NOT EXISTS phone_wa text,
  ADD COLUMN IF NOT EXISTS must_change_credentials boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS onboarding_completed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS onboarding_failed_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS onboarding_locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS pending_new_email text,
  ADD COLUMN IF NOT EXISTS pending_email_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pending_email_token_hash text,
  ADD COLUMN IF NOT EXISTS pending_email_token_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS pending_phone_wa text,
  ADD COLUMN IF NOT EXISTS pending_wa_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pending_wa_otp_hash text,
  ADD COLUMN IF NOT EXISTS pending_wa_otp_expires_at timestamptz;

-- Update default admin profile ('adminpapasist@papasist.com') to 'Pap Admin Asist' and require mandatory onboarding
UPDATE public.admin_profiles
SET full_name = 'Pap Admin Asist',
    must_change_credentials = true,
    onboarding_completed = false,
    updated_at = now()
WHERE lower(email) = 'adminpapasist@papasist.com';

UPDATE auth.users
SET raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('full_name', 'Pap Admin Asist'),
    updated_at = now()
WHERE lower(email) = 'adminpapasist@papasist.com';

-- 2. Create Server-Side Login Lockout Table public.admin_login_security
CREATE TABLE IF NOT EXISTS public.admin_login_security (
  lock_key text PRIMARY KEY,
  failed_attempts integer NOT NULL DEFAULT 0,
  is_locked boolean NOT NULL DEFAULT false,
  locked_at timestamptz,
  last_attempt_at timestamptz,
  last_failure_reason text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_login_security ENABLE ROW LEVEL SECURITY;

-- Deny all direct anon/authenticated access; managed strictly via service_role in Edge Functions
REVOKE ALL ON TABLE public.admin_login_security FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_login_security TO service_role;

INSERT INTO public.admin_login_security (lock_key, failed_attempts, is_locked)
VALUES ('global_admin_gate', 0, false)
ON CONFLICT (lock_key) DO NOTHING;

-- 3. Safe SQL Helper for IT Team to Reset Admin Login Lockout in Supabase SQL Editor
CREATE OR REPLACE FUNCTION public.it_reset_admin_lockout()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.admin_login_security
  SET failed_attempts = 0,
      is_locked = false,
      locked_at = NULL,
      last_failure_reason = NULL,
      updated_at = now();

  RETURN jsonb_build_object(
    'ok', true,
    'message', 'Kunci login admin berhasil direset oleh tim IT.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.it_reset_admin_lockout() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.it_reset_admin_lockout() TO postgres, service_role;

-- 4. Update verify_admin_pin so it validates against the profile's actual full_name (default 'Pap Admin Asist' or onboarded custom name)
CREATE OR REPLACE FUNCTION public.verify_admin_pin(
  p_pin text,
  p_full_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_clean_name text := trim(coalesce(p_full_name, ''));
  v_profile public.admin_profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'verified', false,
      'reason', 'Sesi autentikasi tidak ditemukan.',
      'full_name', NULL,
      'email', NULL,
      'role', NULL
    );
  END IF;

  IF p_pin IS NULL OR p_pin !~ '^[0-9]{12}$' THEN
    RETURN jsonb_build_object(
      'verified', false,
      'reason', 'PIN harus tepat 12 digit angka.',
      'full_name', NULL,
      'email', NULL,
      'role', NULL
    );
  END IF;

  SELECT *
  INTO v_profile
  FROM public.admin_profiles
  WHERE user_id = v_uid
    AND is_active = true;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'verified', false,
      'reason', 'Akun ini tidak terdaftar sebagai admin gudang aktif.',
      'full_name', NULL,
      'email', NULL,
      'role', NULL
    );
  END IF;

  IF lower(trim(v_profile.full_name)) <> lower(v_clean_name) THEN
    RETURN jsonb_build_object(
      'verified', false,
      'reason', 'Nama admin tidak sesuai dengan profil terdaftar.',
      'full_name', NULL,
      'email', NULL,
      'role', NULL
    );
  END IF;

  IF v_profile.pin_hash = extensions.crypt(p_pin, v_profile.pin_hash) THEN
    RETURN jsonb_build_object(
      'verified', true,
      'reason', NULL,
      'full_name', v_profile.full_name,
      'email', v_profile.email,
      'role', v_profile.role
    );
  END IF;

  RETURN jsonb_build_object(
    'verified', false,
    'reason', 'PIN 12 digit tidak sesuai.',
    'full_name', NULL,
    'email', NULL,
    'role', NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_admin_pin(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_admin_pin(text, text) TO authenticated, service_role;

-- 5. Server-only RPC to atomically complete mandatory onboarding and hash the new 12-digit PIN with pgcrypto
CREATE OR REPLACE FUNCTION public.admin_complete_onboarding_profile(
  p_user_id uuid,
  p_new_name text,
  p_new_email text,
  p_phone_wa text,
  p_new_pin text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean_name text := trim(coalesce(p_new_name, ''));
  v_clean_email text := lower(trim(coalesce(p_new_email, '')));
  v_clean_phone text := trim(coalesce(p_phone_wa, ''));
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
      phone_wa = v_clean_phone,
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
    'phone_wa', v_updated.phone_wa,
    'role', v_updated.role,
    'must_change_credentials', v_updated.must_change_credentials,
    'onboarding_completed', v_updated.onboarding_completed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_complete_onboarding_profile(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_complete_onboarding_profile(uuid, text, text, text, text) TO service_role;
