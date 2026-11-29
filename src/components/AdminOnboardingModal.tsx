import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Lock, QrCode, X } from 'lucide-react';
import QRCode from 'qrcode';
import { useAnimatedPresence } from '../hooks/useAnimatedPresence';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { AdminSession } from './LoginModal';
import { RegistrationTutorialModal } from './RegistrationTutorialModal';
import { SurfaceWatermark } from './WatermarkOverlay';

interface AdminOnboardingModalProps {
  isOpen: boolean;
  session: AdminSession | null;
  onCancelAndLogout: (cancelReason?: string) => void;
  onOnboardingCompleted: (updatedSession: AdminSession) => void;
}

type OnboardingStep = 1 | 2 | 3 | 4;
type QrLocalStatus = 'idle' | 'generating' | 'pending' | 'verified' | 'expired' | 'error';

interface OnboardingEdgeResponse {
  ok?: boolean;
  onboardingLocked?: boolean;
  cooldownSeconds?: number;
  resetToStep?: number;
  showTutorial?: boolean;
  failedAttempts?: number;
  remainingAttempts?: number;
  pendingNewEmail?: string | null;
  emailVerified?: boolean;
  qrUrl?: string;
  expiresAt?: string | null;
  expiresInSeconds?: number;
  status?: 'idle' | 'pending' | 'verified' | 'cancelled' | 'expired';
  qrStatus?: 'idle' | 'pending' | 'verified' | 'cancelled' | 'expired';
  qrVerified?: boolean;
  oldPinVerified?: boolean;
  configError?: boolean;
  message?: string;
  error?: string;
  profile?: {
    userId: string;
    nama: string;
    email: string;
    role?: string;
  };
}

const STEPS: readonly { id: OnboardingStep; label: string }[] = [
  { id: 1, label: '1. Verifikasi Email' },
  { id: 2, label: '2. Nama & Password' },
  { id: 3, label: '3. Verifikasi QR' },
  { id: 4, label: '4. PIN Baru' },
];

export const ONBOARDING_BROADCAST_CHANNEL = 'pap_asist_onboarding';
export const EMAIL_VERIFIED_STORAGE_KEY = 'pap_asist_email_verified_at';

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function AdminOnboardingModal({
  isOpen,
  session,
  onCancelAndLogout,
  onOnboardingCompleted,
}: AdminOnboardingModalProps) {
  const [step, setStep] = useState<OnboardingStep>(1);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [isTutorialOpen, setIsTutorialOpen] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [infoMessage, setInfoMessage] = useState('');

  // Step 1: Email Verification
  const [currentEmailInput, setCurrentEmailInput] = useState('');
  const [newEmailInput, setNewEmailInput] = useState('');
  const [emailLinkSentTo, setEmailLinkSentTo] = useState<string | null>(null);
  const [emailVerified, setEmailVerified] = useState(false);

  // Step 2: New Name & New Password
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  // Step 3: PC-to-Mobile QR Verification
  const [qrStatus, setQrStatus] = useState<QrLocalStatus>('idle');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [qrSecondsLeft, setQrSecondsLeft] = useState(0);

  // Step 4: Verify Old 12-Digit PIN -> Set New 12-Digit PIN
  const [oldPin, setOldPin] = useState('');
  const [showOldPin, setShowOldPin] = useState(false);
  const [oldPinVerified, setOldPinVerified] = useState(false);
  const [newPin, setNewPin] = useState('');
  const [confirmNewPin, setConfirmNewPin] = useState('');
  const [showNewPin, setShowNewPin] = useState(false);

  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const shouldRender = useAnimatedPresence(isOpen, backdropRef, dialogRef);

  const resetAllFieldsToStep1 = useCallback((lockMessage?: string) => {
    setStep(1);
    setCurrentEmailInput('');
    setNewEmailInput('');
    setEmailLinkSentTo(null);
    setEmailVerified(false);
    setNewName('');
    setNewPassword('');
    setConfirmPassword('');
    setShowNewPassword(false);
    setQrStatus('idle');
    setQrDataUrl('');
    setQrSecondsLeft(0);
    setOldPin('');
    setShowOldPin(false);
    setOldPinVerified(false);
    setNewPin('');
    setConfirmNewPin('');
    setShowNewPin(false);
    setInfoMessage('');
    if (lockMessage) {
      setErrorMessage(lockMessage);
    }
  }, []);

  const callOnboardingEdge = useCallback(
    async (payload: Record<string, unknown>): Promise<OnboardingEdgeResponse> => {
      if (!isSupabaseConfigured || !supabase) {
        return {
          ok: false,
          message: 'Konfigurasi Supabase belum tersedia.',
        };
      }

      let activeToken = session?.accessToken || '';
      if (!activeToken) {
        const { data: sessionData } = await supabase.auth.getSession();
        activeToken = sessionData.session?.access_token || '';
      } else if (session?.accessToken && session?.refreshToken) {
        const { data: sessionData } = await supabase.auth.getSession();
        if (!sessionData.session) {
          await supabase.auth
            .setSession({
              access_token: session.accessToken,
              refresh_token: session.refreshToken,
            })
            .catch(() => {});
        }
      }

      const invokeHeaders: Record<string, string> = {};
      if (activeToken) {
        invokeHeaders.Authorization = `Bearer ${activeToken}`;
      }

      const { data, error } = await supabase.functions.invoke<OnboardingEdgeResponse>(
        'admin-onboarding',
        {
          body: payload,
          headers: invokeHeaders,
        }
      );

      let parsed: OnboardingEdgeResponse | null = data ?? null;
      if (error) {
        const errContext = (error as { context?: Response }).context;
        if (errContext) {
          try {
            parsed = (await errContext.json()) as OnboardingEdgeResponse;
          } catch {}
        }
        if (!parsed) {
          return {
            ok: false,
            message: 'Gagal menghubungi server registrasi admin. Periksa koneksi lalu coba lagi.',
          };
        }
      }

      if (parsed?.onboardingLocked) {
        const secs = typeof parsed.cooldownSeconds === 'number' ? parsed.cooldownSeconds : 60;
        setCooldownSeconds(secs);
        resetAllFieldsToStep1(
          parsed.message ||
            'Pendaftaran dikunci selama 60 detik karena 3 kali kesalahan dan diulang dari Langkah 1.'
        );
        if (parsed.showTutorial !== false) {
          setIsTutorialOpen(true);
        }
      }

      return (
        parsed ?? {
          ok: false,
          message: 'Respons server tidak lengkap.',
        }
      );
    },
    [resetAllFieldsToStep1, session?.accessToken, session?.refreshToken]
  );

  // Resume on Open: if email was already verified in DB, open directly at Step 2
  useEffect(() => {
    if (!isOpen) return;
    resetAllFieldsToStep1();
    setErrorMessage('');
    setCooldownSeconds(0);
    setIsTutorialOpen(false);

    if (session?.pendingEmailVerified && session?.pendingNewEmail) {
      setNewEmailInput(session.pendingNewEmail);
      setEmailLinkSentTo(session.pendingNewEmail);
      setEmailVerified(true);
      setStep(2);
    }

    let active = true;
    void callOnboardingEdge({ action: 'status' }).then((res) => {
      if (!active || res.onboardingLocked) return;
      if (res.pendingNewEmail) {
        setNewEmailInput(res.pendingNewEmail);
        setEmailLinkSentTo(res.pendingNewEmail);
      }
      if (res.emailVerified) {
        setEmailVerified(true);
        setStep((prev) => (prev === 1 ? 2 : prev));
      }
    });

    return () => {
      active = false;
    };
  }, [
    isOpen,
    session?.pendingEmailVerified,
    session?.pendingNewEmail,
    callOnboardingEdge,
    resetAllFieldsToStep1,
  ]);

  // Countdown timer for 60s lockout
  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  // Auto-check email verification status & auto-advance from Step 1 to Step 2
  const handleCheckEmailStatus = useCallback(
    async (silent = false) => {
      if (!silent) {
        setIsBusy(true);
        setErrorMessage('');
      }
      try {
        const res = await callOnboardingEdge({ action: 'check_email_status' });
        if (res.emailVerified) {
          const verifiedAddr = res.pendingNewEmail || newEmailInput;
          setEmailVerified(true);
          setNewEmailInput(verifiedAddr);
          setEmailLinkSentTo(verifiedAddr);
          setErrorMessage('');
          setInfoMessage('');
          setStep((prev) => (prev === 1 ? 2 : prev));
        } else if (!silent) {
          setErrorMessage(
            'Email baru belum terverifikasi. Pastikan Anda sudah membuka kotak masuk dan menekan tautan verifikasi yang dikirim.'
          );
        }
      } finally {
        if (!silent) {
          setIsBusy(false);
        }
      }
    },
    [callOnboardingEdge, newEmailInput]
  );

  // Instant Auto-Advance listeners on Step 1 (BroadcastChannel + storage + focus/visibility + 3s poll)
  useEffect(() => {
    if (!isOpen || step !== 1 || !emailLinkSentTo || emailVerified || cooldownSeconds > 0) {
      return;
    }

    const triggerSilentCheck = () => {
      void handleCheckEmailStatus(true);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerSilentCheck();
      }
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === EMAIL_VERIFIED_STORAGE_KEY) {
        triggerSilentCheck();
      }
    };

    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bc = new BroadcastChannel(ONBOARDING_BROADCAST_CHANNEL);
        bc.onmessage = () => {
          triggerSilentCheck();
        };
      } catch {}
    }

    window.addEventListener('focus', triggerSilentCheck);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('storage', handleStorage);

    const pollInterval = window.setInterval(triggerSilentCheck, 3000);

    return () => {
      window.removeEventListener('focus', triggerSilentCheck);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('storage', handleStorage);
      window.clearInterval(pollInterval);
      if (bc) {
        bc.close();
      }
    };
  }, [
    isOpen,
    step,
    emailLinkSentTo,
    emailVerified,
    cooldownSeconds,
    handleCheckEmailStatus,
  ]);

  // Step 3: Generate local QR code session
  const startNewQrSession = useCallback(async () => {
    if (cooldownSeconds > 0) return;
    setQrStatus('generating');
    setQrDataUrl('');
    setErrorMessage('');
    setInfoMessage('');

    const res = await callOnboardingEdge({
      action: 'create_qr_session',
      appOrigin: window.location.origin,
      displayName: newName.trim(),
    });

    if (!res.ok || !res.qrUrl) {
      if (!res.onboardingLocked) {
        setQrStatus('error');
        setErrorMessage(res.message || 'Gagal membuat sesi kode QR verifikasi.');
      }
      return;
    }

    try {
      const dataUrl = await QRCode.toDataURL(res.qrUrl, {
        width: 220,
        margin: 2,
        color: {
          dark: '#111111',
          light: '#FFFFFF',
        },
      });
      setQrDataUrl(dataUrl);
      setQrSecondsLeft(typeof res.expiresInSeconds === 'number' ? res.expiresInSeconds : 120);
      setQrStatus('pending');
    } catch {
      setQrStatus('error');
      setErrorMessage('Gagal merender kode QR di browser.');
    }
  }, [callOnboardingEdge, cooldownSeconds, newName]);

  // Automatically trigger QR session when entering Step 3
  useEffect(() => {
    if (!isOpen || step !== 3 || cooldownSeconds > 0) return;
    if (qrStatus === 'idle') {
      void startNewQrSession();
    }
  }, [isOpen, step, cooldownSeconds, qrStatus, startNewQrSession]);

  // Step 3: Local 2-minute QR countdown timer
  useEffect(() => {
    if (step !== 3 || qrStatus !== 'pending' || qrSecondsLeft <= 0) return;
    const timer = window.setInterval(() => {
      setQrSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          setQrStatus('expired');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [step, qrStatus, qrSecondsLeft]);

  // Step 3: Poll check_qr_status every 2 seconds while QR is pending
  useEffect(() => {
    if (!isOpen || step !== 3 || qrStatus !== 'pending' || cooldownSeconds > 0) return;

    let active = true;
    const pollQr = async () => {
      const res = await callOnboardingEdge({ action: 'check_qr_status' });
      if (!active) return;

      if (res.status === 'verified' && res.qrVerified) {
        setQrStatus('verified');
        setErrorMessage('');
        setInfoMessage('Verifikasi perangkat HP berhasil. Langkah terakhir: verifikasi PIN lama dan buat PIN 12 angka baru.');
        setStep(4);
      } else if (res.status === 'cancelled') {
        resetAllFieldsToStep1();
        onCancelAndLogout(
          'Registrasi akun admin dibatalkan dari perangkat HP. Silakan login ulang jika ingin memulai kembali.'
        );
      } else if (res.status === 'expired') {
        setQrStatus('expired');
        setQrSecondsLeft(0);
      }
    };

    const interval = window.setInterval(() => {
      void pollQr();
    }, 2000);

    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [
    isOpen,
    step,
    qrStatus,
    cooldownSeconds,
    callOnboardingEdge,
    resetAllFieldsToStep1,
    onCancelAndLogout,
  ]);

  const passwordChecks = useMemo(() => {
    const minLen = newPassword.length >= 8;
    const hasUpper = /[A-Z]/.test(newPassword);
    const hasLower = /[a-z]/.test(newPassword);
    const hasDigit = /[0-9]/.test(newPassword);
    const notDefault = newPassword.length > 0 && newPassword !== 'admin123!@#';
    const matchesConfirm = newPassword.length > 0 && newPassword === confirmPassword;
    const nameCleaned = newName.trim();
    const validName =
      nameCleaned.length >= 3 &&
      nameCleaned.toLowerCase() !== 'pap admin asist' &&
      nameCleaned.toLowerCase() !== 'pap asist admin';

    return {
      minLen,
      hasUpper,
      hasLower,
      hasDigit,
      notDefault,
      matchesConfirm,
      validName,
      allPassed:
        minLen && hasUpper && hasLower && hasDigit && notDefault && matchesConfirm && validName,
    };
  }, [newName, newPassword, confirmPassword]);

  const handleSendEmailLink = async (e: FormEvent) => {
    e.preventDefault();
    if (isBusy || cooldownSeconds > 0) return;

    setIsBusy(true);
    setErrorMessage('');
    setInfoMessage('');

    try {
      const res = await callOnboardingEdge({
        action: 'send_email_verification',
        currentEmail: currentEmailInput.trim(),
        newEmail: newEmailInput.trim(),
        appOrigin: window.location.origin,
      });

      if (!res.ok) {
        if (!res.onboardingLocked) {
          setErrorMessage(res.message || 'Gagal mengirim link verifikasi email.');
        }
        return;
      }

      setEmailLinkSentTo(res.pendingNewEmail || newEmailInput.trim().toLowerCase());
      setEmailVerified(false);
      setInfoMessage(
        res.message ||
          `Link verifikasi telah dikirim ke ${newEmailInput.trim()}. Buka email Anda dan klik tautan verifikasi untuk melanjutkan.`
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleProceedStep2 = async (e: FormEvent) => {
    e.preventDefault();
    if (isBusy || cooldownSeconds > 0) return;

    setIsBusy(true);
    setErrorMessage('');
    setInfoMessage('');

    try {
      if (newPassword !== confirmPassword) {
        setErrorMessage('Konfirmasi password baru tidak sama dengan password baru.');
        return;
      }

      const res = await callOnboardingEdge({
        action: 'validate_step2',
        newName: newName.trim(),
        newPassword,
      });

      if (!res.ok) {
        if (!res.onboardingLocked) {
          setErrorMessage(res.message || 'Nama atau password baru belum memenuhi syarat.');
        }
        return;
      }

      setQrStatus('idle');
      setStep(3);
    } finally {
      setIsBusy(false);
    }
  };

  const handleVerifyOldPin = async () => {
    if (isBusy || cooldownSeconds > 0) return;
    setIsBusy(true);
    setErrorMessage('');
    setInfoMessage('');

    try {
      const res = await callOnboardingEdge({
        action: 'verify_old_pin',
        oldPin: oldPin.trim(),
      });

      if (!res.ok) {
        if (!res.onboardingLocked) {
          setErrorMessage(res.message || 'PIN lama 12 angka tidak sesuai.');
        }
        return;
      }

      setOldPinVerified(true);
      setInfoMessage('PIN lama terverifikasi. Silakan masukkan PIN 12 angka baru yang berbeda.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleCompleteOnboarding = async (e: FormEvent) => {
    e.preventDefault();
    if (isBusy || cooldownSeconds > 0 || !oldPinVerified) return;

    if (newPin !== confirmNewPin) {
      setErrorMessage('Konfirmasi PIN baru tidak sama dengan PIN 12 angka baru.');
      return;
    }

    setIsBusy(true);
    setErrorMessage('');
    setInfoMessage('');

    try {
      const res = await callOnboardingEdge({
        action: 'complete_onboarding',
        newName: newName.trim(),
        newPassword,
        oldPin: oldPin.trim(),
        newPin: newPin.trim(),
      });

      if (!res.ok || !res.profile) {
        if (!res.onboardingLocked) {
          setErrorMessage(res.message || 'Gagal menyelesaikan pendaftaran akun admin baru.');
        }
        return;
      }

      onOnboardingCompleted({
        userId: res.profile.userId,
        nama: res.profile.nama,
        email: res.profile.email,
        role: res.profile.role || session?.role || 'super_admin',
        accessToken: session?.accessToken,
        refreshToken: session?.refreshToken,
      });
    } finally {
      setIsBusy(false);
    }
  };

  if (!shouldRender) return null;

  const isCooldownLocked = cooldownSeconds > 0;

  return (
    <>
      <div
        ref={backdropRef}
        className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-3 sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Tahapan registrasi admin"
      >
        <div
          ref={dialogRef}
          className="relative w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-[8px] border border-[#E4E4E7] bg-white shadow-[0_16px_40px_rgba(0,0,0,0.18)]"
        >
          <SurfaceWatermark variant="light" />

          <div className="relative z-10">
            {/* Compact Header: 4-Step Progress Stepper + Close Button Only */}
            <div className="flex items-center justify-between gap-2.5 border-b border-[#E4E4E7] px-4 py-3 sm:px-5">
              <div
                aria-label="Tahapan registrasi akun admin baru"
                className="grid flex-1 grid-cols-2 gap-1.5 sm:grid-cols-4"
              >
                {STEPS.map((s) => {
                  const isActive = step === s.id;
                  const isDone = step > s.id;
                  return (
                    <div
                      key={s.id}
                      className={`rounded-[8px] border px-2.5 py-2 text-xs font-semibold ${
                        isActive
                          ? 'border-[#CC0000] bg-[#FEF2F2] text-[#CC0000]'
                          : isDone
                            ? 'border-[#166534]/30 bg-[#F0FDF4] text-[#166534]'
                            : 'border-[#E4E4E7] bg-[#FAFAFA] text-[#52525B]'
                      }`}
                    >
                      <span className="tabular-nums block truncate font-bold">
                        {s.label}
                      </span>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => onCancelAndLogout()}
                disabled={isBusy}
                aria-label="Tutup registrasi admin"
                title="Tutup registrasi admin"
                className="flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-[#E4E4E7] bg-white text-[#18181B] transition-colors hover:bg-[#F4F4F5] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
              >
                <X size={20} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-4 p-4 sm:p-5">
              {isCooldownLocked && (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-3 rounded-[8px] border border-[#CC0000]/40 bg-[#FEF2F2] p-3.5"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#CC0000]/30 bg-white text-[#CC0000]">
                      <Lock size={18} strokeWidth={1.75} aria-hidden="true" />
                    </div>
                    <div className="text-xs text-[#991B1B]">
                      <p className="font-bold text-[#CC0000]">
                        Pendaftaran Dikunci Sementara (3x Kesalahan)
                      </p>
                      <p className="mt-0.5">
                        Seluruh langkah direset ke Langkah 1. Silakan coba lagi setelah hitung mundur selesai.
                      </p>
                    </div>
                  </div>
                  <span className="tabular-nums shrink-0 rounded-[6px] bg-[#CC0000] px-2.5 py-1.5 text-sm font-bold text-white">
                    {formatCountdown(cooldownSeconds)}
                  </span>
                </div>
              )}

              {errorMessage && (
                <div
                  role="alert"
                  className="rounded-[8px] border border-[#CC0000]/30 bg-[#FEF2F2] px-3.5 py-2.5 text-xs font-medium text-[#991B1B]"
                >
                  {errorMessage}
                </div>
              )}

              {infoMessage && (
                <div
                  role="status"
                  className="rounded-[8px] border border-[#166534]/30 bg-[#F0FDF4] px-3.5 py-2.5 text-xs font-medium text-[#166534]"
                >
                  {infoMessage}
                </div>
              )}

              {/* STEP 1: Mandatory Email Replacement & Link Verification */}
              {step === 1 && (
                <form onSubmit={handleSendEmailLink} noValidate className="space-y-3.5">
                  <div>
                    <label
                      htmlFor="onboard-current-email"
                      className="mb-1 block text-xs font-semibold text-[#18181B]"
                    >
                      Email Awal (Default)
                    </label>
                    <input
                      id="onboard-current-email"
                      type="email"
                      disabled={isBusy || isCooldownLocked}
                      value={currentEmailInput}
                      onChange={(e) => setCurrentEmailInput(e.target.value)}
                      placeholder="adminpapasist@papasist.com"
                      className="min-h-[44px] w-full rounded-[8px] border border-[#D4D4D8] bg-white px-3.5 py-2 text-sm text-[#18181B] placeholder:text-[#71717A] disabled:bg-[#F4F4F5] focus-visible:border-[#CC0000] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#CC0000]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="onboard-new-email"
                      className="mb-1 block text-xs font-semibold text-[#18181B]"
                    >
                      Email Baru Aktif
                    </label>
                    <input
                      id="onboard-new-email"
                      type="email"
                      disabled={isBusy || isCooldownLocked}
                      value={newEmailInput}
                      onChange={(e) => {
                        setNewEmailInput(e.target.value);
                        setEmailVerified(false);
                      }}
                      placeholder="Masukkan alamat email baru Anda"
                      className="min-h-[44px] w-full rounded-[8px] border border-[#D4D4D8] bg-white px-3.5 py-2 text-sm text-[#18181B] placeholder:text-[#71717A] disabled:bg-[#F4F4F5] focus-visible:border-[#CC0000] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#CC0000]"
                    />
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button
                      type="submit"
                      disabled={
                        isBusy ||
                        isCooldownLocked ||
                        !currentEmailInput.trim() ||
                        !newEmailInput.trim()
                      }
                      className="min-h-[44px] flex-1 cursor-pointer rounded-[8px] bg-[#CC0000] px-4 py-2.5 text-xs sm:text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                    >
                      {isBusy
                        ? 'Mengirim...'
                        : emailLinkSentTo
                          ? 'Kirim Ulang Link Verifikasi'
                          : 'Kirim Link Verifikasi'}
                    </button>

                    {emailLinkSentTo && (
                      <button
                        type="button"
                        onClick={() => {
                          void handleCheckEmailStatus(false);
                        }}
                        disabled={isBusy || isCooldownLocked}
                        className="min-h-[44px] flex-1 cursor-pointer rounded-[8px] border border-[#D4D4D8] bg-white px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#18181B] transition-colors hover:bg-[#F4F4F5] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                      >
                        Cek Status Verifikasi Email
                      </button>
                    )}
                  </div>
                </form>
              )}

              {/* STEP 2: New Admin Name & Strong Password */}
              {step === 2 && (
                <form onSubmit={handleProceedStep2} noValidate className="space-y-3.5">
                  {(emailLinkSentTo || newEmailInput) && (
                    <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[#166534]/30 bg-[#F0FDF4] px-3.5 py-2 text-xs font-semibold text-[#166534]">
                      <span>Email baru terverifikasi</span>
                      <span className="truncate font-bold">
                        {emailLinkSentTo || newEmailInput}
                      </span>
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="onboard-new-name"
                      className="mb-1 block text-xs font-semibold text-[#18181B]"
                    >
                      Nama Admin Baru
                    </label>
                    <input
                      id="onboard-new-name"
                      type="text"
                      disabled={isBusy || isCooldownLocked}
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Masukkan nama lengkap admin gudang"
                      className="min-h-[44px] w-full rounded-[8px] border border-[#D4D4D8] bg-white px-3.5 py-2 text-sm text-[#18181B] placeholder:text-[#71717A] disabled:bg-[#F4F4F5] focus-visible:border-[#CC0000] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#CC0000]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="onboard-new-password"
                      className="mb-1 block text-xs font-semibold text-[#18181B]"
                    >
                      Password Baru (Minimal 8 Karakter: Huruf Besar, Huruf Kecil &amp; Angka)
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="onboard-new-password"
                        type={showNewPassword ? 'text' : 'password'}
                        disabled={isBusy || isCooldownLocked}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="Masukkan password baru"
                        className="min-h-[44px] min-w-0 flex-1 rounded-[8px] border border-[#D4D4D8] bg-white px-3.5 py-2 text-sm text-[#18181B] placeholder:text-[#71717A] disabled:bg-[#F4F4F5] focus-visible:border-[#CC0000] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#CC0000]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPassword((prev) => !prev)}
                        aria-label={showNewPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                        title={showNewPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                        className="flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-[#D4D4D8] bg-white text-[#18181B] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                      >
                        {showNewPassword ? (
                          <EyeOff size={18} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <Eye size={18} strokeWidth={1.75} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="onboard-confirm-password"
                      className="mb-1 block text-xs font-semibold text-[#18181B]"
                    >
                      Konfirmasi Password Baru
                    </label>
                    <input
                      id="onboard-confirm-password"
                      type={showNewPassword ? 'text' : 'password'}
                      disabled={isBusy || isCooldownLocked}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Ketik ulang password baru"
                      className="min-h-[44px] w-full rounded-[8px] border border-[#D4D4D8] bg-white px-3.5 py-2 text-sm text-[#18181B] placeholder:text-[#71717A] disabled:bg-[#F4F4F5] focus-visible:border-[#CC0000] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#CC0000]"
                    />
                  </div>

                  <div className="rounded-[8px] border border-[#E4E4E7] bg-[#FAFAFA] p-3 text-xs">
                    <p className="font-semibold text-[#18181B]">Syarat Nama &amp; Password Baru:</p>
                    <ul className="mt-1.5 grid grid-cols-1 gap-1 sm:grid-cols-2">
                      <li
                        className={
                          passwordChecks.validName ? 'font-semibold text-[#166534]' : 'text-[#52525B]'
                        }
                      >
                        [{passwordChecks.validName ? 'OK' : 'Belum'}] Nama baru (bukan nama default)
                      </li>
                      <li
                        className={
                          passwordChecks.minLen ? 'font-semibold text-[#166534]' : 'text-[#52525B]'
                        }
                      >
                        [{passwordChecks.minLen ? 'OK' : 'Belum'}] Minimal 8 karakter
                      </li>
                      <li
                        className={
                          passwordChecks.hasUpper ? 'font-semibold text-[#166534]' : 'text-[#52525B]'
                        }
                      >
                        [{passwordChecks.hasUpper ? 'OK' : 'Belum'}] Memuat huruf besar (A-Z)
                      </li>
                      <li
                        className={
                          passwordChecks.hasLower ? 'font-semibold text-[#166534]' : 'text-[#52525B]'
                        }
                      >
                        [{passwordChecks.hasLower ? 'OK' : 'Belum'}] Memuat huruf kecil (a-z)
                      </li>
                      <li
                        className={
                          passwordChecks.hasDigit ? 'font-semibold text-[#166534]' : 'text-[#52525B]'
                        }
                      >
                        [{passwordChecks.hasDigit ? 'OK' : 'Belum'}] Memuat angka (0-9)
                      </li>
                      <li
                        className={
                          passwordChecks.matchesConfirm
                            ? 'font-semibold text-[#166534]'
                            : 'text-[#52525B]'
                        }
                      >
                        [{passwordChecks.matchesConfirm ? 'OK' : 'Belum'}] Konfirmasi password sama
                      </li>
                    </ul>
                  </div>

                  <button
                    type="submit"
                    disabled={isBusy || isCooldownLocked}
                    className="min-h-[44px] w-full cursor-pointer rounded-[8px] bg-[#CC0000] px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                  >
                    {isBusy ? 'Memvalidasi...' : 'Lanjut ke Langkah 3: Verifikasi QR'}
                  </button>
                </form>
              )}

              {/* STEP 3: PC-to-Mobile QR Code Scan Verification */}
              {step === 3 && (
                <div className="space-y-4">
                  <div className="flex flex-col items-center rounded-[8px] border border-[#E4E4E7] bg-[#FAFAFA] p-4 text-center">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-[#18181B]">
                      <QrCode size={16} strokeWidth={1.75} aria-hidden="true" />
                      <span>Verifikasi Perangkat HP Admin</span>
                    </div>

                    <p className="mt-1 text-xs leading-relaxed text-[#52525B]">
                      Scan QR ini dengan kamera HP admin, lalu tekan tombol Verifikasi pada popup di layar HP.
                    </p>

                    <p className="mt-1.5 rounded-[6px] border border-[#E4E4E7] bg-white px-2.5 py-1 text-[11px] font-medium text-[#52525B] sm:hidden">
                      Gunakan PC atau laptop untuk menampilkan QR ini agar dapat dipindai dengan kamera HP Anda.
                    </p>

                    {qrStatus === 'generating' && (
                      <div
                        role="status"
                        aria-live="polite"
                        className="my-6 flex h-[220px] w-[220px] items-center justify-center rounded-[8px] border border-[#E4E4E7] bg-white text-xs font-semibold text-[#52525B]"
                      >
                        Membuat kode QR...
                      </div>
                    )}

                    {qrStatus === 'pending' && qrDataUrl && (
                      <>
                        <div className="my-3.5 flex items-center justify-center rounded-[8px] border border-[#E4E4E7] bg-white p-2.5">
                          <img
                            src={qrDataUrl}
                            alt="Kode QR verifikasi registrasi admin"
                            width={220}
                            height={220}
                            className="h-[220px] w-[220px] select-none object-contain"
                          />
                        </div>

                        <div className="inline-flex items-center gap-2 rounded-[6px] border border-[#E4E4E7] bg-white px-3 py-1 text-xs font-semibold text-[#18181B]">
                          <span>Kode QR berlaku selama</span>
                          <span className="tabular-nums font-bold text-[#CC0000]">
                            {formatCountdown(qrSecondsLeft)}
                          </span>
                        </div>
                      </>
                    )}

                    {(qrStatus === 'expired' || qrStatus === 'error') && (
                      <div className="my-5 flex flex-col items-center gap-3">
                        <p className="text-sm font-bold text-[#CC0000]">
                          {qrStatus === 'expired' ? 'Kode QR kedaluwarsa' : 'Kode QR belum tersedia'}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            void startNewQrSession();
                          }}
                          disabled={isCooldownLocked}
                          className="min-h-[44px] cursor-pointer rounded-[8px] bg-[#CC0000] px-5 py-2.5 text-xs sm:text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                        >
                          Buat QR Baru
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* STEP 4: Verify Old 12-Digit PIN -> Set New 12-Digit PIN */}
              {step === 4 && (
                <form onSubmit={handleCompleteOnboarding} noValidate className="space-y-3.5">
                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <label
                        htmlFor="onboard-old-pin"
                        className="block text-xs font-semibold text-[#18181B]"
                      >
                        PIN Lama (12 Angka) {oldPinVerified ? '- Terverifikasi' : ''}
                      </label>
                      <span className="tabular-nums text-xs font-semibold text-[#52525B]">
                        {oldPin.length}/12
                      </span>
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <div className="flex flex-1 gap-2">
                        <input
                          id="onboard-old-pin"
                          type={showOldPin ? 'text' : 'password'}
                          inputMode="numeric"
                          maxLength={12}
                          disabled={isBusy || isCooldownLocked || oldPinVerified}
                          value={oldPin}
                          onChange={(e) =>
                            setOldPin(e.target.value.replace(/\D/g, '').slice(0, 12))
                          }
                          placeholder="Masukkan 12 angka PIN lama"
                          className="tabular-nums min-h-[44px] min-w-0 flex-1 rounded-[8px] border border-[#D4D4D8] bg-white px-3.5 py-2 text-sm text-[#18181B] placeholder:text-[#71717A] disabled:bg-[#F4F4F5] focus-visible:border-[#CC0000] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#CC0000]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowOldPin((prev) => !prev)}
                          aria-label={showOldPin ? 'Sembunyikan PIN lama' : 'Tampilkan PIN lama'}
                          title={showOldPin ? 'Sembunyikan PIN lama' : 'Tampilkan PIN lama'}
                          className="flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-[#D4D4D8] bg-white text-[#18181B] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                        >
                          {showOldPin ? (
                            <EyeOff size={18} strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <Eye size={18} strokeWidth={1.75} aria-hidden="true" />
                          )}
                        </button>
                      </div>

                      {!oldPinVerified && (
                        <button
                          type="button"
                          onClick={() => {
                            void handleVerifyOldPin();
                          }}
                          disabled={isBusy || isCooldownLocked || oldPin.length !== 12}
                          className="min-h-[44px] shrink-0 cursor-pointer rounded-[8px] border border-[#CC0000] bg-[#FEF2F2] px-4 py-2 text-xs sm:text-sm font-semibold text-[#CC0000] transition-colors hover:bg-[#FEE2E2] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                        >
                          Verifikasi PIN Lama
                        </button>
                      )}
                    </div>
                  </div>

                  {oldPinVerified && (
                    <>
                      <div>
                        <div className="mb-1 flex items-center justify-between">
                          <label
                            htmlFor="onboard-new-pin"
                            className="block text-xs font-semibold text-[#18181B]"
                          >
                            PIN Baru (Wajib 12 Angka &amp; Berbeda dari PIN Lama)
                          </label>
                          <span className="tabular-nums text-xs font-semibold text-[#52525B]">
                            {newPin.length}/12
                          </span>
                        </div>
                        <div className="flex gap-2">
                          <input
                            id="onboard-new-pin"
                            type={showNewPin ? 'text' : 'password'}
                            inputMode="numeric"
                            maxLength={12}
                            disabled={isBusy || isCooldownLocked}
                            value={newPin}
                            onChange={(e) =>
                              setNewPin(e.target.value.replace(/\D/g, '').slice(0, 12))
                            }
                            placeholder="Masukkan 12 angka PIN baru"
                            className="tabular-nums min-h-[44px] min-w-0 flex-1 rounded-[8px] border border-[#D4D4D8] bg-white px-3.5 py-2 text-sm text-[#18181B] placeholder:text-[#71717A] disabled:bg-[#F4F4F5] focus-visible:border-[#CC0000] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#CC0000]"
                          />
                          <button
                            type="button"
                            onClick={() => setShowNewPin((prev) => !prev)}
                            aria-label={showNewPin ? 'Sembunyikan PIN baru' : 'Tampilkan PIN baru'}
                            title={showNewPin ? 'Sembunyikan PIN baru' : 'Tampilkan PIN baru'}
                            className="flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-[#D4D4D8] bg-white text-[#18181B] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                          >
                            {showNewPin ? (
                              <EyeOff size={18} strokeWidth={1.75} aria-hidden="true" />
                            ) : (
                              <Eye size={18} strokeWidth={1.75} aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="onboard-confirm-pin"
                          className="mb-1 block text-xs font-semibold text-[#18181B]"
                        >
                          Konfirmasi PIN Baru (12 Angka)
                        </label>
                        <input
                          id="onboard-confirm-pin"
                          type={showNewPin ? 'text' : 'password'}
                          inputMode="numeric"
                          maxLength={12}
                          disabled={isBusy || isCooldownLocked}
                          value={confirmNewPin}
                          onChange={(e) =>
                            setConfirmNewPin(e.target.value.replace(/\D/g, '').slice(0, 12))
                          }
                          placeholder="Ketik ulang 12 angka PIN baru"
                          className="tabular-nums min-h-[44px] w-full rounded-[8px] border border-[#D4D4D8] bg-white px-3.5 py-2 text-sm text-[#18181B] placeholder:text-[#71717A] disabled:bg-[#F4F4F5] focus-visible:border-[#CC0000] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#CC0000]"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={
                          isBusy ||
                          isCooldownLocked ||
                          newPin.length !== 12 ||
                          confirmNewPin.length !== 12
                        }
                        className="min-h-[44px] w-full cursor-pointer rounded-[8px] bg-[#CC0000] px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                      >
                        {isBusy
                          ? 'Menyimpan Akun Admin Baru...'
                          : 'Simpan Akun Baru & Masuk Dashboard'}
                      </button>
                    </>
                  )}
                </form>
              )}
            </div>
          </div>
        </div>
      </div>

      <RegistrationTutorialModal
        isOpen={isTutorialOpen}
        cooldownSecondsLeft={cooldownSeconds}
        onClose={() => setIsTutorialOpen(false)}
      />
    </>
  );
}
