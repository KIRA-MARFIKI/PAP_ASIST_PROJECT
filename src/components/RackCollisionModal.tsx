import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, RotateCcw, X } from 'lucide-react';
import { useAnimatedPresence } from '../hooks/useAnimatedPresence';
import { RackCollisionItem, RackCollisionResolution } from '../types/part';
import { SurfaceWatermark } from './WatermarkOverlay';

interface RackCollisionModalProps {
  isOpen: boolean;
  collisions: RackCollisionItem[];
  occupiedRackCodes?: ReadonlySet<string>;
  isSubmitting?: boolean;
  onConfirmRelocations: (resolutions: RackCollisionResolution[]) => Promise<void> | void;
  onCancel: () => void;
}

export function RackCollisionModal({
  isOpen,
  collisions,
  occupiedRackCodes,
  isSubmitting = false,
  onConfirmRelocations,
  onCancel,
}: RackCollisionModalProps) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const shouldRender = useAnimatedPresence(isOpen && collisions.length > 0, backdropRef, dialogRef);

  const [targetCodesByDisplacedKey, setTargetCodesByDisplacedKey] = useState<
    Record<string, string>
  >({});
  const [errorByDisplacedKey, setErrorByDisplacedKey] = useState<Record<string, string>>({});
  const [globalError, setGlobalError] = useState('');

  useEffect(() => {
    if (!isOpen || collisions.length === 0) return;
    const initialMap: Record<string, string> = {};
    for (const item of collisions) {
      initialMap[item.displacedPartCodeKey] = item.suggestedNewRackCode;
    }
    setTargetCodesByDisplacedKey(initialMap);
    setErrorByDisplacedKey({});
    setGlobalError('');
  }, [isOpen, collisions]);

  useEffect(() => {
    if (!isOpen || collisions.length === 0) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (!isSubmitting) {
          onCancel();
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, collisions.length, isSubmitting, onCancel]);

  const contestedUpperSet = useMemo(() => {
    const set = new Set<string>();
    for (const item of collisions) {
      set.add(item.contestedRackCode.trim().toUpperCase());
    }
    return set;
  }, [collisions]);

  const suggestedUpperSet = useMemo(() => {
    const set = new Set<string>();
    for (const item of collisions) {
      set.add(item.suggestedNewRackCode.trim().toUpperCase());
    }
    return set;
  }, [collisions]);

  const handleResetAllSuggested = () => {
    const nextMap: Record<string, string> = {};
    for (const item of collisions) {
      nextMap[item.displacedPartCodeKey] = item.suggestedNewRackCode;
    }
    setTargetCodesByDisplacedKey(nextMap);
    setErrorByDisplacedKey({});
    setGlobalError('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmitting || collisions.length === 0) return;

    const nextFieldErrors: Record<string, string> = {};
    const chosenUpperCount = new Map<string, number>();

    for (const item of collisions) {
      const raw = (targetCodesByDisplacedKey[item.displacedPartCodeKey] ?? '').trim().toUpperCase();
      if (raw && raw !== '-') {
        chosenUpperCount.set(raw, (chosenUpperCount.get(raw) ?? 0) + 1);
      }
    }

    const resolutions: RackCollisionResolution[] = [];

    for (const item of collisions) {
      const raw = (targetCodesByDisplacedKey[item.displacedPartCodeKey] ?? '').trim().toUpperCase();

      if (!raw || raw === '-') {
        nextFieldErrors[item.displacedPartCodeKey] = 'Kode rak tujuan baru wajib diisi.';
        continue;
      }

      if (raw === item.contestedRackCode.trim().toUpperCase() || contestedUpperSet.has(raw)) {
        nextFieldErrors[item.displacedPartCodeKey] =
          `Kode rak ${raw} sedang diminta oleh part sebenarnya. Pilih kode rak lain.`;
        continue;
      }

      if ((chosenUpperCount.get(raw) ?? 0) > 1) {
        nextFieldErrors[item.displacedPartCodeKey] =
          `Kode rak ${raw} dipilih lebih dari satu kali dalam daftar pemindahan ini.`;
        continue;
      }

      const isPreSuggestedSlot = suggestedUpperSet.has(raw);
      if (!isPreSuggestedSlot && occupiedRackCodes && occupiedRackCodes.has(raw)) {
        nextFieldErrors[item.displacedPartCodeKey] =
          `Kode rak ${raw} sudah ditempati oleh part lain di gudang. Gunakan slot kosong seperti ${item.suggestedNewRackCode}.`;
        continue;
      }

      const keepsAutoDummySlot = raw === item.suggestedNewRackCode.trim().toUpperCase();
      resolutions.push({
        displacedPartCodeKey: item.displacedPartCodeKey,
        newRackCode: raw,
        isDummyRack: keepsAutoDummySlot,
      });
    }

    if (Object.keys(nextFieldErrors).length > 0) {
      setErrorByDisplacedKey(nextFieldErrors);
      setGlobalError('Periksa kembali kode rak tujuan yang ditandai merah di bawah.');
      return;
    }

    setErrorByDisplacedKey({});
    setGlobalError('');
    await onConfirmRelocations(resolutions);
  };

  if (!shouldRender) return null;

  return (
    <div
      ref={backdropRef}
      onMouseDown={(e) => {
        if (e.target === backdropRef.current && !isSubmitting) {
          onCancel();
        }
      }}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rack-collision-modal-title"
    >
      <div
        ref={dialogRef}
        className="relative flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-[8px] border border-[#E4E4E7] bg-white shadow-[0_20px_48px_rgba(0,0,0,0.22)]"
      >
        <SurfaceWatermark variant="light" />

        <div className="relative z-10 flex max-h-[92vh] flex-col overflow-hidden">
          <div className="flex items-start justify-between gap-3 border-b border-[#E4E4E7] px-5 py-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] border border-[#CC0000]/30 bg-[#FEF2F2] text-[#CC0000]">
                <AlertTriangle size={20} strokeWidth={1.85} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h2
                  id="rack-collision-modal-title"
                  className="text-base sm:text-lg font-bold text-[#18181B]"
                >
                  Bentrok Kode Rak Dummy Terdeteksi
                </h2>
                <p className="tabular-nums mt-0.5 text-xs font-medium text-[#52525B]">
                  {collisions.length} kode rak perlu dipindahkan terlebih dahulu
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onCancel}
              disabled={isSubmitting}
              aria-label="Tutup dan batalkan pemindahan rak"
              title="Batal"
              className="flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-[#E4E4E7] bg-white text-[#18181B] transition-colors hover:bg-[#F4F4F5] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
            >
              <X size={20} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>

          <form onSubmit={handleSubmit} noValidate className="flex flex-1 flex-col overflow-hidden">
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div className="rounded-[8px] border border-[#E4E4E7] bg-[#FAFAFA] px-3.5 py-3 text-xs leading-relaxed text-[#3F3F46]">
                Kode rak yang akan digunakan oleh part sebenarnya saat ini sedang ditempati oleh part berstatus rak dummy. Pindahkan rak part dummy terlebih dahulu agar kode rak dapat digunakan oleh part sebenarnya.
              </div>

              {collisions.length > 1 && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleResetAllSuggested}
                    disabled={isSubmitting}
                    className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-[8px] border border-[#D4D4D8] bg-white px-3.5 py-2 text-xs font-semibold text-[#18181B] transition-colors hover:bg-[#F4F4F5] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                  >
                    <RotateCcw size={15} strokeWidth={1.75} aria-hidden="true" />
                    <span>Isi Otomatis Semua ke Slot Kosong Berikutnya</span>
                  </button>
                </div>
              )}

              {globalError && (
                <div
                  role="alert"
                  className="rounded-[8px] border border-[#CC0000]/30 bg-[#FEF2F2] px-3.5 py-2.5 text-xs font-medium text-[#991B1B]"
                >
                  {globalError}
                </div>
              )}

              <div className="space-y-3.5">
                {collisions.map((item, idx) => {
                  const currentTarget =
                    targetCodesByDisplacedKey[item.displacedPartCodeKey] ??
                    item.suggestedNewRackCode;
                  const fieldError = errorByDisplacedKey[item.displacedPartCodeKey];
                  const inputId = `collision-target-rack-${idx}`;

                  return (
                    <div
                      key={`${item.displacedPartCodeKey}-${item.contestedRackCode}`}
                      className="rounded-[8px] border border-[#E4E4E7] bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F4F4F5] pb-2.5">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-[#52525B]">
                            Kode Rak Diperebutkan:
                          </span>
                          <span className="tabular-nums rounded-[6px] border border-[#CC0000]/35 bg-[#FEF2F2] px-2.5 py-0.5 text-xs font-bold text-[#CC0000]">
                            {item.contestedRackCode}
                          </span>
                        </div>
                        <span className="tabular-nums text-[11px] font-semibold text-[#52525B]">
                          Bentrok #{idx + 1}
                        </span>
                      </div>

                      <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div className="rounded-[6px] border border-[#E4E4E7] bg-[#FAFAFA] p-2.5">
                          <span className="block text-[11px] font-semibold text-[#166534]">
                            Part Sebenarnya (Akan Menempati Rak Ini)
                          </span>
                          <span className="tabular-nums mt-1 block text-xs font-bold text-[#18181B]">
                            {item.incomingPartCodeDisplay}
                          </span>
                          <span className="mt-0.5 block text-xs text-[#3F3F46]">
                            {item.incomingOfficialName}
                          </span>
                        </div>

                        <div className="rounded-[6px] border border-[#CC0000]/25 bg-[#FEF2F2]/40 p-2.5">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[11px] font-semibold text-[#991B1B]">
                              Part Dummy Saat Ini (Perlu Dipindahkan)
                            </span>
                            <span className="rounded-[4px] border border-[#D4D4D8] bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#18181B]">
                              {item.displacedCategory === 'fast' ? 'Fast Moving' : 'Slow Moving'}
                            </span>
                          </div>
                          <span className="tabular-nums mt-1 block text-xs font-bold text-[#18181B]">
                            {item.displacedPartCodeDisplay}
                          </span>
                          <span className="mt-0.5 block text-xs text-[#3F3F46]">
                            {item.displacedOfficialName}
                          </span>
                        </div>
                      </div>

                      <div className="mt-3">
                        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                          <label
                            htmlFor={inputId}
                            className="block text-xs font-semibold text-[#18181B]"
                          >
                            Tujuan Rak Baru untuk Part Dummy ({item.displacedPartCodeDisplay})
                          </label>
                          {currentTarget.trim().toUpperCase() !==
                            item.suggestedNewRackCode.toUpperCase() && (
                            <button
                              type="button"
                              onClick={() => {
                                setTargetCodesByDisplacedKey((prev) => ({
                                  ...prev,
                                  [item.displacedPartCodeKey]: item.suggestedNewRackCode,
                                }));
                                setErrorByDisplacedKey((prev) => {
                                  const next = { ...prev };
                                  delete next[item.displacedPartCodeKey];
                                  return next;
                                });
                              }}
                              className="cursor-pointer text-xs font-semibold text-[#CC0000] hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#CC0000]"
                            >
                              Gunakan saran otomatis ({item.suggestedNewRackCode})
                            </button>
                          )}
                        </div>
                        <input
                          id={inputId}
                          type="text"
                          value={currentTarget}
                          disabled={isSubmitting}
                          onChange={(e) => {
                            const val = e.target.value.toUpperCase();
                            setTargetCodesByDisplacedKey((prev) => ({
                              ...prev,
                              [item.displacedPartCodeKey]: val,
                            }));
                            if (fieldError) {
                              setErrorByDisplacedKey((prev) => {
                                const next = { ...prev };
                                delete next[item.displacedPartCodeKey];
                                return next;
                              });
                            }
                          }}
                          placeholder={`Contoh: ${item.suggestedNewRackCode}`}
                          className={`tabular-nums min-h-[44px] w-full rounded-[8px] border bg-white px-3.5 py-2 text-sm font-semibold text-[#18181B] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#CC0000] ${
                            fieldError
                              ? 'border-[#CC0000] focus-visible:border-[#CC0000]'
                              : 'border-[#D4D4D8] focus-visible:border-[#CC0000]'
                          }`}
                        />
                        <p className="mt-1 text-[11px] text-[#52525B]">
                          Slot kosong Ruang A berikutnya yang disarankan:{' '}
                          <span className="tabular-nums font-semibold text-[#18181B]">
                            {item.suggestedNewRackCode}
                          </span>
                        </p>
                        {fieldError && (
                          <p className="mt-1 text-xs font-medium text-[#CC0000]">{fieldError}</p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col-reverse gap-2.5 border-t border-[#E4E4E7] bg-[#FAFAFA] px-5 py-3.5 sm:flex-row sm:items-center sm:justify-end">
              <button
                type="button"
                onClick={onCancel}
                disabled={isSubmitting}
                className="min-h-[44px] cursor-pointer rounded-[8px] border border-[#D4D4D8] bg-white px-4 py-2 text-sm font-semibold text-[#18181B] transition-colors hover:bg-[#F4F4F5] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
              >
                Batal
              </button>

              <button
                type="submit"
                disabled={isSubmitting}
                className="min-h-[44px] cursor-pointer rounded-[8px] bg-[#CC0000] px-5 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
              >
                {isSubmitting ? 'Memindahkan Rak & Menyimpan...' : 'Pindahkan Rak & Simpan'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
