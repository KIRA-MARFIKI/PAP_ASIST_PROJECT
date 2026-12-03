import { useEffect, useState } from 'react';
import papWatermark from '../assets/Pap.webp';
import { createPartPlaceholder } from '../utils/partPlaceholder';
import { SearchResultItem } from '../types/part';
import { formatRupiah } from '../services/partsRepository';
import { SurfaceWatermark } from './WatermarkOverlay';

interface ResultCardProps {
  part: SearchResultItem;
}

function getSafeExternalUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

export function ResultCard({ part }: ResultCardProps) {
  const [imgSrc, setImgSrc] = useState(part.foto);
  const [showAllCompat, setShowAllCompat] = useState(false);
  const safeSourceUrl = getSafeExternalUrl(part.sourceUrl);

  useEffect(() => {
    setImgSrc(part.foto);
  }, [part.foto]);

  useEffect(() => {
    setShowAllCompat(false);
  }, [part.id]);

  const displayStock =
    !part.inWarehouse || !part.stockKnown || part.stok === null || part.stok < 0
      ? 0
      : part.stok;

  const substituteList = Array.from(
    new Set(
      [
        ...(part.substituteCodes ?? []),
        ...(part.substitutedBy ? [part.substitutedBy] : []),
      ].filter(Boolean)
    )
  );

  return (
    <article className="result-card flex items-center gap-4 rounded-[8px] border border-[#E4E4E7] bg-white p-3.5 sm:p-4">
      <div className="relative h-20 w-20 sm:h-24 sm:w-24 shrink-0 overflow-hidden rounded-[8px] border border-[#E4E4E7] bg-[#F4F4F5]">
        <img
          src={imgSrc}
          alt={part.namaResmi}
          width={96}
          height={96}
          onError={() => {
            const fallback = createPartPlaceholder(part.namaResmi);
            if (imgSrc !== fallback) {
              setImgSrc(fallback);
            }
          }}
          className="h-full w-full object-cover"
        />
        <SurfaceWatermark variant="compact" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h2 className="text-sm sm:text-base font-bold leading-snug text-[#18181B]">
              {part.namaResmi}
            </h2>
            {part.variantLabel && (
              <span className="inline-flex shrink-0 items-center rounded-[5px] border border-[#CC0000]/35 bg-[#FEF2F2] px-2 py-0.5 text-[11px] font-bold text-[#991B1B]">
                Varian: {part.variantLabel}
              </span>
            )}
            {part.packageLabel && (
              <span className="inline-flex shrink-0 items-center rounded-[5px] border border-[#3F3F46]/30 bg-[#F4F4F5] px-2 py-0.5 text-[11px] font-semibold text-[#27272A]">
                {part.packageLabel}
              </span>
            )}
          </div>
          <span
            className={`tabular-nums inline-flex shrink-0 items-center rounded-[6px] border px-2 py-0.5 text-xs font-bold ${
              displayStock > 0
                ? 'border-[#166534]/30 bg-[#F0FDF4] text-[#166534]'
                : 'border-[#CC0000]/30 bg-[#FEF2F2] text-[#CC0000]'
            }`}
          >
            Stok : {displayStock}
          </span>
        </div>

        <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:text-sm">
          <div>
            <span className="block text-[11px] text-[#52525B]">Kode part</span>
            <span className="tabular-nums font-medium text-[#27272A]">
              {part.kodePart}
            </span>
          </div>
          <div>
            <span className="block text-[11px] text-[#52525B]">Kode rak</span>
            <span className="tabular-nums font-medium text-[#27272A]">
              {part.kodeRak || '-'}
            </span>
          </div>
        </div>

        <div className="mt-2.5">
          {part.harga !== null ? (
            <div className="space-y-1.5">
              <div className="text-sm sm:text-base font-bold text-[#18181B] tabular-nums">
                {formatRupiah(part.harga)}
              </div>
              {part.priceSource === 'cengkareng' && (
                <div className="inline-flex items-center gap-1.5 rounded-[6px] border border-[#E5E7EB] bg-[#F7F7F8] px-2 py-1 text-[11px] font-medium text-[#3F3F46]">
                  <img
                    src={papWatermark}
                    alt=""
                    aria-hidden="true"
                    width={14}
                    height={14}
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                    className="h-3.5 w-3.5 shrink-0 object-contain opacity-75"
                  />
                  <span>Harga dari katalog hondacengkareng.com</span>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-[#52525B]">
                Harga belum tersedia
              </span>
              {safeSourceUrl && (
                <a
                  href={safeSourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[44px] cursor-pointer items-center rounded-[6px] border border-[#E4E4E7] bg-[#F7F7F8] px-3 py-1.5 text-xs font-semibold text-[#18181B] underline decoration-[#CC0000]/60 underline-offset-2 transition-colors hover:border-[#CC0000]/50 hover:text-[#CC0000] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                >
                  Cek katalog hondacengkareng.com
                </a>
              )}
            </div>
          )}

          {substituteList.length > 0 && (
            <p className="tabular-nums mt-1.5 truncate text-[11px] font-medium text-[#52525B]">
              Substitusi:{' '}
              <span className="font-semibold text-[#18181B]">
                {substituteList.join(', ')}
              </span>
            </p>
          )}

          {part.fitmentGroup &&
            part.fitmentGroup !== part.compatibleDetails?.[0]?.label && (
              <p className="mt-1.5 text-[11px] font-medium text-[#52525B]">
                Tipe motor:{' '}
                <span className="font-semibold text-[#27272A]">{part.fitmentGroup}</span>
              </p>
            )}

          {part.compatibleDetails && part.compatibleDetails.length > 0 ? (
            <div className="mt-1.5 space-y-1">
              {(showAllCompat
                ? part.compatibleDetails
                : part.compatibleDetails.slice(0, 2)
              ).map((detail, idx) => (
                <p
                  key={`${detail.label}-${idx}`}
                  className="text-[11px] font-medium leading-snug text-[#52525B] tabular-nums"
                >
                  Cocok untuk:{' '}
                  <span className="font-semibold text-[#27272A]">{detail.label}</span>
                  {detail.years.length > 0 && (
                    <>
                      . tahun :{' '}
                      <span className="text-[#27272A]">{detail.years.join(', ')}</span>
                    </>
                  )}
                </p>
              ))}
              {part.compatibleDetails.length > 2 && (
                <button
                  type="button"
                  onClick={() => setShowAllCompat((prev) => !prev)}
                  className="inline-flex min-h-[44px] items-center text-[11px] font-semibold text-[#CC0000] hover:underline focus:outline-none"
                >
                  {showAllCompat
                    ? 'Sembunyikan'
                    : `Lihat ${part.compatibleDetails.length - 2} motor lainnya`}
                </button>
              )}
            </div>
          ) : (
            part.compatibleModels && (
              <p className="mt-1 truncate text-[11px] font-medium text-[#52525B]">
                Cocok untuk: <span className="text-[#27272A]">{part.compatibleModels}</span>
              </p>
            )
          )}
        </div>
      </div>
    </article>
  );
}
