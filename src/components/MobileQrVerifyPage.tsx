import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { Check } from 'lucide-react';
import papLogo from '../assets/PAP1_nobackground.webp';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { SurfaceWatermark, WatermarkOverlay } from './WatermarkOverlay';

interface MobileQrVerifyPageProps {
  token: string;
}

type MobileQrViewState = 'loading' | 'pending' | 'verified' | 'cancelled' | 'expired' | 'invalid';

interface QrInspectResponse {
  ok?: boolean;
  status?: 'pending' | 'verified' | 'cancelled' | 'expired' | 'invalid';
  adminName?: string;
  adminEmail?: string;
  expiresAt?: string;
  message?: string;
}

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function MobileQrVerifyPage({ token }: MobileQrVerifyPageProps) {
  const [viewState, setViewState] = useState<MobileQrViewState>('loading');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorDetail, setErrorDetail] = useState('');

  const checkBadgeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase || !token) {
      setViewState('invalid');
      return;
    }

    let active = true;
    void supabase.functions
      .invoke<QrInspectResponse>('admin-onboarding', {
        body: {
          action: 'inspect_qr_session',
          token,
        },
      })
      .then(({ data, error }) => {
        if (!active) return;
        if (error || !data) {
          setViewState('invalid');
          return;
        }
        if (!data.ok || data.status !== 'pending') {
          setViewState(data.status === 'expired' ? 'expired' : 'invalid');
          setErrorDetail(data.message || '');
          return;
        }
        setAdminName(data.adminName || 'Admin Baru');
        setAdminEmail(data.adminEmail || '-');
        if (data.expiresAt) {
          const remaining = Math.max(
            0,
            Math.ceil((new Date(data.expiresAt).getTime() - Date.now()) / 1000)
          );
          setSecondsLeft(remaining);
          if (remaining <= 0) {
            setViewState('expired');
            return;
          }
        } else {
          setSecondsLeft(120);
        }
        setViewState('pending');
      });

    return () => {
      active = false;
    };
  }, [token]);

  useEffect(() => {
    if (viewState !== 'pending' || secondsLeft <= 0) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          setViewState('expired');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [viewState, secondsLeft]);

  useEffect(() => {
    if (viewState !== 'verified' || !checkBadgeRef.current) return;
    const badge = checkBadgeRef.current;
    const mm = gsap.matchMedia();
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.fromTo(
        badge,
        { scale: 0.65, opacity: 0 },
        { scale: 1, opacity: 1, duration: 0.34, ease: 'back.out(1.7)' }
      );
    });
    mm.add('(prefers-reduced-motion: reduce)', () => {
      gsap.set(badge, { scale: 1, opacity: 1 });
    });
    return () => mm.revert();
  }, [viewState]);

  const handleDecision = async (decision: 'verify' | 'cancel') => {
    if (!isSupabaseConfigured || !supabase || isSubmitting) return;
    setIsSubmitting(true);
    setErrorDetail('');

    try {
      const { data, error } = await supabase.functions.invoke<QrInspectResponse>(
        'admin-onboarding',
        {
          body: {
            action: 'resolve_qr_session',
            token,
            decision,
          },
        }
      );

      if (error || !data?.ok) {
        setViewState(data?.status === 'expired' ? 'expired' : 'invalid');
        setErrorDetail(data?.message || 'Kode QR sudah tidak berlaku.');
        return;
      }

      if (decision === 'verify' || data.status === 'verified') {
        setViewState('verified');
      } else {
        setViewState('cancelled');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // STRICTLY CHECKMARK ICON ONLY when verified on mobile phone
  if (viewState === 'verified') {
    return (
      <div className="relative flex min-h-screen w-full items-center justify-center overflow-x-hidden bg-white p-6">
        <WatermarkOverlay />
        <main className="relative z-20 flex items-center justify-center">
          <div
            ref={checkBadgeRef}
            role="status"
            aria-label="Verifikasi berhasil"
            className="flex h-24 w-24 items-center justify-center rounded-full border-2 border-[#166534]/30 bg-[#166534] text-white shadow-[0_12px_30px_rgba(22,101,52,0.22)]"
          >
            <Check size={48} strokeWidth={2.5} aria-hidden="true" />
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-x-hidden bg-white px-4 py-8 text-[#18181B]">
      <WatermarkOverlay />

      <main className="relative z-20 w-full max-w-sm">
        <div className="relative overflow-hidden rounded-[8px] border border-[#E4E4E7] bg-white p-5 shadow-[0_12px_32px_rgba(0,0,0,0.1)]">
          <SurfaceWatermark variant="light" />

          <div className="relative z-10 flex flex-col items-center text-center">
            <div className="flex h-12 w-[160px] items-center justify-center overflow-hidden">
              <img
                src={papLogo}
                alt="PaP Asist"
                width={2000}
                height={2000}
                className="h-[190px] w-[190px] max-w-none select-none object-contain"
              />
            </div>

            {viewState === 'loading' && (
              <div role="status" aria-live="polite" className="py-8">
                <p className="text-sm font-semibold text-[#18181B]">
                  Memeriksa sesi kode QR...
                </p>
              </div>
            )}

            {viewState === 'pending' && (
              <div className="mt-2 w-full text-left">
                <h1 className="text-center text-base font-bold text-[#18181B]">
                  Verifikasi Registrasi Admin
                </h1>

                <div className="mt-3.5 space-y-2 rounded-[8px] border border-[#E4E4E7] bg-[#FAFAFA] p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#52525B]">Nama Admin</span>
                    <span className="truncate font-bold text-[#18181B]">{adminName}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#52525B]">Email Baru</span>
                    <span className="truncate font-semibold text-[#18181B]">{adminEmail}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-[#E4E4E7] pt-2">
                    <span className="text-[#52525B]">Sisa Waktu QR</span>
                    <span className="tabular-nums font-bold text-[#CC0000]">
                      {formatCountdown(secondsLeft)}
                    </span>
                  </div>
                </div>

                {errorDetail && (
                  <p
                    role="alert"
                    className="mt-3 rounded-[6px] border border-[#CC0000]/30 bg-[#FEF2F2] px-3 py-2 text-xs font-medium text-[#991B1B]"
                  >
                    {errorDetail}
                  </p>
                )}

                <div className="mt-4 flex flex-col gap-2.5">
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => {
                      void handleDecision('verify');
                    }}
                    className="min-h-[48px] w-full cursor-pointer rounded-[8px] bg-[#CC0000] px-4 py-3 text-sm font-bold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                  >
                    {isSubmitting ? 'Memproses...' : 'Verifikasi'}
                  </button>

                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => {
                      void handleDecision('cancel');
                    }}
                    className="min-h-[48px] w-full cursor-pointer rounded-[8px] border border-[#D4D4D8] bg-white px-4 py-3 text-sm font-semibold text-[#18181B] transition-colors hover:bg-[#F4F4F5] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                  >
                    Batal
                  </button>
                </div>
              </div>
            )}

            {viewState === 'cancelled' && (
              <div role="status" className="py-6">
                <p className="text-base font-bold text-[#18181B]">Registrasi dibatalkan</p>
                <p className="mt-1.5 text-xs text-[#52525B]">
                  Seluruh proses registrasi akun admin pada perangkat utama telah dihentikan.
                </p>
              </div>
            )}

            {(viewState === 'expired' || viewState === 'invalid') && (
              <div role="alert" className="py-6">
                <p className="text-base font-bold text-[#18181B]">
                  Kode QR kedaluwarsa atau sudah digunakan
                </p>
                <p className="mt-1.5 text-xs text-[#52525B]">
                  {errorDetail || 'Silakan buat kode QR baru pada layar registrasi utama.'}
                </p>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
