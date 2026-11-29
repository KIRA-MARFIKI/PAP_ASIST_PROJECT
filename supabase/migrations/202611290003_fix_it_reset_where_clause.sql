-- Fix public.it_reset_admin_lockout() to include explicit WHERE clause for pg_safeupdate compatibility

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
      updated_at = now()
  WHERE lock_key IS NOT NULL;

  RETURN jsonb_build_object(
    'ok', true,
    'message', 'Kunci login admin berhasil direset oleh tim IT.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.it_reset_admin_lockout() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.it_reset_admin_lockout() TO postgres, service_role;
