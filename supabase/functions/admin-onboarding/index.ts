import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import nodemailer from 'npm:nodemailer@6.9.16';
import { getCorsHeaders } from '../_shared/cors.ts';

const MAX_ONBOARDING_FAILURES = 3;
const COOLDOWN_SECONDS = 60;
const EMAIL_TOKEN_TTL_MS = 15 * 60 * 1000;
const QR_SESSION_TTL_SECONDS = 120;
const QR_SESSION_TTL_MS = QR_SESSION_TTL_SECONDS * 1000;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PIN_REGEX = /^[0-9]{12}$/;

type QrSessionStatus = 'idle' | 'pending' | 'verified' | 'cancelled' | 'expired';

interface OnboardingRequest {
  action?:
    | 'status'
    | 'send_email_verification'
    | 'confirm_email_verification'
    | 'check_email_status'
    | 'validate_step2'
    | 'create_qr_session'
    | 'check_qr_status'
    | 'inspect_qr_session'
    | 'resolve_qr_session'
    | 'verify_old_pin'
    | 'complete_onboarding';
  token?: string;
  decision?: 'verify' | 'cancel';
  currentEmail?: string;
  newEmail?: string;
  appOrigin?: string;
  displayName?: string;
  newName?: string;
  newPassword?: string;
  oldPin?: string;
  newPin?: string;
}

interface AdminProfileOnboardingRow {
  user_id: string;
  full_name: string;
  email: string;
  role: string;
  is_active: boolean;
  must_change_credentials: boolean;
  onboarding_completed: boolean;
  onboarding_failed_attempts: number;
  onboarding_locked_until: string | null;
  pending_new_email: string | null;
  pending_email_verified: boolean;
  pending_email_token_hash: string | null;
  pending_email_token_expires_at: string | null;
  pending_qr_token_hash: string | null;
  pending_qr_expires_at: string | null;
  pending_qr_status: QrSessionStatus;
  pending_qr_verified: boolean;
  pending_qr_display_name: string | null;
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

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function generateSecureHexToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function isStrongNewPassword(password: string): boolean {
  if (password.length < 8) return false;
  if (password === 'admin123!@#') return false;
  if (!/[A-Z]/.test(password)) return false;
  if (!/[a-z]/.test(password)) return false;
  if (!/[0-9]/.test(password)) return false;
  return true;
}

function isValidNewAdminName(name: string): boolean {
  const cleaned = name.trim();
  if (cleaned.length < 3) return false;
  const lower = cleaned.toLowerCase();
  if (lower === 'pap admin asist' || lower === 'pap asist admin') return false;
  return true;
}

async function deliverVerificationEmail(
  newEmail: string,
  verifyUrl: string,
  accessToken: string,
  supabaseUrl: string,
  supabaseAnonKey: string
): Promise<{ sent: boolean; provider: string; errorDetail?: string }> {
  const emailSubject = 'Verifikasi Email Baru Admin PaP Asist';
  const emailText = [
    'Halo Admin PaP Asist,',
    '',
    'Klik tautan berikut untuk memverifikasi email baru akun Admin Gudang PaP Asist Anda (berlaku 15 menit):',
    verifyUrl,
    '',
    'Jika Anda tidak merasa melakukan perubahan ini, abaikan pesan ini.',
  ].join('\n');

  const emailHtml = `<div style="font-family:'Plus Jakarta Sans',sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #E4E4E7;border-radius:8px;background:#FFFFFF;">
    <h2 style="color:#18181B;margin-top:0;font-size:18px;">Verifikasi Email Baru Admin PaP Asist</h2>
    <p style="color:#3F3F46;font-size:14px;line-height:1.6;">Klik tombol di bawah ini untuk memverifikasi alamat email baru akun Admin Gudang PaP Asist Anda (berlaku 15 menit):</p>
    <p style="margin:24px 0;">
      <a href="${verifyUrl}" style="display:inline-block;background:#CC0000;color:#FFFFFF;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:8px;font-size:14px;">Verifikasi Email Baru</a>
    </p>
    <p style="color:#71717A;font-size:12px;line-height:1.5;word-break:break-all;">Atau salin dan buka tautan ini di browser Anda:<br/>${verifyUrl}</p>
  </div>`;

  // Tier 1: Resend API
  const resendApiKey = (Deno.env.get('RESEND_API_KEY') || '').trim();
  const resendFrom = (
    Deno.env.get('RESEND_FROM_EMAIL') || 'PaP Asist <onboarding@resend.dev>'
  ).trim();

  if (resendApiKey) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: resendFrom,
          to: [newEmail],
          subject: emailSubject,
          text: emailText,
          html: emailHtml,
        }),
      });
      if (res.ok) {
        return { sent: true, provider: 'resend' };
      }
      const errText = await res.text();
      return { sent: false, provider: 'resend', errorDetail: errText };
    } catch (err) {
      return {
        sent: false,
        provider: 'resend',
        errorDetail: err instanceof Error ? err.message : 'Koneksi Resend gagal',
      };
    }
  }

  // Tier 2: Direct Gmail / Custom SMTP via npm:nodemailer
  const smtpHost = (Deno.env.get('SMTP_HOST') || '').trim();
  const smtpUser = (Deno.env.get('SMTP_USER') || '').trim();
  const smtpPass = (Deno.env.get('SMTP_PASS') || '').trim().replace(/\s+/g, '');
  const smtpPort = Number((Deno.env.get('SMTP_PORT') || '587').trim()) || 587;
  const smtpFromName = (Deno.env.get('SMTP_FROM_NAME') || 'PaP Asist').trim();
  const smtpFromEmail = (Deno.env.get('SMTP_FROM_EMAIL') || smtpUser).trim();

  if (smtpHost && smtpUser && smtpPass) {
    try {
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port: smtpPort,
        secure: smtpPort === 465,
        auth: {
          user: smtpUser,
          pass: smtpPass,
        },
      });

      await transporter.sendMail({
        from: `"${smtpFromName}" <${smtpFromEmail}>`,
        to: newEmail,
        subject: emailSubject,
        text: emailText,
        html: emailHtml,
      });

      return { sent: true, provider: 'smtp' };
    } catch (err) {
      return {
        sent: false,
        provider: 'smtp',
        errorDetail: err instanceof Error ? err.message : 'Koneksi SMTP gagal',
      };
    }
  }

  // Optional SMTP Webhook if configured
  const smtpWebhookUrl = (Deno.env.get('SMTP_WEBHOOK_URL') || '').trim();
  if (smtpWebhookUrl) {
    try {
      const res = await fetch(smtpWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: newEmail,
          subject: emailSubject,
          verifyUrl,
          text: emailText,
          html: emailHtml,
        }),
      });
      if (res.ok) {
        return { sent: true, provider: 'smtp_webhook' };
      }
      return { sent: false, provider: 'smtp_webhook', errorDetail: await res.text() };
    } catch (err) {
      return {
        sent: false,
        provider: 'smtp_webhook',
        errorDetail: err instanceof Error ? err.message : 'Koneksi webhook email gagal',
      };
    }
  }

  // Tier 3: Authenticated Supabase GoTrue User REST fallback
  if (
    accessToken &&
    supabaseUrl &&
    supabaseAnonKey &&
    !newEmail.endsWith('@papasist.com') &&
    Deno.env.get('ENABLE_GOTRUE_EMAIL_FALLBACK') === 'true'
  ) {
    try {
      const gotrueRes = await fetch(
        `${supabaseUrl}/auth/v1/user?redirect_to=${encodeURIComponent(verifyUrl)}`,
        {
          method: 'PUT',
          headers: {
            apikey: supabaseAnonKey,
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ email: newEmail }),
        }
      );

      if (gotrueRes.ok) {
        return { sent: true, provider: 'supabase_auth_rest' };
      }
    } catch {}
  }

  return {
    sent: false,
    provider: 'unconfigured',
    errorDetail:
      'Kredensial pengiriman email belum dipasang di Supabase Secrets (pasang SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS untuk Gmail SMTP atau RESEND_API_KEY)',
  };
}

async function recordOnboardingFailure(
  serviceClient: SupabaseClient,
  profile: AdminProfileOnboardingRow,
  reason: string
): Promise<Record<string, unknown>> {
  const nextFailures = (profile.onboarding_failed_attempts || 0) + 1;
  const nowIso = new Date().toISOString();

  if (nextFailures >= MAX_ONBOARDING_FAILURES) {
    const lockedUntil = new Date(Date.now() + COOLDOWN_SECONDS * 1000).toISOString();
    await serviceClient
      .from('admin_profiles')
      .update({
        onboarding_failed_attempts: 0,
        onboarding_locked_until: lockedUntil,
        pending_new_email: null,
        pending_email_verified: false,
        pending_email_token_hash: null,
        pending_email_token_expires_at: null,
        pending_qr_token_hash: null,
        pending_qr_expires_at: null,
        pending_qr_status: 'idle',
        pending_qr_verified: false,
        pending_qr_display_name: null,
        updated_at: nowIso,
      })
      .eq('user_id', profile.user_id);

    return {
      ok: false,
      onboardingLocked: true,
      cooldownSeconds: COOLDOWN_SECONDS,
      resetToStep: 1,
      showTutorial: true,
      failedAttempts: MAX_ONBOARDING_FAILURES,
      remainingAttempts: 0,
      message: `${reason} Anda telah melakukan 3 kali kesalahan berturut-turut. Pendaftaran dikunci selama 60 detik dan diulang dari Langkah 1.`,
    };
  }

  await serviceClient
    .from('admin_profiles')
    .update({
      onboarding_failed_attempts: nextFailures,
      updated_at: nowIso,
    })
    .eq('user_id', profile.user_id);

  const remaining = MAX_ONBOARDING_FAILURES - nextFailures;
  return {
    ok: false,
    onboardingLocked: false,
    failedAttempts: nextFailures,
    remainingAttempts: remaining,
    message: `${reason} (Sisa percobaan sebelum reset: ${remaining} kali).`,
  };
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
    return jsonResponse(req, { error: 'Konfigurasi server belum lengkap.' }, 500);
  }

  let body: OnboardingRequest = {};
  try {
    body = (await req.json()) as OnboardingRequest;
  } catch {
    return jsonResponse(req, { error: 'Format body JSON tidak valid.' }, 400);
  }

  const action = body.action || 'status';
  const serviceClient = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false },
  });

  // Public Action 1: confirm_email_verification (when admin clicks link in Gmail)
  if (action === 'confirm_email_verification') {
    const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
    if (!rawToken || rawToken.length < 16) {
      return jsonResponse(
        req,
        {
          ok: false,
          message: 'Token verifikasi email tidak valid.',
        },
        400
      );
    }

    const tokenHash = await sha256Hex(rawToken);
    const { data: matchRow } = await serviceClient
      .from('admin_profiles')
      .select('user_id, pending_new_email, pending_email_token_expires_at, is_active')
      .eq('pending_email_token_hash', tokenHash)
      .eq('is_active', true)
      .maybeSingle();

    if (!matchRow || !matchRow.pending_new_email) {
      return jsonResponse(
        req,
        {
          ok: false,
          message:
            'Tautan verifikasi email tidak ditemukan atau sudah digunakan. Silakan kembali ke tab PaP Asist.',
        },
        400
      );
    }

    const expiresMs = matchRow.pending_email_token_expires_at
      ? new Date(matchRow.pending_email_token_expires_at).getTime()
      : 0;
    if (expiresMs <= Date.now()) {
      return jsonResponse(
        req,
        {
          ok: false,
          message:
            'Tautan verifikasi email sudah kedaluwarsa (lebih dari 15 menit). Silakan kirim ulang link verifikasi.',
        },
        400
      );
    }

    await serviceClient
      .from('admin_profiles')
      .update({
        pending_email_verified: true,
        pending_email_token_hash: null,
        pending_email_token_expires_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', matchRow.user_id);

    return jsonResponse(req, {
      ok: true,
      verifiedEmail: matchRow.pending_new_email,
      message: `Email ${matchRow.pending_new_email} berhasil diverifikasi. Tutup tab ini dan kembali ke tab PaP Asist untuk melanjutkan ke langkah berikutnya.`,
    });
  }

  // Public Action 2: inspect_qr_session (when admin scans QR on phone)
  if (action === 'inspect_qr_session') {
    const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
    if (!rawToken || rawToken.length < 16) {
      return jsonResponse(req, {
        ok: false,
        status: 'invalid',
        message: 'Kode QR tidak valid atau sudah digunakan.',
      });
    }

    const tokenHash = await sha256Hex(rawToken);
    const { data: matchRow } = await serviceClient
      .from('admin_profiles')
      .select(
        'user_id, full_name, email, pending_new_email, pending_qr_display_name, pending_qr_expires_at, pending_qr_status, is_active'
      )
      .eq('pending_qr_token_hash', tokenHash)
      .eq('is_active', true)
      .maybeSingle();

    if (!matchRow || matchRow.pending_qr_status !== 'pending') {
      return jsonResponse(req, {
        ok: false,
        status: 'invalid',
        message: 'Kode QR tidak valid atau sudah digunakan.',
      });
    }

    const expiresMs = matchRow.pending_qr_expires_at
      ? new Date(matchRow.pending_qr_expires_at).getTime()
      : 0;
    if (expiresMs <= Date.now()) {
      await serviceClient
        .from('admin_profiles')
        .update({
          pending_qr_status: 'expired',
          pending_qr_token_hash: null,
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', matchRow.user_id);

      return jsonResponse(req, {
        ok: false,
        status: 'expired',
        message: 'Kode QR sudah kedaluwarsa. Buat QR baru di layar utama.',
      });
    }

    return jsonResponse(req, {
      ok: true,
      status: 'pending',
      adminName: matchRow.pending_qr_display_name || matchRow.full_name,
      adminEmail: matchRow.pending_new_email || matchRow.email,
      expiresAt: matchRow.pending_qr_expires_at,
    });
  }

  // Public Action 3: resolve_qr_session (one-time mobile decision: 'verify' | 'cancel')
  if (action === 'resolve_qr_session') {
    const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
    const decision = body.decision;

    if (!rawToken || rawToken.length < 16 || (decision !== 'verify' && decision !== 'cancel')) {
      return jsonResponse(
        req,
        {
          ok: false,
          status: 'invalid',
          message: 'Permintaan verifikasi QR tidak valid.',
        },
        400
      );
    }

    const tokenHash = await sha256Hex(rawToken);
    const { data: matchRow } = await serviceClient
      .from('admin_profiles')
      .select('user_id, pending_qr_expires_at, pending_qr_status, is_active')
      .eq('pending_qr_token_hash', tokenHash)
      .eq('is_active', true)
      .maybeSingle();

    if (!matchRow || matchRow.pending_qr_status !== 'pending') {
      return jsonResponse(req, {
        ok: false,
        status: 'invalid',
        message: 'Kode QR tidak valid atau sudah digunakan.',
      });
    }

    const expiresMs = matchRow.pending_qr_expires_at
      ? new Date(matchRow.pending_qr_expires_at).getTime()
      : 0;
    if (expiresMs <= Date.now()) {
      await serviceClient
        .from('admin_profiles')
        .update({
          pending_qr_status: 'expired',
          pending_qr_token_hash: null,
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', matchRow.user_id);

      return jsonResponse(req, {
        ok: false,
        status: 'expired',
        message: 'Kode QR sudah kedaluwarsa. Buat QR baru di layar utama.',
      });
    }

    const nowIso = new Date().toISOString();

    if (decision === 'verify') {
      await serviceClient
        .from('admin_profiles')
        .update({
          pending_qr_token_hash: null,
          pending_qr_status: 'verified',
          pending_qr_verified: true,
          updated_at: nowIso,
        })
        .eq('user_id', matchRow.user_id);

      return jsonResponse(req, {
        ok: true,
        status: 'verified',
      });
    }

    // decision === 'cancel': abort entire onboarding session and reset all pending fields
    await serviceClient
      .from('admin_profiles')
      .update({
        pending_new_email: null,
        pending_email_verified: false,
        pending_email_token_hash: null,
        pending_email_token_expires_at: null,
        pending_qr_token_hash: null,
        pending_qr_expires_at: null,
        pending_qr_display_name: null,
        pending_qr_verified: false,
        pending_qr_status: 'cancelled',
        updated_at: nowIso,
      })
      .eq('user_id', matchRow.user_id);

    return jsonResponse(req, {
      ok: true,
      status: 'cancelled',
    });
  }

  // All remaining actions require an authenticated admin Bearer token
  const authHeader = req.headers.get('Authorization') || '';
  const accessToken = authHeader.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || '';
  if (!accessToken) {
    return jsonResponse(
      req,
      { error: 'Sesi login admin tidak ditemukan. Silakan masuk ulang.' },
      401
    );
  }

  const { data: userData, error: userErr } = await serviceClient.auth.getUser(accessToken);
  if (userErr || !userData?.user) {
    return jsonResponse(
      req,
      { error: 'Sesi login admin sudah berakhir. Silakan masuk ulang.' },
      401
    );
  }

  const { data: profileData, error: profileErr } = await serviceClient
    .from('admin_profiles')
    .select(
      'user_id, full_name, email, role, is_active, must_change_credentials, onboarding_completed, onboarding_failed_attempts, onboarding_locked_until, pending_new_email, pending_email_verified, pending_email_token_hash, pending_email_token_expires_at, pending_qr_token_hash, pending_qr_expires_at, pending_qr_status, pending_qr_verified, pending_qr_display_name'
    )
    .eq('user_id', userData.user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (profileErr || !profileData) {
    return jsonResponse(
      req,
      { error: 'Akses ditolak. Profil admin gudang tidak ditemukan.' },
      403
    );
  }

  const profile = profileData as AdminProfileOnboardingRow;

  if (profile.onboarding_locked_until) {
    const lockedUntilMs = new Date(profile.onboarding_locked_until).getTime();
    if (lockedUntilMs > Date.now()) {
      const remainingSeconds = Math.max(1, Math.ceil((lockedUntilMs - Date.now()) / 1000));
      return jsonResponse(req, {
        ok: false,
        onboardingLocked: true,
        cooldownSeconds: remainingSeconds,
        resetToStep: 1,
        showTutorial: true,
        failedAttempts: MAX_ONBOARDING_FAILURES,
        remainingAttempts: 0,
        message: `Pendaftaran dikunci sementara. Silakan tunggu ${remainingSeconds} detik lalu ulangi dari Langkah 1.`,
      });
    }
  }

  if (action === 'status' || action === 'check_email_status') {
    return jsonResponse(req, {
      ok: true,
      onboardingLocked: false,
      cooldownSeconds: 0,
      currentEmail: profile.email,
      pendingNewEmail: profile.pending_new_email,
      emailVerified: Boolean(profile.pending_email_verified),
      qrStatus: profile.pending_qr_status || 'idle',
      qrVerified: Boolean(profile.pending_qr_verified),
      onboardingLockedUntil: profile.onboarding_locked_until,
      failedAttempts: profile.onboarding_failed_attempts || 0,
      remainingAttempts: Math.max(
        0,
        MAX_ONBOARDING_FAILURES - (profile.onboarding_failed_attempts || 0)
      ),
    });
  }

  if (action === 'send_email_verification') {
    const currentEmail =
      typeof body.currentEmail === 'string' ? body.currentEmail.trim().toLowerCase() : '';
    const newEmail =
      typeof body.newEmail === 'string' ? body.newEmail.trim().toLowerCase() : '';
    const rawOrigin =
      typeof body.appOrigin === 'string' && body.appOrigin.trim().startsWith('http')
        ? body.appOrigin.trim().replace(/\/+$/, '')
        : (req.headers.get('Origin') || 'https://pap-asist-project.pap-asist.workers.dev').replace(
            /\/+$/,
            ''
          );

    if (currentEmail !== profile.email.trim().toLowerCase()) {
      const failBody = await recordOnboardingFailure(
        serviceClient,
        profile,
        'Email awal tidak sesuai dengan email default akun saat ini.'
      );
      return jsonResponse(req, failBody);
    }

    if (
      !EMAIL_REGEX.test(newEmail) ||
      newEmail === 'adminpapasist@papasist.com' ||
      newEmail === currentEmail
    ) {
      const failBody = await recordOnboardingFailure(
        serviceClient,
        profile,
        'Email baru wajib berformat valid dan berbeda dari email default.'
      );
      return jsonResponse(req, failBody);
    }

    const token = generateSecureHexToken(24);
    const tokenHash = await sha256Hex(token);
    const expiresAt = new Date(Date.now() + EMAIL_TOKEN_TTL_MS).toISOString();
    const verifyUrl = `${rawOrigin}/?verify_admin_email=${encodeURIComponent(token)}`;

    await serviceClient
      .from('admin_profiles')
      .update({
        pending_new_email: newEmail,
        pending_email_verified: false,
        pending_email_token_hash: tokenHash,
        pending_email_token_expires_at: expiresAt,
        pending_qr_status: 'idle',
        pending_qr_verified: false,
        pending_qr_token_hash: null,
        pending_qr_expires_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', profile.user_id);

    const delivery = await deliverVerificationEmail(
      newEmail,
      verifyUrl,
      accessToken,
      supabaseUrl,
      supabaseAnonKey
    );

    if (!delivery.sent) {
      return jsonResponse(
        req,
        {
          ok: false,
          configError: true,
          message: `Gagal mengirim email verifikasi ke ${newEmail} (${delivery.errorDetail || 'SMTP / Resend belum dikonfigurasi'}). Pasang secret RESEND_API_KEY atau aktifkan custom SMTP di Supabase Auth.`,
        },
        503
      );
    }

    return jsonResponse(req, {
      ok: true,
      pendingNewEmail: newEmail,
      emailVerified: false,
      provider: delivery.provider,
      message: `Link verifikasi telah dikirim ke ${newEmail}. Buka kotak masuk email Anda dan klik tautan verifikasi untuk melanjutkan.`,
    });
  }

  if (action === 'validate_step2') {
    if (!profile.pending_email_verified || !profile.pending_new_email) {
      return jsonResponse(
        req,
        {
          ok: false,
          message: 'Selesaikan verifikasi email baru pada Langkah 1 terlebih dahulu.',
        },
        400
      );
    }

    const newName = typeof body.newName === 'string' ? body.newName.trim() : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    if (!isValidNewAdminName(newName)) {
      const failBody = await recordOnboardingFailure(
        serviceClient,
        profile,
        'Nama admin baru minimal 3 karakter dan wajib berbeda dari nama default.'
      );
      return jsonResponse(req, failBody);
    }

    if (!isStrongNewPassword(newPassword)) {
      const failBody = await recordOnboardingFailure(
        serviceClient,
        profile,
        'Password baru wajib minimal 8 karakter, memuat huruf besar, huruf kecil, dan angka, serta berbeda dari password default.'
      );
      return jsonResponse(req, failBody);
    }

    return jsonResponse(req, {
      ok: true,
      message: 'Nama dan password baru memenuhi syarat.',
    });
  }

  if (action === 'create_qr_session') {
    if (!profile.pending_email_verified || !profile.pending_new_email) {
      return jsonResponse(
        req,
        {
          ok: false,
          message: 'Verifikasi email baru pada Langkah 1 wajib diselesaikan terlebih dahulu.',
        },
        400
      );
    }

    const rawOrigin =
      typeof body.appOrigin === 'string' && body.appOrigin.trim().startsWith('http')
        ? body.appOrigin.trim().replace(/\/+$/, '')
        : (req.headers.get('Origin') || 'https://pap-asist-project.pap-asist.workers.dev').replace(
            /\/+$/,
            ''
          );
    const displayName =
      typeof body.displayName === 'string' && body.displayName.trim()
        ? body.displayName.trim()
        : profile.full_name;

    const qrToken = generateSecureHexToken(32);
    const qrTokenHash = await sha256Hex(qrToken);
    const expiresAt = new Date(Date.now() + QR_SESSION_TTL_MS).toISOString();
    const qrUrl = `${rawOrigin}/?verify_admin_qr=${encodeURIComponent(qrToken)}`;

    await serviceClient
      .from('admin_profiles')
      .update({
        pending_qr_token_hash: qrTokenHash,
        pending_qr_expires_at: expiresAt,
        pending_qr_status: 'pending',
        pending_qr_verified: false,
        pending_qr_display_name: displayName,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', profile.user_id);

    return jsonResponse(req, {
      ok: true,
      qrUrl,
      expiresAt,
      expiresInSeconds: QR_SESSION_TTL_SECONDS,
      status: 'pending',
    });
  }

  if (action === 'check_qr_status') {
    let currentStatus: QrSessionStatus = profile.pending_qr_status || 'idle';
    const expiresMs = profile.pending_qr_expires_at
      ? new Date(profile.pending_qr_expires_at).getTime()
      : 0;

    if (currentStatus === 'pending' && expiresMs > 0 && expiresMs <= Date.now()) {
      currentStatus = 'expired';
      await serviceClient
        .from('admin_profiles')
        .update({
          pending_qr_status: 'expired',
          pending_qr_token_hash: null,
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', profile.user_id);
    }

    return jsonResponse(req, {
      ok: true,
      status: currentStatus,
      qrVerified: Boolean(profile.pending_qr_verified) && currentStatus === 'verified',
      expiresAt: profile.pending_qr_expires_at,
    });
  }

  if (action === 'verify_old_pin') {
    if (!profile.pending_email_verified || !profile.pending_qr_verified) {
      return jsonResponse(
        req,
        {
          ok: false,
          message: 'Selesaikan verifikasi email dan verifikasi QR perangkat HP terlebih dahulu.',
        },
        400
      );
    }

    const oldPin = typeof body.oldPin === 'string' ? body.oldPin.trim() : '';
    if (!PIN_REGEX.test(oldPin)) {
      const failBody = await recordOnboardingFailure(
        serviceClient,
        profile,
        'PIN lama wajib diisi tepat 12 digit angka.'
      );
      return jsonResponse(req, failBody);
    }

    const { data: pinValid, error: pinErr } = await serviceClient.rpc(
      'verify_admin_pin_for_user',
      {
        p_user_id: profile.user_id,
        p_pin: oldPin,
      }
    );

    if (pinErr || pinValid !== true) {
      const failBody = await recordOnboardingFailure(
        serviceClient,
        profile,
        'PIN lama 12 angka tidak sesuai.'
      );
      return jsonResponse(req, failBody);
    }

    return jsonResponse(req, {
      ok: true,
      oldPinVerified: true,
      message: 'PIN lama terverifikasi. Silakan masukkan PIN 12 angka baru Anda.',
    });
  }

  if (action === 'complete_onboarding') {
    if (
      !profile.pending_email_verified ||
      !profile.pending_new_email ||
      !profile.pending_qr_verified
    ) {
      return jsonResponse(
        req,
        {
          ok: false,
          message: 'Seluruh tahapan verifikasi email dan verifikasi QR perangkat HP wajib diselesaikan.',
        },
        400
      );
    }

    const newName = typeof body.newName === 'string' ? body.newName.trim() : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const oldPin = typeof body.oldPin === 'string' ? body.oldPin.trim() : '';
    const newPin = typeof body.newPin === 'string' ? body.newPin.trim() : '';

    if (!isValidNewAdminName(newName)) {
      const failBody = await recordOnboardingFailure(
        serviceClient,
        profile,
        'Nama admin baru tidak valid atau masih sama dengan nama default.'
      );
      return jsonResponse(req, failBody);
    }

    if (!isStrongNewPassword(newPassword)) {
      const failBody = await recordOnboardingFailure(
        serviceClient,
        profile,
        'Password baru wajib minimal 8 karakter dengan huruf besar, huruf kecil, dan angka.'
      );
      return jsonResponse(req, failBody);
    }

    if (!PIN_REGEX.test(oldPin)) {
      const failBody = await recordOnboardingFailure(
        serviceClient,
        profile,
        'PIN lama wajib 12 digit angka.'
      );
      return jsonResponse(req, failBody);
    }

    const { data: oldPinValid } = await serviceClient.rpc('verify_admin_pin_for_user', {
      p_user_id: profile.user_id,
      p_pin: oldPin,
    });

    if (oldPinValid !== true) {
      const failBody = await recordOnboardingFailure(
        serviceClient,
        profile,
        'PIN lama tidak sesuai.'
      );
      return jsonResponse(req, failBody);
    }

    if (!PIN_REGEX.test(newPin) || newPin === oldPin || newPin === '123456789012') {
      const failBody = await recordOnboardingFailure(
        serviceClient,
        profile,
        'PIN baru wajib 12 digit angka dan harus berbeda dari PIN lama.'
      );
      return jsonResponse(req, failBody);
    }

    const { error: authUpdateErr } = await serviceClient.auth.admin.updateUserById(
      profile.user_id,
      {
        email: profile.pending_new_email,
        email_confirm: true,
        password: newPassword,
        user_metadata: {
          full_name: newName,
        },
      }
    );

    if (authUpdateErr) {
      return jsonResponse(
        req,
        {
          ok: false,
          message: `Gagal memperbarui akun autentikasi (${authUpdateErr.message}).`,
        },
        400
      );
    }

    const { data: updatedProfile, error: rpcErr } = await serviceClient.rpc(
      'admin_complete_onboarding_profile',
      {
        p_user_id: profile.user_id,
        p_new_name: newName,
        p_new_email: profile.pending_new_email,
        p_phone_wa: null,
        p_new_pin: newPin,
      }
    );

    if (rpcErr) {
      return jsonResponse(
        req,
        {
          ok: false,
          message: `Gagal menyimpan profil admin baru (${rpcErr.message}).`,
        },
        500
      );
    }

    return jsonResponse(req, {
      ok: true,
      profile: {
        userId: profile.user_id,
        nama: newName,
        email: profile.pending_new_email,
        role: profile.role,
        mustChangeCredentials: false,
        onboardingCompleted: true,
        raw: updatedProfile,
      },
      message: 'Registrasi akun admin baru selesai. Selamat datang di dashboard Admin Asist.',
    });
  }

  return jsonResponse(req, { error: 'Action tidak dikenali.' }, 400);
});
