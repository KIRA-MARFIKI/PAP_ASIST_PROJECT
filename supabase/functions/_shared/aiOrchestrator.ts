export type AiProviderId = 'groq' | 'gemini-1' | 'gemini-2';
export type AiGenerationMode = 'latest' | 'oldest' | null;
export type AiSideHint = 'right' | 'left' | 'front' | 'rear' | null;

export interface MultiAiQueryAnalysis {
  is_honda_motorcycle_part: boolean;
  rejection_reason: string | null;
  official_name: string;
  selected_categories: string[];
  exclude_categories: string[];
  part_family_terms: string[];
  required_platforms: string[];
  expected_ahm_codes: string[];
  part_code_prefixes: string[];
  workshop_advisory: string | null;
  vehicle_family: string | null;
  target_cc: number | null;
  target_year: number | null;
  generation_mode: AiGenerationMode;
  model_hint: string | null;
  side_hint: AiSideHint;
  search_keywords: string[];
  guessed_part_codes: string[];
  confidence: number;
  correction_note: string | null;
  visual_notes: string | null;
}

export interface ProviderAttemptLog {
  provider: AiProviderId;
  model: string;
  status: 'ok' | 'incomplete' | 'error' | 'timeout' | 'rate_limited' | 'skipped';
  latencyMs: number;
  detail?: string;
}

export interface AiOrchestratorMeta {
  mode:
    | 'fastest-first'
    | 'cross-ai-refined'
    | 'fallback-deterministic'
    | 'deterministic-workshop'
    | 'warehouse-direct';
  winnerProvider: AiProviderId | null;
  winnerModel: string | null;
  refinedByProvider: AiProviderId | null;
  refinedByModel: string | null;
  refinementReason: string | null;
  providersAttempted: ProviderAttemptLog[];
  selectedCategories: string[];
  excludedCategories: string[];
  generationMode: AiGenerationMode;
}

export interface AiTraceTelemetry {
  stage1Winner: string | null;
  stage1Refined: boolean;
  stage1Refiner: string | null;
  stage3Winner: string | null;
  stage3Refined: boolean;
  stage3Refiner: string | null;
  latencyMs: number;
}

export interface Stage3CandidateLine {
  partCode: string;
  officialName: string;
  title: string;
  category: string;
  compatibleSummary: string;
  substitutes: string[];
  inWarehouse: boolean;
  stock: number;
}

export interface Stage3ReviewedItem {
  partCode: string;
  fitmentGroup: string | null;
  reason?: string | null;
}

export interface Stage3ReviewOutput {
  kept: Stage3ReviewedItem[];
  workshopAdvisory: string | null;
  winnerProvider: AiProviderId | null;
  winnerModel: string | null;
  refined: boolean;
  refinerProvider: AiProviderId | null;
  refinerModel: string | null;
  refinementReason: string | null;
  attempts: ProviderAttemptLog[];
}

export interface AiKeyHealthStatus {
  slot: string;
  configured: boolean;
  keyType: 'AIza' | 'AQ' | 'gsk' | 'other' | null;
  endpoint: string | null;
  model: string | null;
  httpStatus: number | null;
  ok: boolean;
  latencyMs: number;
  errorCode: string | null;
}

export interface CompletenessCheckResult {
  passed: boolean;
  reasons: string[];
  normalized: MultiAiQueryAnalysis;
}

export interface OrchestrateQueryParams {
  rawQuery: string;
  imageBase64?: string;
  mimeType?: string;
  availableCategories: string[];
  hasVehicleInQuery: boolean;
  hasRelativeTimeInQuery: boolean;
  probeDatabaseCount: (candidate: MultiAiQueryAnalysis) => Promise<number>;
  simulateIncompleteFastDraft?: boolean;
}

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODEL = 'llama-3.3-70b-versatile';
const GROQ_TIMEOUT_MS = 4500;
const GEMINI_TIMEOUT_MS = 5000;
const GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
] as const;

function sanitizeErrorDetail(raw: string): string {
  return (raw || '')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1***')
    .replace(/\bAIza[0-9A-Za-z_-]{15,}\b/g, '***')
    .replace(/\bAQ\.[0-9A-Za-z._-]{15,}\b/g, '***')
    .replace(/\bgsk_[0-9A-Za-z_-]{15,}\b/g, '***')
    .slice(0, 180)
    .trim();
}

export function sanitizeCleanIndonesianText(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeAhmCodeCompact(raw: string): string {
  return (raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function linkAbortSignals(external?: AbortSignal, timeoutMs = 5000): {
  signal: AbortSignal;
  cleanup: () => void;
  didTimeout: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(external?.reason ?? new Error('aborted'));
  };

  if (external) {
    if (external.aborted) {
      controller.abort(external.reason ?? new Error('aborted'));
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('timeout'));
  }, timeoutMs);

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (external) {
        external.removeEventListener('abort', onExternalAbort);
      }
    },
    didTimeout: () => timedOut,
  };
}

function extractFirstJsonObject(rawText: string): Record<string, unknown> | null {
  const withoutThink = (rawText || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .trim();
  if (!withoutThink) return null;
  const fenced = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : withoutThink;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseConfidenceScore(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (val > 1 && val <= 100) return Math.min(1, Math.max(0, val / 100));
    return Math.min(1, Math.max(0, val));
  }
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (lower === 'high') return 0.9;
    if (lower === 'medium') return 0.65;
    if (lower === 'low') return 0.35;
    const num = Number.parseFloat(lower);
    if (Number.isFinite(num)) {
      return num > 1 && num <= 100 ? Math.min(1, Math.max(0, num / 100)) : Math.min(1, Math.max(0, num));
    }
  }
  return 0.6;
}

function canonicalizeCategories(
  rawList: unknown,
  availableCategories: string[],
  maxItems = 3
): { valid: string[]; invalidCount: number } {
  if (!Array.isArray(rawList)) return { valid: [], invalidCount: 0 };

  const lookup = new Map<string, string>();
  for (const cat of availableCategories) {
    const clean = cat.trim();
    if (clean) lookup.set(clean.toLowerCase(), clean);
  }

  const valid: string[] = [];
  const seen = new Set<string>();
  let invalidCount = 0;

  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const stripped = item
      .trim()
      .replace(/^\d+[\.\)]\s*/, '')
      .trim();
    if (!stripped) continue;
    const matched = lookup.get(stripped.toLowerCase());
    if (matched) {
      if (!seen.has(matched)) {
        seen.add(matched);
        valid.push(matched);
        if (valid.length >= maxItems) break;
      }
    } else {
      invalidCount += 1;
    }
  }

  return { valid, invalidCount };
}

export function normalizeAiQueryAnalysis(
  parsed: Record<string, unknown>,
  availableCategories: string[]
): MultiAiQueryAnalysis | null {
  const isHondaPart = parsed.is_honda_motorcycle_part === true;
  const rejectionReason =
    typeof parsed.rejection_reason === 'string' && parsed.rejection_reason.trim()
      ? parsed.rejection_reason.trim()
      : null;

  const officialName =
    typeof parsed.official_name === 'string'
      ? parsed.official_name.trim().toUpperCase()
      : '';

  const selectedRes = canonicalizeCategories(parsed.selected_categories, availableCategories, 3);
  const excludeRes = canonicalizeCategories(parsed.exclude_categories, availableCategories, 5);

  const partFamilyTerms = Array.isArray(parsed.part_family_terms)
    ? parsed.part_family_terms
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim().toUpperCase())
        .slice(0, 8)
    : [];

  const requiredPlatforms = Array.isArray(parsed.required_platforms)
    ? Array.from(
        new Set(
          parsed.required_platforms
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => sanitizeCleanIndonesianText(x) || '')
            .filter(Boolean)
        )
      ).slice(0, 8)
    : [];

  const guessedPartCodes = Array.isArray(parsed.guessed_part_codes)
    ? parsed.guessed_part_codes
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim().toUpperCase())
        .slice(0, 8)
    : [];

  const expectedAhmCodes = Array.from(
    new Set(
      [
        ...(Array.isArray(parsed.expected_ahm_codes)
          ? parsed.expected_ahm_codes
              .filter((x): x is string => typeof x === 'string')
              .map(normalizeAhmCodeCompact)
          : []),
        ...guessedPartCodes.map(normalizeAhmCodeCompact),
      ].filter((c) => c.length >= 6)
    )
  ).slice(0, 12);

  const partCodePrefixes = Array.from(
    new Set(
      [
        ...(Array.isArray(parsed.part_code_prefixes)
          ? parsed.part_code_prefixes
              .filter((x): x is string => typeof x === 'string')
              .map(normalizeAhmCodeCompact)
          : []),
        ...expectedAhmCodes.map((c) => c.slice(0, 5)),
      ].filter((p) => p.length >= 4 && p.length <= 6)
    )
  ).slice(0, 8);

  const workshopAdvisory = sanitizeCleanIndonesianText(
    typeof parsed.workshop_advisory === 'string' ? parsed.workshop_advisory : null
  );

  const vehicleFamily =
    typeof parsed.vehicle_family === 'string' && parsed.vehicle_family.trim()
      ? parsed.vehicle_family.trim().toLowerCase()
      : null;

  const targetCc =
    typeof parsed.target_cc === 'number' && Number.isFinite(parsed.target_cc) && parsed.target_cc >= 50
      ? Math.round(parsed.target_cc)
      : null;

  const targetYear =
    typeof parsed.target_year === 'number' &&
    Number.isFinite(parsed.target_year) &&
    parsed.target_year >= 1995 &&
    parsed.target_year <= 2030
      ? Math.round(parsed.target_year)
      : null;

  const rawGen = typeof parsed.generation_mode === 'string' ? parsed.generation_mode.trim().toLowerCase() : '';
  const generationMode: AiGenerationMode =
    rawGen === 'latest' || rawGen === 'oldest' ? rawGen : null;

  const modelHint =
    typeof parsed.model_hint === 'string' && parsed.model_hint.trim()
      ? parsed.model_hint.trim()
      : null;

  const sideHint: AiSideHint =
    parsed.side_hint === 'right' ||
    parsed.side_hint === 'left' ||
    parsed.side_hint === 'front' ||
    parsed.side_hint === 'rear'
      ? parsed.side_hint
      : null;

  const searchKeywords = Array.isArray(parsed.search_keywords)
    ? parsed.search_keywords
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim())
        .slice(0, 5)
    : [];

  const confidence = parseConfidenceScore(parsed.confidence);

  const correctionNote = sanitizeCleanIndonesianText(
    typeof parsed.correction_note === 'string' ? parsed.correction_note : null
  );

  const visualNotes = sanitizeCleanIndonesianText(
    typeof parsed.visual_notes === 'string' ? parsed.visual_notes : null
  );

  if (
    isHondaPart &&
    selectedRes.valid.length === 0 &&
    partFamilyTerms.length === 0 &&
    !officialName &&
    expectedAhmCodes.length === 0
  ) {
    return null;
  }

  return {
    is_honda_motorcycle_part: isHondaPart,
    rejection_reason: rejectionReason,
    official_name: officialName,
    selected_categories: selectedRes.valid,
    exclude_categories: excludeRes.valid,
    part_family_terms: partFamilyTerms,
    required_platforms: requiredPlatforms,
    expected_ahm_codes: expectedAhmCodes,
    part_code_prefixes: partCodePrefixes,
    workshop_advisory: workshopAdvisory,
    vehicle_family: vehicleFamily,
    target_cc: targetCc,
    target_year: targetYear,
    generation_mode: generationMode,
    model_hint: modelHint,
    side_hint: sideHint,
    search_keywords: searchKeywords,
    guessed_part_codes: guessedPartCodes,
    confidence,
    correction_note: correctionNote,
    visual_notes: visualNotes,
  };
}

export function evaluateAnalysisCompleteness(
  analysis: MultiAiQueryAnalysis,
  availableCategories: string[],
  hasVehicleInQuery: boolean,
  hasRelativeTimeInQuery: boolean
): CompletenessCheckResult {
  const canonicalSelected = canonicalizeCategories(
    analysis.selected_categories,
    availableCategories,
    3
  ).valid;
  const canonicalExcluded = canonicalizeCategories(
    analysis.exclude_categories,
    availableCategories,
    5
  ).valid;

  const normalized: MultiAiQueryAnalysis = {
    ...analysis,
    selected_categories: canonicalSelected,
    exclude_categories: canonicalExcluded,
  };

  const reasons: string[] = [];

  if (!normalized.is_honda_motorcycle_part) {
    if (!normalized.rejection_reason) {
      reasons.push('missing_rejection_reason');
    }
    if (normalized.confidence < 0.8) {
      reasons.push(`low_confidence(${normalized.confidence.toFixed(2)})`);
    }
    return { passed: reasons.length === 0, reasons, normalized };
  }

  if (canonicalSelected.length === 0 || canonicalSelected.length > 3) {
    reasons.push('missing_or_invalid_selected_categories');
  }

  if (normalized.part_family_terms.length === 0) {
    reasons.push('empty_part_family_terms');
  }

  if (hasVehicleInQuery && !normalized.vehicle_family && !normalized.model_hint) {
    reasons.push('missing_vehicle_family');
  }

  if (hasVehicleInQuery && normalized.required_platforms.length === 0) {
    reasons.push('missing_required_platforms');
  }

  if (hasRelativeTimeInQuery && !normalized.generation_mode) {
    reasons.push('missing_generation_mode');
  }

  if (normalized.confidence < 0.8) {
    reasons.push(`low_confidence(${normalized.confidence.toFixed(2)})`);
  }

  return {
    passed: reasons.length === 0,
    reasons,
    normalized,
  };
}

export function mergeRefinedAnalysis(
  base: MultiAiQueryAnalysis | null,
  refined: MultiAiQueryAnalysis | null
): MultiAiQueryAnalysis | null {
  if (!base && !refined) return null;
  if (!base) return refined;
  if (!refined) return base;

  if (refined.is_honda_motorcycle_part === false && refined.confidence >= 0.85) {
    return refined;
  }

  const mergedCategories =
    refined.selected_categories.length > 0
      ? refined.selected_categories
      : base.selected_categories;

  const mergedExcludes = Array.from(
    new Set([...refined.exclude_categories, ...base.exclude_categories])
  ).slice(0, 5);

  const mergedTerms = Array.from(
    new Set([...refined.part_family_terms, ...base.part_family_terms])
  ).slice(0, 8);

  const mergedPlatforms =
    refined.required_platforms.length >= base.required_platforms.length
      ? refined.required_platforms
      : base.required_platforms;

  const mergedExpectedCodes = Array.from(
    new Set([...refined.expected_ahm_codes, ...base.expected_ahm_codes])
  ).slice(0, 12);

  const mergedPrefixes = Array.from(
    new Set([...refined.part_code_prefixes, ...base.part_code_prefixes])
  ).slice(0, 8);

  const mergedKeywords = Array.from(
    new Set([...refined.search_keywords, ...base.search_keywords])
  ).slice(0, 5);

  const mergedCodes = Array.from(
    new Set([...refined.guessed_part_codes, ...base.guessed_part_codes])
  ).slice(0, 8);

  return {
    is_honda_motorcycle_part: refined.is_honda_motorcycle_part || base.is_honda_motorcycle_part,
    rejection_reason: refined.rejection_reason ?? base.rejection_reason,
    official_name: refined.official_name || base.official_name,
    selected_categories: mergedCategories,
    exclude_categories: mergedExcludes,
    part_family_terms: mergedTerms,
    required_platforms: mergedPlatforms,
    expected_ahm_codes: mergedExpectedCodes,
    part_code_prefixes: mergedPrefixes,
    workshop_advisory: refined.workshop_advisory ?? base.workshop_advisory,
    vehicle_family: refined.vehicle_family ?? base.vehicle_family,
    target_cc: refined.target_cc ?? base.target_cc,
    target_year: refined.target_year ?? base.target_year,
    generation_mode: refined.generation_mode ?? base.generation_mode,
    model_hint: refined.model_hint ?? base.model_hint,
    side_hint: refined.side_hint ?? base.side_hint,
    search_keywords: mergedKeywords,
    guessed_part_codes: mergedCodes,
    confidence: Math.max(refined.confidence, base.confidence),
    correction_note: refined.correction_note ?? base.correction_note,
    visual_notes: refined.visual_notes ?? base.visual_notes,
  };
}

function buildCategoryAnchoredSystemPrompt(availableCategories: string[]): string {
  const numberedCategories = availableCategories
    .map((cat, idx) => `${idx + 1}. ${cat}`)
    .join('\n');

  return `Anda adalah Kepala Counter Parts Resmi Honda AHASS & Gudang Menara Agung Padang Panjang. Berpikirlah dengan 4 Langkah Mental Spesialis Part AHM sebelum menyusun rencana pencarian:

DAFTAR KATEGORI RESMI DATABASE (honda_catalog_index):
${numberedCategories}

MODEL MENTAL 4 LANGKAH AHASS:
1. LANGKAH 1 - PRIORITAS SERVIS BENGKEL ("selected_categories" & "exclude_categories"):
   - Pilih 1 sampai 3 nama kategori PERSIS dari daftar di atas, urut Fast Moving (habis pakai) dahulu baru Slow Moving (rakitan/unit).
   - "lampu rem" / "lampu belakang" -> ["Bohlam (Bulb) Depan, Sein & Belakang", "Lampu Belakang (Back Light)"], exclude_categories ["Switch"] (kecuali user menyebut "switch"/"swit"/"saklar").
   - "mika lampu belakang" -> ["Mika (Lens) Speedometer & Lampu Belakang", "Lampu Belakang (Back Light)"], exclude ["Switch", "Bohlam (Bulb) Depan, Sein & Belakang"].
   - "soket lampu belakang" -> ["Kabel Lampu (Cable Socket Headlight)", "Lampu Belakang (Back Light)"].
   - "perpak deksel" / "paking kop" -> ["Paking Mesin (Gasket)"], official_name "GASKET, CYLINDER HEAD".
   - "perpak tutup deksel" / "paking tutup klep" -> ["Paking Mesin (Gasket)"], official_name "GASKET, CYLINDER HEAD COVER".
   - "master rem" -> ["Master Rem"], official_name "CYLINDER SET MASTER", exclude ["Selang Rem", "Switch"].
   - "kampas rem" -> ["Kampas Rem (Pad Set & Brake Shoe)"], exclude ["Kaliper", "Master Rem", "Selang Rem"].
   - "kampas ganda" -> ["Kopling"], official_name "WEIGHT SET CLUTCH".
   - "busi" -> ["Busi & Tutup Busi (Spark Plug)"], official_name "SPARK PLUG".
   - "v-belt" / "vanbelt" -> ["Van Belt (Drive Belt)"], official_name "BELT DRIVE".
   - "filter udara" -> ["Saringan Udara (Filter)"], official_name "ELEMENT COMP AIR CLEANER".
   - "switch rem" / "swit rem" -> ["Switch"], official_name "SWITCH ASSY, STOP".

2. LANGKAH 2 - SEMUA PLATFORM HARDWARE ("required_platforms"):
   - Bila user TIDAK menyebut tahun/CC/varian secara spesifik, wajib daftarkan SEMUA platform generasi yang berbeda secara teknis ke "required_platforms":
     * "busi untuk beat" -> ["BeAT Karburator KVY (2008-2012)", "BeAT FI / eSP / K1A / K1AL (2012-2026)"] (busi drat pendek/Karbu berbeda dari busi injeksi drat panjang K25).
     * "kampas rem depan stylo" -> ["Stylo 160 ABS", "Stylo 160 CBS"].
     * "perpak deksel vario" -> ["Vario 110 (KVB/K46)", "Vario 125 (KZR/K60/K2V)", "Vario 150 (K59)", "Vario 160 (K2S)"].
   - Bila user menyebut tahun spesifik (mis. 2010, 2020, 2022), CC (125, 160), varian (ABS/CBS/TOKICO/NISSIN), atau kata generasi relatif ("terbaru"/"new" -> "generation_mode": "latest", "lama"/"karbu"/"old" -> "oldest"), kunci strictly hanya pada platform yang cocok!

3. LANGKAH 3 - COMMON PARTS LINTAS MODEL AHM ("expected_ahm_codes" & "part_code_prefixes"):
   - Prediksi aktif kode AHM resmi meskipun kode tengah berasal dari model Honda lain (common parts AHM):
     * Busi BeAT: ["31916KRM841", "31926KRM841", "9805958826"] untuk Karbu KVY & ["31919K25602", "31919K25601"] untuk FI/eSP/K1A/K1AL; prefix ["31916", "31926", "98059", "31919"]. (Untuk busi beat 2010 -> cukup kode Karbu; untuk busi beat 2022 -> cukup kode K25).
     * Lampu rem BeAT: ["34906GB6921", "33707K1AN81", "33707K1AN01", "33700K81N01"]; prefix ["34906", "33707", "33700", "3370A"].
     * Kampas rem depan Stylo 160: ["06455KVB912", "06455KVBT01"]; prefix ["06455"].
     * Kampas rem belakang BeAT: ["06430KZL930", "43130KZL930", "06430K44V80"]; prefix ["06430", "43130"].
     * Filter udara Vario 160: ["17220K2SN00"]; prefix ["17220", "17210"].
     * Master rem Scoopy: ["45530KVY911", "45530K03M61", "45530KVSM21"]; prefix ["45530"].
     * Terapkan pola common parts yang sama untuk bearing, seal, aki, kiprok, roller, paking pada kueri lainnya!

4. LANGKAH 4 - SARAN COUNTER BENGKEL ("workshop_advisory" & "correction_note"):
   - Jika terdapat 2 platform atau lebih yang tidak bisa saling tukar pada kueri tanpa tahun/varian, tulis 1 kalimat singkat bahasa Indonesia di "workshop_advisory" (LARANGAN KERAS: JANGAN gunakan em dash atau en dash maupun emoji apapun, gunakan tanda hubung biasa "-" jika perlu).
     Contoh: "Perhatikan generasi BeAT Anda: tipe Karburator (2008-2012) memakai drat busi berbeda dari BeAT FI/eSP/K1A (2012-2026) dan tidak bisa saling tukar."
     Contoh Stylo: "Cek sistem pengereman Stylo 160 Anda: varian ABS dan CBS memakai bentuk kampas rem depan yang berbeda."
   - Untuk model tidak ada di lini Honda Indonesia (mis. "CB 160"), isi "correction_note": "Tipe CB 160 tidak tersedia di lini Honda Indonesia. Menampilkan hasil untuk CB150R dan CB150X."

ATURAN CAKUPAN KETAT:
- HANYA TERIMA ("is_honda_motorcycle_part": true) suku cadang, aksesoris HGA, bahan habis pakai, atau apparel resmi motor Honda.
- TOLAK ("is_honda_motorcycle_part": false) topik non-otomotif, suku cadang mobil, atau merek selain Honda.

Balas HANYA dengan 1 objek JSON valid sesuai format:
{
  "is_honda_motorcycle_part": true,
  "rejection_reason": null,
  "official_name": "SPARK PLUG",
  "selected_categories": ["Busi & Tutup Busi (Spark Plug)"],
  "exclude_categories": [],
  "part_family_terms": ["SPARK PLUG", "BUSI"],
  "required_platforms": ["BeAT Karburator KVY (2008-2012)", "BeAT FI / eSP / K1A / K1AL (2012-2026)"],
  "expected_ahm_codes": ["31919K25602", "31919K25601", "9805958826", "31916KRM841", "31926KRM841"],
  "part_code_prefixes": ["31919", "98059", "31916", "31926"],
  "workshop_advisory": "Perhatikan generasi BeAT Anda: tipe Karburator (2008-2012) memakai drat busi berbeda dari BeAT FI/eSP/K1A (2012-2026) dan tidak bisa saling tukar.",
  "vehicle_family": "beat",
  "target_cc": null,
  "target_year": null,
  "generation_mode": null,
  "model_hint": "BeAT",
  "side_hint": null,
  "search_keywords": ["busi beat fi", "busi beat karbu"],
  "guessed_part_codes": ["31919-K25-602", "98059-588-26", "31916-KRM-841"],
  "confidence": 0.96,
  "correction_note": null,
  "visual_notes": null
}`;
}

function buildRefinementPrompt(
  rawQuery: string,
  draft: MultiAiQueryAnalysis | null,
  reasons: string[],
  availableCategories: string[]
): { systemPrompt: string; userPrompt: string } {
  const numberedCategories = availableCategories
    .map((cat, idx) => `${idx + 1}. ${cat}`)
    .join('\n');

  const systemPrompt = `Anda adalah Kritikus Senior Counter Part Honda AHASS bertugas menyempurnakan (Cross-AI Refinement) rancangan analisis agar lengkap 100%, akurat mekanis, dan patuh pada kategori resmi database honda_catalog_index.

DAFTAR KATEGORI RESMI DATABASE:
${numberedCategories}

INSTRUKSI PENYEMPURNAAN:
1. Perbaiki "selected_categories" (1-3 kategori PERSIS dari daftar, urut Fast Moving lalu Slow Moving).
2. Pastikan "required_platforms" mencakup SEMUA platform generasi yang berbeda secara teknis bila user tidak mengunci tahun/CC/varian (mis. BeAT Karbu 2008-2012 dan BeAT FI/eSP/K1A 2012-2026).
3. Lengkapi "expected_ahm_codes" dan "part_code_prefixes" termasuk common parts AHM lintas kode model (mis. 31916KRM841, 31926KRM841, 9805958826 untuk busi BeAT Karbu; 31919K25602, 31919K25601 untuk FI/eSP/K1A).
4. Isi "generation_mode" ("latest" jika ada kata terbaru/new, "oldest" jika ada kata lama/karbu/old, atau null) dan "exclude_categories" untuk menyaring noise.
5. Isi "workshop_advisory" (tanpa em dash atau emoji) jika antar-platform tidak kompatibel. Confidence harus >= 0.85.`;

  const userPrompt = `Kueri asli pengguna: "${rawQuery}"
Masalah rancangan sebelumnya: ${reasons.length > 0 ? reasons.join(', ') : 'database mengembalikan 0 kecocokan'}
Rancangan awal: ${JSON.stringify(draft || {})}

Perbaiki menjadi 1 objek JSON lengkap yang valid.`;

  return { systemPrompt, userPrompt };
}

type GeminiEndpointKind = 'generativelanguage' | 'aiplatform';

const GROQ_MODELS_ENDPOINT = 'https://api.groq.com/openai/v1/models';
const GROQ_MODEL_CACHE_TTL_MS = 30 * 60 * 1000;

const cachedGeminiEndpointBySlot = new Map<AiProviderId, GeminiEndpointKind>();
let cachedWorkingGeminiModel: string | null = null;
let cachedGeminiDiscoveredModels: { models: string[]; expiresAt: number } | null = null;
let cachedWorkingGroqModel: string | null = null;
let cachedGroqDiscoveredModels: { models: string[]; expiresAt: number } | null = null;

async function discoverActiveGeminiModels(
  apiKey: string,
  externalSignal?: AbortSignal
): Promise<string[]> {
  const now = Date.now();
  if (cachedGeminiDiscoveredModels && now < cachedGeminiDiscoveredModels.expiresAt) {
    return cachedGeminiDiscoveredModels.models;
  }

  const { signal, cleanup } = linkAbortSignals(externalSignal, 2500);
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
      signal,
    });
    if (!res.ok) return [];
    const payload = await res.json();
    const rawList = Array.isArray(payload?.models) ? payload.models : [];
    const flashModels = rawList
      .filter((m: { name?: unknown; supportedGenerationMethods?: unknown }) => {
        const name = typeof m?.name === 'string' ? m.name.toLowerCase() : '';
        const methods = Array.isArray(m?.supportedGenerationMethods)
          ? m.supportedGenerationMethods
          : [];
        return (
          name.includes('gemini') &&
          name.includes('flash') &&
          !name.includes('embedding') &&
          !name.includes('tts') &&
          !name.includes('image') &&
          methods.includes('generateContent')
        );
      })
      .map((m: { name: string }) => m.name.replace(/^models\//, '').trim())
      .filter(Boolean);

    const unique = Array.from(new Set<string>(flashModels)).sort((a, b) => {
      const score = (id: string) =>
        id.includes('3.8-flash') ? 0 : id.includes('3.5-flash-lite') ? 1 : id.includes('3.') ? 2 : id.includes('2.5-flash') ? 3 : 4;
      return score(a) - score(b);
    });

    if (unique.length > 0) {
      cachedGeminiDiscoveredModels = {
        models: unique,
        expiresAt: now + GROQ_MODEL_CACHE_TTL_MS,
      };
    }
    return unique;
  } catch {
    return [];
  } finally {
    cleanup();
  }
}

function buildGeminiRequest(
  kind: GeminiEndpointKind,
  apiKey: string,
  model: string
): { url: string; headers: Record<string, string> } {
  if (kind === 'aiplatform') {
    return {
      url: `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(apiKey)}`,
      headers: { 'Content-Type': 'application/json' },
    };
  }
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`,
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
  };
}

function rankGroqModelId(id: string): number {
  const lower = id.toLowerCase();
  if (lower === 'llama-3.3-70b-versatile') return 0;
  if (lower === 'openai/gpt-oss-120b') return 1;
  if (lower.startsWith('qwen/qwen3') || lower.includes('qwen3')) return 2;
  if (lower.includes('llama-4')) return 3;
  if (lower === 'openai/gpt-oss-20b') return 4;
  if (lower === 'llama-3.1-8b-instant') return 5;
  return 6;
}

async function discoverActiveGroqModels(
  groqKey: string,
  externalSignal?: AbortSignal
): Promise<string[]> {
  const now = Date.now();
  if (cachedGroqDiscoveredModels && now < cachedGroqDiscoveredModels.expiresAt) {
    return cachedGroqDiscoveredModels.models;
  }

  const { signal, cleanup } = linkAbortSignals(externalSignal, 2500);
  try {
    const res = await fetch(GROQ_MODELS_ENDPOINT, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${groqKey}`,
      },
      signal,
    });

    if (!res.ok) return [];
    const payload = await res.json();
    const rawList = Array.isArray(payload?.data) ? payload.data : [];
    const filtered = rawList
      .map((item: { id?: unknown; active?: unknown }) => ({
        id: typeof item?.id === 'string' ? item.id.trim() : '',
        active: item?.active !== false,
      }))
      .filter(
        (m: { id: string; active: boolean }) =>
          m.active &&
          m.id.length > 0 &&
          !/whisper|tts|guard|safeguard|orpheus|playai|distil-whisper|embedding|moderation/i.test(
            m.id
          )
      )
      .map((m: { id: string }) => m.id);

    const ranked = Array.from(new Set<string>(filtered)).sort((a, b) => {
      const ra = rankGroqModelId(a);
      const rb = rankGroqModelId(b);
      if (ra !== rb) return ra - rb;
      return a.localeCompare(b);
    });

    if (ranked.length > 0) {
      cachedGroqDiscoveredModels = {
        models: ranked,
        expiresAt: now + GROQ_MODEL_CACHE_TTL_MS,
      };
    }
    return ranked;
  } catch {
    return [];
  } finally {
    cleanup();
  }
}

async function callGroqSingleModelAttempt(params: {
  groqKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  externalSignal?: AbortSignal;
  timeoutMs: number;
  useJsonResponseFormat: boolean;
}): Promise<{
  parsed: Record<string, unknown> | null;
  attempt: ProviderAttemptLog;
  httpStatus: number;
}> {
  const startedAt = Date.now();
  const { signal, cleanup, didTimeout } = linkAbortSignals(
    params.externalSignal,
    params.timeoutMs
  );

  try {
    const bodyObj: Record<string, unknown> = {
      model: params.model,
      temperature: 0.1,
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userPrompt },
      ],
    };
    if (params.useJsonResponseFormat) {
      bodyObj.response_format = { type: 'json_object' };
    }

    const res = await fetch(GROQ_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.groqKey}`,
      },
      body: JSON.stringify(bodyObj),
      signal,
    });

    const latencyMs = Date.now() - startedAt;

    if (res.status === 429) {
      return {
        parsed: null,
        httpStatus: 429,
        attempt: {
          provider: 'groq',
          model: params.model,
          status: 'rate_limited',
          latencyMs,
          detail: 'HTTP 429',
        },
      };
    }

    if (!res.ok) {
      const errText = sanitizeErrorDetail(await res.text().catch(() => ''));
      return {
        parsed: null,
        httpStatus: res.status,
        attempt: {
          provider: 'groq',
          model: params.model,
          status: 'error',
          latencyMs,
          detail: `HTTP ${res.status}${errText ? `: ${errText}` : ''}`,
        },
      };
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    const parsed = typeof content === 'string' ? extractFirstJsonObject(content) : null;

    if (!parsed) {
      return {
        parsed: null,
        httpStatus: 200,
        attempt: {
          provider: 'groq',
          model: params.model,
          status: 'incomplete',
          latencyMs,
          detail: 'JSON tidak valid dari Groq',
        },
      };
    }

    return {
      parsed,
      httpStatus: 200,
      attempt: {
        provider: 'groq',
        model: params.model,
        status: 'ok',
        latencyMs,
      },
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const isTimeout = didTimeout();
    const abortedExternally = params.externalSignal?.aborted && !isTimeout;
    return {
      parsed: null,
      httpStatus: 0,
      attempt: {
        provider: 'groq',
        model: params.model,
        status: abortedExternally ? 'skipped' : isTimeout ? 'timeout' : 'error',
        latencyMs,
        detail: abortedExternally
          ? 'dibatalkan karena penyedia lain lebih cepat'
          : sanitizeErrorDetail(err instanceof Error ? err.message : 'koneksi gagal'),
      },
    };
  } finally {
    cleanup();
  }
}

async function callGroqJsonAdapter(params: {
  systemPrompt: string;
  userPrompt: string;
  externalSignal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{
  parsed: Record<string, unknown> | null;
  modelUsed: string | null;
  attempts: ProviderAttemptLog[];
}> {
  const groqKey = (Deno.env.get('GROQ_API_KEY') || '').trim();
  const initialModel = cachedWorkingGroqModel || GROQ_MODEL;
  if (!groqKey) {
    return {
      parsed: null,
      modelUsed: null,
      attempts: [
        {
          provider: 'groq',
          model: initialModel,
          status: 'skipped',
          latencyMs: 0,
          detail: 'GROQ_API_KEY tidak tersedia',
        },
      ],
    };
  }

  const attempts: ProviderAttemptLog[] = [];
  const totalBudgetMs = params.timeoutMs ?? GROQ_TIMEOUT_MS;
  const deadline = Date.now() + totalBudgetMs;

  const tryModelWithFormatRetry = async (modelId: string) => {
    const rem1 = Math.max(1200, deadline - Date.now());
    const first = await callGroqSingleModelAttempt({
      groqKey,
      model: modelId,
      systemPrompt: params.systemPrompt,
      userPrompt: params.userPrompt,
      externalSignal: params.externalSignal,
      timeoutMs: rem1,
      useJsonResponseFormat: true,
    });
    attempts.push(first.attempt);

    if (first.parsed) return { parsed: first.parsed, httpStatus: 200 };

    if (
      first.httpStatus === 400 &&
      /response_format|json_object|json mode/i.test(first.attempt.detail || '') &&
      !params.externalSignal?.aborted
    ) {
      const rem2 = Math.max(1200, deadline - Date.now());
      const second = await callGroqSingleModelAttempt({
        groqKey,
        model: modelId,
        systemPrompt: params.systemPrompt,
        userPrompt: params.userPrompt,
        externalSignal: params.externalSignal,
        timeoutMs: rem2,
        useJsonResponseFormat: false,
      });
      attempts.push(second.attempt);
      if (second.parsed) return { parsed: second.parsed, httpStatus: 200 };
      return { parsed: null, httpStatus: second.httpStatus };
    }

    return { parsed: null, httpStatus: first.httpStatus };
  };

  const primaryRes = await tryModelWithFormatRetry(initialModel);
  if (primaryRes.parsed) {
    cachedWorkingGroqModel = initialModel;
    return { parsed: primaryRes.parsed, modelUsed: initialModel, attempts };
  }

  // Jika 404 (model pensiun/tidak tersedia di org) atau 429, temukan model aktif dari /openai/v1/models
  if (
    (primaryRes.httpStatus === 404 || primaryRes.httpStatus === 429) &&
    !params.externalSignal?.aborted
  ) {
    if (cachedWorkingGroqModel === initialModel && primaryRes.httpStatus === 404) {
      cachedWorkingGroqModel = null;
    }

    const discovered = await discoverActiveGroqModels(groqKey, params.externalSignal);
    const fallbackPool = (
      discovered.length > 0
        ? discovered
        : ['openai/gpt-oss-120b', 'qwen/qwen3-32b', 'openai/gpt-oss-20b', 'llama-3.1-8b-instant']
    ).filter((m) => m !== initialModel);

    for (const candidateModel of fallbackPool.slice(0, 2)) {
      if (params.externalSignal?.aborted) break;
      const candRes = await tryModelWithFormatRetry(candidateModel);
      if (candRes.parsed) {
        cachedWorkingGroqModel = candidateModel;
        return { parsed: candRes.parsed, modelUsed: candidateModel, attempts };
      }
      if (candRes.httpStatus === 401 || candRes.httpStatus === 403) break;
    }
  }

  return { parsed: null, modelUsed: null, attempts };
}

async function callGeminiDualKeyJsonAdapter(params: {
  systemPrompt: string;
  userPrompt: string;
  imageBase64?: string;
  mimeType?: string;
  externalSignal?: AbortSignal;
  timeoutMs?: number;
  models?: readonly string[];
}): Promise<{
  parsed: Record<string, unknown> | null;
  winnerProvider: AiProviderId | null;
  winnerModel: string | null;
  attempts: ProviderAttemptLog[];
}> {
  const rawSlots: Array<{ id: AiProviderId; key: string }> = [
    { id: 'gemini-1', key: (Deno.env.get('GEMINI_API_KEY') || '').trim() },
    { id: 'gemini-2', key: (Deno.env.get('GEMINI_API_KEY_2') || '').trim() },
  ];
  const keySlots = rawSlots.filter((entry) => entry.key.length > 0);

  const attempts: ProviderAttemptLog[] = [];
  if (keySlots.length === 0) {
    attempts.push({
      provider: 'gemini-1',
      model: GEMINI_MODELS[0],
      status: 'skipped',
      latencyMs: 0,
      detail: 'GEMINI_API_KEY tidak tersedia',
    });
    return { parsed: null, winnerProvider: null, winnerModel: null, attempts };
  }

  const deadAuthKeys = new Set<AiProviderId>();
  const baseChain = params.models ?? GEMINI_MODELS;
  const dynamicModels = cachedWorkingGeminiModel
    ? Array.from(new Set<string>([cachedWorkingGeminiModel, ...baseChain]))
    : [...baseChain];
  let didDiscoverOn404 = false;

  const userParts: Array<Record<string, unknown>> = [];
  if (params.imageBase64) {
    userParts.push({
      inlineData: {
        mimeType: params.mimeType || 'image/jpeg',
        data: params.imageBase64,
      },
    });
  }
  userParts.push({ text: params.userPrompt });

  for (let mIdx = 0; mIdx < dynamicModels.length; mIdx += 1) {
    const model = dynamicModels[mIdx];
    for (const slot of keySlots) {
      if (params.externalSignal?.aborted) {
        return { parsed: null, winnerProvider: null, winnerModel: null, attempts };
      }
      if (deadAuthKeys.has(slot.id)) continue;

      const cachedKind = cachedGeminiEndpointBySlot.get(slot.id);
      const endpointsToTry: GeminiEndpointKind[] = cachedKind
        ? [cachedKind]
        : ['generativelanguage'];

      let slotAuthFailedAll = false;

      for (let epIdx = 0; epIdx < endpointsToTry.length; epIdx += 1) {
        if (params.externalSignal?.aborted) {
          return { parsed: null, winnerProvider: null, winnerModel: null, attempts };
        }
        const epKind = endpointsToTry[epIdx];
        const startedAt = Date.now();
        const { signal, cleanup, didTimeout } = linkAbortSignals(
          params.externalSignal,
          params.timeoutMs ?? GEMINI_TIMEOUT_MS
        );

        try {
          const reqSpec = buildGeminiRequest(epKind, slot.key, model);
          const res = await fetch(reqSpec.url, {
            method: 'POST',
            headers: reqSpec.headers,
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: params.systemPrompt }] },
              contents: [{ role: 'user', parts: userParts }],
              generationConfig: {
                responseMimeType: 'application/json',
                temperature: 0.1,
              },
            }),
            signal,
          });

          const latencyMs = Date.now() - startedAt;

          if (res.status === 429) {
            attempts.push({
              provider: slot.id,
              model,
              status: 'rate_limited',
              latencyMs,
              detail: `HTTP 429 (${epKind})`,
            });
            break;
          }

          if (res.status === 401 || res.status === 403) {
            const errText = sanitizeErrorDetail(await res.text().catch(() => ''));
            attempts.push({
              provider: slot.id,
              model,
              status: 'error',
              latencyMs,
              detail: `HTTP ${res.status} (${epKind})${errText ? `: ${errText}` : ''}`,
            });
            // Untuk key bertipe AQ., jika generativelanguage ditolak, coba aiplatform fallback sekali
            if (
              epKind === 'generativelanguage' &&
              slot.key.startsWith('AQ.') &&
              !endpointsToTry.includes('aiplatform')
            ) {
              endpointsToTry.push('aiplatform');
              continue;
            }
            slotAuthFailedAll = true;
            break;
          }

          if (!res.ok) {
            const errText = sanitizeErrorDetail(await res.text().catch(() => ''));
            attempts.push({
              provider: slot.id,
              model,
              status: 'error',
              latencyMs,
              detail: `HTTP ${res.status} (${epKind})${errText ? `: ${errText}` : ''}`,
            });
            if (res.status === 404 && !didDiscoverOn404 && epKind === 'generativelanguage') {
              didDiscoverOn404 = true;
              const liveGeminiModels = await discoverActiveGeminiModels(
                slot.key,
                params.externalSignal
              );
              for (const gm of liveGeminiModels.slice(0, 3)) {
                if (!dynamicModels.includes(gm)) {
                  dynamicModels.push(gm);
                }
              }
            }
            break;
          }

          const data = await res.json();
          const candidateParts = data?.candidates?.[0]?.content?.parts;
          const rawText = Array.isArray(candidateParts)
            ? candidateParts
                .map((p: { text?: string }) => (typeof p?.text === 'string' ? p.text : ''))
                .join('\n')
            : '';

          const parsed = extractFirstJsonObject(rawText);
          if (!parsed) {
            attempts.push({
              provider: slot.id,
              model,
              status: 'incomplete',
              latencyMs,
              detail: `Respons JSON Gemini tidak lengkap (${epKind})`,
            });
            break;
          }

          cachedGeminiEndpointBySlot.set(slot.id, epKind);
          cachedWorkingGeminiModel = model;
          attempts.push({
            provider: slot.id,
            model,
            status: 'ok',
            latencyMs,
          });
          return { parsed, winnerProvider: slot.id, winnerModel: model, attempts };
        } catch (err) {
          const latencyMs = Date.now() - startedAt;
          const isTimeout = didTimeout();
          const abortedExternally = params.externalSignal?.aborted && !isTimeout;
          attempts.push({
            provider: slot.id,
            model,
            status: abortedExternally ? 'skipped' : isTimeout ? 'timeout' : 'error',
            latencyMs,
            detail: abortedExternally
              ? 'dibatalkan karena penyedia lain lebih cepat'
              : sanitizeErrorDetail(err instanceof Error ? err.message : 'koneksi gagal'),
          });
          break;
        } finally {
          cleanup();
        }
      }

      if (slotAuthFailedAll) {
        deadAuthKeys.add(slot.id);
      }
    }
  }

  return { parsed: null, winnerProvider: null, winnerModel: null, attempts };
}

interface ProviderTaskOutcome {
  family: 'groq' | 'gemini';
  provider: AiProviderId | null;
  model: string | null;
  analysis: MultiAiQueryAnalysis | null;
  completeness: CompletenessCheckResult | null;
  attempts: ProviderAttemptLog[];
}

export async function orchestrateSearchQueryAnalysis(
  params: OrchestrateQueryParams
): Promise<{
  analysis: MultiAiQueryAnalysis | null;
  meta: AiOrchestratorMeta;
}> {
  const {
    rawQuery,
    imageBase64,
    mimeType,
    availableCategories,
    hasVehicleInQuery,
    hasRelativeTimeInQuery,
    probeDatabaseCount,
    simulateIncompleteFastDraft = false,
  } = params;

  const systemPrompt = buildCategoryAnchoredSystemPrompt(availableCategories);
  const userPrompt = rawQuery
    ? `Analisis permintaan suku cadang motor Honda berikut dan petakan ke kategori resmi database serta konteks 4 lapis: "${rawQuery}".`
    : 'Identifikasi foto suku cadang motor Honda berikut dan petakan ke kategori resmi database serta kode/nama resminya.';

  const groqAbort = new AbortController();
  const geminiAbort = new AbortController();
  const allAttempts: ProviderAttemptLog[] = [];

  const runGroqTask = async (): Promise<ProviderTaskOutcome> => {
    if (imageBase64) {
      return {
        family: 'groq',
        provider: 'groq',
        model: GROQ_MODEL,
        analysis: null,
        completeness: null,
        attempts: [
          {
            provider: 'groq',
            model: GROQ_MODEL,
            status: 'skipped',
            latencyMs: 0,
            detail: 'input gambar diproses Gemini multimodal',
          },
        ],
      };
    }
    const res = await callGroqJsonAdapter({
      systemPrompt,
      userPrompt,
      externalSignal: groqAbort.signal,
      timeoutMs: GROQ_TIMEOUT_MS,
    });
    const norm = res.parsed ? normalizeAiQueryAnalysis(res.parsed, availableCategories) : null;
    const comp = norm
      ? evaluateAnalysisCompleteness(
          norm,
          availableCategories,
          hasVehicleInQuery,
          hasRelativeTimeInQuery
        )
      : null;
    if (norm && comp && !comp.passed && res.attempts.length > 0) {
      const last = res.attempts[res.attempts.length - 1];
      if (last.status === 'ok') {
        last.status = 'incomplete';
        last.detail = comp.reasons.join(', ');
      }
    }
    return {
      family: 'groq',
      provider: res.parsed ? 'groq' : null,
      model: res.modelUsed,
      analysis: comp?.normalized ?? norm,
      completeness: comp,
      attempts: res.attempts,
    };
  };

  const runGeminiTask = async (): Promise<ProviderTaskOutcome> => {
    const res = await callGeminiDualKeyJsonAdapter({
      systemPrompt,
      userPrompt,
      imageBase64,
      mimeType,
      externalSignal: geminiAbort.signal,
      timeoutMs: GEMINI_TIMEOUT_MS,
      models: GEMINI_MODELS,
    });
    const norm = res.parsed ? normalizeAiQueryAnalysis(res.parsed, availableCategories) : null;
    const comp = norm
      ? evaluateAnalysisCompleteness(
          norm,
          availableCategories,
          hasVehicleInQuery,
          hasRelativeTimeInQuery
        )
      : null;
    if (norm && comp && !comp.passed && res.attempts.length > 0) {
      const last = res.attempts[res.attempts.length - 1];
      if (last.status === 'ok') {
        last.status = 'incomplete';
        last.detail = comp.reasons.join(', ');
      }
    }
    return {
      family: 'gemini',
      provider: res.winnerProvider,
      model: res.winnerModel,
      analysis: comp?.normalized ?? norm,
      completeness: comp,
      attempts: res.attempts,
    };
  };

  const groqPromise = runGroqTask();
  const geminiPromise = runGeminiTask();

  // Fastest-First Race
  const taggedGroq = groqPromise.then((res) => ({ tag: 'groq' as const, res }));
  const taggedGemini = geminiPromise.then((res) => ({ tag: 'gemini' as const, res }));

  const first = await Promise.race([taggedGroq, taggedGemini]);
  const secondPromise = first.tag === 'groq' ? geminiPromise : groqPromise;
  const secondAbort = first.tag === 'groq' ? geminiAbort : groqAbort;

  allAttempts.push(...first.res.attempts);

  // Simulasi QA (Audit 2): jatuhkan KRM/98059 & platform Karbu dari draft tercepat untuk menguji Cross-AI Refinement
  if (simulateIncompleteFastDraft && first.res.analysis) {
    const stripped: MultiAiQueryAnalysis = {
      ...first.res.analysis,
      required_platforms: first.res.analysis.required_platforms.filter(
        (p) => !/karbu|kvy|2008/i.test(p)
      ),
      expected_ahm_codes: first.res.analysis.expected_ahm_codes.filter(
        (c) => !c.includes('KRM') && !c.startsWith('98059')
      ),
      guessed_part_codes: first.res.analysis.guessed_part_codes.filter(
        (c) => !c.includes('KRM') && !c.startsWith('98059')
      ),
      confidence: 0.65,
    };
    first.res.analysis = stripped;
    const recomputed = evaluateAnalysisCompleteness(
      stripped,
      availableCategories,
      hasVehicleInQuery,
      hasRelativeTimeInQuery
    );
    recomputed.passed = false;
    recomputed.reasons = Array.from(
      new Set([...recomputed.reasons, 'simulated_incomplete_fast_draft'])
    );
    first.res.completeness = recomputed;
  }

  // Step A: Evaluasi penyedia tercepat segera
  let firstDbCount = 0;
  let firstFastEnoughAndValid = false;

  if (!simulateIncompleteFastDraft && first.res.analysis && first.res.completeness?.passed) {
    if (!first.res.analysis.is_honda_motorcycle_part) {
      firstFastEnoughAndValid = true;
    } else {
      firstDbCount = await probeDatabaseCount(first.res.analysis);
      if (firstDbCount > 0) {
        firstFastEnoughAndValid = true;
      }
    }
  }

  if (firstFastEnoughAndValid && first.res.analysis) {
    secondAbort.abort(new Error('fastest-first-resolved'));
    const skippedSecond: ProviderAttemptLog = {
      provider: first.tag === 'groq' ? 'gemini-1' : 'groq',
      model: first.tag === 'groq' ? GEMINI_MODELS[0] : GROQ_MODEL,
      status: 'skipped',
      latencyMs: 0,
      detail: 'dilewati karena penyedia tercepat lolos gate kualitas & database',
    };
    allAttempts.push(skippedSecond);

    return {
      analysis: first.res.analysis,
      meta: {
        mode: 'fastest-first',
        winnerProvider: first.res.provider,
        winnerModel: first.res.model,
        refinedByProvider: null,
        refinedByModel: null,
        refinementReason: null,
        providersAttempted: allAttempts,
        selectedCategories: first.res.analysis.selected_categories,
        excludedCategories: first.res.analysis.exclude_categories,
        generationMode: first.res.analysis.generation_mode,
      },
    };
  }

  // Step B: Cross-AI Refinement jika tercepat gagal / incomplete / 0 hasil DB
  const failureReasons = [
    ...(first.res.completeness?.reasons ?? ['provider_failed']),
    ...(first.res.analysis?.is_honda_motorcycle_part && first.res.completeness?.passed && firstDbCount === 0
      ? ['zero_database_matches']
      : []),
  ];

  const second = await secondPromise;
  allAttempts.push(...second.attempts);

  // Kasus 1: Penyedia kedua sudah selesai dengan hasil valid & lengkap dan lolos probe DB
  if (second.analysis && second.completeness?.passed) {
    const secondDbCount = second.analysis.is_honda_motorcycle_part
      ? await probeDatabaseCount(second.analysis)
      : 1;

    if (secondDbCount > 0) {
      const merged = mergeRefinedAnalysis(first.res.analysis, second.analysis)!;
      return {
        analysis: merged,
        meta: {
          mode: 'cross-ai-refined',
          winnerProvider: first.res.provider ?? second.provider,
          winnerModel: first.res.model ?? second.model,
          refinedByProvider: second.provider,
          refinedByModel: second.model,
          refinementReason: failureReasons.join(', '),
          providersAttempted: allAttempts,
          selectedCategories: merged.selected_categories,
          excludedCategories: merged.exclude_categories,
          generationMode: merged.generation_mode,
        },
      };
    }
  }

  // Kasus 2: Jalankan prompt Cross-AI Refinement secara eksplisit ke penyedia berlawanan
  const draftToRefine = mergeRefinedAnalysis(first.res.analysis, second.analysis);
  const { systemPrompt: refSys, userPrompt: refUser } = buildRefinementPrompt(
    rawQuery || '(input foto)',
    draftToRefine,
    failureReasons,
    availableCategories
  );

  let refinedOutcome: {
    analysis: MultiAiQueryAnalysis | null;
    provider: AiProviderId | null;
    model: string | null;
  } = { analysis: null, provider: null, model: null };

  const preferGeminiRefiner = first.tag === 'groq' || Boolean(imageBase64);

  if (preferGeminiRefiner) {
    const gemRef = await callGeminiDualKeyJsonAdapter({
      systemPrompt: refSys,
      userPrompt: refUser,
      imageBase64,
      mimeType,
      timeoutMs: GEMINI_TIMEOUT_MS,
      models: GEMINI_MODELS,
    });
    allAttempts.push(...gemRef.attempts);
    if (gemRef.parsed) {
      const norm = normalizeAiQueryAnalysis(gemRef.parsed, availableCategories);
      if (norm) {
        refinedOutcome = {
          analysis: norm,
          provider: gemRef.winnerProvider,
          model: gemRef.winnerModel,
        };
      }
    }
  } else {
    const groqRef = await callGroqJsonAdapter({
      systemPrompt: refSys,
      userPrompt: refUser,
      timeoutMs: GROQ_TIMEOUT_MS,
    });
    allAttempts.push(...groqRef.attempts);
    if (groqRef.parsed) {
      const norm = normalizeAiQueryAnalysis(groqRef.parsed, availableCategories);
      if (norm) {
        refinedOutcome = {
          analysis: norm,
          provider: 'groq',
          model: groqRef.modelUsed || cachedWorkingGroqModel || GROQ_MODEL,
        };
      }
    }
  }

  const finalMerged = mergeRefinedAnalysis(draftToRefine, refinedOutcome.analysis);
  if (finalMerged) {
    const refProvider =
      refinedOutcome.provider ??
      (second.analysis ? second.provider : null);
    const refModel =
      refinedOutcome.model ??
      (second.analysis ? second.model : null);

    return {
      analysis: finalMerged,
      meta: {
        mode: 'cross-ai-refined',
        winnerProvider: first.res.provider ?? second.provider ?? refProvider,
        winnerModel: first.res.model ?? second.model ?? refModel,
        refinedByProvider: refProvider,
        refinedByModel: refModel,
        refinementReason: failureReasons.join(', '),
        providersAttempted: allAttempts,
        selectedCategories: finalMerged.selected_categories,
        excludedCategories: finalMerged.exclude_categories,
        generationMode: finalMerged.generation_mode,
      },
    };
  }

  // Semua AI gagal / tidak dapat dijangkau -> serahkan ke fallback deterministik lokal
  return {
    analysis: null,
    meta: {
      mode: 'fallback-deterministic',
      winnerProvider: null,
      winnerModel: null,
      refinedByProvider: null,
      refinedByModel: null,
      refinementReason: failureReasons.join(', '),
      providersAttempted: allAttempts,
      selectedCategories: [],
      excludedCategories: [],
      generationMode: null,
    },
  };
}

export async function callMultiAiBatchJson(params: {
  systemPrompt: string;
  userPrompt: string;
  preferredGeminiModel?: string;
}): Promise<{
  parsed: Record<string, unknown> | null;
  providerUsed: AiProviderId | null;
  modelUsed: string | null;
  rateLimited: boolean;
}> {
  const geminiModels = params.preferredGeminiModel
    ? Array.from(
        new Set([
          params.preferredGeminiModel,
          'gemini-3.5-flash-lite',
          'gemini-3.8-flash',
          'gemini-3.1-flash-lite',
          'gemini-2.5-flash-lite',
          'gemini-2.5-flash',
        ])
      )
    : [...GEMINI_MODELS];

  const geminiRes = await callGeminiDualKeyJsonAdapter({
    systemPrompt: params.systemPrompt,
    userPrompt: params.userPrompt,
    timeoutMs: 12_000,
    models: geminiModels,
  });

  if (geminiRes.parsed) {
    return {
      parsed: geminiRes.parsed,
      providerUsed: geminiRes.winnerProvider,
      modelUsed: geminiRes.winnerModel,
      rateLimited: false,
    };
  }

  const sawRateLimit = geminiRes.attempts.some((a) => a.status === 'rate_limited');

  // Failover otomatis ke Groq jika semua key Gemini gagal / kena 429
  const groqRes = await callGroqJsonAdapter({
    systemPrompt: params.systemPrompt,
    userPrompt: params.userPrompt,
    timeoutMs: 12_000,
  });

  if (groqRes.parsed) {
    return {
      parsed: groqRes.parsed,
      providerUsed: 'groq',
      modelUsed: groqRes.modelUsed || cachedWorkingGroqModel || GROQ_MODEL,
      rateLimited: false,
    };
  }

  return {
    parsed: null,
    providerUsed: null,
    modelUsed: null,
    rateLimited:
      sawRateLimit || groqRes.attempts.some((a) => a.status === 'rate_limited'),
  };
}

function evaluateStage3Completeness(params: {
  kept: Stage3ReviewedItem[];
  validPoolMap: Map<string, Stage3CandidateLine>;
  rawQuery: string;
  targetYear: number | null;
  generationMode: AiGenerationMode;
  targetVariant: string | null;
  requiredPlatforms: string[];
  selectedCategories: string[];
}): { passed: boolean; reasons: string[] } {
  const {
    kept,
    validPoolMap,
    rawQuery,
    targetYear,
    generationMode,
    targetVariant,
    requiredPlatforms,
    selectedCategories,
  } = params;

  const reasons: string[] = [];
  if (kept.length === 0) {
    return { passed: false, reasons: ['empty_kept_items'] };
  }

  const lowerQ = rawQuery.toLowerCase();
  const keptCodes = kept.map((k) => normalizeAhmCodeCompact(k.partCode));
  const poolCodes = Array.from(validPoolMap.keys());

  const isBeatSparkNoYear =
    /\b(busi|spark\s*plug)\b/.test(lowerQ) &&
    /\bbeat\b/.test(lowerQ) &&
    targetYear === null &&
    generationMode === null;

  if (isBeatSparkNoYear) {
    const poolHasK25 = poolCodes.some((c) => c.startsWith('31919K25'));
    const poolHasKarbu = poolCodes.some(
      (c) => c.startsWith('31916KRM') || c.startsWith('31926KRM') || c.startsWith('98059')
    );
    const keptHasK25 = keptCodes.some((c) => c.startsWith('31919K25'));
    const keptHasKarbu = keptCodes.some(
      (c) => c.startsWith('31916KRM') || c.startsWith('31926KRM') || c.startsWith('98059')
    );

    if (poolHasK25 && !keptHasK25) {
      reasons.push('missing_beat_fi_k25_spark_plug');
    }
    if (poolHasKarbu && !keptHasKarbu) {
      reasons.push('missing_beat_karbu_krm_98059_spark_plug');
    }
  }

  const isStyloFrontPadNoVariant =
    /\bstylo\b/.test(lowerQ) &&
    /\b(kampas\s*rem|dispad|pad\s*set)\b/.test(lowerQ) &&
    !targetVariant;

  if (isStyloFrontPadNoVariant) {
    const poolHasAbs = poolCodes.includes('06455KVB912');
    const poolHasCbs = poolCodes.includes('06455KVBT01');
    if (poolHasAbs && !keptCodes.includes('06455KVB912')) {
      reasons.push('missing_stylo_abs_06455KVB912');
    }
    if (poolHasCbs && !keptCodes.includes('06455KVBT01')) {
      reasons.push('missing_stylo_cbs_06455KVBT01');
    }
  }

  const isRearBrakeLightQuery =
    /\blampu\s*(?:rem|stop|belakang)\b/.test(lowerQ) &&
    selectedCategories.some((c) => c.toLowerCase().includes('bohlam')) &&
    selectedCategories.some((c) => c.toLowerCase().includes('lampu belakang'));

  if (isRearBrakeLightQuery) {
    const poolHasBulb = poolCodes.includes('34906GB6921');
    const poolHasAssy = poolCodes.some(
      (c) => c.startsWith('33707') || c.startsWith('33700') || c.startsWith('3370A')
    );
    if (poolHasBulb && keptCodes[0] !== '34906GB6921') {
      reasons.push('bulb_34906GB6921_must_rank_first');
    }
    if (
      poolHasAssy &&
      !keptCodes.some((c) => c.startsWith('33707') || c.startsWith('33700') || c.startsWith('3370A'))
    ) {
      reasons.push('missing_tail_light_assembly');
    }
  }

  if (
    !targetYear &&
    !generationMode &&
    !targetVariant &&
    requiredPlatforms.length >= 2 &&
    poolCodes.length >= 2
  ) {
    const distinctGroups = new Set(
      kept.map((k) => (k.fitmentGroup || '').trim().toLowerCase()).filter(Boolean)
    );
    if (distinctGroups.size < 2 && kept.length === 1) {
      reasons.push('multi_platform_collapsed_to_single_item');
    }
  }

  return {
    passed: reasons.length === 0,
    reasons,
  };
}

function parseStage3CandidateReviewJson(
  parsed: Record<string, unknown>,
  validPoolMap: Map<string, Stage3CandidateLine>
): { kept: Stage3ReviewedItem[]; workshopAdvisory: string | null } {
  const rawList = Array.isArray(parsed.kept_items)
    ? parsed.kept_items
    : Array.isArray(parsed.items)
      ? parsed.items
      : [];

  const seenCodes = new Set<string>();
  const kept: Stage3ReviewedItem[] = [];

  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const rawCode = typeof rec.part_code === 'string' ? rec.part_code : '';
    const normCode = normalizeAhmCodeCompact(rawCode);
    const poolEntry = validPoolMap.get(normCode);
    if (!poolEntry || seenCodes.has(normCode)) continue;

    seenCodes.add(normCode);
    kept.push({
      partCode: normCode,
      fitmentGroup: sanitizeCleanIndonesianText(
        typeof rec.fitment_group === 'string' ? rec.fitment_group : null
      ),
      reason: sanitizeCleanIndonesianText(
        typeof rec.reason === 'string' ? rec.reason : null
      ),
    });
  }

  const workshopAdvisory = sanitizeCleanIndonesianText(
    typeof parsed.workshop_advisory === 'string' ? parsed.workshop_advisory : null
  );

  return { kept, workshopAdvisory };
}

function buildStage3ReviewerPrompts(params: {
  rawQuery: string;
  targetModelDisplay: string | null;
  targetYear: number | null;
  generationMode: AiGenerationMode;
  targetVariant: string | null;
  requiredPlatforms: string[];
  selectedCategories: string[];
  candidates: Stage3CandidateLine[];
}): { systemPrompt: string; userPrompt: string } {
  const candidateLines = params.candidates
    .slice(0, 45)
    .map(
      (c) =>
        `${normalizeAhmCodeCompact(c.partCode)} | ${c.officialName} | ${c.title} | ${c.category || '-'} | ${c.compatibleSummary || '-'} | ${c.substitutes.join(',') || '-'} | ${c.inWarehouse ? 'WH' : 'CAT'} | ${c.stock}`
    )
    .join('\n');

  const systemPrompt = `Anda adalah Reviewer Akhir Counter Parts Honda AHASS (Tahap 3). Tugas Anda: kurasi kandidat DARI POOL DATABASE DI BAWAH INI SAJA. DILARANG KERAS mengarang kode part di luar pool.

ATURAN KURASI & VALIDASI MEKANIS:
1. Pertahankan HANYA kode part yang secara mekanis cocok dengan kueri & semua platform yang wajib tampil:
   - Bila user tanya "busi untuk beat" tanpa tahun: WAJIB pertahankan KEDUANYA busi BeAT FI/eSP/K1A/K1AL (31919K25602, 31919K25601) DAN busi BeAT Karburator KVY (9805958826, 31916KRM841, 31926KRM841). Tolak kepala busi/cop (30700*) dan busi khusus PCX.
   - Bila user tanya "busi beat 2010": pertahankan HANYA busi BeAT Karbu (9805958826, 31916KRM841, 31926KRM841), TOLAK 31919K25*.
   - Bila user tanya "busi beat 2022": pertahankan HANYA busi BeAT FI/eSP/K1A (31919K25602, 31919K25601), TOLAK KRM dan 9805958826.
   - Bila user tanya "lampu rem beat": letakkan bohlam belakang (34906GB6921) di urutan PERTAMA, lalu rakitan lampu belakang BeAT (33707*, 33700*, 3370A*). Tolak SWITCH ASSY (35340*, 35350*).
   - Bila user tanya "lampu rem beat terbaru": pertahankan 34906GB6921 dan 33707K1AN81 (K1AL 2024-2026), tolak rumah lampu lama (33707K1AN01, 33700K81N01, 3370AK25600, 33700K61901) dan bohlam K25 (34906K25901).
   - Bila user tanya "kampas rem depan stylo" tanpa varian: WAJIB pertahankan KEDUANYA 06455KVB912 (ABS) dan 06455KVBT01 (CBS).
   - Bila user tanya "filter udara vario 160": pertahankan elemen filter udara (17220K2SN00), tolak cover/pipa (17225*, 17253*, 19105*).
2. Berikan "fitment_group" singkat berbahasa Indonesia (TANPA em dash maupun emoji) untuk tiap part terpilih agar petugas counter langsung melihat beda generasi/varian (contoh: "BeAT Karburator KVY (2008-2012)", "BeAT FI / eSP / K1A / K1AL (2012-2026)", "Stylo 160 ABS", "Stylo 160 CBS").
3. Urutkan sesuai prioritas servis bengkel (Fast Moving habis pakai dahulu baru Slow Moving; stok/gudang didahulukan dalam kategori yang sama).
4. Isi "workshop_advisory" maksimal 1 kalimat singkat Indonesia (TANPA em dash atau emoji) bila ada perbedaan hardware antar generasi/varian.

Balas HANYA JSON valid:
{
  "kept_items": [
    { "part_code": "31919K25602", "fitment_group": "BeAT FI / eSP / K1A / K1AL (2012-2026)", "reason": "busi injeksi drat panjang" }
  ],
  "workshop_advisory": "..."
}`;

  const userPrompt = `Kueri: "${params.rawQuery}"
Target Model: ${params.targetModelDisplay || '-'}
Target Tahun: ${params.targetYear ?? '-'}
Mode Generasi: ${params.generationMode ?? '-'}
Varian: ${params.targetVariant ?? '-'}
Platform Wajib: ${JSON.stringify(params.requiredPlatforms)}
Prioritas Kategori: ${JSON.stringify(params.selectedCategories)}

POOL KANDIDAT DATABASE (part_code | official_name | title | category | compatible | subs | loc | stock):
${candidateLines}`;

  return { systemPrompt, userPrompt };
}

export async function reviewCandidatesWithMultiAi(params: {
  rawQuery: string;
  targetModelDisplay: string | null;
  targetYear: number | null;
  generationMode: AiGenerationMode;
  targetVariant: string | null;
  requiredPlatforms: string[];
  selectedCategories: string[];
  candidates: Stage3CandidateLine[];
  simulateIncompleteFastDraft?: boolean;
}): Promise<Stage3ReviewOutput> {
  const validPoolMap = new Map<string, Stage3CandidateLine>();
  for (const c of params.candidates) {
    const norm = normalizeAhmCodeCompact(c.partCode);
    if (norm && !validPoolMap.has(norm)) {
      validPoolMap.set(norm, { ...c, partCode: norm });
    }
  }

  if (validPoolMap.size === 0) {
    return {
      kept: [],
      workshopAdvisory: null,
      winnerProvider: null,
      winnerModel: null,
      refined: false,
      refinerProvider: null,
      refinerModel: null,
      refinementReason: null,
      attempts: [],
    };
  }

  const { systemPrompt, userPrompt } = buildStage3ReviewerPrompts(params);
  const groqAbort = new AbortController();
  const geminiAbort = new AbortController();
  const allAttempts: ProviderAttemptLog[] = [];

  interface Stage3TaskOutcome {
    family: 'groq' | 'gemini';
    provider: AiProviderId | null;
    model: string | null;
    kept: Stage3ReviewedItem[];
    workshopAdvisory: string | null;
    attempts: ProviderAttemptLog[];
  }

  const runGroqReview = async (): Promise<Stage3TaskOutcome> => {
    const res = await callGroqJsonAdapter({
      systemPrompt,
      userPrompt,
      externalSignal: groqAbort.signal,
      timeoutMs: GROQ_TIMEOUT_MS,
    });
    const parsedOut = res.parsed
      ? parseStage3CandidateReviewJson(res.parsed, validPoolMap)
      : { kept: [], workshopAdvisory: null };
    return {
      family: 'groq',
      provider: res.parsed ? 'groq' : null,
      model: res.modelUsed,
      kept: parsedOut.kept,
      workshopAdvisory: parsedOut.workshopAdvisory,
      attempts: res.attempts,
    };
  };

  const runGeminiReview = async (): Promise<Stage3TaskOutcome> => {
    const res = await callGeminiDualKeyJsonAdapter({
      systemPrompt,
      userPrompt,
      externalSignal: geminiAbort.signal,
      timeoutMs: GEMINI_TIMEOUT_MS,
      models: GEMINI_MODELS,
    });
    const parsedOut = res.parsed
      ? parseStage3CandidateReviewJson(res.parsed, validPoolMap)
      : { kept: [], workshopAdvisory: null };
    return {
      family: 'gemini',
      provider: res.winnerProvider,
      model: res.winnerModel,
      kept: parsedOut.kept,
      workshopAdvisory: parsedOut.workshopAdvisory,
      attempts: res.attempts,
    };
  };

  const groqPromise = runGroqReview();
  const geminiPromise = runGeminiReview();

  const first = await Promise.race([
    groqPromise.then((res) => ({ tag: 'groq' as const, res })),
    geminiPromise.then((res) => ({ tag: 'gemini' as const, res })),
  ]);
  const secondPromise = first.tag === 'groq' ? geminiPromise : groqPromise;
  const secondAbort = first.tag === 'groq' ? geminiAbort : groqAbort;
  allAttempts.push(...first.res.attempts);

  let firstKept = first.res.kept;
  let simulatedStage3Drop = false;
  if (
    params.simulateIncompleteFastDraft &&
    firstKept.length > 0 &&
    /\b(busi|spark\s*plug)\b/i.test(params.rawQuery)
  ) {
    const dropped = firstKept.filter(
      (k) => !k.partCode.includes('KRM') && !k.partCode.startsWith('98059')
    );
    if (dropped.length > 0) {
      firstKept = dropped;
      simulatedStage3Drop = true;
    }
  }

  const firstCheck = evaluateStage3Completeness({
    kept: firstKept,
    validPoolMap,
    rawQuery: params.rawQuery,
    targetYear: params.targetYear,
    generationMode: params.generationMode,
    targetVariant: params.targetVariant,
    requiredPlatforms: params.requiredPlatforms,
    selectedCategories: params.selectedCategories,
  });

  if (!simulatedStage3Drop && firstCheck.passed) {
    secondAbort.abort(new Error('stage3-fastest-first-resolved'));
    return {
      kept: firstKept,
      workshopAdvisory: first.res.workshopAdvisory,
      winnerProvider: first.res.provider,
      winnerModel: first.res.model,
      refined: false,
      refinerProvider: null,
      refinerModel: null,
      refinementReason: null,
      attempts: allAttempts,
    };
  }

  const failureReasons = [
    ...firstCheck.reasons,
    ...(simulatedStage3Drop ? ['simulated_incomplete_fast_draft'] : []),
  ];

  // Step B: Cross-AI Critic Refinement
  const second = await secondPromise;
  allAttempts.push(...second.attempts);

  const secondCheck = evaluateStage3Completeness({
    kept: second.kept,
    validPoolMap,
    rawQuery: params.rawQuery,
    targetYear: params.targetYear,
    generationMode: params.generationMode,
    targetVariant: params.targetVariant,
    requiredPlatforms: params.requiredPlatforms,
    selectedCategories: params.selectedCategories,
  });

  if (second.kept.length > 0 && secondCheck.passed) {
    return {
      kept: second.kept,
      workshopAdvisory: second.workshopAdvisory ?? first.res.workshopAdvisory,
      winnerProvider: first.res.provider ?? second.provider,
      winnerModel: first.res.model ?? second.model,
      refined: true,
      refinerProvider: second.provider,
      refinerModel: second.model,
      refinementReason: failureReasons.join(', ') || 'provider_failed',
      attempts: allAttempts,
    };
  }

  // Panggil penyedia berlawanan dengan Prompt Kritikus eksplisit bila draft masih kurang lengkap
  const criticReasons = Array.from(new Set([...failureReasons, ...secondCheck.reasons]));
  const criticUserPrompt = `${userPrompt}

DRAFT SEBELUMNYA BELUM LENGKAP:
Masalah yang ditemukan Kritikus: ${criticReasons.join(', ')}
Item yang sempat dipilih: ${JSON.stringify(firstKept.length > 0 ? firstKept : second.kept)}

WAJIB lengkapi kembali daftar "kept_items" HANYA memakai part_code yang ada di POOL KANDIDAT DATABASE agar seluruh platform wajib (${JSON.stringify(params.requiredPlatforms)}) terwakili lengkap dan akurat.`;

  const preferGeminiCritic = first.tag === 'groq';
  let criticKept: Stage3ReviewedItem[] = [];
  let criticAdvisory: string | null = null;
  let criticProvider: AiProviderId | null = null;
  let criticModel: string | null = null;

  if (preferGeminiCritic) {
    const gemCritic = await callGeminiDualKeyJsonAdapter({
      systemPrompt,
      userPrompt: criticUserPrompt,
      timeoutMs: GEMINI_TIMEOUT_MS,
      models: GEMINI_MODELS,
    });
    allAttempts.push(...gemCritic.attempts);
    if (gemCritic.parsed) {
      const parsedOut = parseStage3CandidateReviewJson(gemCritic.parsed, validPoolMap);
      criticKept = parsedOut.kept;
      criticAdvisory = parsedOut.workshopAdvisory;
      criticProvider = gemCritic.winnerProvider;
      criticModel = gemCritic.winnerModel;
    }
  } else {
    const groqCritic = await callGroqJsonAdapter({
      systemPrompt,
      userPrompt: criticUserPrompt,
      timeoutMs: GROQ_TIMEOUT_MS,
    });
    allAttempts.push(...groqCritic.attempts);
    if (groqCritic.parsed) {
      const parsedOut = parseStage3CandidateReviewJson(groqCritic.parsed, validPoolMap);
      criticKept = parsedOut.kept;
      criticAdvisory = parsedOut.workshopAdvisory;
      criticProvider = 'groq';
      criticModel = groqCritic.modelUsed || cachedWorkingGroqModel || GROQ_MODEL;
    }
  }

  const bestKept =
    criticKept.length > 0
      ? criticKept
      : second.kept.length >= firstKept.length
        ? second.kept
        : firstKept;

  return {
    kept: bestKept,
    workshopAdvisory:
      criticAdvisory ?? second.workshopAdvisory ?? first.res.workshopAdvisory,
    winnerProvider: first.res.provider ?? second.provider ?? criticProvider,
    winnerModel: first.res.model ?? second.model ?? criticModel,
    refined: Boolean(criticProvider || second.provider),
    refinerProvider: criticProvider ?? second.provider,
    refinerModel: criticModel ?? second.model,
    refinementReason: criticReasons.join(', ') || 'provider_failed',
    attempts: allAttempts,
  };
}

export async function runAiProvidersHealthCheck(): Promise<AiKeyHealthStatus[]> {
  const results: AiKeyHealthStatus[] = [];

  const detectKeyType = (raw: string): AiKeyHealthStatus['keyType'] => {
    if (!raw) return null;
    if (raw.startsWith('AIza')) return 'AIza';
    if (raw.startsWith('AQ.')) return 'AQ';
    if (raw.startsWith('gsk_')) return 'gsk';
    return 'other';
  };

  const checkGeminiSlot = async (slotName: string, rawKey: string): Promise<AiKeyHealthStatus> => {
    const key = rawKey.trim();
    if (!key) {
      return {
        slot: slotName,
        configured: false,
        keyType: null,
        endpoint: null,
        model: null,
        httpStatus: null,
        ok: false,
        latencyMs: 0,
        errorCode: 'NOT_CONFIGURED',
      };
    }

    const keyType = detectKeyType(key);
    const model = 'gemini-3.5-flash-lite';
    const glEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const startedAt = Date.now();

    try {
      const res = await fetch(glEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'Balas JSON: {"ok":true}' }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0 },
        }),
        signal: AbortSignal.timeout(4500),
      });
      const latencyMs = Date.now() - startedAt;

      if (res.ok) {
        return {
          slot: slotName,
          configured: true,
          keyType,
          endpoint: glEndpoint,
          model,
          httpStatus: res.status,
          ok: true,
          latencyMs,
          errorCode: null,
        };
      }

      const errText = await res.text().catch(() => '');
      let errCode = `HTTP_${res.status}`;
      try {
        const j = JSON.parse(errText);
        errCode = j?.error?.status || j?.error?.message?.slice(0, 80) || errCode;
      } catch {}

      if ((res.status === 401 || res.status === 403) && keyType === 'AQ') {
        const vxUrlDisplay = `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent`;
        const vxStart = Date.now();
        const vxRes = await fetch(`${vxUrlDisplay}?key=${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'Balas JSON: {"ok":true}' }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0 },
          }),
          signal: AbortSignal.timeout(4500),
        });
        const vxLatency = Date.now() - vxStart;
        if (vxRes.ok) {
          return {
            slot: slotName,
            configured: true,
            keyType,
            endpoint: vxUrlDisplay,
            model,
            httpStatus: vxRes.status,
            ok: true,
            latencyMs: vxLatency,
            errorCode: null,
          };
        }
        const vxErr = await vxRes.text().catch(() => '');
        let vxCode = `HTTP_${vxRes.status}`;
        try {
          const jv = JSON.parse(vxErr);
          vxCode = jv?.error?.status || jv?.error?.message?.slice(0, 90) || vxCode;
        } catch {}
        return {
          slot: slotName,
          configured: true,
          keyType,
          endpoint: `${glEndpoint} -> fallback ${vxUrlDisplay}`,
          model,
          httpStatus: vxRes.status,
          ok: false,
          latencyMs: latencyMs + vxLatency,
          errorCode: sanitizeErrorDetail(`generativelanguage=${errCode}; aiplatform=${vxCode}`),
        };
      }

      return {
        slot: slotName,
        configured: true,
        keyType,
        endpoint: glEndpoint,
        model,
        httpStatus: res.status,
        ok: false,
        latencyMs,
        errorCode: sanitizeErrorDetail(errCode),
      };
    } catch (err) {
      return {
        slot: slotName,
        configured: true,
        keyType,
        endpoint: glEndpoint,
        model,
        httpStatus: null,
        ok: false,
        latencyMs: Date.now() - startedAt,
        errorCode: sanitizeErrorDetail(err instanceof Error ? err.message : 'TIMEOUT_OR_NETWORK'),
      };
    }
  };

  const checkGroqSlot = async (): Promise<AiKeyHealthStatus[]> => {
    const key = (Deno.env.get('GROQ_API_KEY') || '').trim();
    if (!key) {
      return [
        {
          slot: 'GROQ_API_KEY',
          configured: false,
          keyType: null,
          endpoint: GROQ_ENDPOINT,
          model: GROQ_MODEL,
          httpStatus: null,
          ok: false,
          latencyMs: 0,
          errorCode: 'NOT_CONFIGURED',
        },
      ];
    }

    const keyType = detectKeyType(key);
    const out: AiKeyHealthStatus[] = [];

    const pingModel = async (slotLabel: string, modelId: string): Promise<AiKeyHealthStatus> => {
      const t0 = Date.now();
      try {
        const res = await fetch(GROQ_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            model: modelId,
            temperature: 0,
            response_format: { type: 'json_object' },
            messages: [{ role: 'user', content: 'Balas JSON: {"ok":true}' }],
          }),
          signal: AbortSignal.timeout(4500),
        });
        const latencyMs = Date.now() - t0;
        if (res.ok) {
          return {
            slot: slotLabel,
            configured: true,
            keyType,
            endpoint: GROQ_ENDPOINT,
            model: modelId,
            httpStatus: res.status,
            ok: true,
            latencyMs,
            errorCode: null,
          };
        }
        const errText = await res.text().catch(() => '');
        let errCode = `HTTP_${res.status}`;
        try {
          const j = JSON.parse(errText);
          errCode = j?.error?.code || j?.error?.message?.slice(0, 80) || errCode;
        } catch {}
        return {
          slot: slotLabel,
          configured: true,
          keyType,
          endpoint: GROQ_ENDPOINT,
          model: modelId,
          httpStatus: res.status,
          ok: false,
          latencyMs,
          errorCode: sanitizeErrorDetail(errCode),
        };
      } catch (err) {
        return {
          slot: slotLabel,
          configured: true,
          keyType,
          endpoint: GROQ_ENDPOINT,
          model: modelId,
          httpStatus: null,
          ok: false,
          latencyMs: Date.now() - t0,
          errorCode: sanitizeErrorDetail(err instanceof Error ? err.message : 'TIMEOUT_OR_NETWORK'),
        };
      }
    };

    const primaryStatus = await pingModel('GROQ_API_KEY', GROQ_MODEL);
    out.push(primaryStatus);

    if (!primaryStatus.ok) {
      const discovered = await discoverActiveGroqModels(key);
      const fallbackModel = discovered.find((m) => m !== GROQ_MODEL) || 'openai/gpt-oss-120b';
      const fallbackStatus = await pingModel('GROQ_API_KEY (active_fallback)', fallbackModel);
      out.push(fallbackStatus);
    }

    return out;
  };

  const [g1, g2, groqList] = await Promise.all([
    checkGeminiSlot('GEMINI_API_KEY', Deno.env.get('GEMINI_API_KEY') || ''),
    checkGeminiSlot('GEMINI_API_KEY_2', Deno.env.get('GEMINI_API_KEY_2') || ''),
    checkGroqSlot(),
  ]);

  results.push(g1, g2, ...groqList);
  return results;
}
