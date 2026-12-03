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
        .slice(0, 6)
    : [];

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

  const guessedPartCodes = Array.isArray(parsed.guessed_part_codes)
    ? parsed.guessed_part_codes
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim().toUpperCase())
        .slice(0, 5)
    : [];

  const confidence = parseConfidenceScore(parsed.confidence);

  const correctionNote =
    typeof parsed.correction_note === 'string' && parsed.correction_note.trim()
      ? parsed.correction_note.trim()
      : null;

  const visualNotes =
    typeof parsed.visual_notes === 'string' && parsed.visual_notes.trim()
      ? parsed.visual_notes.trim()
      : null;

  if (
    isHondaPart &&
    selectedRes.valid.length === 0 &&
    partFamilyTerms.length === 0 &&
    !officialName &&
    guessedPartCodes.length === 0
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
  ).slice(0, 6);

  const mergedKeywords = Array.from(
    new Set([...refined.search_keywords, ...base.search_keywords])
  ).slice(0, 5);

  const mergedCodes = Array.from(
    new Set([...refined.guessed_part_codes, ...base.guessed_part_codes])
  ).slice(0, 5);

  return {
    is_honda_motorcycle_part: refined.is_honda_motorcycle_part || base.is_honda_motorcycle_part,
    rejection_reason: refined.rejection_reason ?? base.rejection_reason,
    official_name: refined.official_name || base.official_name,
    selected_categories: mergedCategories,
    exclude_categories: mergedExcludes,
    part_family_terms: mergedTerms,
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

  return `Anda adalah spesialis suku cadang resmi motor Honda Indonesia (AHM / Honda Genuine Parts, Honda Genuine Accessories / HGA, dan Honda Genuine Apparel) untuk gudang Honda Menara Agung Padang Panjang.

TUGAS UTAMA (ANCHORED TO OFFICIAL DATABASE CATEGORIES):
Jangan hanya mengarang nama bahasa Inggris bebas. Anda WAJIB memilih 1 sampai 3 nama kategori PERSIS (sama huruf dan tanda baca) dari daftar kategori resmi database honda_catalog_index berikut, diurutkan sesuai prioritas servis bengkel (Fast Moving habis pakai terlebih dahulu, baru Slow Moving rakitan/komponen utama):

DAFTAR KATEGORI RESMI DATABASE:
${numberedCategories}

ATURAN ANALISIS 4 LAPIS + PRIORITAS KATEGORI BENGKEL MENARA AGUNG:
1. Lapisan 1 - Pilih "selected_categories" & "exclude_categories" + "part_family_terms":
   - Contoh "lampu rem" / "lampu belakang":
     * Pilih "selected_categories": ["Bohlam (Bulb) Depan, Sein & Belakang", "Lampu Belakang (Back Light)"]
     * Wajib isi "exclude_categories": ["Switch"] (KECUALI user eksplisit menulis "switch"/"swit"/"saklar")
     * "part_family_terms": ["BOHLAM BELAKANG", "BULB TAILLIGHT", "LAMPU BELAKANG", "LIGHT ASSY"]
   - Contoh "mika lampu belakang": pilih ["Mika (Lens) Speedometer & Lampu Belakang", "Lampu Belakang (Back Light)"], exclude ["Switch", "Bohlam (Bulb) Depan, Sein & Belakang"]
   - Contoh "soket lampu belakang": pilih ["Kabel Lampu (Cable Socket Headlight)", "Lampu Belakang (Back Light)"]
   - Contoh "perpak deksel" / "paking kop": pilih ["Paking Mesin (Gasket)"], official_name "GASKET, CYLINDER HEAD"
   - Contoh "perpak tutup deksel" / "paking tutup klep": pilih ["Paking Mesin (Gasket)"], official_name "GASKET, CYLINDER HEAD COVER"
   - Contoh "master rem": pilih ["Master Rem"], official_name "CYLINDER SET MASTER", exclude ["Selang Rem", "Switch"]
   - Contoh "kampas rem": pilih ["Kampas Rem (Pad Set & Brake Shoe)"], exclude ["Kaliper", "Master Rem", "Selang Rem"]
   - Contoh "kampas ganda": pilih ["Kopling"], official_name "WEIGHT SET CLUTCH"
   - Contoh "busi": pilih ["Busi & Tutup Busi (Spark Plug)"], official_name "SPARK PLUG"
   - Contoh "v-belt" / "vanbelt": pilih ["Van Belt (Drive Belt)"], official_name "BELT DRIVE"
   - Contoh "filter udara": pilih ["Saringan Udara (Filter)"], official_name "ELEMENT COMP AIR CLEANER"
   - Contoh "oli mesin" / "oli gardan": pilih ["Oli"]
   - Contoh "ban": pilih ["Ban (Tire)"]
   - Contoh "spion": pilih ["Spion"]
   - Contoh "switch rem" / "swit rem": pilih ["Switch"], official_name "SWITCH ASSY, STOP"

2. Lapisan 2 - Keluarga Motor ("vehicle_family"):
   - Pisahkan nama dasar motor: "beat", "vario", "scoopy", "genio", "pcx", "adv", "stylo", "spacy", "supra", "revo", "blade", "cb", "cbr", "crf", "sonic", "verza", "mega pro", "tiger".

3. Lapisan 3 - Kapasitas Mesin ("target_cc"):
   - Angka CC jika disebut eksplisit (110, 125, 150, 160, 250), atau null jika tidak disebut.
   - Jika user menulis "CB 160" / "cb 160cc", isi "correction_note": "Tipe CB 160 tidak tersedia di lini Honda Indonesia. Menampilkan hasil untuk CB150R dan CB150X."

4. Lapisan 4 - Tahun & Generasi Relatif ("target_year" & "generation_mode"):
   - Jika ada tahun 4 digit (mis. 2020), isi "target_year": 2020 dan "generation_mode": null.
   - Jika ada kata generasi relatif ("terbaru", "paling baru", "new", "terkini", "all new", "gen terbaru"), WAJIB isi "generation_mode": "latest".
   - Jika ada kata lama ("lama", "old", "lawas", "karbu", "karburator", "gen 1"), WAJIB isi "generation_mode": "oldest".
   - Jika tidak ada petunjuk waktu, isi null.

5. Penilaian Keyakinan ("confidence"):
   - Berikan angka desimal 0.0 sampai 1.0 (misal 0.95 jika yakin kategori dan motornya tepat).

ATURAN CAKUPAN KETAT:
- HANYA TERIMA ("is_honda_motorcycle_part": true) permintaan suku cadang, aksesoris HGA, bahan habis pakai, atau apparel resmi motor Honda.
- TOLAK ("is_honda_motorcycle_part": false) untuk topik non-otomotif, suku cadang mobil, atau merek motor selain Honda (Yamaha NMAX/Mio/Aerox, Suzuki, Kawasaki, Vespa, dll).

Balas HANYA dengan 1 objek JSON valid sesuai skema berikut:
{
  "is_honda_motorcycle_part": true,
  "rejection_reason": null,
  "official_name": "BULB TAILLIGHT",
  "selected_categories": ["Bohlam (Bulb) Depan, Sein & Belakang", "Lampu Belakang (Back Light)"],
  "exclude_categories": ["Switch"],
  "part_family_terms": ["BOHLAM BELAKANG", "LAMPU BELAKANG", "BULB TAILLIGHT", "LIGHT ASSY"],
  "vehicle_family": "beat",
  "target_cc": null,
  "target_year": null,
  "generation_mode": "latest",
  "model_hint": "BeAT",
  "side_hint": "rear",
  "search_keywords": ["bohlam belakang beat", "lampu belakang beat k1al"],
  "guessed_part_codes": ["34906-GB6-921", "33707-K1A-N81"],
  "confidence": 0.95,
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

  const systemPrompt = `Anda bertugas menyempurnakan (Cross-AI Refinement) rancangan hasil analisis pencarian suku cadang motor Honda agar lengkap, akurat, dan memakai nama kategori PERSIS dari database honda_catalog_index.

DAFTAR KATEGORI RESMI DATABASE:
${numberedCategories}

INSTRUKSI PERBAIKAN:
1. Perbaiki "selected_categories" (1-3 kategori PERSIS dari daftar, urut Fast Moving lalu Slow Moving).
2. Pastikan "part_family_terms" terisi istilah resmi Honda maupun istilah Indonesia terkait part tsb.
3. Pastikan "vehicle_family", "target_cc", "target_year", dan "generation_mode" ("latest" jika ada kata terbaru/new, "oldest" jika ada kata lama/karbu/old, atau null) terisi akurat sesuai kueri pengguna.
4. Set "exclude_categories" untuk menyaring noise (mis. exclude "Switch" saat user cari "lampu rem").
5. Berikan JSON lengkap valid dengan skema yang sama (confidence 0.0-1.0).`;

  const userPrompt = `Kueri asli pengguna: "${rawQuery}"
Masalah rancangan sebelumnya: ${reasons.length > 0 ? reasons.join(', ') : 'database mengembalikan 0 kecocokan'}
Rancangan awal: ${JSON.stringify(draft || {})}

Perbaiki rancangan tersebut menjadi 1 objek JSON lengkap yang valid.`;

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

  // Step A: Evaluasi penyedia tercepat segera
  let firstDbCount = 0;
  let firstFastEnoughAndValid = false;

  if (first.res.analysis && first.res.completeness?.passed) {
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
    ? Array.from(new Set([params.preferredGeminiModel, 'gemini-2.5-flash-lite', 'gemini-2.5-flash']))
    : ['gemini-2.5-flash-lite', 'gemini-2.5-flash'];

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
