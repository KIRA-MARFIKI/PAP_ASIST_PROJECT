import { ChangeEvent, DragEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import gsap from 'gsap';
import { ChevronDown, ChevronUp, Download, FileClock, Upload, X } from 'lucide-react';
import {
  analyzeUploadBatchWithAi,
  MAX_UPLOAD_AI_BATCH,
  normalizePartCodeKey,
  prepareUploadRowsWithRuangAAndCollisions,
} from '../services/partsRepository';
import {
  ParsedWarehouseRow,
  PartItem,
  RackCollisionItem,
  RackCollisionResolution,
  WarehouseParseResult,
} from '../types/part';
import { resolveAccessoryApparelRack } from '../utils/rackRules';
import {
  downloadWarehouseTemplateCsv,
  parseWarehouseFile,
} from '../utils/warehouseUploadParser';
import { RackCollisionModal } from './RackCollisionModal';
import { SurfaceWatermark } from './WatermarkOverlay';

interface UploadDataModalProps {
  isOpen: boolean;
  existingParts?: PartItem[];
  onClose: () => void;
  onProcessUpload: (
    fileName: string,
    parsed: WarehouseParseResult,
    relocations?: RackCollisionResolution[]
  ) => Promise<{ saved: boolean; storageError?: string }>;
  onOpenHistory: () => void;
}

interface UploadAiProgressState {
  currentBatch: number;
  totalBatches: number;
  analyzedParts: number;
  totalTargetParts: number;
}

interface UploadClassificationSummary {
  fastCount: number;
  slowCount: number;
  aiClassifiedCount: number;
  localOrExcelCount: number;
}

const ACCEPTED_EXTENSIONS = ['.xlsx', '.xls', '.csv'];
const AI_BATCH_THROTTLE_MS = 4200;

export function UploadDataModal({
  isOpen,
  existingParts = [],
  onClose,
  onProcessUpload,
  onOpenHistory,
}: UploadDataModalProps) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewParsed, setPreviewParsed] = useState<WarehouseParseResult | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [uploadStage, setUploadStage] = useState<'idle' | 'analyzing_ai' | 'saving_db'>('idle');
  const [aiProgress, setAiProgress] = useState<UploadAiProgressState | null>(null);
  const [aiNoticeBanner, setAiNoticeBanner] = useState('');
  const [fileError, setFileError] = useState('');
  const [storageWarning, setStorageWarning] = useState('');
  const [savedSummary, setSavedSummary] = useState<{
    fileName: string;
    parsed: WarehouseParseResult;
    classification: UploadClassificationSummary;
    newDummyRacksCreated: number;
    collisionsResolvedCount: number;
  } | null>(null);
  const [pendingCollisionState, setPendingCollisionState] = useState<{
    fileName: string;
    finalParsed: WarehouseParseResult;
    collisions: RackCollisionItem[];
    occupiedRackCodes: Set<string>;
    newDummyRacksCreated: number;
    classification: UploadClassificationSummary;
  } | null>(null);
  const [showFailedDetail, setShowFailedDetail] = useState(false);

  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isClosingRef = useRef(false);
  const skipAiRequestedRef = useRef(false);

  const isBusy = isParsing || isSaving;

  const handleClose = useCallback(() => {
    if (isClosingRef.current || isBusy) return;
    isClosingRef.current = true;

    const backdrop = backdropRef.current;
    const dialog = dialogRef.current;
    if (!backdrop || !dialog) {
      isClosingRef.current = false;
      onClose();
      return;
    }

    const mm = gsap.matchMedia();
    let handled = false;
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      handled = true;
      gsap.to(backdrop, { opacity: 0, duration: 0.16, ease: 'power2.in' });
      gsap.to(dialog, {
        opacity: 0,
        y: 8,
        duration: 0.16,
        ease: 'power2.in',
        onComplete: () => {
          isClosingRef.current = false;
          mm.revert();
          onClose();
        },
      });
    });
    mm.add('(prefers-reduced-motion: reduce)', () => {
      handled = true;
      isClosingRef.current = false;
      mm.revert();
      onClose();
    });

    if (!handled) {
      isClosingRef.current = false;
      mm.revert();
      onClose();
    }
  }, [isBusy, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    isClosingRef.current = false;
    skipAiRequestedRef.current = false;
    setSelectedFile(null);
    setPreviewParsed(null);
    setFileError('');
    setStorageWarning('');
    setAiNoticeBanner('');
    setAiProgress(null);
    setUploadStage('idle');
    setSavedSummary(null);
    setPendingCollisionState(null);
    setShowFailedDetail(false);
    setIsDragging(false);
    setIsParsing(false);
    setIsSaving(false);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const backdrop = backdropRef.current;
    const dialog = dialogRef.current;
    if (!backdrop || !dialog) return;

    const mm = gsap.matchMedia();
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.fromTo(backdrop, { opacity: 0 }, { opacity: 1, duration: 0.2, ease: 'power2.out' });
      gsap.fromTo(
        dialog,
        { opacity: 0, y: 12 },
        { opacity: 1, y: 0, duration: 0.22, ease: 'power2.out' }
      );
    });
    mm.add('(prefers-reduced-motion: reduce)', () => {
      gsap.set(backdrop, { opacity: 1 });
      gsap.set(dialog, { opacity: 1, y: 0 });
    });

    return () => mm.revert();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        handleClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, handleClose]);

  const acceptAndParseFile = async (file: File) => {
    const lowerName = file.name.toLowerCase();
    const isValidExt = ACCEPTED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
    if (!isValidExt) {
      setFileError('Format file tidak didukung. Pilih file .xlsx, .xls, atau .csv.');
      setSelectedFile(null);
      setPreviewParsed(null);
      return;
    }

    setFileError('');
    setStorageWarning('');
    setAiNoticeBanner('');
    setAiProgress(null);
    setUploadStage('idle');
    setSavedSummary(null);
    setPendingCollisionState(null);
    setShowFailedDetail(false);
    setSelectedFile(file);
    setPreviewParsed(null);
    setIsParsing(true);

    try {
      const parsed = await parseWarehouseFile(file);
      setPreviewParsed(parsed);
      setShowFailedDetail(parsed.failedRows.length > 0);
    } catch {
      setFileError(
        'Gagal membaca isi file spreadsheet. Pastikan file berisi kolom No Part dan Nama Part lalu coba lagi.'
      );
    } finally {
      setIsParsing(false);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void acceptAndParseFile(file);
    }
    // Reset nilai input agar file yang sama dapat dipilih ulang.
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void acceptAndParseFile(file);
    }
  };

  const existingByKey = useMemo(() => {
    const map = new Map<string, PartItem>();
    for (const part of existingParts) {
      map.set(normalizePartCodeKey(part.kodePart), part);
      map.set(normalizePartCodeKey(part.id), part);
    }
    return map;
  }, [existingParts]);

  const handleSkipAiNow = () => {
    skipAiRequestedRef.current = true;
  };

  const executeStageTwoDatabaseSave = async (params: {
    fileName: string;
    finalParsed: WarehouseParseResult;
    newDummyRacksCreated: number;
    classification: UploadClassificationSummary;
    relocations: RackCollisionResolution[];
  }) => {
    setIsSaving(true);
    setUploadStage('saving_db');
    setFileError('');
    setStorageWarning('');

    try {
      const outcome = await onProcessUpload(
        params.fileName,
        params.finalParsed,
        params.relocations
      );
      if (!outcome.saved) {
        setFileError(
          outcome.storageError ||
            'Gagal menyimpan data ke database gudang. Periksa koneksi lalu coba lagi.'
        );
        return;
      }
      if (outcome.storageError) {
        setStorageWarning(outcome.storageError);
      }

      setPendingCollisionState(null);
      setSavedSummary({
        fileName: params.fileName,
        parsed: params.finalParsed,
        classification: params.classification,
        newDummyRacksCreated: params.newDummyRacksCreated,
        collisionsResolvedCount: params.relocations.length,
      });
    } catch {
      setFileError('Gagal menyimpan data ke database gudang. Periksa koneksi lalu coba lagi.');
    } finally {
      setIsSaving(false);
      setUploadStage('idle');
      setAiProgress(null);
    }
  };

  const handleConfirmSave = async () => {
    if (!selectedFile || !previewParsed || previewParsed.validRows.length === 0 || isBusy) return;
    setIsSaving(true);
    skipAiRequestedRef.current = false;
    setFileError('');
    setStorageWarning('');
    setAiNoticeBanner('');

    let pausedForCollisionModal = false;

    try {
      const workingRows: ParsedWarehouseRow[] = previewParsed.validRows.map((row) => ({
        ...row,
        aliases: [...row.aliases],
      }));
      const rowIndexByKey = new Map<string, number>();
      workingRows.forEach((row, idx) => {
        rowIndexByKey.set(row.normalizedKey, idx);
      });

      const targetRowsForAi: ParsedWarehouseRow[] = [];
      let preVerifiedByAiCount = 0;

      for (const row of workingRows) {
        const prev = existingByKey.get(row.normalizedKey);
        const needsSubstitutionName =
          /^kode\s+pengganti:/i.test(row.namaResmi.trim()) ||
          /^\d{10,12}$/.test(row.namaResmi.trim());

        if (row.hasExplicitCategory) {
          continue;
        }

        if (prev && prev.aiEnriched && !needsSubstitutionName) {
          row.kategori = prev.kategori;
          row.aiEnriched = true;
          preVerifiedByAiCount += 1;
          continue;
        }

        targetRowsForAi.push(row);
      }

      let newlyClassifiedByAiCount = 0;

      if (targetRowsForAi.length > 0) {
        const totalBatches = Math.ceil(targetRowsForAi.length / MAX_UPLOAD_AI_BATCH);
        setUploadStage('analyzing_ai');
        setAiProgress({
          currentBatch: 1,
          totalBatches,
          analyzedParts: 0,
          totalTargetParts: targetRowsForAi.length,
        });

        for (let b = 0; b < totalBatches; b += 1) {
          if (skipAiRequestedRef.current) {
            setAiNoticeBanner(
              `Analisis AI dilewati manual oleh admin setelah ${newlyClassifiedByAiCount} part. Sisa part disimpan dengan klasifikasi standar AHASS lokal.`
            );
            break;
          }

          if (b > 0) {
            for (let elapsed = 0; elapsed < AI_BATCH_THROTTLE_MS; elapsed += 200) {
              if (skipAiRequestedRef.current) break;
              await new Promise((resolve) => window.setTimeout(resolve, 200));
            }
            if (skipAiRequestedRef.current) {
              setAiNoticeBanner(
                `Analisis AI dilewati manual oleh admin setelah ${newlyClassifiedByAiCount} part. Sisa part disimpan dengan klasifikasi standar AHASS lokal.`
              );
              break;
            }
          }

          const slice = targetRowsForAi.slice(
            b * MAX_UPLOAD_AI_BATCH,
            (b + 1) * MAX_UPLOAD_AI_BATCH
          );

          setAiProgress({
            currentBatch: b + 1,
            totalBatches,
            analyzedParts: b * MAX_UPLOAD_AI_BATCH,
            totalTargetParts: targetRowsForAi.length,
          });

          const batchRes = await analyzeUploadBatchWithAi(
            slice.map((item) => ({
              partCode: item.kodePart,
              officialName: item.namaResmi,
              substitutedBy: item.substitutedBy,
            }))
          );

          if (batchRes.failed) {
            setAiNoticeBanner(
              batchRes.rateLimited
                ? `Kuota AI sementara tercapai pada batch ${b + 1}. Hasil AI untuk ${newlyClassifiedByAiCount} part pertama tetap dipakai, sisanya menggunakan klasifikasi standar AHASS lokal sebelum disimpan.`
                : `Layanan AI mengalami gangguan pada batch ${b + 1}. Hasil AI untuk ${newlyClassifiedByAiCount} part pertama tetap dipakai, sisanya menggunakan klasifikasi standar AHASS lokal.`
            );
            break;
          }

          for (const aiItem of batchRes.results) {
            const key = normalizePartCodeKey(aiItem.partCode);
            const targetIdx = rowIndexByKey.get(key);
            if (targetIdx === undefined) continue;
            const targetRow = workingRows[targetIdx];

            if (aiItem.category === 'fast' || aiItem.category === 'slow') {
              targetRow.kategori = aiItem.category;
              targetRow.aiClassified = true;
              newlyClassifiedByAiCount += 1;
            }

            if (
              aiItem.officialName &&
              !/^kode\s+pengganti/i.test(aiItem.officialName.trim()) &&
              (/^kode\s+pengganti:/i.test(targetRow.namaResmi.trim()) ||
                /^\d{10,12}$/.test(targetRow.namaResmi.trim()))
            ) {
              targetRow.namaResmi = aiItem.officialName.trim().toUpperCase();
              if (!targetRow.hasExplicitRack && targetRow.kodeRak === '-') {
                const rackSuggestion = resolveAccessoryApparelRack({
                  partCode: targetRow.kodePart,
                  officialName: targetRow.namaResmi,
                });
                if (rackSuggestion.suggestedRackCode) {
                  targetRow.kodeRak = rackSuggestion.suggestedRackCode;
                  targetRow.isDummyRack = true;
                  targetRow.itemGroup = rackSuggestion.itemGroup;
                }
              }
            }

            if (Array.isArray(aiItem.aliases) && aiItem.aliases.length > 0) {
              targetRow.aliases = Array.from(
                new Set([...targetRow.aliases, ...aiItem.aliases])
              );
            }
          }

          setAiProgress({
            currentBatch: b + 1,
            totalBatches,
            analyzedParts: Math.min((b + 1) * MAX_UPLOAD_AI_BATCH, targetRowsForAi.length),
            totalTargetParts: targetRowsForAi.length,
          });
        }
      }

      const {
        preparedRows,
        collisions,
        newDummyRacksCreated,
        occupiedRackCodes,
      } = prepareUploadRowsWithRuangAAndCollisions(workingRows, existingParts);

      const fastCount = preparedRows.filter((r) => r.kategori === 'fast').length;
      const slowCount = preparedRows.filter((r) => r.kategori === 'slow').length;
      const totalAiCount = preVerifiedByAiCount + newlyClassifiedByAiCount;
      const localOrExcelCount = Math.max(0, preparedRows.length - totalAiCount);

      const classification: UploadClassificationSummary = {
        fastCount,
        slowCount,
        aiClassifiedCount: totalAiCount,
        localOrExcelCount,
      };

      const finalParsed: WarehouseParseResult = {
        ...previewParsed,
        validRows: preparedRows,
      };

      if (collisions.length > 0) {
        pausedForCollisionModal = true;
        setPendingCollisionState({
          fileName: selectedFile.name,
          finalParsed,
          collisions,
          occupiedRackCodes,
          newDummyRacksCreated,
          classification,
        });
        setIsSaving(false);
        setUploadStage('idle');
        setAiProgress(null);
        return;
      }

      await executeStageTwoDatabaseSave({
        fileName: selectedFile.name,
        finalParsed,
        newDummyRacksCreated,
        classification,
        relocations: [],
      });
    } catch {
      setFileError('Gagal menyimpan data ke database gudang. Periksa koneksi lalu coba lagi.');
    } finally {
      if (!pausedForCollisionModal) {
        setIsSaving(false);
        setUploadStage('idle');
        setAiProgress(null);
      }
    }
  };

  if (!isOpen) return null;

  const activeParsed = savedSummary?.parsed ?? previewParsed;
  const partialNotes: string[] = [];
  if (activeParsed?.missingRack) {
    partialNotes.push(
      'kolom kode rak tidak ditemukan (part baru dialokasikan otomatis ke rak Ruang A)'
    );
  }
  if (activeParsed?.missingPrice) {
    partialNotes.push('kolom harga tidak ditemukan (dapat dilengkapi dari referensi Honda Cengkareng)');
  }
  if (activeParsed?.missingStock) {
    partialNotes.push('kolom stok tidak ditemukan (status stok ditandai Belum Diatur)');
  }
  const hasPartialColumns = partialNotes.length > 0;

  return (
    <div
      ref={backdropRef}
      onMouseDown={(e) => {
        if (e.target === backdropRef.current) handleClose();
      }}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
    >
      <div
        ref={dialogRef}
        className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-[8px] border border-[#E4E4E7] bg-white shadow-[0_16px_40px_rgba(0,0,0,0.16)]"
      >
        <SurfaceWatermark variant="light" />

        <div className="relative z-10">
          <div className="flex items-center justify-between border-b border-[#E4E4E7] px-5 py-3.5">
            <h2 id="upload-modal-title" className="text-base font-bold text-[#18181B]">
              Upload Data Baru
            </h2>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={downloadWarehouseTemplateCsv}
                aria-label="Unduh template CSV gudang"
                title="Unduh template CSV gudang"
                className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-[8px] border border-[#E4E4E7] bg-white text-[#18181B] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
              >
                <Download size={18} strokeWidth={1.75} aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={handleClose}
                disabled={isBusy}
                aria-label="Tutup jendela upload"
                title="Tutup jendela upload"
                className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-[8px] border border-[#E4E4E7] bg-white text-[#18181B] transition-colors hover:bg-[#F4F4F5] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
              >
                <X size={19} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="space-y-4 p-5">
            <p className="text-xs leading-relaxed text-[#52525B]">
              Mendukung file penuh maupun parsial multi-sheet Excel/CSV dengan minimal kolom{' '}
              <span className="font-semibold text-[#18181B]">No Part</span> dan{' '}
              <span className="font-semibold text-[#18181B]">Nama Part</span>. Baris kosong, header berulang, dan kode substitusi ditangani otomatis.
            </p>

            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={handleFileChange}
              className="hidden"
              aria-hidden="true"
            />

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`rounded-[8px] border border-dashed p-5 text-center transition-colors ${isDragging
                  ? 'border-[#CC0000] bg-[#FEF2F2]/60'
                  : 'border-[#D4D4D8] bg-white/90'
                }`}
            >
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-[8px] border border-[#E4E4E7] bg-[#F4F4F5] text-[#18181B]">
                <Upload size={20} strokeWidth={1.75} aria-hidden="true" />
              </div>
              <p className="mt-2.5 text-sm font-semibold text-[#18181B]">
                {selectedFile ? selectedFile.name : 'Pilih atau tarik file .xlsx / .csv ke sini'}
              </p>
              <p className="mt-1 text-xs text-[#52525B]">
                {selectedFile
                  ? `${Math.max(1, Math.round(selectedFile.size / 1024))} KB`
                  : 'Mendukung file Excel (.xlsx, .xls) dan CSV (.csv)'}
              </p>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isBusy}
                className="mt-3 min-h-[44px] cursor-pointer rounded-[8px] border border-[#D4D4D8] bg-white px-4 py-2 text-xs sm:text-sm font-semibold text-[#18181B] transition-colors hover:bg-[#F4F4F5] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
              >
                {selectedFile ? 'Ganti File' : 'Pilih File Gudang'}
              </button>
            </div>

            {fileError && (
              <div
                role="alert"
                className="rounded-[8px] border border-[#CC0000]/30 bg-[#FEF2F2] px-3.5 py-2.5 text-xs font-medium text-[#991B1B]"
              >
                {fileError}
              </div>
            )}

            {isParsing && (
              <p className="py-2 text-center text-sm font-medium text-[#52525B]">
                Membaca seluruh sheet dan memvalidasi data...
              </p>
            )}

            {isSaving && (
              <div
                role="status"
                aria-live="polite"
                className="space-y-2.5 rounded-[8px] border border-[#E4E4E7] bg-[#FAFAFA] p-3.5"
              >
                {uploadStage === 'analyzing_ai' && aiProgress ? (
                  <>
                    <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#18181B]">
                      <span>
                        Tahap 1/2: Memproses data part (batch{' '}
                        <span className="tabular-nums">{aiProgress.currentBatch}</span> dari{' '}
                        <span className="tabular-nums">{aiProgress.totalBatches}</span>,{' '}
                        <span className="tabular-nums">{aiProgress.analyzedParts}</span>/
                        <span className="tabular-nums">{aiProgress.totalTargetParts}</span> part)...
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-[#E4E4E7]">
                      <div
                        className="h-full rounded-full bg-[#CC0000] transition-all duration-300"
                        style={{
                          width: `${Math.max(
                            8,
                            Math.round(
                              (aiProgress.analyzedParts /
                                Math.max(1, aiProgress.totalTargetParts)) *
                                100
                            )
                          )}%`,
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-[11px] text-[#52525B]">
                        Gemini Free Tier menganalisis hingga 30 part per batch
                      </span>
                      <button
                        type="button"
                        onClick={handleSkipAiNow}
                        className="min-h-[44px] cursor-pointer rounded-[8px] border border-[#D4D4D8] bg-white px-3 py-1.5 text-xs font-semibold text-[#18181B] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                      >
                        Lewati AI &amp; Simpan Sekarang
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="text-xs font-semibold text-[#18181B]">
                      Tahap 2/2: Menyimpan data hasil analisis AI ke database Supabase...
                    </p>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-[#E4E4E7]">
                      <div className="h-full w-full rounded-full bg-[#CC0000]" />
                    </div>
                  </>
                )}
              </div>
            )}

            {aiNoticeBanner && (
              <div
                role="status"
                className="rounded-[8px] border border-[#92400E]/30 bg-[#FFFBEB] px-3.5 py-2.5 text-xs font-medium text-[#92400E]"
              >
                {aiNoticeBanner}
              </div>
            )}

            {activeParsed && (
              <div className="space-y-3 rounded-[8px] border border-[#E4E4E7] bg-white/95 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-[#18181B]">
                      {savedSummary
                        ? `Upload Selesai: ${savedSummary.fileName}`
                        : 'Pratinjau Data Sebelum Disimpan'}
                    </p>
                    <p className="text-xs text-[#52525B]">
                      Sheet terbaca:{' '}
                      <span className="font-semibold text-[#18181B]">
                        {activeParsed.sheetsProcessed.length > 0
                          ? activeParsed.sheetsProcessed.join(', ')
                          : '-'}
                      </span>
                    </p>
                  </div>

                  {savedSummary && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenHistory();
                      }}
                      aria-label="Buka Riwayat Upload"
                      title="Buka Riwayat Upload"
                      className="flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-[#E4E4E7] bg-white text-[#18181B] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                    >
                      <FileClock size={18} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 rounded-[8px] border border-[#F4F4F5] bg-[#FAFAFA] p-2.5 text-xs sm:grid-cols-3">
                  <div>
                    <span className="block text-[#52525B]">Total Baris Data</span>
                    <span className="tabular-nums text-sm font-bold text-[#18181B]">
                      {activeParsed.totalRows}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#52525B]">
                      {savedSummary ? 'Total Part Tersimpan' : 'Part Unik Siap Simpan'}
                    </span>
                    <span className="tabular-nums text-sm font-bold text-[#166534]">
                      {activeParsed.validRows.length}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#52525B]">Fast Moving</span>
                    <span className="tabular-nums text-sm font-bold text-[#18181B]">
                      {savedSummary
                        ? savedSummary.classification.fastCount
                        : activeParsed.validRows.filter((r) => r.kategori === 'fast').length}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#52525B]">Slow Moving</span>
                    <span className="tabular-nums text-sm font-bold text-[#18181B]">
                      {savedSummary
                        ? savedSummary.classification.slowCount
                        : activeParsed.validRows.filter((r) => r.kategori === 'slow').length}
                    </span>
                  </div>
                  {savedSummary && (
                    <>
                      <div>
                        <span className="block text-[#52525B]">Diklasifikasi Gemini AI</span>
                        <span className="tabular-nums text-sm font-bold text-[#166534]">
                          {savedSummary.classification.aiClassifiedCount}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[#52525B]">Standar Lokal / Excel</span>
                        <span className="tabular-nums text-sm font-bold text-[#18181B]">
                          {savedSummary.classification.localOrExcelCount}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[#52525B]">Rak Dummy Ruang A Baru Dibuat</span>
                        <span className="tabular-nums text-sm font-bold text-[#18181B]">
                          {savedSummary.newDummyRacksCreated}
                        </span>
                      </div>
                      {savedSummary.collisionsResolvedCount > 0 && (
                        <div>
                          <span className="block text-[#52525B]">Bentrok Rak Dummy Dipindahkan</span>
                          <span className="tabular-nums text-sm font-bold text-[#166534]">
                            {savedSummary.collisionsResolvedCount}
                          </span>
                        </div>
                      )}
                    </>
                  )}
                  <div>
                    <span className="block text-[#52525B]">Kode Part Duplikat Digabung</span>
                    <span className="tabular-nums text-sm font-bold text-[#18181B]">
                      {activeParsed.duplicateMergedCount}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#52525B]">Kode Substitusi</span>
                    <span className="tabular-nums text-sm font-bold text-[#18181B]">
                      {activeParsed.substitutionResolvedCount}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#52525B]">Baris Gagal</span>
                    <span className="tabular-nums text-sm font-bold text-[#CC0000]">
                      {activeParsed.failedRows.length}
                    </span>
                  </div>
                </div>

                {hasPartialColumns && (
                  <p className="rounded-[6px] border border-[#E4E4E7] bg-[#FAFAFA] px-3 py-2 text-xs text-[#3F3F46]">
                    Impor parsial terdeteksi: {partialNotes.join('; ')}. Data gudang eksisting yang sudah ada tetap dipertahankan.
                  </p>
                )}

                {storageWarning && (
                  <p className="text-xs font-medium text-[#92400E]">{storageWarning}</p>
                )}

                {activeParsed.failedRows.length > 0 && (
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#CC0000]">
                        Rincian baris tidak berhasil ({activeParsed.failedRows.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowFailedDetail((prev) => !prev)}
                        aria-expanded={showFailedDetail}
                        aria-label={
                          showFailedDetail
                            ? 'Sembunyikan rincian baris gagal'
                            : 'Tampilkan rincian baris gagal'
                        }
                        title={
                          showFailedDetail
                            ? 'Sembunyikan rincian baris gagal'
                            : 'Tampilkan rincian baris gagal'
                        }
                        className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-[8px] text-[#18181B] hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                      >
                        {showFailedDetail ? (
                          <ChevronUp size={18} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <ChevronDown size={18} strokeWidth={1.75} aria-hidden="true" />
                        )}
                      </button>
                    </div>

                    {showFailedDetail && (
                      <ul className="mt-2 max-h-40 space-y-1.5 overflow-y-auto text-xs text-[#3F3F46]">
                        {activeParsed.failedRows.map((row, idx) => (
                          <li
                            key={`${row.rowNumber}-${idx}`}
                            className="rounded-[6px] border border-[#F4F4F5] bg-[#FAFAFA] px-2.5 py-1.5"
                          >
                            <span className="tabular-nums font-semibold text-[#CC0000]">
                              {row.sheetName ? `${row.sheetName} Baris ${row.rowNumber}` : `Baris ${row.rowNumber}`}
                            </span>{' '}
                            <span className="tabular-nums text-[#52525B]">
                              ({row.rawPartCode})
                            </span>
                            : {row.reason}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={handleConfirmSave}
              disabled={
                !selectedFile ||
                !previewParsed ||
                previewParsed.validRows.length === 0 ||
                isBusy ||
                Boolean(savedSummary)
              }
              className="min-h-[44px] w-full cursor-pointer rounded-[8px] bg-[#CC0000] px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
            >
              {isSaving
                ? uploadStage === 'analyzing_ai'
                  ? 'Memproses data part...'
                  : 'Menyimpan data gudang ke Supabase...'
                : savedSummary
                  ? 'Data Sudah Disimpan'
                  : previewParsed && previewParsed.validRows.length === 0
                    ? 'Tidak Ada Data Valid untuk Disimpan'
                    : 'Analisis AI & Simpan ke Gudang'}
            </button>
          </div>
        </div>
      </div>

      <RackCollisionModal
        isOpen={pendingCollisionState !== null}
        collisions={pendingCollisionState?.collisions ?? []}
        occupiedRackCodes={pendingCollisionState?.occupiedRackCodes}
        isSubmitting={isSaving}
        onConfirmRelocations={async (resolutions) => {
          if (!pendingCollisionState) return;
          await executeStageTwoDatabaseSave({
            fileName: pendingCollisionState.fileName,
            finalParsed: pendingCollisionState.finalParsed,
            newDummyRacksCreated: pendingCollisionState.newDummyRacksCreated,
            classification: pendingCollisionState.classification,
            relocations: resolutions,
          });
        }}
        onCancel={() => {
          if (isSaving) return;
          setPendingCollisionState(null);
          setIsSaving(false);
          setUploadStage('idle');
          setAiProgress(null);
        }}
      />
    </div>
  );
}
