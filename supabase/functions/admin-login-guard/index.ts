import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { getCorsHeaders } from '../_shared/cors.ts';

const GLOBAL_LOCK_KEY = 'global_admin_gate';
const MAX_LOGIN_ATTEMPTS = 3;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PIN_REGEX = /^[0-9]{12}$/;

const LOCKED_MESSAGE =
  'Anda telah salah memasukkan data login sebanyak 3 kali. Demi keamanan sistem gudang, akses login admin dihentikan. Silakan hubungi tim IT untuk mendapatkan akses login baru.';

interface LoginGuardRequest {
  action?: 'status' | 'attempt' | 'it_reset';
  nama?: string;
  email?: string;
  password?: string;
  pin?: string;
}

interface SecurityGateRow {
  lock_key: string;
  failed_attempts: number;
  is_locked: boolean;
  locked_at: string | null;
}

interface AdminProfileRow {
  user_id: string;
  full_name: string;
  email: string;
  role: string;
  is_active: boolean;
  must_change_credentials: boolean;
  onboarding_completed: boolean;
  pending_new_email: string | null;
  pending_email_verified: boolean;
  pending_qr_verified?: boolean;
  pending_qr_status?: string | null;
  onboarding_locked_until: string | null;
}

function jsonResponse(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...getCorsHeaders(req),
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Metode tidak didukung. Gunakan permintaan POST.' }, 405);
  }

  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim();
  const supabaseServiceKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();
  const supabaseAnonKey = (
    Deno.env.get('SUPABASE_ANON_KEY') ||
    Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ||
    supabaseServiceKey
  ).trim();

  if (!supabaseUrl || !supabaseServiceKey) {
    return jsonResponse(
      req,
      { error: 'Konfigurasi server autentikasi belum lengkap. Hubungi tim IT.' },
      500
    );
  }

  let body: LoginGuardRequest = {};
  try {
    body = (await req.json()) as LoginGuardRequest;
  } catch {
    return jsonResponse(req, { error: 'Format body JSON tidak valid.' }, 400);
  }

  const action = body.action || 'status';

  const serviceClient = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false },
  });

  const { data: existingGate } = await serviceClient
    .from('admin_login_security')
    .select('lock_key, failed_attempts, is_locked, locked_at')
    .eq('lock_key', GLOBAL_LOCK_KEY)
    .maybeSingle();

  let gate: SecurityGateRow = (existingGate as SecurityGateRow | null) ?? {
    lock_key: GLOBAL_LOCK_KEY,
    failed_attempts: 0,
    is_locked: false,
    locked_at: null,
  };

  if (!existingGate) {
    await serviceClient.from('admin_login_security').upsert(
      {
        lock_key: GLOBAL_LOCK_KEY,
        failed_attempts: 0,
        is_locked: false,
      },
      { onConflict: 'lock_key' }
    );
  }

  if (action !== 'it_reset' && (gate.is_locked || gate.failed_attempts >= MAX_LOGIN_ATTEMPTS)) {
    return jsonResponse(req, {
      ok: false,
      locked: true,
      failedAttempts: MAX_LOGIN_ATTEMPTS,
      remainingAttempts: 0,
      message: LOCKED_MESSAGE,
    });
  }

  if (action === 'status') {
    return jsonResponse(req, {
      ok: true,
      locked: false,
      failedAttempts: gate.failed_attempts,
      remainingAttempts: Math.max(0, MAX_LOGIN_ATTEMPTS - gate.failed_attempts),
    });
  }

  const recordFailedAttempt = async (reason: string) => {
    const nextFailed = Math.min(MAX_LOGIN_ATTEMPTS, (gate.failed_attempts || 0) + 1);
    const nowLocked = nextFailed >= MAX_LOGIN_ATTEMPTS;
    const nowIso = new Date().toISOString();

    await serviceClient
      .from('admin_login_security')
      .update({
        failed_attempts: nextFailed,
        is_locked: nowLocked,
        locked_at: nowLocked ? nowIso : null,
        last_attempt_at: nowIso,
        last_failure_reason: reason,
        updated_at: nowIso,
      })
      .eq('lock_key', GLOBAL_LOCK_KEY);

    gate = {
      ...gate,
      failed_attempts: nextFailed,
      is_locked: nowLocked,
      locked_at: nowLocked ? nowIso : null,
    };

    const remaining = Math.max(0, MAX_LOGIN_ATTEMPTS - nextFailed);
    return jsonResponse(req, {
      ok: false,
      locked: nowLocked,
      failedAttempts: nextFailed,
      remainingAttempts: remaining,
      message: nowLocked
        ? LOCKED_MESSAGE
        : `${reason} Sisa percobaan login: ${remaining} kali.`,
    });
  };

  const rawNama = typeof body.nama === 'string' ? body.nama.trim() : '';
  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const rawPassword = typeof body.password === 'string' ? body.password : '';
  const rawPin = typeof body.pin === 'string' ? body.pin.trim() : '';

  if (!rawNama || !EMAIL_REGEX.test(rawEmail) || !rawPassword || !PIN_REGEX.test(rawPin)) {
    return await recordFailedAttempt('Data login admin tidak lengkap atau tidak sesuai.');
  }

  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false },
  });

  const { data: authData, error: authError } = await authClient.auth.signInWithPassword({
    email: rawEmail,
    password: rawPassword,
  });

  if (authError || !authData?.user || !authData?.session) {
    return await recordFailedAttempt('Nama, email, password, atau PIN 12 angka tidak sesuai.');
  }

  const user = authData.user;

  const { data: profileData, error: profileErr } = await serviceClient
    .from('admin_profiles')
    .select(
      'user_id, full_name, email, role, is_active, must_change_credentials, onboarding_completed, pending_new_email, pending_email_verified, pending_qr_verified, pending_qr_status, onboarding_locked_until'
    )
    .eq('user_id', user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (profileErr || !profileData) {
    await authClient.auth.signOut().catch(() => {});
    return await recordFailedAttempt('Akun ini tidak terdaftar sebagai admin gudang aktif.');
  }

  const profile = profileData as AdminProfileRow;
  const expectedName = (profile.full_name || 'Pap Admin Asist').trim();
  const isDefaultEmail = profile.email.trim().toLowerCase() === 'adminpapasist@papasist.com';

  const nameMatches = isDefaultEmail
    ? rawNama === 'Pap Admin Asist' || rawNama.toLowerCase() === expectedName.toLowerCase()
    : rawNama.toLowerCase() === expectedName.toLowerCase();

  if (!nameMatches) {
    await authClient.auth.signOut().catch(() => {});
    return await recordFailedAttempt('Nama, email, password, atau PIN 12 angka tidak sesuai.');
  }

  const { data: pinVerified, error: pinErr } = await serviceClient.rpc(
    'verify_admin_pin_for_user',
    {
      p_user_id: user.id,
      p_pin: rawPin,
    }
  );

  if (pinErr || pinVerified !== true) {
    await authClient.auth.signOut().catch(() => {});
    return await recordFailedAttempt('Nama, email, password, atau PIN 12 angka tidak sesuai.');
  }

  const nowIso = new Date().toISOString();
  await serviceClient
    .from('admin_login_security')
    .update({
      failed_attempts: 0,
      is_locked: false,
      locked_at: null,
      last_attempt_at: nowIso,
      last_failure_reason: null,
      updated_at: nowIso,
    })
    .eq('lock_key', GLOBAL_LOCK_KEY);
  await serviceClient.rpc('it_reset_admin_lockout');

  if (action === 'it_reset') {
    await serviceClient.auth.signOut().catch(() => {});
    await serviceClient
      .from('admin_profiles')
      .update({
        onboarding_failed_attempts: 0,
        onboarding_locked_until: null,
        pending_new_email: null,
        pending_email_verified: false,
        pending_email_token_hash: null,
        pending_email_token_expires_at: null,
        pending_phone_wa: null,
        pending_wa_verified: false,
        pending_wa_otp_hash: null,
        pending_wa_otp_expires_at: null,
        pending_qr_token_hash: null,
        pending_qr_expires_at: null,
        pending_qr_status: 'idle',
        pending_qr_verified: false,
        pending_qr_display_name: null,
        updated_at: nowIso,
      })
      .eq('user_id', user.id);

    return jsonResponse(req, {
      ok: true,
      locked: false,
      failedAttempts: 0,
      remainingAttempts: MAX_LOGIN_ATTEMPTS,
      message: 'Kunci login admin dan status onboarding berhasil direset oleh tim IT.',
    });
  }

  const requiresOnboarding =
    Boolean(profile.must_change_credentials) ||
    !profile.onboarding_completed ||
    isDefaultEmail;

  return jsonResponse(req, {
    ok: true,
    locked: false,
    failedAttempts: 0,
    remainingAttempts: MAX_LOGIN_ATTEMPTS,
    requiresOnboarding,
    session: {
      accessToken: authData.session.access_token,
      refreshToken: authData.session.refresh_token,
      userId: user.id,
    },
    profile: {
      userId: user.id,
      nama: profile.full_name,
      email: profile.email,
      role: profile.role,
      mustChangeCredentials: requiresOnboarding,
      onboardingCompleted: Boolean(profile.onboarding_completed),
      pendingNewEmail: profile.pending_new_email,
      pendingEmailVerified: Boolean(profile.pending_email_verified),
      pendingQrVerified: Boolean(profile.pending_qr_verified),
      onboardingLockedUntil: profile.onboarding_locked_until,
    },
  });
});
