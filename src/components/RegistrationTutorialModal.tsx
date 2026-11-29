import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useAnimatedPresence } from '../hooks/useAnimatedPresence';
import { SurfaceWatermark } from './WatermarkOverlay';

interface RegistrationTutorialModalProps {
  isOpen: boolean;
  cooldownSecondsLeft: number;
  onClose: () => void;
}

function formatTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function RegistrationTutorialModal({
  isOpen,
  cooldownSecondsLeft,
  onClose,
}: RegistrationTutorialModalProps) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const shouldRender = useAnimatedPresence(isOpen, backdropRef, dialogRef);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onClose]);

  if (!shouldRender) return null;

  return (
    <div
      ref={backdropRef}
      onMouseDown={(e) => {
        if (e.target === backdropRef.current) onClose();
      }}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tutorial-registrasi-title"
    >
      <div
        ref={dialogRef}
        className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-[8px] border border-[#E4E4E7] bg-white shadow-[0_16px_40px_rgba(0,0,0,0.2)]"
      >
        <SurfaceWatermark variant="light" />

        <div className="relative z-10 p-5">
          <div className="flex items-start justify-between gap-3 border-b border-[#E4E4E7] pb-3.5">
            <div>
              <span className="inline-flex items-center rounded-[6px] border border-[#CC0000]/30 bg-[#FEF2F2] px-2.5 py-0.5 text-[11px] font-bold text-[#CC0000]">
                Panduan Registrasi Wajib
              </span>
              <h2
                id="tutorial-registrasi-title"
                className="mt-1.5 text-base sm:text-lg font-bold text-[#18181B]"
              >
                Tutorial Registrasi Akun Admin Baru
              </h2>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup tutorial registrasi"
              title="Tutup"
              className="flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-[#E4E4E7] bg-white text-[#18181B] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
            >
              <X size={20} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>

          {cooldownSecondsLeft > 0 && (
            <div className="mt-3.5 rounded-[8px] border border-[#CC0000]/30 bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#991B1B]">
              Anda telah melakukan 3 kali kesalahan saat registrasi. Formulir dikunci sementara dan diulang dari Langkah 1 dalam{' '}
              <span className="tabular-nums font-bold text-[#CC0000]">
                {formatTimer(cooldownSecondsLeft)}
              </span>
              .
            </div>
          )}

          <p className="mt-3.5 text-xs sm:text-sm leading-relaxed text-[#3F3F46]">
            Ikuti 4 langkah berurutan di bawah ini agar penggantian akun default berhasil tanpa penguncian ulang:
          </p>

          <ol className="mt-3.5 space-y-2.5 text-xs sm:text-sm leading-relaxed text-[#18181B]">
            <li className="rounded-[8px] border border-[#E4E4E7] bg-[#FAFAFA] p-3">
              <span className="tabular-nums font-bold text-[#CC0000]">1. Verifikasi Email Baru:</span>{' '}
              Masukkan email default (<code className="rounded bg-[#F4F4F5] px-1 py-0.5 font-semibold">adminpapasist@papasist.com</code>) dan email aktif baru Anda, klik{' '}
              <span className="font-semibold">Kirim Link Verifikasi</span>, lalu klik tautan verifikasi di kotak masuk email baru tersebut.
            </li>
            <li className="rounded-[8px] border border-[#E4E4E7] bg-[#FAFAFA] p-3">
              <span className="tabular-nums font-bold text-[#CC0000]">2. Nama &amp; Password Baru:</span>{' '}
              Isi nama admin baru (berbeda dari nama default) dan buat password baru minimal 8 karakter yang wajib memuat huruf besar (<code className="rounded bg-[#F4F4F5] px-1 py-0.5 font-semibold">A-Z</code>), huruf kecil (<code className="rounded bg-[#F4F4F5] px-1 py-0.5 font-semibold">a-z</code>), serta angka (<code className="rounded bg-[#F4F4F5] px-1 py-0.5 font-semibold">0-9</code>).
            </li>
            <li className="rounded-[8px] border border-[#E4E4E7] bg-[#FAFAFA] p-3">
              <span className="tabular-nums font-bold text-[#CC0000]">3. Verifikasi QR dengan HP:</span>{' '}
              Pindai kode QR pada layar dengan kamera HP Anda. Pada popup di layar HP, tekan{' '}
              <span className="font-semibold">Verifikasi</span> untuk melanjutkan ke langkah PIN, atau tekan{' '}
              <span className="font-semibold">Batal</span> untuk membatalkan seluruh proses registrasi.
            </li>
            <li className="rounded-[8px] border border-[#E4E4E7] bg-[#FAFAFA] p-3">
              <span className="tabular-nums font-bold text-[#CC0000]">4. Ganti PIN 12 Angka:</span>{' '}
              Masukkan PIN lama (<code className="tabular-nums rounded bg-[#F4F4F5] px-1 py-0.5 font-semibold">123456789012</code>) untuk verifikasi awal, lalu buat PIN 12 angka baru yang berbeda dari PIN sebelumnya.
            </li>
          </ol>

          <button
            type="button"
            onClick={onClose}
            className="mt-5 min-h-[44px] w-full cursor-pointer rounded-[8px] bg-[#CC0000] px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
          >
            Saya Mengerti
          </button>
        </div>
      </div>
    </div>
  );
}
