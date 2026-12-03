import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { getCorsHeaders } from '../_shared/cors.ts';
import {
  BrakeOrFeatureVariant,
  buildCatalogSearchUrl,
  buildStructuredCompatibilityDetails,
  CengkarengCandidate,
  CengkarengLookupResult,
  CompatibleDetailItem,
  doesCompatibilityMatch,
  fetchDetailPageMeta,
  fetchProductCompatibilityByPartCode,
  fetchProductCompatibilityByUrl,
  formatCompatibilitySummary,
  formatHondaHyphenCode,
  getVariantLabelForModel,
  HondaCompatibleModel,
  isStrongPartCodeMatch,
  lookupHondaCengkarengCatalog,
  normalizePartCode,
  parseHondaCompatibilityList,
  searchCengkarengCatalogTerm,
  SideHint,
  upsertCandidatesToCatalogIndex,
} from '../_shared/cengkarengCatalog.ts';
import {
  evaluatePartCodeVsTargetModel,
  extractTargetModelAndYearFromQuery,
  GenerationMode,
} from '../_shared/hondaModelMap.ts';
import {
  AiOrchestratorMeta,
  AiTraceTelemetry,
  MultiAiQueryAnalysis,
  orchestrateSearchQueryAnalysis,
  reviewCandidatesWithMultiAi,
  runAiProvidersHealthCheck,
  sanitizeCleanIndonesianText,
  Stage3CandidateLine,
} from '../_shared/aiOrchestrator.ts';
import {
  assignCatalogDummyRacks,
  classifyHondaPartCategory,
  ItemGroup,
  resolveAccessoryApparelRack,
} from '../_shared/rackRules.ts';

const CACHE_TTL_DAYS = 30;
const CATEGORY_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_AI_CALLS_PER_MIN_PER_IP = 45;
const IP_WINDOW_MS = 60_000;
const GEMINI_TIMEOUT_MS = 15_000;
const FALLBACK_FREE_MODELS = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
] as const;

const FALLBACK_OFFICIAL_CATEGORIES: readonly string[] = [
  'Cover Body',
  'Sticker Body',
  'Suku Cadang Resmi Motor Honda',
  'Baut Mur (Screw)',
  'Aksesoris Resmi Motor Honda',
  'Shock Breaker Depan',
  'Gear Transmisi',
  'Breket (Bracket)',
  'Speedometer',
  'Velg',
  'Ring & Washer',
  'Piston Kit',
  'Seal (Mesin, Oil & Shock)',
  'Karet (Rubber)',
  'Bearing (Laher) Roda & Mesin',
  'Foot Step',
  'Paking Mesin (Gasket)',
  'Switch',
  'Selang Rem',
  'Payung Klep & Lifter Valve',
  'Key Set (Kunci Kontak)',
  'Kabel Body (Wire Harness)',
  'Saringan Udara (Filter)',
  'Lampu Sein (Winker)',
  'Spion',
  'Collar',
  'Ring Piston',
  'Apparel Resmi Motor Honda',
  'Tutup Mesin (Crank Case Cover)',
  'Handle',
  'Stang Stir (Steering Handle)',
  'Helm',
  'Jok',
  'Kaliper',
  'Bush',
  'T-Shirt',
  'Tangki Bensin (Fuel Tank)',
  'Sensor',
  'Kopling',
  'Kabel Gas (Cable Throttle)',
  'Stator Comp (Spull & Magnet)',
  'Klip (Clip)',
  'Mika (Lens) Speedometer & Lampu Belakang',
  'Knalpot (Muffler Exhaust)',
  'Engine Control Unit (ECU)',
  'Master Rem',
  'Standar Tengah & Samping',
  'Pulley Belakang (Face Driven Van Belt)',
  'Lampu Belakang (Back Light)',
  'Lampu Depan (Headlight)',
  'Fuel Pump',
  'Throttle Body',
  'Radiator',
  'Kabel Lampu (Cable Socket Headlight)',
  'Pedal Perseneling & Rem',
  'Ban (Tire)',
  'Shock Breaker Belakang',
  'Tromol Roda (Hub)',
  'Kepala Silinder (Block & Cylinder Head)',
  'Lengan Ayun (Swingarm)',
  'Kabel Rem (Cable Brake)',
  'Jacket',
  'Engkolan (Kick Starter)',
  'Cover Knalpot',
  'Emblem',
  'Segitiga Depan (Stem Steering)',
  'Oli',
  'Busi & Tutup Busi (Spark Plug)',
  'Kampas Rem (Pad Set & Brake Shoe)',
  'Rantai Roda (Drive Chain Kit)',
  'Rantai Mesin (Cam Chain)',
  'Sprocket',
  'Disk (Cakram)',
  'Kampas Kopling (Disc Clutch)',
  'Pulley Depan (Face Drive Van Belt)',
  'Bohlam (Bulb) Depan, Sein & Belakang',
  'Selang Bensin',
  'Kruk As (Crank Shaft)',
  'Relay',
  'Injektor',
  'Kabel Speedometer (Cable Speedometer)',
  'Karburator & Vacuum',
  'Coil Pengapian (Coil Ignition)',
  'As Roda',
  'Klakson',
  'Pompa Oli (Oil Pump)',
  'Motor Starter',
  'Kipas (Fan)',
  'Pompa Air (Water Pump)',
  'Aki (Accu)',
  'Tensioner Cam Chain',
  'Bagasi (Luggage)',
  'Van Belt (Drive Belt)',
  'Kabel Jok (Cable Seat Lock)',
  'Kabel Kopling (Cable Clutch)',
  'Setelan Rantai (Adjuster Chain)',
  'Sekring (Fuse)',
  'Roller (Van Belt)',
  'Noken As (Cam Shaft)',
  'Colokan Oli',
  'Sarung Tangan',
  'Kiprok (Regulator)',
  'Grommet',
  'Thermostat',
  'Topi',
  'Pegangan Mesin',
  'Rumah Gas',
  'Lahar Komstir (Race Steering Kit)',
  'Stang Seher (Connecting Rod)',
  'Tas',
  'CDI',
  'Motor Honda',
  'Kabel Cuk (Cable Choke)',
  'Gantungan Kunci',
  'Piece Slide',
  'Suku Cadang Resmi Honda',
  'Tutup Magnet',
  'Balaclava',
];

let cachedCategories: string[] = [];
let cachedCategoriesExpiresAt = 0;

async function getOfficialCatalogCategories(supabase: SupabaseClient): Promise<string[]> {
  const now = Date.now();
  if (cachedCategories.length > 0 && now < cachedCategoriesExpiresAt) {
    return cachedCategories;
  }

  try {
    const counts = new Map<string, number>();
    const pageSize = 1000;
    const maxPages = 30;
    const batchWave = 6;

    for (let startPage = 0; startPage < maxPages; startPage += batchWave) {
      const pagePromises: Array<Promise<Array<{ category_name: string | null }>>> = [];
      for (let p = startPage; p < startPage + batchWave && p < maxPages; p += 1) {
        const from = p * pageSize;
        const to = from + pageSize - 1;
        pagePromises.push(
          Promise.resolve(
            supabase
              .from('honda_catalog_index')
              .select('category_name')
              .not('category_name', 'is', null)
              .range(from, to)
          ).then(({ data }) => (Array.isArray(data) ? data : []))
        );
      }

      const waveRows = await Promise.all(pagePromises);
      let sawShortPage = false;
      for (const rows of waveRows) {
        for (const r of rows) {
          const cat = typeof r.category_name === 'string' ? r.category_name.trim() : '';
          if (cat) {
            counts.set(cat, (counts.get(cat) ?? 0) + 1);
          }
        }
        if (rows.length < pageSize) {
          sawShortPage = true;
        }
      }
      if (sawShortPage) break;
    }

    if (counts.size >= 20) {
      cachedCategories = Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([cat]) => cat);
      cachedCategoriesExpiresAt = now + CATEGORY_CACHE_TTL_MS;
      return cachedCategories;
    }
  } catch {
    // Gunakan fallback kategori terverifikasi bila kueri DB gagal
  }

  return [...FALLBACK_OFFICIAL_CATEGORIES];
}

const ipHitsMap = new Map<string, number[]>();

interface SearchPartRequest {
  query?: string;
  imageBase64?: string;
  mimeType?: string;
  mode?: 'ai_health_check';
  simulateIncompleteFastDraft?: boolean;
}

interface CitationItem {
  title: string;
  url: string;
}

interface GeminiClassificationOutput {
  is_honda_motorcycle_part: boolean;
  rejection_reason: string | null;
  official_name: string;
  part_context?: string | null;
  part_family_terms?: string[];
  vehicle_family?: string | null;
  target_cc?: number | null;
  target_year?: number | null;
  correction_note?: string | null;
  model_hint: string | null;
  side_hint: SideHint;
  search_keywords: string[];
  guessed_part_codes: string[];
  confidence: 'high' | 'medium' | 'low';
  visual_notes: string | null;
}

interface WarehouseRow {
  part_code: string;
  part_code_display: string;
  official_name: string;
  rack_code: string;
  item_group?: ItemGroup | null;
  is_dummy_rack?: boolean | null;
  price: number | null;
  price_source: 'warehouse' | 'cengkareng' | 'none';
  category: 'fast' | 'slow';
  stock: number | null;
  min_stock: number | null;
  stock_known: boolean;
  substituted_by: string | null;
  catalog_url: string | null;
  ai_enriched: boolean;
  photo_url: string | null;
  aliases: string[];
  match_score?: number;
}

interface MergedPartResult {
  id: string;
  photoUrl: string | null;
  officialName: string;
  partCode: string;
  rackCode: string;
  isDummyRack: boolean;
  rackZoneLabel: string | null;
  itemGroup: ItemGroup;
  price: number | null;
  priceSource: 'warehouse' | 'cengkareng' | 'none';
  category: 'fast' | 'slow' | null;
  stock: number | null;
  minStock: number | null;
  stockKnown: boolean;
  substitutedBy: string | null;
  inWarehouse: boolean;
  stockStatus: 'tersedia' | 'kritis' | 'tidak_tersedia' | 'belum_diatur' | 'belum_di_gudang';
  statusLabel: string | null;
  sourceUrl: string | null;
  compatibleModels?: string | null;
  compatibleDetails?: CompatibleDetailItem[];
  substituteCodes?: string[];
  variantLabel?: BrakeOrFeatureVariant;
  packageLabel?: string | null;
  fitmentGroup?: string | null;
}

interface CatalogIndexRow {
  part_code: string;
  display_part_code: string;
  title: string;
  official_name: string;
  category_name: string | null;
  price: number | null;
  photo_url: string | null;
  product_url: string;
  compatible_models: HondaCompatibleModel[] | null;
  substitute_codes: string[] | null;
  variant_tags: string[] | null;
  variant_notes: string | null;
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

function getClientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || '';
  return forwarded.split(',')[0]?.trim() || 'unknown';
}

function checkAndRecordIpThrottle(ip: string): boolean {
  const now = Date.now();
  if (ipHitsMap.size > 500) {
    for (const [key, list] of ipHitsMap.entries()) {
      const fresh = list.filter((ts) => now - ts < IP_WINDOW_MS);
      if (fresh.length === 0) {
        ipHitsMap.delete(key);
      } else {
        ipHitsMap.set(key, fresh);
      }
    }
  }
  const timestamps = (ipHitsMap.get(ip) || []).filter((ts) => now - ts < IP_WINDOW_MS);
  if (timestamps.length >= MAX_AI_CALLS_PER_MIN_PER_IP) {
    ipHitsMap.set(ip, timestamps);
    return false;
  }
  timestamps.push(now);
  ipHitsMap.set(ip, timestamps);
  return true;
}

function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function normalizeQuery(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function stripDataUriPrefix(raw: string): string {
  const commaIdx = raw.indexOf(',');
  if (raw.startsWith('data:') && commaIdx !== -1) {
    return raw.slice(commaIdx + 1).trim();
  }
  return raw.trim();
}

function isObviousNonsenseQuery(text: string): boolean {
  const stripped = text.replace(/[^a-zA-Z0-9]/g, '');
  return stripped.length < 2;
}

function inferSideHintFromQuery(text: string): SideHint {
  const lower = text.toLowerCase();
  if (/\b(kanan|right|rh)\b/.test(lower)) return 'right';
  if (/\b(kiri|left|lh)\b/.test(lower)) return 'left';
  if (/\b(depan|front|fr)\b/.test(lower)) return 'front';
  if (/\b(belakang|rear|rr)\b/.test(lower)) return 'rear';
  return null;
}

function inferModelHintFromQuery(text: string): string | null {
  const match = text.match(
    /\b(vario\s*(?:110|125|150|160)?|beat(?:\s*(?:fi|esp|street|deluxe|pop))?|scoopy(?:\s*(?:fi|esp|prestige))?|pcx(?:\s*(?:150|160))?|adv(?:\s*(?:150|160))?|supra(?:\s*(?:x\s*125|fit|gtr))?|revo(?:\s*(?:fi|x|absolute))?|blade|verza|cb150r|cbr\s*(?:150r|250rr)?|crf\s*150l|sonic\s*150r|genio|stylo\s*160|spacy|kharisma|karisma|megapro|tiger|grand|legenda)\b/i
  );
  return match?.[0]?.trim() || null;
}

function computeStockStatus(
  stock: number | null,
  minStock: number | null,
  stockKnown: boolean
): 'tersedia' | 'kritis' | 'tidak_tersedia' | 'belum_diatur' {
  if (!stockKnown || stock === null || minStock === null) return 'belum_diatur';
  if (stock <= 0) return 'tidak_tersedia';
  if (stock < minStock) return 'kritis';
  return 'tersedia';
}

type PartTypeGroup =
  | 'master_cylinder'
  | 'brake_lever'
  | 'front_brake_pad'
  | 'rear_brake'
  | 'brake_pad_any'
  | 'brake_switch'
  | 'cylinder_head_cover_gasket'
  | 'cylinder_head_gasket'
  | 'clutch_weight'
  | 'front_tire'
  | 'rear_tire'
  | 'tire_any'
  | 'mirror'
  | 'spark_plug'
  | 'vbelt'
  | 'air_filter'
  | 'roller'
  | 'engine_oil'
  | 'gear_oil'
  | 'battery'
  | 'general';

type PositionFilter = 'FR' | 'RR' | 'L' | 'R' | null;

interface DeterministicPartIntent {
  partTypeGroup: PartTypeGroup;
  officialName: string | null;
  positionFilter: PositionFilter;
  partFamilyTerms: string[];
  secondaryRelatedTerms: string[];
  baseSearchTerms: string[];
  warehouseCodePrefixes: string[];
}

function extractTargetVariantFromQuery(rawQuery: string): BrakeOrFeatureVariant {
  const lower = rawQuery.trim().toLowerCase();
  if (/\btokico\b/.test(lower)) return 'TOKICO';
  if (/\bnissin\b/.test(lower)) return 'NISSIN';
  if (/\b(?:non[-\s]*abs|cbs)\b/.test(lower)) return 'CBS';
  if (/\babs\b/.test(lower)) return 'ABS';
  if (/\biss\b/.test(lower)) return 'ISS';
  if (/\b(?:std|standard)\b/.test(lower)) return 'STD';
  return null;
}

function cleanOfficialNameTypos(name: string): string {
  return (name || '')
    .trim()
    .toUpperCase()
    .replace(/\bCLUCTH\b/g, 'CLUTCH')
    .replace(/\s+/g, ' ');
}

function computePackageLabel(
  partCode: string,
  titleOrOfficialName: string,
  intentGroup: PartTypeGroup
): string | null {
  const normCode = normalizePartCode(partCode);
  const upper = cleanOfficialNameTypos(titleOrOfficialName || '');

  if (normCode === 'HGB5GR' || /\bMASTER\s*CYL\s*&\s*CLPR\b/.test(upper)) {
    return 'Pelengkap servis: Gemuk rem';
  }

  if (intentGroup === 'vbelt' || normCode.startsWith('23100')) {
    const isKit =
      /(?:BA0|PA0)$/.test(normCode) ||
      /\b(KIT|\+\s*ROLLER|ROLLER\s*SET|DRIVE\s*KIT)\b/.test(upper);
    return isKit ? 'Paket: V-Belt Set + Roller' : 'Paket: V-Belt Saja';
  }

  return null;
}

function detectDeterministicPartIntent(rawQuery: string): DeterministicPartIntent {
  const lower = rawQuery
    .trim()
    .toLowerCase()
    .replace(/\bhendel\b/g, 'handel')
    .replace(/\bampas\s+ganda\b/g, 'kampas ganda');

  const hasLeft = /\b(kiri|left|\blh\b)\b/.test(lower);
  const hasRight = /\b(kanan|right|\brh\b)\b/.test(lower);
  const hasFront = /\b(depan|front|\bfr\b|cakram\s*depan)\b/.test(lower);
  const hasRear = /\b(belakang|rear|\brr\b|tromol)\b/.test(lower);

  const positionFilter: PositionFilter =
    hasLeft && !hasRight
      ? 'L'
      : hasRight && !hasLeft
        ? 'R'
        : hasFront
          ? 'FR'
          : hasRear
            ? 'RR'
            : null;

  // 1. Master Rem / Seal Master / Cylinder Set Master (Kebiasaan Bengkel Menara Agung Padang Panjang)
  if (
    /\b(master\s*rem|seal\s*master|sil\s*master|karet\s*master|isi\s*master|cylinder\s*set\s*mas(?:ter)?|master\s*cylinder)\b/.test(
      lower
    ) &&
    !/\b(selang\s*rem|hose|handel|handle|tuas|switch|saklar|dudukan\s*spion)\b/.test(lower)
  ) {
    return {
      partTypeGroup: 'master_cylinder',
      officialName: 'CYLINDER SET MASTER',
      positionFilter: hasRear ? 'RR' : hasFront ? 'FR' : null,
      partFamilyTerms: ['CYLINDER SET MASTER', 'SEAL MASTER', 'MASTER REM'],
      secondaryRelatedTerms: ['HGB5GR', 'CYLINDER SUB ASSY'],
      baseSearchTerms: ['Seal Master', 'Master Rem'],
      warehouseCodePrefixes: ['45530', '45510', '45500', '4550A', '43510', '43520', '43530'],
    };
  }

  // 2. Hendel / Handel / Handle Rem & Kopling (Kiri 53178 vs Kanan 53175)
  if (
    /\b(handel|handle\s*(?:rem|kopling|kiri|kanan)|tuas\s*(?:rem|kopling)|lever\s*(?:comp|l|r|strg|steering|handle|hdl|hndl))\b/.test(
      lower
    ) &&
    !/\b(cover\s*handle|garnish|bracket|dudukan|switch|saklar|grip|handfat|stang|pipe\s*strg)\b/.test(
      lower
    )
  ) {
    if (positionFilter === 'L') {
      return {
        partTypeGroup: 'brake_lever',
        officialName: 'LEVER, L. STEERING HANDLE',
        positionFilter: 'L',
        partFamilyTerms: ['HANDLE REM KIRI', 'HANDEL REM KIRI', 'LEVER L', 'HANDEL KOPLING'],
        secondaryRelatedTerms: [],
        baseSearchTerms: ['53178', 'Handle Rem Kiri'],
        warehouseCodePrefixes: ['53178'],
      };
    }
    if (positionFilter === 'R') {
      return {
        partTypeGroup: 'brake_lever',
        officialName: 'LEVER, R. STEERING HANDLE',
        positionFilter: 'R',
        partFamilyTerms: ['HANDLE REM KANAN', 'HANDEL REM KANAN', 'LEVER R'],
        secondaryRelatedTerms: [],
        baseSearchTerms: ['53175', 'Handle Rem Kanan'],
        warehouseCodePrefixes: ['53175'],
      };
    }
    return {
      partTypeGroup: 'brake_lever',
      officialName: 'LEVER STEERING HANDLE',
      positionFilter: null,
      partFamilyTerms: ['HANDLE REM', 'HANDEL REM', 'LEVER STRG HANDLE'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['53175', '53178'],
      warehouseCodePrefixes: ['53175', '53178'],
    };
  }

  // 3. Kampas Ganda / Ampas Ganda / Weight Set Clutch
  if (
    /\b(kampas\s*(?:kopling\s*)?ganda|kanvas\s*ganda|weight\s*set\s*(?:primary\s*)?clu(?:tc|ct)h)\b/.test(
      lower
    )
  ) {
    return {
      partTypeGroup: 'clutch_weight',
      officialName: 'WEIGHT SET CLUTCH',
      positionFilter: null,
      partFamilyTerms: ['WEIGHT SET CLUTCH', 'KAMPAS GANDA'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['22535', 'Kampas Ganda'],
      warehouseCodePrefixes: ['22535', '22600'],
    };
  }

  // 4. Ban Depan / Ban Belakang
  if (
    /\b(ban\s*(?:luar|tubles|tubeless|depan|belakang|motor)|tire\s*(?:fr|rr)?)\b/.test(lower) &&
    !/\b(ban\s*dalam|tube\s*tire|van\s*belt)\b/.test(lower)
  ) {
    if (positionFilter === 'FR') {
      return {
        partTypeGroup: 'front_tire',
        officialName: 'TIRE, FR',
        positionFilter: 'FR',
        partFamilyTerms: ['TIRE FR', 'BAN DEPAN', 'BAN TUBLES DEPAN', 'BAN LUAR DEPAN'],
        secondaryRelatedTerms: [],
        baseSearchTerms: ['44711', 'Ban Depan', 'Ban Luar Depan'],
        warehouseCodePrefixes: ['44711'],
      };
    }
    if (positionFilter === 'RR') {
      return {
        partTypeGroup: 'rear_tire',
        officialName: 'TIRE, RR',
        positionFilter: 'RR',
        partFamilyTerms: ['TIRE RR', 'BAN BELAKANG', 'BAN TUBLES BELAKANG', 'BAN LUAR BELAKANG'],
        secondaryRelatedTerms: [],
        baseSearchTerms: ['42711', 'Ban Belakang', 'Ban Luar Belakang'],
        warehouseCodePrefixes: ['42711', '42710'],
      };
    }
    return {
      partTypeGroup: 'tire_any',
      officialName: 'TIRE',
      positionFilter: null,
      partFamilyTerms: ['TIRE FR', 'TIRE RR', 'BAN TUBLES'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['44711', '42711'],
      warehouseCodePrefixes: ['44711', '42711', '42710'],
    };
  }

  // 5. Kampas Rem Depan / Belakang / Tokico / Nissin
  if (
    /\b(kampas\s*rem|kanvas\s*rem|dispad|disc\s*pad|pad\s*set|shoe\s*set|brake\s*pad|brake\s*shoe)\b/.test(
      lower
    )
  ) {
    if (positionFilter === 'FR') {
      return {
        partTypeGroup: 'front_brake_pad',
        officialName: 'PAD SET, FR',
        positionFilter: 'FR',
        partFamilyTerms: ['PAD SET FR', 'KAMPAS REM DEPAN'],
        secondaryRelatedTerms: [],
        baseSearchTerms: ['Kampas Rem Depan'],
        warehouseCodePrefixes: ['06455', '45105'],
      };
    }
    if (positionFilter === 'RR') {
      return {
        partTypeGroup: 'rear_brake',
        officialName: 'SHOE SET / PAD SET RR',
        positionFilter: 'RR',
        partFamilyTerms: ['SHOE SET', 'PAD SET RR', 'KAMPAS REM BELAKANG'],
        secondaryRelatedTerms: [],
        baseSearchTerms: ['Kampas Rem Belakang', 'Brake Shoe'],
        warehouseCodePrefixes: ['06430', '06435', '43130'],
      };
    }
    return {
      partTypeGroup: 'brake_pad_any',
      officialName: 'PAD SET, FR / SHOE SET',
      positionFilter: null,
      partFamilyTerms: ['PAD SET FR', 'PAD SET RR', 'SHOE SET', 'KAMPAS REM'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['Kampas Rem Depan', 'Kampas Rem Belakang'],
      warehouseCodePrefixes: ['06455', '06430', '06435', '43130'],
    };
  }

  if (/\b(spion|kaca\s*spion|mirror)\b/.test(lower)) {
    return {
      partTypeGroup: 'mirror',
      officialName: 'MIRROR COMP',
      positionFilter,
      partFamilyTerms: ['MIRROR COMP', 'KACA SPION'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['Kaca Spion', 'Spion'],
      warehouseCodePrefixes:
        positionFilter === 'L'
          ? ['88120', '88220']
          : positionFilter === 'R'
            ? ['88110', '88210']
            : ['88110', '88120', '88210', '88220'],
    };
  }

  if (
    /\b(busi|spark\s*plug)\b/.test(lower) &&
    !/\b(tutup\s*busi|cangklong|cop\s*busi|kunci\s*busi)\b/.test(lower)
  ) {
    return {
      partTypeGroup: 'spark_plug',
      officialName: 'SPARK PLUG',
      positionFilter: null,
      partFamilyTerms: ['SPARK PLUG', 'PLUG SPARK', 'BUSI'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['Busi Honda', 'Busi'],
      warehouseCodePrefixes: [
        '98056',
        '98059',
        '98067',
        '98069',
        '98079',
        '31916',
        '31917',
        '31918',
        '31919',
        '31926',
        '31927',
        '31928',
      ],
    };
  }

  if (/\b(v-?belt|van\s*belt|fan\s*belt|panbel|belt\s*drive|sabuk\s*cvt)\b/.test(lower)) {
    return {
      partTypeGroup: 'vbelt',
      officialName: 'BELT DRIVE',
      positionFilter: null,
      partFamilyTerms: ['BELT DRIVE', 'BELT DRIVE KIT', 'VANBELT'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['Vanbelt'],
      warehouseCodePrefixes: ['23100'],
    };
  }

  if (/\b(filter\s*udara|saringan\s*udara|air\s*cleaner|element\s*air)\b/.test(lower)) {
    return {
      partTypeGroup: 'air_filter',
      officialName: 'ELEMENT COMP AIR CLEANER',
      positionFilter: null,
      partFamilyTerms: ['ELEMENT COMP AIR CLEANER', 'FILTER UDARA', 'SARINGAN UDARA'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['filter udara', 'element air cleaner'],
      warehouseCodePrefixes: ['17210', '17220'],
    };
  }

  if (/\b(roller|roler|weight\s*set\s*roller)\b/.test(lower)) {
    return {
      partTypeGroup: 'roller',
      officialName: 'WEIGHT SET CLUTCH ROLLER',
      positionFilter: null,
      partFamilyTerms: ['ROLLER SET', 'ROLLER'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['roller', 'weight set'],
      warehouseCodePrefixes: ['22123'],
    };
  }

  if (/\b(oli\s*gardan|gear\s*oil|oli\s*transmisi)\b/.test(lower)) {
    return {
      partTypeGroup: 'gear_oil',
      officialName: 'TRANSMISSION GEAR OIL',
      positionFilter: null,
      partFamilyTerms: ['TRANSMISSION GEAR OIL', 'OLI GARDAN'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['oli gardan', 'transmission gear oil'],
      warehouseCodePrefixes: ['08234'],
    };
  }

  if (/\b(oli\s*mesin|mpx|spx|engine\s*oil)\b/.test(lower)) {
    return {
      partTypeGroup: 'engine_oil',
      officialName: 'AHM OIL ENGINE',
      positionFilter: null,
      partFamilyTerms: ['AHM OIL', 'MPX', 'SPX', 'OLI MESIN'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['oli mesin ahm', 'ahm oil mpx', 'ahm oil spx'],
      warehouseCodePrefixes: ['08232'],
    };
  }

  // Layer 1 (Kamus Bengkel Menara Agung): Paking Tutup Deksel / Tutup Klep (12391%) vs Paking Deksel / Kop (12251%)
  if (
    /\b(perpak|paking|packing|gasket|karet)\s+(tutup\s+(deksel|dexel|klep|kop)|cylinder\s*head\s*cover|head\s*cover)\b/.test(
      lower
    ) ||
    /\btutup\s+(deksel|dexel|klep|kop)\b/.test(lower)
  ) {
    return {
      partTypeGroup: 'cylinder_head_cover_gasket',
      officialName: 'GASKET, CYLINDER HEAD COVER',
      positionFilter,
      partFamilyTerms: ['GASKET CYLINDER HEAD COVER', 'HEAD COVER', 'TUTUP KLEP'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['paking tutup klep', 'gasket head cover'],
      warehouseCodePrefixes: ['12391'],
    };
  }

  if (
    /\b(perpak|paking|packing|gasket)\s+(deksel|dexel|kop|cylinder\s*head)\b/.test(lower) ||
    /\b(perpak|paking|packing)\s+head\b/.test(lower)
  ) {
    return {
      partTypeGroup: 'cylinder_head_gasket',
      officialName: 'GASKET, CYLINDER HEAD',
      positionFilter,
      partFamilyTerms: ['GASKET CYLINDER HEAD', 'GASKET, CYLINDER HEAD', 'DEKSEL', 'KOP'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['gasket cylinder head', 'paking kop'],
      warehouseCodePrefixes: ['12251'],
    };
  }

  if (
    /\b(switch|swit|suwit|saklar|sakelar)\s+(?:lampu\s+)?(rem|stop|brake)\b/.test(lower) ||
    /\bstop\s*switch\b/.test(lower)
  ) {
    return {
      partTypeGroup: 'brake_switch',
      officialName: 'SWITCH ASSY, STOP',
      positionFilter,
      partFamilyTerms: ['SWITCH REM', 'SWITCH ASSY FR STOP', 'SWITCH ASSY RR STOP', 'SWITCH ASSY'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['switch rem', 'swit rem'],
      warehouseCodePrefixes: ['35340', '35350'],
    };
  }

  if (/\b(aki|accu|battery|baterai)\b/.test(lower)) {
    return {
      partTypeGroup: 'battery',
      officialName: 'BATTERY',
      positionFilter: null,
      partFamilyTerms: ['BATTERY', 'ACCU', 'AKI'],
      secondaryRelatedTerms: [],
      baseSearchTerms: ['aki', 'battery'],
      warehouseCodePrefixes: ['31500'],
    };
  }

  return {
    partTypeGroup: 'general',
    officialName: null,
    positionFilter,
    partFamilyTerms: [],
    secondaryRelatedTerms: [],
    baseSearchTerms: [],
    warehouseCodePrefixes: [],
  };
}

function matchesPartTypeAndPosition(
  titleOrOfficialName: string,
  partCode: string,
  intent: DeterministicPartIntent,
  resolvedOfficialName: string,
  sideHint: SideHint,
  candidateCategory?: string | null,
  selectedCategories: string[] = [],
  excludeCategories: string[] = [],
  rawQuery = ''
): boolean {
  const upper = cleanOfficialNameTypos(titleOrOfficialName || '');
  const normCode = normalizePartCode(partCode);
  const prefix5 = normCode.slice(0, 5);
  const catLower = (candidateCategory || '').trim().toLowerCase();

  if (
    catLower &&
    excludeCategories.some((ex) => ex.trim().toLowerCase() === catLower)
  ) {
    return false;
  }

  const queryLower = rawQuery.trim().toLowerCase();
  const wantsSwitchExplicit = /\b(switch|swit|suwit|saklar|sakelar)\b/.test(queryLower);
  if (!wantsSwitchExplicit && intent.partTypeGroup !== 'brake_switch') {
    if (prefix5 === '35340' || prefix5 === '35350' || catLower === 'switch') {
      return false;
    }
  }

  if (intent.partTypeGroup === 'master_cylinder') {
    if (normCode === 'HGB5GR') return true;
    const isHoseOrBracket =
      prefix5 === '45126' ||
      prefix5 === '43310' ||
      prefix5 === '43512' ||
      prefix5 === '45517' ||
      prefix5 === '45513' ||
      prefix5 === '45512' ||
      prefix5 === '45504' ||
      prefix5 === '53175' ||
      prefix5 === '53178' ||
      prefix5 === '35340' ||
      /\b(HOSE|SELANG\s*REM|HOLDER[,.\s]*MIRROR|BRACKET\s*MASTER|DUDUKAN\s*SPION|SWITCH|SAKLAR|HANDLE\s*REM\s*(?:KIRI|KANAN)|HANDEL\s*REM\s*(?:KIRI|KANAN)|TUTUP\s*MASTER|BOOT\s*MASTER|PROTECTOR\s*MASTER|BAUT|MUR|CIRCLIP|BOOT\s*COMP|DIAPHRAGM|CAP\s*MASTER)\b/.test(
        upper
      );
    if (isHoseOrBracket) return false;

    const isMasterCyl =
      prefix5 === '45530' ||
      prefix5 === '45510' ||
      prefix5 === '45500' ||
      prefix5 === '4550A' ||
      prefix5 === '43510' ||
      prefix5 === '43520' ||
      prefix5 === '43530' ||
      /\b(CYLINDER\s*SET[,.\s]*MAS|SEAL\s*MASTER|MASTER\s*REM|CYLINDER\s*SUB\s*ASSY|MASTER\s*CYL)\b/.test(
        upper
      );
    if (!isMasterCyl) return false;

    if (intent.positionFilter === 'FR') {
      if (
        (prefix5 === '43510' || prefix5 === '43520' || prefix5 === '43530') ||
        (/\b(BELAKANG|REAR|\bRR\b)\b/.test(upper) && !/\b(DEPAN|FRONT|\bFR\b)\b/.test(upper))
      ) {
        return false;
      }
    } else if (intent.positionFilter === 'RR') {
      if (
        (prefix5 === '45510' || prefix5 === '45500' || prefix5 === '4550A') ||
        (/\b(DEPAN|FRONT|\bFR\b)\b/.test(upper) && !/\b(BELAKANG|REAR|\bRR\b)\b/.test(upper))
      ) {
        return false;
      }
    }
    return true;
  }

  if (intent.partTypeGroup === 'brake_lever') {
    const isUnrelated =
      prefix5 === '53172' ||
      prefix5 === '53205' ||
      prefix5 === '53206' ||
      prefix5 === '53207' ||
      prefix5 === '45500' ||
      prefix5 === '45510' ||
      prefix5 === '45530' ||
      prefix5 === '35340' ||
      prefix5 === '53100' ||
      prefix5 === '53140' ||
      prefix5 === '53166' ||
      /\b(BRACKET|GARNISH|COVER|MASTER\s*REM|SWITCH|SAKLAR|GRIP|HANDFAT|PIPE\s*STRG|STANG|BAUT|BOLT|NUT|MUR|SPRING|PER)\b/.test(
        upper
      );
    if (isUnrelated) return false;

    const isLever =
      prefix5 === '53175' ||
      prefix5 === '53178' ||
      /\b(LEVER|HANDEL\s*(?:REM|KOPLING)|HANDLE\s*(?:REM|KOPLING))\b/.test(upper);
    if (!isLever) return false;

    const wantLeft = intent.positionFilter === 'L' || sideHint === 'left';
    const wantRight = intent.positionFilter === 'R' || sideHint === 'right';

    if (wantLeft) {
      if (normCode.length >= 5 && prefix5 !== '53178') return false;
      if (
        /\b(KANAN|RIGHT|\bR\b|\bRH\b)\b/.test(upper) &&
        !/\b(KIRI|LEFT|\bL\b|\bLH\b|SET)\b/.test(upper)
      ) {
        return false;
      }
    } else if (wantRight) {
      if (normCode.length >= 5 && prefix5 !== '53175') return false;
      if (
        /\b(KIRI|LEFT|\bL\b|\bLH\b)\b/.test(upper) &&
        !/\b(KANAN|RIGHT|\bR\b|\bRH\b|SET)\b/.test(upper)
      ) {
        return false;
      }
    }
    return true;
  }

  if (intent.partTypeGroup === 'clutch_weight') {
    if (normCode.length >= 5) {
      return prefix5 === '22535' || prefix5 === '22600';
    }
    const isClutchWeight =
      /\b(KAMPAS\s*(?:KOPLING\s*)?GANDA|WEIGHT\s*SET[,.\s]*(?:PRIMARY\s*)?CLUTCH)\b/.test(upper);
    if (!isClutchWeight) return false;
    const isSmallPart =
      /\b(MUR|NUT|PLAT|PLATE|DUDUKAN|PER\s*KAMPAS|SPRING|RING|KARET|RUBBER|DAMPER|KLIP|CLIP|CIRCLIP|MANGKOK|OUTER\s*COMP|ROLLER)\b/.test(
        upper
      );
    return !isSmallPart;
  }

  if (intent.partTypeGroup === 'front_tire') {
    const isFrontTire =
      prefix5 === '44711' ||
      /\b(BAN\s*(?:LUAR\s*|TUBLES\s*|TUBELESS\s*)*DEPAN|TIRE[,.\s]*(?:COMP\s*)?FR)\b/.test(upper);
    if (!isFrontTire) return false;
    const isRearOrTube =
      prefix5 === '42711' ||
      prefix5 === '42710' ||
      prefix5 === '23100' ||
      /\b(BELAKANG|REAR|\bRR\b|BAN\s*DALAM|TUBE\s*TIRE|PENTIL|VALVE\s*RIM|VANBELT|BELT\s*DRIVE)\b/.test(
        upper
      );
    return !isRearOrTube;
  }

  if (intent.partTypeGroup === 'rear_tire') {
    const isRearTire =
      prefix5 === '42711' ||
      prefix5 === '42710' ||
      /\b(BAN\s*(?:LUAR\s*|TUBLES\s*|TUBELESS\s*)*BELAKANG|TIRE[,.\s]*(?:COMP\s*)?RR|\bRR\s*TIRE\b)\b/.test(
        upper
      );
    if (!isRearTire) return false;
    const isFrontOrTube =
      prefix5 === '44711' ||
      prefix5 === '23100' ||
      /\b(DEPAN|FRONT|\bFR\b|BAN\s*DALAM|TUBE\s*TIRE|PENTIL|VALVE\s*RIM|VANBELT|BELT\s*DRIVE)\b/.test(
        upper
      );
    return !isFrontOrTube;
  }

  if (intent.partTypeGroup === 'tire_any') {
    const isTire =
      prefix5 === '44711' ||
      prefix5 === '42711' ||
      prefix5 === '42710' ||
      /\b(BAN\s*(?:LUAR|TUBLES|TUBELESS|DEPAN|BELAKANG)|TIRE[,.\s]*(?:FR|RR))\b/.test(upper);
    if (!isTire) return false;
    const isTubeOrBelt =
      prefix5 === '23100' ||
      /\b(BAN\s*DALAM|TUBE\s*TIRE|PENTIL|VALVE\s*RIM|VANBELT|BELT\s*DRIVE)\b/.test(upper);
    return !isTubeOrBelt;
  }

  if (intent.partTypeGroup === 'front_brake_pad') {
    const isBrakePad =
      prefix5 === '06455' ||
      prefix5 === '45105' ||
      /\b(PAD\s*SET|KAMPAS\s*REM|DISPAD|DISC\s*PAD|BRAKE\s*PAD)\b/.test(upper);
    if (!isBrakePad) return false;
    const isRearOrUnrelated =
      prefix5 === '06430' ||
      prefix5 === '06435' ||
      prefix5 === '43130' ||
      prefix5 === '45108' ||
      prefix5 === '45215' ||
      /\b(SHOE\s*SET|BELAKANG|REAR|\bRR\b|TROMOL|PLAT\s*KAMPAS|BAUT\s*KAMPAS|PIN\s*HANGER|SPRING|CALIPER|KALIPER|MASTER|HANDLE|HANDEL|PIRINGAN|DISK|CAKRAM|SELANG|MINYAK\s*REM|PISTON)\b/.test(
        upper
      );
    return !isRearOrUnrelated;
  }

  if (intent.partTypeGroup === 'rear_brake') {
    const isRearBrake =
      prefix5 === '06430' ||
      prefix5 === '06435' ||
      prefix5 === '43130' ||
      prefix5 === '43125' ||
      /\b(SHOE\s*SET|PAD\s*SET|KAMPAS\s*REM|KANVAS\s*REM)\b/.test(upper);
    if (!isRearBrake) return false;
    const isFrontOrUnrelated =
      prefix5 === '06455' ||
      prefix5 === '45105' ||
      prefix5 === '45108' ||
      prefix5 === '45215' ||
      prefix5 === '43108' ||
      /\b(DEPAN|FRONT|\bFR\b|PLAT\s*(?:TAHANAN\s*)?KAMPAS|BAUT\s*KAMPAS|CALIPER|KALIPER|MASTER|HANDLE|HANDEL|PIRINGAN|SELANG|MINYAK\s*REM)\b/.test(
        upper
      );
    return !isFrontOrUnrelated;
  }

  if (intent.partTypeGroup === 'brake_pad_any') {
    const isAnyPad =
      prefix5 === '06455' ||
      prefix5 === '06430' ||
      prefix5 === '06435' ||
      prefix5 === '43130' ||
      prefix5 === '45105' ||
      /\b(PAD\s*SET|SHOE\s*SET|KAMPAS\s*REM|DISPAD)\b/.test(upper);
    if (!isAnyPad) return false;
    const isUnrelated =
      prefix5 === '45108' ||
      prefix5 === '45215' ||
      /\b(PLAT\s*KAMPAS|BAUT\s*KAMPAS|PIN\s*HANGER|SPRING|CALIPER|KALIPER|MASTER|HANDLE|HANDEL|PIRINGAN|DISK|SELANG|MINYAK\s*REM|PISTON)\b/.test(
        upper
      );
    return !isUnrelated;
  }

  if (intent.partTypeGroup === 'mirror') {
    const isMirror =
      prefix5.startsWith('881') ||
      prefix5.startsWith('882') ||
      /\b(SPION|MIRROR)\b/.test(upper);
    if (!isMirror) return false;
    const isUnrelated =
      prefix5 === '45517' ||
      prefix5 === '88119' ||
      /\b(DUDUKAN|KARET\s*KACA|BAUT\s*ADAPTOR|ADAPTOR\s*SPION|VISOR|WINDSHIELD|GARNISH|COVER\s*HANDLE|HOLDER\s*MASTER)\b/.test(
        upper
      );
    if (isUnrelated) return false;
    const wantRight = intent.positionFilter === 'R' || sideHint === 'right';
    const wantLeft = intent.positionFilter === 'L' || sideHint === 'left';
    if (
      wantRight &&
      /\b(KIRI|\bL\b|\bLH\b|LEFT)\b/.test(upper) &&
      !/\b(KANAN|\bR\b|\bRH\b|RIGHT|SET)\b/.test(upper)
    ) {
      return false;
    }
    if (
      wantLeft &&
      /\b(KANAN|\bR\b|\bRH\b|RIGHT)\b/.test(upper) &&
      !/\b(KIRI|\bL\b|\bLH\b|LEFT|SET)\b/.test(upper)
    ) {
      return false;
    }
    return true;
  }

  if (intent.partTypeGroup === 'spark_plug') {
    const isSparkPlug =
      intent.warehouseCodePrefixes.includes(prefix5) ||
      /\b(BUSI|SPARK\s*PLUG)\b/.test(upper);
    if (!isSparkPlug) return false;
    const isAccessory =
      prefix5 === '30700' ||
      prefix5 === '64434' ||
      prefix5 === '89216' ||
      /\b(CAP|TUTUP|KEPALA\s*BUSI|PENGECEKAN|CANGKLONG|COVER|KUNCI|WRENCH|NOISE\s*SUPPRESSOR|KABEL|COIL|KOIL)\b/.test(
        upper
      );
    return !isAccessory;
  }

  if (intent.partTypeGroup === 'vbelt') {
    const isBelt =
      prefix5 === '23100' ||
      /\b(BELT\s*DRIVE|V-?BELT|VAN\s*BELT|DRIVE\s*BELT)\b/.test(upper);
    if (!isBelt) return false;
    return true;
  }

  if (intent.partTypeGroup === 'air_filter') {
    if (
      prefix5 === '17225' ||
      prefix5 === '17253' ||
      prefix5 === '19105' ||
      prefix5 === '17236'
    ) {
      return false;
    }
    const isFilter =
      prefix5 === '17210' ||
      prefix5 === '17220' ||
      /\b(FILTER\s*UDARA|SARINGAN\s*UDARA|ELEMENT\s*(?:COMP\s*)?AIR\s*CLEANER)\b/.test(upper);
    if (!isFilter) return false;
    const isBoxOrCover =
      /\b(CASE\s*SUB|COVER\s*SUB|COVER\s*SARINGAN|PIPA\s*SARINGAN|SELANG\s*PEMBUANGAN|TUTUP\s*SARINGAN|DUCT|TUBE|SEAL|BAUT|BOLT|RADIATOR)\b/.test(
        upper
      );
    return !isBoxOrCover;
  }

  if (intent.partTypeGroup === 'roller') {
    return (
      prefix5 === '22123' ||
      /\b(ROLLER|WEIGHT\s*SET)\b/.test(upper)
    );
  }

  if (intent.partTypeGroup === 'cylinder_head_cover_gasket') {
    if (normCode.length >= 5) {
      return prefix5 === '12391';
    }
    return (
      /\b(HEAD\s*COVER|TUTUP\s*(?:KLEP|DEKSEL|DEXEL|KOP))\b/.test(upper) &&
      /\b(GASKET|PAKING|PERPAK|KARET)\b/.test(upper)
    );
  }

  if (intent.partTypeGroup === 'cylinder_head_gasket') {
    if (normCode.length >= 5) {
      return prefix5 === '12251';
    }
    if (
      /\b(COVER|TUTUP|CYLINDER\s*COMP|HEAD\s*COMP|CARBURETOR|INLET|EXHAUST|CLUTCH|CRANKCASE|BOLT|DOWEL|O-?RING|SEAL)\b/.test(
        upper
      )
    ) {
      return false;
    }
    return /\b(GASKET[,.\s]*CYLINDER\s*HEAD|CYLINDER\s*HEAD\s*GASKET|PAKING\s*(?:KOP|DEKSEL|DEXEL|HEAD)|PERPAK\s*(?:KOP|DEKSEL|DEXEL|HEAD))\b/.test(
      upper
    );
  }

  if (intent.partTypeGroup === 'brake_switch') {
    const isSwitch =
      prefix5 === '35340' ||
      prefix5 === '35350' ||
      /\b(SWITCH\s*REM|SW\s*AS+Y.*STOP|SWITCH\s*AS+Y.*STOP|STOP\s*SWITCH)\b/.test(upper);
    if (!isSwitch) return false;
    const isUnrelated =
      /\b(MASTER\s*REM|CYLINDER|HANDLE|HANDEL|LEVER|HOSE|SELANG|CALIPER|PIRINGAN)\b/.test(upper);
    if (isUnrelated) return false;
    if (intent.positionFilter === 'FR') {
      if (/\b(BELAKANG|REAR|\bRR\b)\b/.test(upper) && !/\b(DEPAN|FRONT|\bFR\b)\b/.test(upper)) {
        return false;
      }
    } else if (intent.positionFilter === 'RR') {
      if (/\b(DEPAN|FRONT|\bFR\b)\b/.test(upper) && !/\b(BELAKANG|REAR|\bRR\b)\b/.test(upper)) {
        return false;
      }
    }
    return true;
  }

  if (intent.positionFilter === 'FR') {
    if (/\b(BELAKANG|REAR|\bRR\b)\b/.test(upper) && !/\b(DEPAN|FRONT|\bFR\b)\b/.test(upper)) {
      return false;
    }
  } else if (intent.positionFilter === 'RR') {
    if (/\b(DEPAN|FRONT|\bFR\b)\b/.test(upper) && !/\b(BELAKANG|REAR|\bRR\b)\b/.test(upper)) {
      return false;
    }
  } else if (intent.positionFilter === 'L') {
    if (/\b(KANAN|RIGHT|\bR\b|\bRH\b)\b/.test(upper) && !/\b(KIRI|LEFT|\bL\b|\bLH\b|SET)\b/.test(upper)) {
      return false;
    }
  } else if (intent.positionFilter === 'R') {
    if (/\b(KIRI|LEFT|\bL\b|\bLH\b)\b/.test(upper) && !/\b(KANAN|RIGHT|\bR\b|\bRH\b|SET)\b/.test(upper)) {
      return false;
    }
  }

  const catMatchesSelected =
    Boolean(catLower) &&
    selectedCategories.some((sc) => sc.trim().toLowerCase() === catLower);

  if (intent.partTypeGroup === 'general' && catMatchesSelected) {
    // Filter noise khusus kategori Bohlam ketika user cari lampu rem/belakang
    if (
      catLower.includes('bohlam') &&
      /\b(rem|stop|belakang|tail|rear)\b/.test(queryLower) &&
      !/\b(depan|headlight|sein|sen|winker)\b/.test(queryLower)
    ) {
      if (prefix5 === '34901' || prefix5 === '34903' || prefix5 === '34905') {
        return false;
      }
      if (
        /\b(DEPAN|HEADLIGHT|SEIN|WINKER)\b/.test(upper) &&
        !/\b(BELAKANG|TAIL|STOP|REM)\b/.test(upper)
      ) {
        return false;
      }
      return (
        prefix5 === '34906' ||
        /\b(BELAKANG|TAIL|STOP|REM)\b/.test(upper)
      );
    }

    // Filter noise sub-part non-lampu pada kategori Lampu Belakang ketika user cari lampu rem/belakang
    if (
      catLower.includes('lampu belakang') &&
      (/\b(lampu\s*(?:rem|stop|belakang)|tail\s*light|stop\s*lamp)\b/.test(queryLower) ||
        /\b(rem|stop)\b/.test(queryLower)) &&
      !/\b(plat|mata\s*kucing|reflektor|reflector|seal|soket|socket|kabel|pipe)\b/.test(queryLower)
    ) {
      if (
        prefix5 === '33720' ||
        prefix5 === '33721' ||
        prefix5 === '33741' ||
        prefix5 === '33113' ||
        prefix5 === '33705' ||
        prefix5 === '33702' ||
        prefix5 === '33703' ||
        /\b(PLAT\s*NOMOR|MATA\s*KUCING|REFLECTOR|REFLEKTOR|SEAL\s*LAMPU|PIPE\s*CP|SOKET|SOCKET)\b/.test(
          upper
        )
      ) {
        return false;
      }
    }

    return true;
  }

  if (resolvedOfficialName) {
    return hasDistinctiveTokenOverlap(resolvedOfficialName, upper);
  }

  return true;
}

function formatDisplayTranslatedQuery(
  officialName: string,
  targetModelDisplay: string | null,
  targetYear: number | null,
  targetVariant: BrakeOrFeatureVariant = null,
  isAllCcInFamily = false,
  targetGenerationLabel: string | null = null
): string {
  const cleanName = cleanOfficialNameTypos(officialName || '');
  const qualifiers: string[] = [];
  if (targetGenerationLabel && targetYear === null) {
    qualifiers.push(targetGenerationLabel);
  } else if (targetModelDisplay) {
    qualifiers.push(targetModelDisplay);
  }
  if (isAllCcInFamily) {
    qualifiers.push('Semua CC');
  }
  if (targetVariant) {
    qualifiers.push(targetVariant);
  }
  if (targetYear !== null) {
    qualifiers.push(`Tahun ${targetYear}`);
  } else if (targetModelDisplay && isAllCcInFamily && !targetGenerationLabel) {
    qualifiers.push('Semua Tahun');
  }
  if (qualifiers.length === 0) return cleanName;
  return `${cleanName} (${qualifiers.join(', ')})`;
}

function parseGeminiJson(rawText: string): GeminiClassificationOutput | null {
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;

  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    const isHondaPart = parsed.is_honda_motorcycle_part === true;
    const rejectionReason =
      typeof parsed.rejection_reason === 'string' && parsed.rejection_reason.trim()
        ? parsed.rejection_reason.trim()
        : null;
    const officialName =
      typeof parsed.official_name === 'string' ? parsed.official_name.trim().toUpperCase() : '';
    const modelHint =
      typeof parsed.model_hint === 'string' && parsed.model_hint.trim()
        ? parsed.model_hint.trim()
        : null;
    const sideHint =
      parsed.side_hint === 'right' ||
        parsed.side_hint === 'left' ||
        parsed.side_hint === 'front' ||
        parsed.side_hint === 'rear'
        ? parsed.side_hint
        : null;
    const searchKeywords = Array.isArray(parsed.search_keywords)
      ? parsed.search_keywords
        .filter((item: unknown): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item: string) => item.trim())
        .slice(0, 4)
      : [];
    const guessedPartCodes = Array.isArray(parsed.guessed_part_codes)
      ? parsed.guessed_part_codes
        .filter((item: unknown): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item: string) => item.trim().toUpperCase())
        .slice(0, 4)
      : [];
    const confidence =
      parsed.confidence === 'high' || parsed.confidence === 'medium' || parsed.confidence === 'low'
        ? parsed.confidence
        : 'medium';
    const visualNotes =
      typeof parsed.visual_notes === 'string' && parsed.visual_notes.trim().length > 0
        ? parsed.visual_notes.trim()
        : null;
    const partContext =
      typeof parsed.part_context === 'string' && parsed.part_context.trim().length > 0
        ? parsed.part_context.trim().toUpperCase()
        : null;
    const partFamilyTerms = Array.isArray(parsed.part_family_terms)
      ? parsed.part_family_terms
        .filter((item: unknown): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item: string) => item.trim().toUpperCase())
        .slice(0, 6)
      : [];
    const vehicleFamily =
      typeof parsed.vehicle_family === 'string' && parsed.vehicle_family.trim().length > 0
        ? parsed.vehicle_family.trim()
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
    const correctionNote =
      typeof parsed.correction_note === 'string' && parsed.correction_note.trim().length > 0
        ? parsed.correction_note.trim()
        : null;

    if (isHondaPart && !officialName && guessedPartCodes.length === 0) return null;

    return {
      is_honda_motorcycle_part: isHondaPart,
      rejection_reason: rejectionReason,
      official_name: officialName,
      part_context: partContext,
      part_family_terms: partFamilyTerms,
      vehicle_family: vehicleFamily,
      target_cc: targetCc,
      target_year: targetYear,
      correction_note: correctionNote,
      model_hint: modelHint,
      side_hint: sideHint,
      search_keywords: searchKeywords,
      guessed_part_codes: guessedPartCodes,
      confidence,
      visual_notes: visualNotes,
    };
  } catch {
    return null;
  }
}

const SYSTEM_PROMPT = `Anda adalah spesialis suku cadang resmi motor Honda Indonesia (AHM / Honda Genuine Parts, Honda Genuine Accessories / HGA, dan Honda Genuine Apparel) untuk gudang Honda Menara Agung Padang Panjang.

ATURAN ANALISIS KONTEKS HIERARKIS 4 LAPIS:
Pecah setiap permintaan menjadi 4 lapisan sebelum memilih part:
1. Lapisan 1 - Konteks Part (Istilah bengkel Menara Agung):
   - "batang padi" -> "PIPE COMP FR FORK"
   - "perpak deksel" / "paking deksel" / "paking kop" / "gasket kop" -> "GASKET, CYLINDER HEAD"
   - "perpak tutup deksel" / "karet tutup deksel" / "paking tutup klep" -> "GASKET, CYLINDER HEAD COVER"
   - "switch rem" / "swit rem" -> "SWITCH ASSY, FR STOP" / "SWITCH ASSY, RR STOP"
   - "komsteer" -> "RACE STEERING KIT"
   - "bosh arm" -> "BUSH, ENGINE HANGER"
   - "mika lampu" -> "LENS COMP"
   - "master rem" -> "CYLINDER SET MASTER" (Seal Master)
2. Lapisan 2 - Keluarga Motor (vehicle_family): pisahkan nama dasar keluarga motor (mis. "vario", "beat", "scoopy", "cb", "pcx") dari kapasitas mesin.
3. Lapisan 3 - Kapasitas Mesin (target_cc): isi angka CC jika disebut (mis. 125, 150, 160), atau null jika mekanik tidak menyebut CC. Catatan koreksi: Honda CB tidak punya 160cc di Indonesia, jika user tulis "CB 160cc" set correction_note bahwa kemungkinan CB150R / CBR150R atau CB150X.
4. Lapisan 4 - Tahun Motor (target_year): isi tahun (4 digit) jika disebut, atau null jika tidak disebut.

ATURAN CAKUPAN KETAT:
- HANYA TERIMA ("is_honda_motorcycle_part": true) permintaan terkait:
  1. Suku cadang motor Honda dan bahan habis pakai motor Honda (oli, minyak rem, chain lube, coolant, grease, busi, ban, baut, cover/body, mesin, CVT, kelistrikan, rangka, kaki-kaki).
  2. Honda Genuine Accessories (HGA) & paket bundling aksesoris motor Honda (awalan kode 0800A..., garnish, visor, windshield, panel step floor, karpet pijakan, seat cover, rear carrier, top box, crash bar, hand guard, tank pad).
  3. Honda Genuine Apparel resmi motor Honda (jaket, baju, kaos, t-shirt, polo, jersey, hoodie, helm Honda / TRX, sarung tangan / glove, topi / cap, pouch / poct, waistbag, dompet, gelang, patch / stiker baju, pin, lanyard, gantungan kunci Honda).
- TOLAK (set "is_honda_motorcycle_part": false) untuk:
  - Topik non-otomotif (resep makanan, coding, obrolan umum, cuaca, berita, matematika, pertanyaan pribadi, foto manusia/hewan/benda acak).
  - Suku cadang mobil (Avanza, Brio, Jazz, Innova, Xpander, dll).
  - Merek motor selain Honda yang disebut eksplisit (Yamaha NMAX/Mio/Vega/Aerox, Suzuki Satria/Nex, Kawasaki Ninja, Vespa, dll).

Balas HANYA dengan 1 objek JSON valid sesuai format berikut:
{
  "is_honda_motorcycle_part": true,
  "rejection_reason": null,
  "official_name": "GASKET, CYLINDER HEAD",
  "part_context": "GASKET CYLINDER HEAD",
  "part_family_terms": ["GASKET CYLINDER HEAD", "PAKING KOP", "PERPAK DEKSEL"],
  "vehicle_family": "vario",
  "target_cc": 125,
  "target_year": 2020,
  "correction_note": null,
  "model_hint": "Vario 125",
  "side_hint": "right" | "left" | "front" | "rear" | null,
  "search_keywords": ["GASKET CYLINDER HEAD Vario 125", "paking deksel vario 125"],
  "guessed_part_codes": ["12251-K77-V01", "12251-KZR-601"],
  "confidence": "high" | "medium" | "low",
  "visual_notes": "ringkasan bentuk part jika input foto, atau null"
}`;

async function callGeminiFreeTier(
  apiKey: string,
  preferredModel: string,
  query: string,
  imageBase64?: string,
  mimeType?: string
): Promise<{ output: GeminiClassificationOutput; modelUsed: string }> {
  const modelChain = Array.from(new Set([preferredModel, ...FALLBACK_FREE_MODELS]));

  const parts: Array<Record<string, unknown>> = [];
  if (imageBase64) {
    parts.push({
      inlineData: {
        mimeType: mimeType || 'image/jpeg',
        data: imageBase64,
      },
    });
  }

  const userPrompt = query
    ? `Klasifikasikan apakah permintaan ini suku cadang motor Honda. Jika ya, terjemahkan ke nama resmi Honda Genuine Parts: "${query}".`
    : 'Klasifikasikan apakah foto ini menampilkan suku cadang motor Honda. Jika ya, identifikasi nama resmi Honda Genuine Parts dan perkiraan kode partnya.';
  parts.push({ text: userPrompt });

  let sawRateLimit = false;
  let lastErrorDetail = '';

  for (const model of modelChain) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`;

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.1,
          },
        }),
        signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      });

      if (res.status === 429) {
        sawRateLimit = true;
        continue;
      }

      if (res.status === 503 || res.status === 404) {
        lastErrorDetail = `${model} (${res.status})`;
        continue;
      }

      if (!res.ok) {
        const errText = await res.text();
        lastErrorDetail = `HTTP ${res.status}`;
        try {
          const parsedErr = JSON.parse(errText);
          lastErrorDetail = parsedErr?.error?.message || lastErrorDetail;
        } catch {}
        continue;
      }

      const data = await res.json();
      const candidateParts = data?.candidates?.[0]?.content?.parts;
      const rawText = Array.isArray(candidateParts)
        ? candidateParts
          .map((p: { text?: string }) => (typeof p?.text === 'string' ? p.text : ''))
          .join('\n')
        : '';

      const parsed = parseGeminiJson(rawText);
      if (parsed) {
        return { output: parsed, modelUsed: model };
      }
      lastErrorDetail = `Respons JSON dari ${model} tidak lengkap`;
    } catch (err) {
      lastErrorDetail = err instanceof Error ? err.message : 'Koneksi gagal';
    }
  }

  if (sawRateLimit) {
    throw Object.assign(
      new Error('Maaf, layanan AI sedang sibuk atau mencapai batas kuota sementara.'),
      { status: 429, retryAfterSeconds: 120 }
    );
  }

  throw Object.assign(
    new Error(`Maaf, layanan AI sedang mengalami gangguan (${lastErrorDetail || 'timeout'}).`),
    { status: 502, retryAfterSeconds: 30 }
  );
}

async function enrichWarehouseRowsOnDemand(
  supabase: SupabaseClient,
  rows: WarehouseRow[]
): Promise<{ rows: WarehouseRow[]; lastCatalogTier: CengkarengLookupResult['tierUsed'] | null }> {
  const updatedRows: WarehouseRow[] = [];
  let lastCatalogTier: CengkarengLookupResult['tierUsed'] | null = null;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const needsPrice = row.price === null || row.price <= 0 || row.price_source === 'none';
    const needsPhoto = !row.photo_url;
    const needsName = row.official_name.startsWith('Kode Pengganti:');

    if (i >= 2 || (!needsPrice && !needsPhoto && !needsName)) {
      updatedRows.push(row);
      continue;
    }

    const targetCodes = [row.substituted_by || '', row.part_code_display, row.part_code].filter(Boolean);
    const lookupRes = await lookupHondaCengkarengCatalog({
      partCodes: targetCodes,
      officialName: needsName ? undefined : row.official_name,
      maxResults: 2,
    });
    lastCatalogTier = lookupRes.tierUsed;

    const best = lookupRes.candidates[0];
    if (!best) {
      updatedRows.push(row);
      continue;
    }

    const patch: Record<string, unknown> = {};
    let nextRow: WarehouseRow = { ...row };
    const codeVerified = isStrongPartCodeMatch(best, targetCodes);

    if (codeVerified && needsPrice && row.price_source !== 'warehouse' && best.priceIdr !== null) {
      patch.price = best.priceIdr;
      patch.price_source = 'cengkareng';
      nextRow = { ...nextRow, price: best.priceIdr, price_source: 'cengkareng' };
    }
    if (codeVerified && needsPhoto && best.photoUrl) {
      patch.photo_url = best.photoUrl;
      nextRow = { ...nextRow, photo_url: best.photoUrl };
    }
    if (codeVerified && needsName && best.title && best.title.length >= 4) {
      const cleanedTitle = best.title.toUpperCase();
      patch.official_name = cleanedTitle;
      nextRow = { ...nextRow, official_name: cleanedTitle };
    }
    if (codeVerified && !row.catalog_url && best.url) {
      patch.catalog_url = best.url;
      nextRow = { ...nextRow, catalog_url: best.url };
    }

    if (Object.keys(patch).length > 0) {
      await supabase
        .from('warehouse_parts')
        .update(patch)
        .eq('part_code', row.part_code);
    }

    updatedRows.push(nextRow);
  }

  return { rows: updatedRows, lastCatalogTier };
}

async function mapCatalogCandidatesToResults(
  supabase: SupabaseClient,
  candidates: CengkarengCandidate[],
  candidateCodes: string[],
  officialName: string,
  fallbackPhotoUrl: string | null,
  fallbackSourceUrl: string | null,
  rawQuery = '',
  targetModel: string[] | string | null = null,
  targetYear: number | null = null,
  maxItems = 30,
  intentGroup: PartTypeGroup = 'general',
  targetVariant: BrakeOrFeatureVariant = null
): Promise<MergedPartResult[]> {
  const sliced = candidates.slice(0, maxItems);
  const singleTargetModel = Array.isArray(targetModel)
    ? (targetModel[0] ?? null)
    : targetModel;
  const dummyRackInputs = sliced.map((item, idx) => {
    const displayCode = item.partCodes[0] || candidateCodes[idx] || '-';
    const resolvedName = cleanOfficialNameTypos(
      item.title ? item.title.toUpperCase() : officialName
    );
    return {
      partCode: displayCode,
      officialName: resolvedName,
      userQuery: rawQuery,
    };
  });

  const dummyRackOutputs = await assignCatalogDummyRacks(supabase, dummyRackInputs);

  return sliced.map((item, idx) => {
    const displayCode = item.partCodes[0] || candidateCodes[idx] || '-';
    const resolvedName = cleanOfficialNameTypos(
      item.title ? item.title.toUpperCase() : officialName
    );
    const rackAssigned = dummyRackOutputs[idx] || {
      rackCode: 'A-01-145',
      isDummyRack: true,
      itemGroup: 'sparepart' as ItemGroup,
      zoneLabel: 'Ruang A',
      category: classifyHondaPartCategory(resolvedName, displayCode),
    };
    const compatSummary =
      item.compatibleModels && item.compatibleModels.length > 0
        ? formatCompatibilitySummary(item.compatibleModels, targetModel, targetYear)
        : null;
    const compatDetails =
      item.compatibleModels && item.compatibleModels.length > 0
        ? buildStructuredCompatibilityDetails(item.compatibleModels, targetModel, targetYear)
        : [];
    const variantLabel = getVariantLabelForModel(
      {
        title: item.title,
        variantTags: item.variantTags,
        variantNotes: item.variantNotes,
        partCode: displayCode,
      },
      singleTargetModel,
      targetVariant
    );
    const packageLabel = computePackageLabel(
      displayCode,
      `${item.title || ''} ${resolvedName}`,
      intentGroup
    );

    return {
      id: `catalog-${normalizePartCode(displayCode) || 'item'}-${idx}`,
      photoUrl: item.photoUrl || fallbackPhotoUrl,
      officialName: resolvedName,
      partCode: displayCode,
      rackCode: rackAssigned.rackCode,
      isDummyRack: true,
      rackZoneLabel: rackAssigned.zoneLabel,
      itemGroup: rackAssigned.itemGroup,
      price: item.priceIdr,
      priceSource: item.priceIdr !== null ? 'cengkareng' : 'none',
      category: rackAssigned.category,
      stock: 0,
      minStock: 0,
      stockKnown: true,
      substitutedBy: item.substituteCodes?.[0] ?? null,
      inWarehouse: false,
      stockStatus: 'tidak_tersedia',
      statusLabel: null,
      sourceUrl: item.url || fallbackSourceUrl,
      compatibleModels: compatSummary,
      compatibleDetails: compatDetails,
      substituteCodes: item.substituteCodes ?? [],
      variantLabel,
      packageLabel,
    };
  });
}

const GENERIC_PART_TOKENS = new Set([
  'COVER',
  'COMP',
  'ASSY',
  'SET',
  'UNIT',
  'KIT',
  'PART',
  'HONDA',
  'SUB',
  'CASE',
  'PIPE',
  'BRACKET',
  'PLATE',
  'RUBBER',
  'R',
  'L',
  'RH',
  'LH',
  'FR',
  'RR',
]);

function hasDistinctiveTokenOverlap(targetOfficialName: string, candidateOfficialName: string): boolean {
  const extractTokens = (text: string) =>
    cleanOfficialNameTypos(text)
      .replace(/[^A-Z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !GENERIC_PART_TOKENS.has(t));

  const targetTokens = extractTokens(targetOfficialName);
  if (targetTokens.length === 0) return true;

  const candidateUpper = cleanOfficialNameTypos(candidateOfficialName);
  return targetTokens.some((tok) => candidateUpper.includes(tok));
}

async function mapWarehouseRowsToResults(
  supabase: SupabaseClient,
  rows: WarehouseRow[],
  fallbackPhotoUrl: string | null,
  fallbackSourceUrl: string | null,
  rawQuery = '',
  compatSummaryByCode?: Map<string, string | null>,
  substitutesByCode?: Map<string, string[]>,
  variantLabelByCode?: Map<string, BrakeOrFeatureVariant>,
  intentGroup: PartTypeGroup = 'general',
  compatDetailsByCode?: Map<string, CompatibleDetailItem[]>
): Promise<MergedPartResult[]> {
  const missingRackIndices: number[] = [];
  const missingRackInputs: Array<{ partCode: string; officialName: string; userQuery?: string }> = [];

  rows.forEach((row, idx) => {
    if (!row.rack_code || row.rack_code.trim() === '' || row.rack_code.trim() === '-') {
      missingRackIndices.push(idx);
      missingRackInputs.push({
        partCode: row.part_code_display || row.part_code,
        officialName: cleanOfficialNameTypos(row.official_name),
        userQuery: rawQuery,
      });
    }
  });

  const assignedMissing =
    missingRackInputs.length > 0
      ? await assignCatalogDummyRacks(supabase, missingRackInputs)
      : [];
  const assignedByRowIdx = new Map<number, (typeof assignedMissing)[number]>();
  missingRackIndices.forEach((rowIdx, i) => {
    if (assignedMissing[i]) {
      assignedByRowIdx.set(rowIdx, assignedMissing[i]);
    }
  });

  return rows.map((row, idx) => {
    const cleanedOfficialName = cleanOfficialNameTypos(row.official_name);
    const numericPrice = row.price === null || row.price === undefined ? null : Number(row.price);
    const priceSource: 'warehouse' | 'cengkareng' | 'none' =
      row.price_source === 'warehouse' || row.price_source === 'cengkareng'
        ? row.price_source
        : numericPrice !== null && numericPrice > 0
          ? 'warehouse'
          : 'none';
    const stockKnown = Boolean(row.stock_known);
    const hasConfirmedRack = Boolean(row.rack_code && row.rack_code !== '-' && !row.is_dummy_rack);
    const rackInfo = resolveAccessoryApparelRack({
      partCode: row.part_code_display || row.part_code,
      officialName: cleanedOfficialName,
      userQuery: rawQuery,
    });
    const fallbackAssigned = assignedByRowIdx.get(idx);

    const finalRackCode = hasConfirmedRack
      ? row.rack_code
      : row.rack_code && row.rack_code !== '-'
        ? row.rack_code
        : fallbackAssigned?.rackCode || rackInfo.suggestedRackCode || 'A-01-001';
    const finalIsDummyRack = hasConfirmedRack
      ? false
      : row.rack_code && row.rack_code !== '-'
        ? Boolean(row.is_dummy_rack)
        : true;
    const finalItemGroup: ItemGroup =
      row.item_group === 'aksesoris' || row.item_group === 'apparel'
        ? row.item_group
        : rackInfo.itemGroup;

    const extraSubs = substitutesByCode?.get(row.part_code) ?? [];
    const allSubs = Array.from(
      new Set([...extraSubs, ...(row.substituted_by ? [row.substituted_by] : [])].filter(Boolean))
    );
    const compatText = compatSummaryByCode?.get(row.part_code) ?? null;
    const compatDetails = compatDetailsByCode?.get(row.part_code) ?? [];
    const packageLabel = computePackageLabel(
      row.part_code,
      `${cleanedOfficialName} ${compatText || ''}`,
      intentGroup
    );

    return {
      id: row.part_code,
      photoUrl: row.photo_url || fallbackPhotoUrl || null,
      officialName: cleanedOfficialName,
      partCode: row.part_code_display,
      rackCode: finalRackCode,
      isDummyRack: finalIsDummyRack,
      rackZoneLabel: rackInfo.zoneLabel || 'Ruang A',
      itemGroup: finalItemGroup,
      price: numericPrice,
      priceSource,
      category: row.category,
      stock: stockKnown && row.stock !== null ? Number(row.stock) : 0,
      minStock: stockKnown ? row.min_stock : null,
      stockKnown,
      substitutedBy: row.substituted_by ?? allSubs[0] ?? null,
      inWarehouse: true,
      stockStatus: computeStockStatus(row.stock, row.min_stock, stockKnown),
      statusLabel: null,
      sourceUrl: row.catalog_url || fallbackSourceUrl,
      compatibleModels: compatText,
      compatibleDetails: compatDetails,
      substituteCodes: allSubs,
      variantLabel: variantLabelByCode?.get(row.part_code) ?? null,
      packageLabel,
    };
  });
}

function mapCatalogIndexRowToCandidate(row: CatalogIndexRow): CengkarengCandidate {
  const models =
    Array.isArray(row.compatible_models) && row.compatible_models.length > 0
      ? row.compatible_models
      : parseHondaCompatibilityList('', row.title, row.part_code);
  return {
    title: row.title,
    officialName: row.official_name,
    categoryName: row.category_name,
    partCodes: [row.display_part_code || formatHondaHyphenCode(row.part_code)],
    url: row.product_url,
    photoUrl: row.photo_url,
    priceIdr: row.price,
    compatibleModels: models,
    substituteCodes: Array.isArray(row.substitute_codes) ? row.substitute_codes : [],
    variantTags: Array.isArray(row.variant_tags) ? row.variant_tags : [],
    variantNotes: row.variant_notes,
  };
}

const MATIC_MODEL_FAMILIES = new Set<string>([
  'beat',
  'scoopy',
  'genio',
  'spacy',
  'vario 110',
  'vario 125',
  'vario 150',
  'vario 160',
  'stylo 160',
  'pcx 150',
  'pcx 160',
  'adv 150',
  'adv 160',
  'forza',
  'sh150i',
]);

function rankWarehouseRowsForIntent(
  rows: WarehouseRow[],
  intent: DeterministicPartIntent,
  targetModel: string | null
): WarehouseRow[] {
  const isTargetMatic = targetModel ? MATIC_MODEL_FAMILIES.has(targetModel.toLowerCase()) : false;

  const getPriorityScore = (row: WarehouseRow): number => {
    const code = normalizePartCode(row.part_code);
    const prefix5 = code.slice(0, 5);
    const upperName = cleanOfficialNameTypos(row.official_name);

    if (intent.partTypeGroup === 'master_cylinder') {
      if (code === 'HGB5GR') return 90;
      if (prefix5 === '45530') {
        if (isTargetMatic && code === '45530KVY911') return 1;
        if (isTargetMatic && /^45530K(?:VY|59|16|93|2F|81|25|1A|VB|60|ZR)/.test(code)) return 2;
        return 5;
      }
      if (
        prefix5 === '45510' ||
        prefix5 === '45500' ||
        prefix5 === '4550A' ||
        prefix5 === '43510' ||
        /\bSUB\s*ASSY\b/.test(upperName)
      ) {
        return 20;
      }
      return 40;
    }

    return 10;
  };

  return [...rows].sort((a, b) => {
    const isHgbA = normalizePartCode(a.part_code) === 'HGB5GR';
    const isHgbB = normalizePartCode(b.part_code) === 'HGB5GR';
    if (isHgbA !== isHgbB) return isHgbA ? 1 : -1;

    const stockA = a.stock_known && a.stock !== null ? Number(a.stock) : 0;
    const stockB = b.stock_known && b.stock !== null ? Number(b.stock) : 0;
    const hasStockA = stockA > 0 ? 1 : 0;
    const hasStockB = stockB > 0 ? 1 : 0;
    if (hasStockA !== hasStockB) return hasStockB - hasStockA;
    if (stockA !== stockB) return stockB - stockA;

    const prioA = getPriorityScore(a);
    const prioB = getPriorityScore(b);
    if (prioA !== prioB) return prioA - prioB;

    return (a.rack_code || 'Z').localeCompare(b.rack_code || 'Z');
  });
}

const UNIVERSAL_CONSUMABLE_PREFIXES = new Set<string>([
  '34906',
  '34901',
  '34905',
  '34903',
  '31919',
  '31918',
  '31917',
  '31916',
  '98059',
  '98056',
  '98067',
  '98069',
  '98079',
  '06455',
  '06430',
  '06435',
  '43130',
  '45105',
  '22535',
  '23100',
  '22123',
  '17210',
  '17220',
  '45530',
  '44711',
  '42711',
  '42710',
  '08232',
  '08234',
  '31500',
]);

type CandidateGenerationClass = 'exact_gen' | 'universal' | 'recent_specific' | 'older_or_mismatch';

function classifyCandidateGeneration(
  models: HondaCompatibleModel[],
  primaryCode: string,
  matchedTargetFamily: string,
  generationMode: GenerationMode,
  targetGenerationCodes: string[],
  targetGenerationYears: number[]
): CandidateGenerationClass {
  if (!generationMode || !matchedTargetFamily) return 'exact_gen';

  const targetFamLower = matchedTargetFamily.trim().toLowerCase();
  const famEntries = models.filter((m) => m.modelFamily.trim().toLowerCase() === targetFamLower);
  if (famEntries.length === 0) return 'older_or_mismatch';

  const normCodes = targetGenerationCodes.map((c) => c.trim().toUpperCase());
  const normCodeSet = new Set(normCodes);
  const normBase3Set = new Set(normCodes.map((c) => c.slice(0, 3)));
  const minTargetYear = targetGenerationYears[0] ?? 2024;
  const maxTargetYear = targetGenerationYears[targetGenerationYears.length - 1] ?? 2026;

  // 1. Cek kecocokan generasi persis (berdasarkan modelCode atau rentang tahun khusus generasi tsb)
  for (const entry of famEntries) {
    const entryCode = (entry.modelCode || '').trim().toUpperCase();
    if (entryCode && normCodeSet.has(entryCode)) {
      return 'exact_gen';
    }
    const years = Array.isArray(entry.years) ? entry.years : [];
    if (years.length > 0) {
      const entryMin = Math.min(...years);
      const entryMax = Math.max(...years);
      if (generationMode === 'latest' && entryMin >= minTargetYear) {
        return 'exact_gen';
      }
      if (generationMode === 'oldest' && entryMax <= maxTargetYear) {
        return 'exact_gen';
      }
    }
    if (
      entryCode &&
      !normCodeSet.has(entryCode) &&
      normBase3Set.has(entryCode.slice(0, 3)) &&
      entryCode.length <= 3 &&
      years.length > 0 &&
      (generationMode === 'oldest' ? Math.max(...years) <= maxTargetYear : Math.min(...years) >= minTargetYear)
    ) {
      return 'exact_gen';
    }
  }

  // 2. Cek suku cadang universal / multi-generasi (bohlam, busi, kampas, dsb.)
  const prefix5 = normalizePartCode(primaryCode).slice(0, 5);
  const isUniversalPrefix = UNIVERSAL_CONSUMABLE_PREFIXES.has(prefix5);

  const hasOpenModelEntry = famEntries.some(
    (entry) =>
      (!entry.modelCode || entry.modelCode.trim() === '') &&
      (!entry.years || entry.years.length === 0)
  );
  if (hasOpenModelEntry) {
    return 'universal';
  }

  if (isUniversalPrefix) {
    const anyMatchesGenYears = famEntries.some(
      (e) =>
        !e.years ||
        e.years.length === 0 ||
        e.years.some((y) => targetGenerationYears.includes(y))
    );
    if (anyMatchesGenYears) {
      return 'universal';
    }
  }

  // 3. Generasi masih aktif namun ada kode khusus lebih baru (mis. K1A 2020-2026 vs K1AL 2024-2026)
  if (generationMode === 'latest') {
    const overlapsLatestYears = famEntries.some(
      (entry) =>
        Array.isArray(entry.years) &&
        entry.years.some((y) => targetGenerationYears.includes(y))
    );
    if (overlapsLatestYears) {
      return 'recent_specific';
    }
  }

  return 'older_or_mismatch';
}

function computeCategoryAndComponentRank(
  categoryName: string | null | undefined,
  partCode: string,
  titleOrOfficialName: string,
  selectedCategories: string[]
): number {
  const catLower = (categoryName || '').trim().toLowerCase();
  const code = normalizePartCode(partCode);
  const prefix5 = code.slice(0, 5);
  const upper = cleanOfficialNameTypos(titleOrOfficialName || '');

  let catIdx = selectedCategories.findIndex(
    (sc) => sc.trim().toLowerCase() === catLower
  );

  if (catIdx === -1 && selectedCategories.length > 0) {
    // Infer posisi kategori dari awalan kode AHM untuk item gudang tanpa category_name langsung
    if (prefix5 === '34906' || /\bBOHLAM\b|\bBULB\b/.test(upper)) {
      const idx = selectedCategories.findIndex((c) => c.toLowerCase().includes('bohlam'));
      if (idx !== -1) catIdx = idx;
    } else if (prefix5 === '33700' || prefix5 === '33707' || prefix5 === '3370A' || prefix5 === '33704') {
      const idx = selectedCategories.findIndex((c) => c.toLowerCase().includes('lampu belakang'));
      if (idx !== -1) catIdx = idx;
    } else if (prefix5 === '33701' || prefix5 === '33710') {
      const idx = selectedCategories.findIndex((c) => c.toLowerCase().includes('mika'));
      if (idx !== -1) catIdx = idx;
    }
  }

  const baseRank = catIdx !== -1 ? catIdx * 10 : selectedCategories.length > 0 ? 50 : 0;

  let subRank = 2;
  if (prefix5 === '34906' || /\b(BOHLAM\s*BELAKANG|BULB\s*TAILLIGHT)\b/.test(upper)) {
    subRank = 0;
  } else if (
    prefix5 === '33707' ||
    prefix5 === '33700' ||
    prefix5 === '3370A' ||
    /\b(LAMPU\s*BELAKANG|LIGHT\s*ASSY|REAR\s*COMB\s*LIGHT)\b/.test(upper)
  ) {
    subRank = 1;
  } else if (prefix5 === '33704' || /\b(RUMAH\s*LAMPU|BASE\s*COMP)\b/.test(upper)) {
    subRank = 3;
  } else if (prefix5 === '33701' || prefix5 === '33710' || /\b(MIKA|LENS)\b/.test(upper)) {
    subRank = 4;
  }

  return baseRank + subRank;
}

async function queryLocalCatalogIndex(
  supabase: SupabaseClient,
  intent: DeterministicPartIntent,
  officialName: string,
  targetVariant: BrakeOrFeatureVariant = null,
  selectedCategories: string[] = [],
  excludeCategories: string[] = [],
  vehicleFamilyFilter: string | null = null
): Promise<CengkarengCandidate[]> {
  const excludedSet = new Set(excludeCategories.map((c) => c.trim().toLowerCase()).filter(Boolean));
  const collected = new Map<string, CengkarengCandidate>();
  const uncoded: CengkarengCandidate[] = [];

  const addRows = (rows: CatalogIndexRow[]) => {
    for (const row of rows) {
      const catLower = (row.category_name || '').trim().toLowerCase();
      if (catLower && excludedSet.has(catLower)) continue;
      const cand = mapCatalogIndexRowToCandidate(row);
      const norm = normalizePartCode(row.part_code);
      if (norm.length >= 5) {
        if (!collected.has(norm)) collected.set(norm, cand);
      } else {
        uncoded.push(cand);
      }
    }
  };

  try {
    // 1. Category-Anchored Primary Retrieval: ambil seluruh kandidat dalam kategori resmi database
    if (selectedCategories.length > 0) {
      const cleanFam = vehicleFamilyFilter?.trim().toLowerCase() || '';
      const applyFamFilter = cleanFam.length >= 3 && cleanFam !== 'cb';
      let catQuery = supabase
        .from('honda_catalog_index')
        .select('*')
        .in('category_name', selectedCategories);

      if (applyFamFilter) {
        catQuery = catQuery.ilike('search_text', `%${escapeIlikePattern(cleanFam)}%`);
      }

      const { data: catRows } = await catQuery.limit(300);
      if (Array.isArray(catRows) && catRows.length > 0) {
        addRows(catRows as CatalogIndexRow[]);
      } else if (applyFamFilter) {
        const { data: broaderCatRows } = await supabase
          .from('honda_catalog_index')
          .select('*')
          .in('category_name', selectedCategories)
          .limit(300);
        if (Array.isArray(broaderCatRows) && broaderCatRows.length > 0) {
          addRows(broaderCatRows as CatalogIndexRow[]);
        }
      }
    }

    // 2. Fallback / Tambahan via prefix kode part & part_family_terms
    const orClauses: string[] = [];

    for (const p of intent.warehouseCodePrefixes) {
      orClauses.push(`part_code.ilike.${p}%`);
    }

    if (collected.size === 0 || intent.warehouseCodePrefixes.length === 0) {
      const familyTerms = Array.from(
        new Set(
          [
            ...intent.partFamilyTerms,
            ...(officialName
              ? [cleanOfficialNameTypos(officialName).replace(/[,.-]/g, ' ').trim()]
              : []),
          ].filter((t) => t.length >= 3)
        )
      );

      for (const term of familyTerms.slice(0, 4)) {
        const escaped = escapeIlikePattern(term.toLowerCase());
        orClauses.push(`title.ilike.%${escaped}%`);
        orClauses.push(`official_name.ilike.%${escaped}%`);
        orClauses.push(`category_name.ilike.%${escaped}%`);
        orClauses.push(`search_text.ilike.%${escaped}%`);
      }
    }

    if (targetVariant === 'TOKICO' || targetVariant === 'NISSIN') {
      const vLower = targetVariant.toLowerCase();
      orClauses.push(`search_text.ilike.%${vLower}%`);
    }

    if (orClauses.length > 0 && collected.size === 0) {
      const { data } = await supabase
        .from('honda_catalog_index')
        .select('*')
        .or(orClauses.join(','))
        .limit(250);
      if (Array.isArray(data) && data.length > 0) {
        addRows(data as CatalogIndexRow[]);
      }
    }
  } catch {}

  return [...Array.from(collected.values()), ...uncoded];
}

function candidateMatchesTargetVariant(
  candidate: {
    title?: string;
    variantTags?: string[];
    variantNotes?: string | null;
    partCode?: string;
  },
  targetModel: string | null,
  targetVariant: BrakeOrFeatureVariant
): boolean {
  if (!targetVariant) return true;
  const label = getVariantLabelForModel(candidate, targetModel, targetVariant);
  if (targetVariant === 'TOKICO' || targetVariant === 'NISSIN') {
    return label === targetVariant;
  }
  if (label !== null && label !== targetVariant) {
    return false;
  }
  return true;
}

async function executeBroadPartTypePipeline(params: {
  supabase: SupabaseClient;
  rawQuery: string;
  officialName: string;
  intent: DeterministicPartIntent;
  targetVariant: BrakeOrFeatureVariant;
  sideHint: SideHint;
  selectedCategories?: string[];
  excludeCategories?: string[];
}): Promise<{
  results: MergedPartResult[];
  catalogTier: CengkarengLookupResult['tierUsed'] | 'jina-markdown' | null;
  sourceUrl: string | null;
  citations: CitationItem[];
}> {
  const {
    supabase,
    rawQuery,
    officialName,
    intent,
    targetVariant,
    sideHint,
    selectedCategories = [],
    excludeCategories = [],
  } = params;
  const searchTerms =
    intent.baseSearchTerms.length > 0
      ? intent.baseSearchTerms.slice(0, 2)
      : [officialName];

  // 1. Index-First: Query 22,690 rows in public.honda_catalog_index first
  const indexedCandidates = await queryLocalCatalogIndex(
    supabase,
    intent,
    officialName,
    targetVariant,
    selectedCategories,
    excludeCategories,
    null
  );

  let catalogTier: CengkarengLookupResult['tierUsed'] | 'jina-markdown' | null = null;
  const candidateByCode = new Map<string, CengkarengCandidate>();
  const extraCandidates: CengkarengCandidate[] = [];

  for (const c of indexedCandidates) {
    const code = normalizePartCode(c.partCodes[0] || '');
    if (code.length >= 5) {
      candidateByCode.set(code, c);
    } else {
      extraCandidates.push(c);
    }
  }

  // Fallback ke live hondacengkareng.com HANYA bila honda_catalog_index mengembalikan 0 hasil
  const newlyScraped: CengkarengCandidate[] = [];
  if (indexedCandidates.length === 0) {
    const liveResponses = await Promise.all(
      searchTerms.map((term) => searchCengkarengCatalogTerm(term, 50))
    );
    for (const res of liveResponses) {
      if (res.tierUsed !== 'none' && !catalogTier) {
        catalogTier = res.tierUsed;
      }
      for (const c of res.candidates) {
        newlyScraped.push(c);
        const code = normalizePartCode(c.partCodes[0] || '');
        if (code.length >= 5) {
          candidateByCode.set(code, c);
        } else {
          extraCandidates.push(c);
        }
      }
    }
  }

  const allCatalogCandidates = [
    ...Array.from(candidateByCode.values()),
    ...extraCandidates,
  ].filter((c) => {
    const code = normalizePartCode(c.partCodes[0] || '');
    if (
      !matchesPartTypeAndPosition(
        c.title,
        code,
        intent,
        officialName,
        sideHint,
        c.categoryName,
        selectedCategories,
        excludeCategories,
        rawQuery
      )
    ) {
      return false;
    }
    return candidateMatchesTargetVariant(
      {
        title: c.title,
        variantTags: c.variantTags,
        variantNotes: c.variantNotes,
        partCode: code,
      },
      null,
      targetVariant
    );
  });

  if (newlyScraped.length > 0) {
    await upsertCandidatesToCatalogIndex(supabase, allCatalogCandidates);
  }

  // Ambil semua baris warehouse_parts yang cocok
  const warehouseMap = new Map<string, WarehouseRow>();

  if (intent.warehouseCodePrefixes.length > 0) {
    const orFilter = intent.warehouseCodePrefixes
      .map((p) => `part_code.ilike.${p}%`)
      .join(',');
    const { data: prefixRows } = await supabase
      .from('warehouse_parts')
      .select('*')
      .or(orFilter)
      .limit(60);
    for (const r of (prefixRows ?? []) as WarehouseRow[]) {
      if (matchesPartTypeAndPosition(r.official_name, r.part_code, intent, officialName, sideHint)) {
        warehouseMap.set(r.part_code, r);
      }
    }
  }

  if (intent.partTypeGroup === 'master_cylinder') {
    const { data: hgbRows } = await supabase
      .from('warehouse_parts')
      .select('*')
      .eq('part_code', 'HGB5GR')
      .limit(1);
    for (const r of (hgbRows ?? []) as WarehouseRow[]) {
      warehouseMap.set(r.part_code, r);
    }
  }

  const normalizedQuery = normalizeQuery(rawQuery);
  const { data: aliasRows } = await supabase
    .from('warehouse_parts')
    .select('*')
    .contains('aliases', [normalizedQuery])
    .limit(40);
  for (const r of (aliasRows ?? []) as WarehouseRow[]) {
    const matchedCat = candidateByCode.get(r.part_code)?.categoryName ?? null;
    if (
      matchesPartTypeAndPosition(
        r.official_name,
        r.part_code,
        intent,
        officialName,
        sideHint,
        matchedCat,
        selectedCategories,
        excludeCategories,
        rawQuery
      )
    ) {
      warehouseMap.set(r.part_code, r);
    }
  }

  const compatSummaryByCode = new Map<string, string | null>();
  const compatDetailsByCode = new Map<string, CompatibleDetailItem[]>();
  const substitutesByCode = new Map<string, string[]>();
  const variantLabelByCode = new Map<string, BrakeOrFeatureVariant>();

  const enrichedWarehouseRows: WarehouseRow[] = [];
  for (const row of warehouseMap.values()) {
    const matchedCand =
      candidateByCode.get(row.part_code) ||
      (row.substituted_by ? candidateByCode.get(row.substituted_by) : undefined);

    const vLabel = getVariantLabelForModel(
      {
        title: matchedCand?.title || row.official_name,
        variantTags: matchedCand?.variantTags,
        variantNotes: matchedCand?.variantNotes,
        partCode: row.part_code,
      },
      null,
      targetVariant
    );

    if (
      !candidateMatchesTargetVariant(
        {
          title: matchedCand?.title || row.official_name,
          variantTags: matchedCand?.variantTags,
          variantNotes: matchedCand?.variantNotes,
          partCode: row.part_code,
        },
        null,
        targetVariant
      )
    ) {
      continue;
    }

    if (vLabel) {
      variantLabelByCode.set(row.part_code, vLabel);
    }

    if (matchedCand) {
      const nextRow: WarehouseRow = { ...row };
      const patch: Record<string, unknown> = {};
      if ((nextRow.price === null || nextRow.price <= 0) && matchedCand.priceIdr !== null) {
        nextRow.price = matchedCand.priceIdr;
        nextRow.price_source = 'cengkareng';
        patch.price = matchedCand.priceIdr;
        patch.price_source = 'cengkareng';
      }
      if (!nextRow.photo_url && matchedCand.photoUrl) {
        nextRow.photo_url = matchedCand.photoUrl;
        patch.photo_url = matchedCand.photoUrl;
      }
      if (!nextRow.catalog_url && matchedCand.url) {
        nextRow.catalog_url = matchedCand.url;
        patch.catalog_url = matchedCand.url;
      }
      if (matchedCand.compatibleModels && matchedCand.compatibleModels.length > 0) {
        compatSummaryByCode.set(
          row.part_code,
          formatCompatibilitySummary(matchedCand.compatibleModels, null, null)
        );
        compatDetailsByCode.set(
          row.part_code,
          buildStructuredCompatibilityDetails(matchedCand.compatibleModels, null, null)
        );
      }
      if (matchedCand.substituteCodes && matchedCand.substituteCodes.length > 0) {
        substitutesByCode.set(row.part_code, matchedCand.substituteCodes);
      }
      if (Object.keys(patch).length > 0) {
        await supabase.from('warehouse_parts').update(patch).eq('part_code', row.part_code);
      }
      enrichedWarehouseRows.push(nextRow);
    } else {
      enrichedWarehouseRows.push(row);
    }
  }

  const rankedWarehouseRows = rankWarehouseRowsForIntent(
    enrichedWarehouseRows,
    intent,
    null
  );

  const fallbackSearchUrl = buildCatalogSearchUrl(searchTerms[0] || rawQuery);
  const warehouseResults = await mapWarehouseRowsToResults(
    supabase,
    rankedWarehouseRows,
    null,
    fallbackSearchUrl,
    rawQuery,
    compatSummaryByCode,
    substitutesByCode,
    variantLabelByCode,
    intent.partTypeGroup,
    compatDetailsByCode
  );

  const includedCodes = new Set<string>();
  for (const r of rankedWarehouseRows) {
    includedCodes.add(normalizePartCode(r.part_code));
    if (r.substituted_by) includedCodes.add(normalizePartCode(r.substituted_by));
  }

  const remainingCatalog = allCatalogCandidates.filter((c) => {
    const codes = c.partCodes.map(normalizePartCode).filter(Boolean);
    return !codes.some((code) => includedCodes.has(code));
  });

  const catalogResults = await mapCatalogCandidatesToResults(
    supabase,
    remainingCatalog,
    remainingCatalog.map((c) => c.partCodes[0] || '-'),
    officialName,
    null,
    fallbackSearchUrl,
    rawQuery,
    null,
    null,
    Math.max(0, 30 - warehouseResults.length),
    intent.partTypeGroup,
    targetVariant
  );

  // Tempatkan HGB5GR di paling bawah bila ada, dan urutkan berdasarkan prioritas kategori saat Category-Anchored aktif
  const nonHgbWarehouse = warehouseResults.filter((r) => normalizePartCode(r.partCode) !== 'HGB5GR');
  const hgbWarehouse = warehouseResults.filter((r) => normalizePartCode(r.partCode) === 'HGB5GR');

  let prioritizedPrimary = [...nonHgbWarehouse, ...catalogResults];
  if (selectedCategories.length > 0) {
    prioritizedPrimary = prioritizedPrimary.sort((a, b) => {
      const codeA = normalizePartCode(a.partCode);
      const codeB = normalizePartCode(b.partCode);
      const candA = candidateByCode.get(codeA);
      const candB = candidateByCode.get(codeB);
      const rankA = computeCategoryAndComponentRank(
        candA?.categoryName,
        a.partCode,
        candA?.title || a.officialName,
        selectedCategories
      );
      const rankB = computeCategoryAndComponentRank(
        candB?.categoryName,
        b.partCode,
        candB?.title || b.officialName,
        selectedCategories
      );
      if (rankA !== rankB) return rankA - rankB;
      const whA = a.inWarehouse ? 0 : 1;
      const whB = b.inWarehouse ? 0 : 1;
      if (whA !== whB) return whA - whB;
      return (b.stock ?? 0) - (a.stock ?? 0);
    });
  }

  const combined = [...prioritizedPrimary, ...hgbWarehouse].slice(0, 30);
  const citations = allCatalogCandidates
    .filter((c) => c.url)
    .slice(0, 10)
    .map((c) => ({ title: c.title, url: c.url }));

  return {
    results: combined,
    catalogTier,
    sourceUrl: combined.find((r) => r.sourceUrl)?.sourceUrl || fallbackSearchUrl,
    citations,
  };
}

async function executeModelLockedVerifiedPipeline(params: {
  supabase: SupabaseClient;
  rawQuery: string;
  officialName: string;
  intent: DeterministicPartIntent;
  targetModel: string;
  secondaryTargetModels?: string[];
  targetModelDisplay: string;
  targetYear: number | null;
  targetVariant: BrakeOrFeatureVariant;
  sideHint: SideHint;
  aiKeywords: string[];
  selectedCategories?: string[];
  excludeCategories?: string[];
  vehicleFamily?: string | null;
  generationMode?: GenerationMode;
  targetGenerationCodes?: string[];
  targetGenerationYears?: number[];
}): Promise<{
  results: MergedPartResult[];
  catalogTier: CengkarengLookupResult['tierUsed'] | 'jina-markdown' | null;
  sourceUrl: string | null;
  citations: CitationItem[];
  emptyMessage: string | null;
}> {
  const {
    supabase,
    rawQuery,
    officialName,
    intent,
    targetModel,
    secondaryTargetModels = [],
    targetModelDisplay,
    targetYear,
    targetVariant,
    sideHint,
    aiKeywords,
    selectedCategories = [],
    excludeCategories = [],
    vehicleFamily = null,
    generationMode = null,
    targetGenerationCodes = [],
    targetGenerationYears = [],
  } = params;

  const allTargetModels = Array.from(new Set([targetModel, ...secondaryTargetModels]));

  // 1. Index-First: Ambil kandidat dari 22.690 baris di public.honda_catalog_index
  const searchTermsSet = new Set<string>();
  const addSearchTerm = (t: string) => {
    const clean = t.trim().replace(/\s+/g, ' ');
    if (clean.length >= 3) searchTermsSet.add(clean);
  };

  if (intent.baseSearchTerms.length > 0) {
    for (const base of intent.baseSearchTerms.slice(0, 2)) {
      addSearchTerm(base);
    }
  } else {
    addSearchTerm(rawQuery.replace(/\b(?:tahun|thn|th)\s*\d{4}\b/gi, '').trim());
    if (officialName) {
      addSearchTerm(officialName.replace(/[.,()]/g, ' '));
    }
    for (const kw of aiKeywords.slice(0, 2)) {
      addSearchTerm(kw);
    }
  }

  const targetedTerms = Array.from(searchTermsSet).slice(0, 2);
  const indexedCandidates = await queryLocalCatalogIndex(
    supabase,
    intent,
    officialName,
    targetVariant,
    selectedCategories,
    excludeCategories,
    vehicleFamily
  );

  let catalogTier: CengkarengLookupResult['tierUsed'] | 'jina-markdown' | null = null;
  const candidateByCode = new Map<string, CengkarengCandidate>();
  const uncodedCandidates: CengkarengCandidate[] = [];

  for (const c of indexedCandidates) {
    const firstCode = normalizePartCode(c.partCodes[0] || '');
    if (firstCode.length >= 5) {
      candidateByCode.set(firstCode, c);
    } else {
      uncodedCandidates.push(c);
    }
  }

  // Fallback ke live hondacengkareng.com HANYA bila honda_catalog_index mengembalikan 0 hasil
  const newlyScrapedCandidates: CengkarengCandidate[] = [];
  if (indexedCandidates.length === 0) {
    const catalogResponses = await Promise.all(
      targetedTerms.map((term) => searchCengkarengCatalogTerm(term, 50))
    );
    for (const res of catalogResponses) {
      if (res.tierUsed !== 'none' && !catalogTier) {
        catalogTier = res.tierUsed;
      }
      for (const c of res.candidates) {
        newlyScrapedCandidates.push(c);
        const firstCode = normalizePartCode(c.partCodes[0] || '');
        if (firstCode.length >= 5) {
          candidateByCode.set(firstCode, c);
        } else {
          uncodedCandidates.push(c);
        }
      }
    }
  }

  const rawCandidates = [...Array.from(candidateByCode.values()), ...uncodedCandidates];

  // 2. Filter tahap awal berdasarkan jenis part, kategori terpilih, & posisi (Depan/Belakang/Kiri/Kanan)
  const typeFilteredCandidates = rawCandidates.filter((c) =>
    matchesPartTypeAndPosition(
      c.title,
      c.partCodes[0] || '',
      intent,
      officialName,
      sideHint,
      c.categoryName,
      selectedCategories,
      excludeCategories,
      rawQuery
    )
  );

  if (newlyScrapedCandidates.length > 0) {
    await upsertCandidatesToCatalogIndex(supabase, typeFilteredCandidates);
  }

  // 3. Combined Compatibility Verification (compatible_models JSONB + product title check + AHM code + Generation Filter)
  const verifiedCatalogCandidates: CengkarengCandidate[] = [];
  const verifiedCatalogByNormCode = new Map<string, CengkarengCandidate>();
  const compatSummaryByCode = new Map<string, string | null>();
  const compatDetailsByCode = new Map<string, CompatibleDetailItem[]>();
  const substitutesByCode = new Map<string, string[]>();
  const variantLabelByCode = new Map<string, BrakeOrFeatureVariant>();
  const genClassByCode = new Map<string, CandidateGenerationClass>();

  const tentativeVerified: Array<{
    cand: CengkarengCandidate;
    primaryCode: string;
    matchedTargetFamily: string;
    mergedModels: HondaCompatibleModel[];
    genClass: CandidateGenerationClass;
    variantLabel: BrakeOrFeatureVariant;
  }> = [];

  for (const c of typeFilteredCandidates) {
    const primaryCode = normalizePartCode(c.partCodes[0] || '');
    const modelsFromTitle = parseHondaCompatibilityList('', c.title, primaryCode);
    const modelsFromRow = (c.compatibleModels ?? []).filter(
      (m) => m.source === 'catalog_list'
    );
    const mergedModels = modelsFromTitle.length > 0
      ? [...modelsFromRow, ...modelsFromTitle]
      : (c.compatibleModels ?? []);

    let isVerified = false;
    let matchedTargetFamily = targetModel;

    for (const targetFam of allTargetModels) {
      const codeEval = primaryCode
        ? evaluatePartCodeVsTargetModel(primaryCode, targetFam, targetYear)
        : 'unknown';

      if (mergedModels.length > 0 && doesCompatibilityMatch(mergedModels, targetFam, targetYear)) {
        isVerified = true;
        matchedTargetFamily = targetFam;
        break;
      }

      if (targetYear !== null && codeEval === 'unrelated_conflict') {
        continue;
      }

      if (mergedModels.length === 0 && codeEval === 'direct_match') {
        isVerified = true;
        matchedTargetFamily = targetFam;
        break;
      }
    }

    if (!isVerified) continue;

    let genClass: CandidateGenerationClass = 'exact_gen';
    if (generationMode !== null && targetYear === null) {
      genClass = classifyCandidateGeneration(
        mergedModels,
        primaryCode,
        matchedTargetFamily,
        generationMode,
        targetGenerationCodes,
        targetGenerationYears
      );
      if (genClass === 'older_or_mismatch') {
        continue;
      }
    }

    if (
      !candidateMatchesTargetVariant(
        {
          title: c.title,
          variantTags: c.variantTags,
          variantNotes: c.variantNotes,
          partCode: primaryCode,
        },
        matchedTargetFamily,
        targetVariant
      )
    ) {
      continue;
    }

    const variantLabel = getVariantLabelForModel(
      {
        title: c.title,
        variantTags: c.variantTags,
        variantNotes: c.variantNotes,
        partCode: primaryCode,
      },
      matchedTargetFamily,
      targetVariant
    );

    tentativeVerified.push({
      cand: c,
      primaryCode,
      matchedTargetFamily,
      mergedModels,
      genClass,
      variantLabel,
    });
  }

  // Pass 2 (Generasi Terbaru): keluarkan part casing/unit generasi sebelumnya bila part generasi terbaru tersedia
  const exactGenCategories = new Set<string>();
  const exactGenPrefix5 = new Set<string>();
  if (generationMode === 'latest' && targetYear === null) {
    for (const entry of tentativeVerified) {
      if (entry.genClass === 'exact_gen') {
        if (entry.cand.categoryName) {
          exactGenCategories.add(entry.cand.categoryName.trim().toLowerCase());
        }
        if (entry.primaryCode.length >= 5) {
          exactGenPrefix5.add(entry.primaryCode.slice(0, 5));
        }
      }
    }
  }

  for (const entry of tentativeVerified) {
    const { cand: c, primaryCode, mergedModels, genClass, variantLabel } = entry;
    if (generationMode === 'latest' && targetYear === null && genClass === 'recent_specific') {
      const catLower = (c.categoryName || '').trim().toLowerCase();
      const prefix5 = primaryCode.slice(0, 5);
      if (
        (prefix5.length === 5 && exactGenPrefix5.has(prefix5)) ||
        (catLower && exactGenCategories.has(catLower))
      ) {
        continue;
      }
    }

    c.compatibleModels = mergedModels;
    verifiedCatalogCandidates.push(c);
    const subs = (c.substituteCodes ?? []).map(normalizePartCode).filter((s) => s.length >= 7);

    for (const rawCode of c.partCodes) {
      const norm = normalizePartCode(rawCode);
      if (norm.length >= 5) {
        if (!verifiedCatalogByNormCode.has(norm)) {
          verifiedCatalogByNormCode.set(norm, c);
        }
        genClassByCode.set(norm, genClass);
        compatSummaryByCode.set(
          norm,
          formatCompatibilitySummary(mergedModels, allTargetModels, targetYear)
        );
        compatDetailsByCode.set(
          norm,
          buildStructuredCompatibilityDetails(mergedModels, allTargetModels, targetYear)
        );
        if (subs.length > 0) {
          substitutesByCode.set(
            norm,
            Array.from(new Set([...(substitutesByCode.get(norm) ?? []), ...subs]))
          );
        }
        if (variantLabel) {
          variantLabelByCode.set(norm, variantLabel);
        }
      }
    }
  }

  // 4. Two-Way Substitution Inheritance (Forward Substitutes & Reverse Substitutes dari public.honda_catalog_index)
  const verifiedPrimaryCodes = Array.from(verifiedCatalogByNormCode.keys());
  const forwardSubCodes = new Set<string>();
  for (const c of verifiedCatalogCandidates) {
    const primaryCode = normalizePartCode(c.partCodes[0] || '');
    for (const rawSub of c.substituteCodes ?? []) {
      const subCode = normalizePartCode(rawSub);
      if (subCode.length >= 7) {
        forwardSubCodes.add(subCode);
        const existingSubRelations = substitutesByCode.get(subCode) ?? [];
        if (primaryCode && !existingSubRelations.includes(primaryCode)) {
          substitutesByCode.set(subCode, [...existingSubRelations, primaryCode]);
        }
        if (!compatSummaryByCode.has(subCode) && primaryCode) {
          compatSummaryByCode.set(subCode, compatSummaryByCode.get(primaryCode) ?? null);
        }
        if (!compatDetailsByCode.has(subCode) && primaryCode) {
          const parentDetails = compatDetailsByCode.get(primaryCode);
          if (parentDetails && parentDetails.length > 0) {
            compatDetailsByCode.set(subCode, parentDetails);
          }
        }
      }
    }
  }

  const missingForwardSubCodes = Array.from(forwardSubCodes).filter(
    (code) => !candidateByCode.has(code)
  );
  if (missingForwardSubCodes.length > 0) {
    const { data: forwardRows } = await supabase
      .from('honda_catalog_index')
      .select('*')
      .in('part_code', missingForwardSubCodes);
    for (const row of (forwardRows ?? []) as CatalogIndexRow[]) {
      const cand = mapCatalogIndexRowToCandidate(row);
      const norm = normalizePartCode(row.part_code);
      if (norm.length >= 5) {
        candidateByCode.set(norm, cand);
      }
    }
  }

  for (const subCode of forwardSubCodes) {
    const subCand = candidateByCode.get(subCode);
    if (
      subCand &&
      !verifiedCatalogByNormCode.has(subCode) &&
      matchesPartTypeAndPosition(
        subCand.title,
        subCode,
        intent,
        officialName,
        sideHint,
        subCand.categoryName,
        selectedCategories,
        excludeCategories,
        rawQuery
      )
    ) {
      const backSubs = substitutesByCode.get(subCode) ?? [];
      subCand.substituteCodes = Array.from(
        new Set([...(subCand.substituteCodes ?? []), ...backSubs])
      );
      verifiedCatalogByNormCode.set(subCode, subCand);
      if (!verifiedCatalogCandidates.includes(subCand)) {
        verifiedCatalogCandidates.push(subCand);
      }
    }
  }

  // Reverse substitutes: query public.honda_catalog_index di mana substitute_codes memuat salah satu verifiedPrimaryCodes
  if (verifiedPrimaryCodes.length > 0) {
    const { data: reverseRows } = await supabase
      .from('honda_catalog_index')
      .select('*')
      .overlaps('substitute_codes', verifiedPrimaryCodes)
      .limit(30);

    for (const row of (reverseRows ?? []) as CatalogIndexRow[]) {
      const revCode = normalizePartCode(row.part_code);
      if (!revCode || verifiedCatalogByNormCode.has(revCode)) continue;
      const revCand = mapCatalogIndexRowToCandidate(row);
      if (
        !matchesPartTypeAndPosition(
          revCand.title,
          revCode,
          intent,
          officialName,
          sideHint,
          revCand.categoryName,
          selectedCategories,
          excludeCategories,
          rawQuery
        )
      ) {
        continue;
      }
      const linkedOriginals = (row.substitute_codes ?? [])
        .map(normalizePartCode)
        .filter((s) => verifiedCatalogByNormCode.has(s));

      for (const origCode of linkedOriginals) {
        const prevOrigSubs = substitutesByCode.get(origCode) ?? [];
        if (!prevOrigSubs.includes(revCode)) {
          substitutesByCode.set(origCode, [...prevOrigSubs, revCode]);
        }
        const prevRevSubs = substitutesByCode.get(revCode) ?? [];
        if (!prevRevSubs.includes(origCode)) {
          substitutesByCode.set(revCode, [...prevRevSubs, origCode]);
        }
        if (!compatSummaryByCode.has(revCode)) {
          compatSummaryByCode.set(revCode, compatSummaryByCode.get(origCode) ?? null);
        }
        if (!compatDetailsByCode.has(revCode)) {
          const origDetails = compatDetailsByCode.get(origCode);
          if (origDetails && origDetails.length > 0) {
            compatDetailsByCode.set(revCode, origDetails);
          } else if (revCand.compatibleModels && revCand.compatibleModels.length > 0) {
            compatDetailsByCode.set(
              revCode,
              buildStructuredCompatibilityDetails(revCand.compatibleModels, allTargetModels, targetYear)
            );
          }
        }
      }

      verifiedCatalogByNormCode.set(revCode, revCand);
      verifiedCatalogCandidates.push(revCand);
    }
  }

  // 5. Cross-check dengan public.warehouse_parts (termasuk seluruh kode part substitusi)
  const verifiedCodeList = Array.from(
    new Set([...verifiedCatalogByNormCode.keys(), ...substitutesByCode.keys()])
  );
  const warehouseCandidateMap = new Map<string, WarehouseRow>();

  if (verifiedCodeList.length > 0) {
    const [byCodeRes, bySubRes] = await Promise.all([
      supabase.from('warehouse_parts').select('*').in('part_code', verifiedCodeList),
      supabase.from('warehouse_parts').select('*').in('substituted_by', verifiedCodeList),
    ]);

    for (const row of (byCodeRes.data ?? []) as WarehouseRow[]) {
      warehouseCandidateMap.set(row.part_code, row);
    }
    for (const row of (bySubRes.data ?? []) as WarehouseRow[]) {
      warehouseCandidateMap.set(row.part_code, row);
    }
  }

  // Untuk "master rem", tambahkan HGB5GR sebagai pelengkap servis di bagian bawah bila tersedia di gudang
  if (intent.partTypeGroup === 'master_cylinder') {
    const { data: hgbRows } = await supabase
      .from('warehouse_parts')
      .select('*')
      .eq('part_code', 'HGB5GR')
      .limit(1);
    for (const row of (hgbRows ?? []) as WarehouseRow[]) {
      warehouseCandidateMap.set(row.part_code, row);
    }
  }

  // Periksa juga baris warehouse_parts bertipe part yang sama yang memiliki kode model AHM cocok langsung
  let extraWarehouseRows: WarehouseRow[] = [];
  if (intent.warehouseCodePrefixes.length > 0) {
    const orFilter = intent.warehouseCodePrefixes
      .map((p) => `part_code.ilike.${p}%`)
      .join(',');
    const { data: prefixRows } = await supabase
      .from('warehouse_parts')
      .select('*')
      .or(orFilter)
      .limit(45);
    if (Array.isArray(prefixRows)) {
      extraWarehouseRows = prefixRows as WarehouseRow[];
    }
  } else if (officialName) {
    const { data: ilikeRows } = await supabase
      .from('warehouse_parts')
      .select('*')
      .ilike('official_name', `%${escapeIlikePattern(officialName)}%`)
      .limit(25);
    if (Array.isArray(ilikeRows)) {
      extraWarehouseRows = ilikeRows as WarehouseRow[];
    }
  }

  const warehouseRowsNeedCompatLookup: WarehouseRow[] = [];

  for (const row of extraWarehouseRows) {
    if (warehouseCandidateMap.has(row.part_code)) continue;
    if (
      !matchesPartTypeAndPosition(
        row.official_name,
        row.part_code,
        intent,
        officialName,
        sideHint
      )
    ) {
      continue;
    }

    const effectiveCode = row.substituted_by || row.part_code;
    const anyDirectOrShared = allTargetModels.some((m) => {
      const evalRes = evaluatePartCodeVsTargetModel(effectiveCode, m, targetYear);
      return evalRes === 'direct_match' || evalRes === 'possible_shared';
    });

    if (anyDirectOrShared) {
      warehouseRowsNeedCompatLookup.push(row);
    }
  }

  await Promise.all(
    warehouseRowsNeedCompatLookup.slice(0, 8).map(async (row) => {
      const effectiveCode = row.substituted_by || row.part_code;
      const compatRes = await fetchProductCompatibilityByPartCode(effectiveCode, supabase);

      let matches = false;
      let matchedFam = targetModel;
      for (const m of allTargetModels) {
        const codeEval = evaluatePartCodeVsTargetModel(effectiveCode, m, targetYear);
        if (compatRes.compatibleModels.length > 0) {
          if (doesCompatibilityMatch(compatRes.compatibleModels, m, targetYear)) {
            matches = true;
            matchedFam = m;
            break;
          }
        } else if (codeEval === 'direct_match') {
          matches = true;
          matchedFam = m;
          break;
        }
      }

      if (!matches) return;

      const cand = compatRes.candidate;
      if (generationMode !== null && targetYear === null && compatRes.compatibleModels.length > 0) {
        const whGenClass = classifyCandidateGeneration(
          compatRes.compatibleModels,
          effectiveCode,
          matchedFam,
          generationMode,
          targetGenerationCodes,
          targetGenerationYears
        );
        if (whGenClass === 'older_or_mismatch') return;
        if (generationMode === 'latest' && whGenClass === 'recent_specific') {
          const prefix5 = normalizePartCode(row.part_code).slice(0, 5);
          const catLower = (cand?.categoryName || '').trim().toLowerCase();
          if (
            (prefix5.length === 5 && exactGenPrefix5.has(prefix5)) ||
            (catLower && exactGenCategories.has(catLower))
          ) {
            return;
          }
        }
      }
      if (
        !candidateMatchesTargetVariant(
          {
            title: cand?.title || row.official_name,
            variantTags: cand?.variantTags,
            variantNotes: cand?.variantNotes,
            partCode: row.part_code,
          },
          matchedFam,
          targetVariant
        )
      ) {
        return;
      }

      const variantLabel = getVariantLabelForModel(
        {
          title: cand?.title || row.official_name,
          variantTags: cand?.variantTags,
          variantNotes: cand?.variantNotes,
          partCode: row.part_code,
        },
        matchedFam,
        targetVariant
      );

      warehouseCandidateMap.set(row.part_code, row);
      compatSummaryByCode.set(
        row.part_code,
        formatCompatibilitySummary(compatRes.compatibleModels, allTargetModels, targetYear)
      );
      compatDetailsByCode.set(
        row.part_code,
        buildStructuredCompatibilityDetails(compatRes.compatibleModels, allTargetModels, targetYear)
      );
      if (variantLabel) {
        variantLabelByCode.set(row.part_code, variantLabel);
      }
      if (cand?.substituteCodes && cand.substituteCodes.length > 0) {
        substitutesByCode.set(row.part_code, cand.substituteCodes);
      }

      if (cand && !verifiedCatalogByNormCode.has(row.part_code)) {
        verifiedCatalogByNormCode.set(row.part_code, cand);
      }
    })
  );

  // 6. Gabungkan & urutkan 3 Tier: Tier 1 (gudang stok > 0), Tier 2 (gudang stok = 0), Tier 3 (katalog non-gudang)
  const verifiedWarehouseRows = Array.from(warehouseCandidateMap.values()).filter((row) => {
    const matchedCand =
      verifiedCatalogByNormCode.get(row.part_code) ||
      (row.substituted_by ? verifiedCatalogByNormCode.get(row.substituted_by) : undefined);

    if (
      !matchesPartTypeAndPosition(
        matchedCand?.title || row.official_name,
        row.part_code,
        intent,
        officialName,
        sideHint,
        matchedCand?.categoryName,
        selectedCategories,
        excludeCategories,
        rawQuery
      )
    ) {
      return false;
    }

    if (
      generationMode !== null &&
      targetYear === null &&
      matchedCand?.compatibleModels &&
      matchedCand.compatibleModels.length > 0
    ) {
      const genClass =
        genClassByCode.get(row.part_code) ??
        classifyCandidateGeneration(
          matchedCand.compatibleModels,
          row.part_code,
          targetModel,
          generationMode,
          targetGenerationCodes,
          targetGenerationYears
        );
      if (genClass === 'older_or_mismatch') return false;
      if (generationMode === 'latest' && genClass === 'recent_specific') {
        const prefix5 = normalizePartCode(row.part_code).slice(0, 5);
        const catLower = (matchedCand.categoryName || '').trim().toLowerCase();
        if (
          (prefix5.length === 5 && exactGenPrefix5.has(prefix5)) ||
          (catLower && exactGenCategories.has(catLower))
        ) {
          return false;
        }
      }
    }

    return candidateMatchesTargetVariant(
      {
        title: matchedCand?.title || row.official_name,
        variantTags: matchedCand?.variantTags,
        variantNotes: matchedCand?.variantNotes,
        partCode: row.part_code,
      },
      targetModel,
      targetVariant
    );
  });

  const enrichedWarehouseRows: WarehouseRow[] = [];
  for (const row of verifiedWarehouseRows) {
    const matchedCand =
      verifiedCatalogByNormCode.get(row.part_code) ||
      (row.substituted_by ? verifiedCatalogByNormCode.get(row.substituted_by) : undefined);

    if (matchedCand) {
      const nextRow: WarehouseRow = { ...row };
      const patch: Record<string, unknown> = {};
      if ((nextRow.price === null || nextRow.price <= 0) && matchedCand.priceIdr !== null) {
        nextRow.price = matchedCand.priceIdr;
        nextRow.price_source = 'cengkareng';
        patch.price = matchedCand.priceIdr;
        patch.price_source = 'cengkareng';
      }
      if (!nextRow.photo_url && matchedCand.photoUrl) {
        nextRow.photo_url = matchedCand.photoUrl;
        patch.photo_url = matchedCand.photoUrl;
      }
      if (!nextRow.catalog_url && matchedCand.url) {
        nextRow.catalog_url = matchedCand.url;
        patch.catalog_url = matchedCand.url;
      }
      if (
        matchedCand.compatibleModels &&
        matchedCand.compatibleModels.length > 0 &&
        !compatSummaryByCode.get(row.part_code)
      ) {
        compatSummaryByCode.set(
          row.part_code,
          formatCompatibilitySummary(matchedCand.compatibleModels, allTargetModels, targetYear)
        );
      }
      if (
        matchedCand.compatibleModels &&
        matchedCand.compatibleModels.length > 0 &&
        !(compatDetailsByCode.get(row.part_code)?.length)
      ) {
        compatDetailsByCode.set(
          row.part_code,
          buildStructuredCompatibilityDetails(matchedCand.compatibleModels, allTargetModels, targetYear)
        );
      }
      if (matchedCand.substituteCodes && matchedCand.substituteCodes.length > 0) {
        const prevSubs = substitutesByCode.get(row.part_code) ?? [];
        substitutesByCode.set(
          row.part_code,
          Array.from(new Set([...prevSubs, ...matchedCand.substituteCodes]))
        );
      }
      if (!variantLabelByCode.has(row.part_code)) {
        const vLabel = getVariantLabelForModel(
          {
            title: matchedCand.title,
            variantTags: matchedCand.variantTags,
            variantNotes: matchedCand.variantNotes,
            partCode: row.part_code,
          },
          targetModel,
          targetVariant
        );
        if (vLabel) variantLabelByCode.set(row.part_code, vLabel);
      }
      if (Object.keys(patch).length > 0) {
        await supabase.from('warehouse_parts').update(patch).eq('part_code', row.part_code);
      }
      enrichedWarehouseRows.push(nextRow);
    } else {
      enrichedWarehouseRows.push(row);
    }
  }

  const rankedWarehouseRows = rankWarehouseRowsForIntent(
    enrichedWarehouseRows,
    intent,
    targetModel
  );

  const warehouseResults = await mapWarehouseRowsToResults(
    supabase,
    rankedWarehouseRows,
    null,
    buildCatalogSearchUrl(targetedTerms[0] || rawQuery),
    rawQuery,
    compatSummaryByCode,
    substitutesByCode,
    variantLabelByCode,
    intent.partTypeGroup,
    compatDetailsByCode
  );

  const includedNormCodes = new Set<string>();
  for (const row of rankedWarehouseRows) {
    includedNormCodes.add(normalizePartCode(row.part_code));
    if (row.substituted_by) {
      includedNormCodes.add(normalizePartCode(row.substituted_by));
    }
  }

  const remainingCatalogCandidates = verifiedCatalogCandidates.filter((c) => {
    const codes = c.partCodes.map(normalizePartCode).filter(Boolean);
    if (codes.some((code) => includedNormCodes.has(code))) return false;
    const primaryCode = codes[0] || '';
    return candidateMatchesTargetVariant(
      {
        title: c.title,
        variantTags: c.variantTags,
        variantNotes: c.variantNotes,
        partCode: primaryCode,
      },
      targetModel,
      targetVariant
    );
  });

  // Pastikan setiap remainingCatalogCandidate membawa substituteCodes dua arah & diurutkan sesuai prioritas bengkel
  for (const c of remainingCatalogCandidates) {
    const code = normalizePartCode(c.partCodes[0] || '');
    const subs = substitutesByCode.get(code);
    if (subs && subs.length > 0) {
      c.substituteCodes = Array.from(new Set([...(c.substituteCodes ?? []), ...subs]));
    }
  }

  if (intent.partTypeGroup === 'master_cylinder') {
    remainingCatalogCandidates.sort((a, b) => {
      const codeA = normalizePartCode(a.partCodes[0] || '');
      const codeB = normalizePartCode(b.partCodes[0] || '');
      const isSealA = codeA.startsWith('45530') || /\bSEAL\s*MASTER\b/i.test(a.title) ? 0 : 1;
      const isSealB = codeB.startsWith('45530') || /\bSEAL\s*MASTER\b/i.test(b.title) ? 0 : 1;
      return isSealA - isSealB;
    });
  }

  const catalogOnlyResults = await mapCatalogCandidatesToResults(
    supabase,
    remainingCatalogCandidates,
    remainingCatalogCandidates.map((c) => c.partCodes[0] || '-'),
    officialName,
    null,
    buildCatalogSearchUrl(targetedTerms[0] || rawQuery),
    rawQuery,
    allTargetModels,
    targetYear,
    Math.max(0, 30 - warehouseResults.length),
    intent.partTypeGroup,
    targetVariant
  );

  // Pisahkan HGB5GR agar berada di urutan paling bawah setelah hasil master rem utama
  const nonHgbWarehouse = warehouseResults.filter((r) => normalizePartCode(r.partCode) !== 'HGB5GR');
  const hgbWarehouse = warehouseResults.filter((r) => normalizePartCode(r.partCode) === 'HGB5GR');

  let prioritizedPrimary = [...nonHgbWarehouse, ...catalogOnlyResults];
  if (selectedCategories.length > 0) {
    prioritizedPrimary = prioritizedPrimary.sort((a, b) => {
      const codeA = normalizePartCode(a.partCode);
      const codeB = normalizePartCode(b.partCode);
      const candA = verifiedCatalogByNormCode.get(codeA) || candidateByCode.get(codeA);
      const candB = verifiedCatalogByNormCode.get(codeB) || candidateByCode.get(codeB);
      const rankA = computeCategoryAndComponentRank(
        candA?.categoryName,
        a.partCode,
        candA?.title || a.officialName,
        selectedCategories
      );
      const rankB = computeCategoryAndComponentRank(
        candB?.categoryName,
        b.partCode,
        candB?.title || b.officialName,
        selectedCategories
      );
      if (rankA !== rankB) return rankA - rankB;
      const stockHasA = (a.stock ?? 0) > 0 ? 0 : 1;
      const stockHasB = (b.stock ?? 0) > 0 ? 0 : 1;
      if (stockHasA !== stockHasB) return stockHasA - stockHasB;
      const whA = a.inWarehouse ? 0 : 1;
      const whB = b.inWarehouse ? 0 : 1;
      if (whA !== whB) return whA - whB;
      const genOrder = (g: CandidateGenerationClass | undefined) =>
        g === 'exact_gen' ? 0 : g === 'universal' ? 1 : g === 'recent_specific' ? 2 : 3;
      const gA = genOrder(genClassByCode.get(codeA));
      const gB = genOrder(genClassByCode.get(codeB));
      if (gA !== gB) return gA - gB;
      return (b.stock ?? 0) - (a.stock ?? 0);
    });
  }

  const combinedResults =
    prioritizedPrimary.length > 0
      ? [...prioritizedPrimary, ...hgbWarehouse].slice(0, 30)
      : [];
  const citations: CitationItem[] = verifiedCatalogCandidates
    .filter((c) => c.url)
    .slice(0, 10)
    .map((c) => ({ title: c.title, url: c.url }));
  const sourceUrl =
    combinedResults.find((r) => r.sourceUrl)?.sourceUrl ||
    buildCatalogSearchUrl(targetedTerms[0] || rawQuery);

  const emptyMessage =
    combinedResults.length === 0
      ? `Tidak ditemukan part yang cocok khusus untuk ${targetModelDisplay}${
          targetVariant ? ` ${targetVariant}` : ''
        }${targetYear ? ` tahun ${targetYear}` : ''}.`
      : null;

  return {
    results: combinedResults,
    catalogTier,
    sourceUrl,
    citations,
    emptyMessage,
  };
}

async function executeThreeStageAhassPipeline(params: {
  supabase: SupabaseClient;
  rawQuery: string;
  officialName: string;
  intent: DeterministicPartIntent;
  targetModel: string | null;
  secondaryTargetModels?: string[];
  targetModelDisplay: string | null;
  targetYear: number | null;
  targetVariant: BrakeOrFeatureVariant;
  sideHint: SideHint;
  analysis: MultiAiQueryAnalysis;
  vehicleFamily: string | null;
  generationMode: GenerationMode;
  targetGenerationCodes: string[];
  targetGenerationYears: number[];
  simulateIncompleteFastDraft?: boolean;
}): Promise<{
  results: MergedPartResult[];
  workshopAdvisory: string | null;
  catalogTier: CengkarengLookupResult['tierUsed'] | 'jina-markdown' | null;
  sourceUrl: string | null;
  citations: CitationItem[];
  emptyMessage: string | null;
  stage3Winner: string | null;
  stage3Refined: boolean;
  stage3Refiner: string | null;
}> {
  const {
    supabase,
    rawQuery,
    officialName,
    intent,
    targetModel,
    secondaryTargetModels = [],
    targetModelDisplay,
    targetYear,
    targetVariant,
    sideHint,
    analysis,
    vehicleFamily,
    generationMode,
    targetGenerationCodes,
    targetGenerationYears,
    simulateIncompleteFastDraft = false,
  } = params;

  const allTargetModels = targetModel
    ? Array.from(new Set([targetModel, ...secondaryTargetModels]))
    : [];
  const selectedCategories = analysis.selected_categories ?? [];
  const excludeCategories = analysis.exclude_categories ?? [];
  const excludedSet = new Set(excludeCategories.map((c) => c.trim().toLowerCase()).filter(Boolean));
  const expectedCodes = Array.from(
    new Set(
      [...(analysis.expected_ahm_codes ?? []), ...(analysis.guessed_part_codes ?? [])]
        .map(normalizePartCode)
        .filter((c) => c.length >= 6)
    )
  );
  const channelACodeSet = new Set<string>(expectedCodes);
  const allPrefixes = Array.from(
    new Set(
      [...(analysis.part_code_prefixes ?? []), ...(intent.warehouseCodePrefixes ?? [])]
        .map(normalizePartCode)
        .filter((p) => p.length >= 4 && p.length <= 6)
    )
  );

  // Stage 2: 4-Channel High-Recall Pool (Channel A Expected AHM, Channel B Categories/Prefixes, Channel C Substitutions, Channel D Warehouse)
  const catalogByNormCode = new Map<string, CengkarengCandidate>();
  const warehouseByNormCode = new Map<string, WarehouseRow>();

  const registerCatalogRow = (row: CatalogIndexRow) => {
    const norm = normalizePartCode(row.part_code);
    if (norm.length < 5) return;
    const catLower = (row.category_name || '').trim().toLowerCase();
    if (!channelACodeSet.has(norm) && catLower && excludedSet.has(catLower)) return;
    if (!catalogByNormCode.has(norm)) {
      catalogByNormCode.set(norm, mapCatalogIndexRowToCandidate(row));
    }
  };

  // Channel A & B & D parallel recall
  const cleanFam = (vehicleFamily || analysis.vehicle_family || '').trim().toLowerCase();
  const applyFamFilter = cleanFam.length >= 3 && cleanFam !== 'cb';

  const channelAPromises =
    expectedCodes.length > 0
      ? [
          Promise.resolve(
            supabase.from('honda_catalog_index').select('*').in('part_code', expectedCodes)
          ),
          Promise.resolve(
            supabase.from('warehouse_parts').select('*').in('part_code', expectedCodes)
          ),
        ]
      : [Promise.resolve({ data: [] }), Promise.resolve({ data: [] })];

  const channelBCatPromise =
    selectedCategories.length > 0
      ? (() => {
          let q = supabase
            .from('honda_catalog_index')
            .select('*')
            .in('category_name', selectedCategories);
          if (applyFamFilter) {
            q = q.ilike('search_text', `%${escapeIlikePattern(cleanFam)}%`);
          }
          return Promise.resolve(q.limit(35));
        })()
      : Promise.resolve({ data: [] });

  const channelBPrefixPromise =
    allPrefixes.length > 0
      ? Promise.resolve(
          supabase
            .from('honda_catalog_index')
            .select('*')
            .or(allPrefixes.map((p) => `part_code.ilike.${p}%`).join(','))
            .limit(35)
        )
      : Promise.resolve({ data: [] });

  const channelDPrefixPromise =
    allPrefixes.length > 0
      ? Promise.resolve(
          supabase
            .from('warehouse_parts')
            .select('*')
            .or(allPrefixes.map((p) => `part_code.ilike.${p}%`).join(','))
            .limit(45)
        )
      : Promise.resolve({ data: [] });

  const [
    [chanACatRes, chanAWhRes],
    chanBCatRes,
    chanBPrefRes,
    chanDPrefRes,
  ] = await Promise.all([
    Promise.all(channelAPromises),
    channelBCatPromise,
    channelBPrefixPromise,
    channelDPrefixPromise,
  ]);

  for (const row of ((chanACatRes as { data?: CatalogIndexRow[] | null })?.data ?? [])) {
    registerCatalogRow(row);
  }
  for (const row of ((chanAWhRes as { data?: WarehouseRow[] | null })?.data ?? [])) {
    warehouseByNormCode.set(normalizePartCode(row.part_code), row);
  }

  let chanBCatRows = ((chanBCatRes as { data?: CatalogIndexRow[] | null })?.data ?? []);
  if (chanBCatRows.length === 0 && selectedCategories.length > 0 && applyFamFilter) {
    const { data: broaderCat } = await supabase
      .from('honda_catalog_index')
      .select('*')
      .in('category_name', selectedCategories)
      .limit(35);
    chanBCatRows = (broaderCat as CatalogIndexRow[]) ?? [];
  }
  for (const row of chanBCatRows) {
    registerCatalogRow(row);
  }
  for (const row of ((chanBPrefRes as { data?: CatalogIndexRow[] | null })?.data ?? [])) {
    registerCatalogRow(row);
  }
  for (const row of ((chanDPrefRes as { data?: WarehouseRow[] | null })?.data ?? [])) {
    const norm = normalizePartCode(row.part_code);
    if (norm.length >= 5 && !warehouseByNormCode.has(norm)) {
      warehouseByNormCode.set(norm, row);
    }
  }

  // Fallback pencarian family terms jika Channel A+B belum menemukan kandidat
  if (catalogByNormCode.size === 0) {
    const fallbackCands = await queryLocalCatalogIndex(
      supabase,
      intent,
      officialName,
      targetVariant,
      selectedCategories,
      excludeCategories,
      vehicleFamily
    );
    for (const c of fallbackCands) {
      const code = normalizePartCode(c.partCodes[0] || '');
      if (code.length >= 5 && !catalogByNormCode.has(code)) {
        catalogByNormCode.set(code, c);
      }
    }
  }

  // Filter tipe part dasar & posisi (pertahankan Channel A agar common parts lintas model selalu masuk Stage 3)
  const typeFilteredEntries: Array<{ code: string; cand: CengkarengCandidate }> = [];
  for (const [code, c] of catalogByNormCode.entries()) {
    const isChanA = channelACodeSet.has(code);
    if (
      !isChanA &&
      !matchesPartTypeAndPosition(
        c.title,
        c.partCodes[0] || code,
        intent,
        officialName,
        sideHint,
        c.categoryName,
        selectedCategories,
        excludeCategories,
        rawQuery
      )
    ) {
      continue;
    }
    typeFilteredEntries.push({ code, cand: c });
  }

  // Channel C: Two-Way Substitutions (forward substitute_codes + reverse overlaps)
  const seedCodes = typeFilteredEntries.map((e) => e.code);
  const forwardSubSet = new Set<string>();
  const substitutesByCode = new Map<string, string[]>();

  for (const { code, cand } of typeFilteredEntries) {
    const subs = (cand.substituteCodes ?? []).map(normalizePartCode).filter((s) => s.length >= 6);
    if (subs.length > 0) {
      substitutesByCode.set(code, Array.from(new Set([...(substitutesByCode.get(code) ?? []), ...subs])));
      for (const s of subs) {
        forwardSubSet.add(s);
        substitutesByCode.set(s, Array.from(new Set([...(substitutesByCode.get(s) ?? []), code])));
      }
    }
  }

  const missingSubs = Array.from(forwardSubSet).filter((s) => !catalogByNormCode.has(s));
  const [forwardCatRes, reverseCatRes] = await Promise.all([
    missingSubs.length > 0
      ? supabase.from('honda_catalog_index').select('*').in('part_code', missingSubs)
      : Promise.resolve({ data: [] }),
    seedCodes.length > 0
      ? supabase
          .from('honda_catalog_index')
          .select('*')
          .overlaps('substitute_codes', seedCodes.slice(0, 40))
          .limit(30)
      : Promise.resolve({ data: [] }),
  ]);

  for (const row of ((forwardCatRes as { data?: CatalogIndexRow[] | null })?.data ?? [])) {
    registerCatalogRow(row);
    const norm = normalizePartCode(row.part_code);
    const cand = catalogByNormCode.get(norm);
    if (
      cand &&
      !typeFilteredEntries.some((e) => e.code === norm) &&
      matchesPartTypeAndPosition(
        cand.title,
        norm,
        intent,
        officialName,
        sideHint,
        cand.categoryName,
        selectedCategories,
        excludeCategories,
        rawQuery
      )
    ) {
      typeFilteredEntries.push({ code: norm, cand });
    }
  }

  for (const row of ((reverseCatRes as { data?: CatalogIndexRow[] | null })?.data ?? [])) {
    const revCode = normalizePartCode(row.part_code);
    if (!revCode) continue;
    registerCatalogRow(row);
    const cand = catalogByNormCode.get(revCode);
    if (!cand) continue;
    for (const orig of (row.substitute_codes ?? []).map(normalizePartCode)) {
      if (catalogByNormCode.has(orig)) {
        substitutesByCode.set(orig, Array.from(new Set([...(substitutesByCode.get(orig) ?? []), revCode])));
        substitutesByCode.set(revCode, Array.from(new Set([...(substitutesByCode.get(revCode) ?? []), orig])));
      }
    }
    if (
      !typeFilteredEntries.some((e) => e.code === revCode) &&
      matchesPartTypeAndPosition(
        cand.title,
        revCode,
        intent,
        officialName,
        sideHint,
        cand.categoryName,
        selectedCategories,
        excludeCategories,
        rawQuery
      )
    ) {
      typeFilteredEntries.push({ code: revCode, cand });
    }
  }

  // Channel D completion: pastikan semua kode pool + substitusi + HGB5GR dicek di warehouse_parts & index
  const allPoolCodes = Array.from(
    new Set([...typeFilteredEntries.map((e) => e.code), ...substitutesByCode.keys()])
  );
  const missingWhCodes = allPoolCodes.filter((c) => !warehouseByNormCode.has(c));
  const extraWhCatalogCodes = Array.from(warehouseByNormCode.keys()).filter(
    (c) => !catalogByNormCode.has(c)
  );

  const [byCodeWh, bySubWh, hgbWh, whIndexRows] = await Promise.all([
    missingWhCodes.length > 0
      ? supabase.from('warehouse_parts').select('*').in('part_code', missingWhCodes.slice(0, 80))
      : Promise.resolve({ data: [] }),
    allPoolCodes.length > 0
      ? supabase.from('warehouse_parts').select('*').in('substituted_by', allPoolCodes.slice(0, 80))
      : Promise.resolve({ data: [] }),
    intent.partTypeGroup === 'master_cylinder'
      ? supabase.from('warehouse_parts').select('*').eq('part_code', 'HGB5GR').limit(1)
      : Promise.resolve({ data: [] }),
    extraWhCatalogCodes.length > 0
      ? supabase.from('honda_catalog_index').select('*').in('part_code', extraWhCatalogCodes.slice(0, 60))
      : Promise.resolve({ data: [] }),
  ]);

  for (const row of ((byCodeWh as { data?: WarehouseRow[] | null })?.data ?? [])) {
    warehouseByNormCode.set(normalizePartCode(row.part_code), row);
  }
  for (const row of ((bySubWh as { data?: WarehouseRow[] | null })?.data ?? [])) {
    const norm = normalizePartCode(row.part_code);
    warehouseByNormCode.set(norm, row);
    if (row.substituted_by) {
      const subNorm = normalizePartCode(row.substituted_by);
      substitutesByCode.set(norm, Array.from(new Set([...(substitutesByCode.get(norm) ?? []), subNorm])));
      substitutesByCode.set(subNorm, Array.from(new Set([...(substitutesByCode.get(subNorm) ?? []), norm])));
    }
  }
  for (const row of ((hgbWh as { data?: WarehouseRow[] | null })?.data ?? [])) {
    warehouseByNormCode.set(normalizePartCode(row.part_code), row);
  }
  for (const row of ((whIndexRows as { data?: CatalogIndexRow[] | null })?.data ?? [])) {
    registerCatalogRow(row);
    const norm = normalizePartCode(row.part_code);
    const cand = catalogByNormCode.get(norm);
    if (
      cand &&
      !typeFilteredEntries.some((e) => e.code === norm) &&
      matchesPartTypeAndPosition(
        cand.title,
        norm,
        intent,
        officialName,
        sideHint,
        cand.categoryName,
        selectedCategories,
        excludeCategories,
        rawQuery
      )
    ) {
      typeFilteredEntries.push({ code: norm, cand });
    }
  }

  // Tambahkan warehouse row yang belum masuk typeFilteredEntries bila cocok tipe part/posisi (atau Channel A)
  for (const [normCode, row] of warehouseByNormCode.entries()) {
    if (normCode === 'HGB5GR') continue;
    if (typeFilteredEntries.some((e) => e.code === normCode)) continue;
    const matchedCand =
      catalogByNormCode.get(normCode) ||
      (row.substituted_by ? catalogByNormCode.get(normalizePartCode(row.substituted_by)) : undefined);
    const isChanA = channelACodeSet.has(normCode);
    if (
      !isChanA &&
      !matchesPartTypeAndPosition(
        matchedCand?.title || row.official_name,
        row.part_code,
        intent,
        officialName,
        sideHint,
        matchedCand?.categoryName,
        selectedCategories,
        excludeCategories,
        rawQuery
      )
    ) {
      continue;
    }
    const synthCand: CengkarengCandidate = matchedCand
      ? { ...matchedCand, partCodes: [row.part_code_display || formatHondaHyphenCode(normCode)] }
      : {
          title: row.official_name,
          officialName: row.official_name,
          categoryName: null,
          partCodes: [row.part_code_display || formatHondaHyphenCode(normCode)],
          url: row.catalog_url || buildCatalogSearchUrl(normCode),
          photoUrl: row.photo_url || null,
          priceIdr: row.price !== null ? Number(row.price) : null,
          compatibleModels: [],
          substituteCodes: row.substituted_by ? [row.substituted_by] : [],
        };
    typeFilteredEntries.push({ code: normCode, cand: synthCand });
  }

  // Filter pra-Stage-3 yang aman: JANGAN drop common parts Channel A hanya karena kode tengah lintas model!
  interface Stage2EnrichedCandidate {
    code: string;
    cand: CengkarengCandidate;
    warehouseRow: WarehouseRow | null;
    mergedModels: HondaCompatibleModel[];
    genClass: CandidateGenerationClass;
    variantLabel: BrakeOrFeatureVariant;
    compatSummary: string | null;
    compatDetails: CompatibleDetailItem[];
  }

  const preFilteredStage2: Stage2EnrichedCandidate[] = [];
  for (const { code, cand } of typeFilteredEntries) {
    const whRow = warehouseByNormCode.get(code) ?? null;
    const isChanA = channelACodeSet.has(code);
    const modelsFromTitle = parseHondaCompatibilityList('', cand.title, code);
    const modelsFromRow = (cand.compatibleModels ?? []).filter((m) => m.source === 'catalog_list');
    const mergedModels =
      modelsFromTitle.length > 0 ? [...modelsFromRow, ...modelsFromTitle] : (cand.compatibleModels ?? []);

    let modelMatched = allTargetModels.length === 0 || isChanA;
    let matchedFam = allTargetModels[0] ?? '';

    if (allTargetModels.length > 0) {
      for (const fam of allTargetModels) {
        if (mergedModels.length > 0 && doesCompatibilityMatch(mergedModels, fam, targetYear)) {
          modelMatched = true;
          matchedFam = fam;
          break;
        }
        if (mergedModels.length === 0) {
          const codeEval = evaluatePartCodeVsTargetModel(code, fam, targetYear);
          if (codeEval === 'direct_match') {
            modelMatched = true;
            matchedFam = fam;
            break;
          }
        }
      }
    }

    if (!modelMatched) continue;

    // Bila user kunci tahun (mis. busi beat 2010 atau busi beat 2022) & item adalah common part tanpa daftar tahun eksplisit, biarkan Stage 3 mereview,
    // KECUALI bila generasi relatif (terbaru/lama) terdeteksi & model memiliki kode generasi
    let genClass: CandidateGenerationClass = 'exact_gen';
    if (generationMode !== null && targetYear === null && matchedFam && mergedModels.length > 0) {
      genClass = classifyCandidateGeneration(
        mergedModels,
        code,
        matchedFam,
        generationMode,
        targetGenerationCodes,
        targetGenerationYears
      );
      if (genClass === 'older_or_mismatch' && !isChanA) {
        continue;
      }
    }

    if (
      !candidateMatchesTargetVariant(
        {
          title: cand.title,
          variantTags: cand.variantTags,
          variantNotes: cand.variantNotes,
          partCode: code,
        },
        matchedFam || null,
        targetVariant
      )
    ) {
      continue;
    }

    const vLabel = getVariantLabelForModel(
      {
        title: cand.title,
        variantTags: cand.variantTags,
        variantNotes: cand.variantNotes,
        partCode: code,
      },
      matchedFam || null,
      targetVariant
    );

    cand.compatibleModels = mergedModels;
    const compatSummary = formatCompatibilitySummary(
      mergedModels,
      allTargetModels.length > 0 ? allTargetModels : null,
      targetYear
    );
    const compatDetails = buildStructuredCompatibilityDetails(
      mergedModels,
      allTargetModels.length > 0 ? allTargetModels : null,
      targetYear
    );

    preFilteredStage2.push({
      code,
      cand,
      warehouseRow: whRow,
      mergedModels,
      genClass,
      variantLabel: vLabel,
      compatSummary,
      compatDetails,
    });
  }

  // Pass 2 Generasi Terbaru: eksklusi casing/unit lama saat unit generasi terbaru tersedia
  if (generationMode === 'latest' && targetYear === null) {
    const exactCats = new Set<string>();
    const exactPref5 = new Set<string>();
    for (const item of preFilteredStage2) {
      if (item.genClass === 'exact_gen') {
        if (item.cand.categoryName) exactCats.add(item.cand.categoryName.trim().toLowerCase());
        if (item.code.length >= 5) exactPref5.add(item.code.slice(0, 5));
      }
    }
    for (let i = preFilteredStage2.length - 1; i >= 0; i -= 1) {
      const item = preFilteredStage2[i];
      if (item.genClass === 'recent_specific' || item.genClass === 'older_or_mismatch') {
        const p5 = item.code.slice(0, 5);
        const catL = (item.cand.categoryName || '').trim().toLowerCase();
        if (
          item.genClass === 'older_or_mismatch' ||
          (p5.length === 5 && exactPref5.has(p5)) ||
          (catL && exactCats.has(catL))
        ) {
          preFilteredStage2.splice(i, 1);
        }
      }
    }
  }

  // Urutkan pool Stage 2 & batasi hingga 45 kandidat unik untuk Stage 3 Reviewer
  preFilteredStage2.sort((a, b) => {
    const rankA = computeCategoryAndComponentRank(
      a.cand.categoryName,
      a.code,
      a.cand.title,
      selectedCategories
    );
    const rankB = computeCategoryAndComponentRank(
      b.cand.categoryName,
      b.code,
      b.cand.title,
      selectedCategories
    );
    if (rankA !== rankB) return rankA - rankB;
    const chanA = channelACodeSet.has(a.code) ? 0 : 1;
    const chanB = channelACodeSet.has(b.code) ? 0 : 1;
    if (chanA !== chanB) return chanA - chanB;
    const whA = a.warehouseRow ? 0 : 1;
    const whB = b.warehouseRow ? 0 : 1;
    if (whA !== whB) return whA - whB;
    return (b.warehouseRow?.stock ?? 0) - (a.warehouseRow?.stock ?? 0);
  });

  const cappedPool = preFilteredStage2.slice(0, 45);
  const poolByCode = new Map<string, Stage2EnrichedCandidate>();
  for (const item of cappedPool) {
    poolByCode.set(item.code, item);
  }

  // Stage 3: AI Candidate Reviewer & Completeness Critic
  const stage3Lines: Stage3CandidateLine[] = cappedPool.map((item) => ({
    partCode: item.code,
    officialName: cleanOfficialNameTypos(
      item.warehouseRow?.official_name || item.cand.officialName || item.cand.title
    ),
    title: item.cand.title || item.warehouseRow?.official_name || item.code,
    category: item.cand.categoryName || '-',
    compatibleSummary: item.compatSummary || '-',
    substitutes: substitutesByCode.get(item.code) ?? [],
    inWarehouse: Boolean(item.warehouseRow),
    stock:
      item.warehouseRow?.stock_known && item.warehouseRow.stock !== null
        ? Number(item.warehouseRow.stock)
        : 0,
  }));

  const stage3Out = await reviewCandidatesWithMultiAi({
    rawQuery,
    targetModelDisplay,
    targetYear,
    generationMode,
    targetVariant,
    requiredPlatforms: analysis.required_platforms ?? [],
    selectedCategories,
    candidates: stage3Lines,
    simulateIncompleteFastDraft,
  });

  const curatedSequence =
    stage3Out.kept.length > 0
      ? stage3Out.kept
      : cappedPool.slice(0, 20).map((item) => ({
          partCode: item.code,
          fitmentGroup: null,
          reason: null,
        }));

  // Rakitan hasil akhir: hanya gunakan item terverifikasi dari pool Stage 2 & perkaya baris gudang
  const keptWarehouseRows: WarehouseRow[] = [];
  const keptCatalogCandidates: CengkarengCandidate[] = [];
  const compatSummaryByCode = new Map<string, string | null>();
  const compatDetailsByCode = new Map<string, CompatibleDetailItem[]>();
  const variantLabelByCode = new Map<string, BrakeOrFeatureVariant>();
  const fitmentGroupByCode = new Map<string, string>();
  const rankPositionByCode = new Map<string, number>();

  curatedSequence.forEach((rev, idx) => {
    const item = poolByCode.get(normalizePartCode(rev.partCode));
    if (!item) return;
    rankPositionByCode.set(item.code, idx);
    if (rev.fitmentGroup) {
      fitmentGroupByCode.set(item.code, rev.fitmentGroup);
    }
    compatSummaryByCode.set(item.code, item.compatSummary);
    compatDetailsByCode.set(item.code, item.compatDetails);
    if (item.variantLabel) {
      variantLabelByCode.set(item.code, item.variantLabel);
    }

    if (item.warehouseRow) {
      const nextRow: WarehouseRow = { ...item.warehouseRow };
      if ((nextRow.price === null || nextRow.price <= 0) && item.cand.priceIdr !== null) {
        nextRow.price = item.cand.priceIdr;
        nextRow.price_source = 'cengkareng';
      }
      if (!nextRow.photo_url && item.cand.photoUrl) {
        nextRow.photo_url = item.cand.photoUrl;
      }
      if (!nextRow.catalog_url && item.cand.url) {
        nextRow.catalog_url = item.cand.url;
      }
      keptWarehouseRows.push(nextRow);
    } else {
      keptCatalogCandidates.push(item.cand);
    }
  });

  // Pelengkap master rem HGB5GR diletakkan paling bawah bila tersedia di gudang
  const hgbRow = warehouseByNormCode.get('HGB5GR');
  if (intent.partTypeGroup === 'master_cylinder' && hgbRow && !rankPositionByCode.has('HGB5GR')) {
    keptWarehouseRows.push(hgbRow);
  }

  const fallbackSearchUrl = buildCatalogSearchUrl(
    analysis.search_keywords[0] || rawQuery || officialName
  );
  const [warehouseResults, catalogOnlyResults] = await Promise.all([
    keptWarehouseRows.length > 0
      ? mapWarehouseRowsToResults(
          supabase,
          keptWarehouseRows,
          null,
          fallbackSearchUrl,
          rawQuery,
          compatSummaryByCode,
          substitutesByCode,
          variantLabelByCode,
          intent.partTypeGroup,
          compatDetailsByCode
        )
      : Promise.resolve([]),
    keptCatalogCandidates.length > 0
      ? mapCatalogCandidatesToResults(
          supabase,
          keptCatalogCandidates,
          keptCatalogCandidates.map((c) => c.partCodes[0] || '-'),
          officialName,
          null,
          fallbackSearchUrl,
          rawQuery,
          allTargetModels.length > 0 ? allTargetModels : null,
          targetYear,
          30,
          intent.partTypeGroup,
          targetVariant
        )
      : Promise.resolve([]),
  ]);

  const combinedUnsorted = [...warehouseResults, ...catalogOnlyResults].map((r) => {
    const norm = normalizePartCode(r.partCode);
    const fg = fitmentGroupByCode.get(norm) ?? null;
    return fg ? { ...r, fitmentGroup: fg } : r;
  });

  combinedUnsorted.sort((a, b) => {
    const codeA = normalizePartCode(a.partCode);
    const codeB = normalizePartCode(b.partCode);
    if (codeA === 'HGB5GR') return 1;
    if (codeB === 'HGB5GR') return -1;
    const posA = rankPositionByCode.get(codeA) ?? 999;
    const posB = rankPositionByCode.get(codeB) ?? 999;
    return posA - posB;
  });

  const combinedResults = combinedUnsorted.slice(0, 30);
  const citations: CitationItem[] = cappedPool
    .map((x) => x.cand)
    .filter((c) => c.url)
    .slice(0, 10)
    .map((c) => ({ title: c.title, url: c.url }));
  const sourceUrl = combinedResults.find((r) => r.sourceUrl)?.sourceUrl || fallbackSearchUrl;
  const emptyMessage =
    combinedResults.length === 0
      ? `Tidak ditemukan part yang cocok khusus untuk ${targetModelDisplay || rawQuery}${
          targetVariant ? ` ${targetVariant}` : ''
        }${targetYear ? ` tahun ${targetYear}` : ''}.`
      : null;

  const workshopAdvisory = sanitizeCleanIndonesianText(
    stage3Out.workshopAdvisory ?? analysis.workshop_advisory
  );

  return {
    results: combinedResults,
    workshopAdvisory,
    catalogTier: null,
    sourceUrl,
    citations,
    emptyMessage,
    stage3Winner: stage3Out.winnerProvider
      ? `${stage3Out.winnerProvider}${stage3Out.winnerModel ? ` (${stage3Out.winnerModel})` : ''}`
      : null,
    stage3Refined: stage3Out.refined,
    stage3Refiner: stage3Out.refinerProvider
      ? `${stage3Out.refinerProvider}${stage3Out.refinerModel ? ` (${stage3Out.refinerModel})` : ''}`
      : null,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Metode tidak didukung. Gunakan permintaan POST.' }, 405);
  }

  const requestStartedAt = Date.now();
  const geminiApiKey = (Deno.env.get('GEMINI_API_KEY') || '').trim();
  const preferredModel = (Deno.env.get('GEMINI_MODEL') || 'gemini-2.5-flash-lite').trim();
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim();
  const supabaseServiceKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();

  if (!supabaseUrl || !supabaseServiceKey) {
    return jsonResponse(
      req,
      {
        errorType: 'ai_error',
        message: 'Konfigurasi server database belum lengkap. Hubungi admin sistem.',
        retryAfterSeconds: 30,
      },
      500
    );
  }

  let body: SearchPartRequest;
  try {
    body = (await req.json()) as SearchPartRequest;
  } catch {
    return jsonResponse(req, { error: 'Format body JSON tidak valid.' }, 400);
  }

  // Audit 1: Health check aman untuk seluruh secret AI yang terpasang (tanpa membocorkan raw key)
  if (body.mode === 'ai_health_check') {
    const providers = await runAiProvidersHealthCheck();
    return jsonResponse(req, { ok: true, providers });
  }

  const rawQuery = typeof body.query === 'string' ? body.query.trim() : '';
  const rawImage = typeof body.imageBase64 === 'string' ? stripDataUriPrefix(body.imageBase64) : '';
  const mimeType =
    typeof body.mimeType === 'string' && body.mimeType.trim() ? body.mimeType.trim() : 'image/jpeg';
  const simulateIncompleteFastDraft = body.simulateIncompleteFastDraft === true;

  if (!rawQuery && !rawImage) {
    return jsonResponse(
      req,
      { error: 'Masukkan nama part atau unggah foto part terlebih dahulu.' },
      400
    );
  }

  // Fast pre-check (0 kuota AI): tolak input simbol tunggal/nonsense
  if (rawQuery && !rawImage && isObviousNonsenseQuery(rawQuery)) {
    return jsonResponse(req, {
      isHondaPart: false,
      rejectionTitle: 'Bukan Sparepart Motor Honda',
      rejectionMessage:
        'Masukkan nama atau kode suku cadang motor Honda yang valid (minimal 2 karakter huruf atau angka).',
      results: [],
    });
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false },
  });

  const normalizedQuery = rawQuery ? normalizeQuery(rawQuery) : '';
  const normalizedQueryCode = rawQuery ? normalizePartCode(rawQuery) : '';

  try {
    const deterministicIntent = detectDeterministicPartIntent(rawQuery);
    const initialModelExtraction = extractTargetModelAndYearFromQuery(rawQuery);
    const targetVariant = extractTargetVariantFromQuery(rawQuery);
    let sideHint: SideHint = inferSideHintFromQuery(rawQuery);
    const hasAnyAiSecret = Boolean(
      geminiApiKey ||
        (Deno.env.get('GEMINI_API_KEY_2') || '').trim() ||
        (Deno.env.get('GROQ_API_KEY') || '').trim()
    );

    // 1. Jika pengguna memasukkan kode part persis (>= 8 karakter) tanpa model filter, cek langsung di gudang + katalog indeks lokal
    if (
      normalizedQuery &&
      !rawImage &&
      !simulateIncompleteFastDraft &&
      normalizedQueryCode.length >= 8 &&
      initialModelExtraction.targetModel === null
    ) {
      const [warehouseCodeRes, catalogCodeRes] = await Promise.all([
        supabase
          .from('warehouse_parts')
          .select('*')
          .or(`part_code.eq.${normalizedQueryCode},substituted_by.eq.${normalizedQueryCode}`)
          .limit(10),
        supabase
          .from('honda_catalog_index')
          .select('*')
          .eq('part_code', normalizedQueryCode)
          .limit(5),
      ]);

      const codeMatches = Array.isArray(warehouseCodeRes.data)
        ? (warehouseCodeRes.data as WarehouseRow[])
        : [];
      const catalogIndexRows = Array.isArray(catalogCodeRes.data)
        ? (catalogCodeRes.data as CatalogIndexRow[])
        : [];

      const extraLookupCodes = Array.from(
        new Set(
          codeMatches
            .flatMap((r) => [r.part_code, r.substituted_by || ''])
            .map(normalizePartCode)
            .filter((c) => c.length >= 5 && c !== normalizedQueryCode)
        )
      );

      let allCatalogRows = [...catalogIndexRows];
      if (extraLookupCodes.length > 0) {
        const { data: extraCatRows } = await supabase
          .from('honda_catalog_index')
          .select('*')
          .in('part_code', extraLookupCodes);
        if (Array.isArray(extraCatRows)) {
          allCatalogRows = [...allCatalogRows, ...(extraCatRows as CatalogIndexRow[])];
        }
      }

      const compatSummaryByCode = new Map<string, string | null>();
      const compatDetailsByCode = new Map<string, CompatibleDetailItem[]>();
      const substitutesByCode = new Map<string, string[]>();
      const catalogCandByCode = new Map<string, CengkarengCandidate>();

      for (const row of allCatalogRows) {
        const cand = mapCatalogIndexRowToCandidate(row);
        const norm = normalizePartCode(row.part_code);
        if (norm.length >= 5) {
          catalogCandByCode.set(norm, cand);
          const models = cand.compatibleModels ?? [];
          if (models.length > 0) {
            compatSummaryByCode.set(norm, formatCompatibilitySummary(models, null, null));
            compatDetailsByCode.set(
              norm,
              buildStructuredCompatibilityDetails(models, null, null)
            );
          }
          if (cand.substituteCodes && cand.substituteCodes.length > 0) {
            substitutesByCode.set(norm, cand.substituteCodes.map(normalizePartCode).filter(Boolean));
          }
        }
      }

      if (codeMatches.length > 0) {
        const { rows: enrichedDirect, lastCatalogTier } = await enrichWarehouseRowsOnDemand(
          supabase,
          codeMatches
        );
        for (const row of enrichedDirect) {
          const cand =
            catalogCandByCode.get(row.part_code) ||
            (row.substituted_by ? catalogCandByCode.get(row.substituted_by) : undefined);
          if (cand) {
            if (!row.photo_url && cand.photoUrl) row.photo_url = cand.photoUrl;
            if (!row.catalog_url && cand.url) row.catalog_url = cand.url;
            if ((row.price === null || row.price <= 0) && cand.priceIdr !== null) {
              row.price = cand.priceIdr;
              row.price_source = 'cengkareng';
            }
            if (cand.compatibleModels && cand.compatibleModels.length > 0) {
              compatSummaryByCode.set(
                row.part_code,
                formatCompatibilitySummary(cand.compatibleModels, null, null)
              );
              compatDetailsByCode.set(
                row.part_code,
                buildStructuredCompatibilityDetails(cand.compatibleModels, null, null)
              );
            }
            if (cand.substituteCodes && cand.substituteCodes.length > 0) {
              substitutesByCode.set(row.part_code, cand.substituteCodes);
            }
          }
        }
        const mappedDirect = await mapWarehouseRowsToResults(
          supabase,
          enrichedDirect,
          null,
          null,
          rawQuery,
          compatSummaryByCode,
          substitutesByCode,
          undefined,
          'general',
          compatDetailsByCode
        );
        return jsonResponse(req, {
          isHondaPart: true,
          translatedQuery: cleanOfficialNameTypos(enrichedDirect[0].official_name),
          originalQuery: rawQuery,
          source: 'warehouse-direct',
          confidence: 'high',
          catalogTier: lastCatalogTier,
          sourceUrl: enrichedDirect[0].catalog_url || null,
          visualNotes: null,
          correctionNote: null,
          citations: [],
          results: mappedDirect,
          aiMeta: {
            mode: 'warehouse-direct',
            winnerProvider: null,
            winnerModel: null,
            refinedByProvider: null,
            refinedByModel: null,
            refinementReason: null,
            providersAttempted: [],
            selectedCategories: [],
            excludedCategories: [],
            generationMode: null,
          } satisfies AiOrchestratorMeta,
        });
      }

      if (allCatalogRows.length > 0) {
        const directCands = allCatalogRows.map(mapCatalogIndexRowToCandidate);
        const mappedCatalog = await mapCatalogCandidatesToResults(
          supabase,
          directCands,
          directCands.map((c) => c.partCodes[0] || '-'),
          cleanOfficialNameTypos(allCatalogRows[0].official_name || allCatalogRows[0].title),
          null,
          allCatalogRows[0].product_url || null,
          rawQuery,
          null,
          null,
          10
        );
        return jsonResponse(req, {
          isHondaPart: true,
          translatedQuery: cleanOfficialNameTypos(
            allCatalogRows[0].official_name || allCatalogRows[0].title
          ),
          originalQuery: rawQuery,
          source: 'catalog-cache',
          confidence: 'high',
          catalogTier: null,
          sourceUrl: allCatalogRows[0].product_url || null,
          visualNotes: null,
          correctionNote: null,
          citations: allCatalogRows
            .filter((r) => r.product_url)
            .map((r) => ({ title: r.title, url: r.product_url! })),
          results: mappedCatalog,
          aiMeta: {
            mode: 'warehouse-direct',
            winnerProvider: null,
            winnerModel: null,
            refinedByProvider: null,
            refinedByModel: null,
            refinementReason: null,
            providersAttempted: [],
            selectedCategories: [],
            excludedCategories: [],
            generationMode: null,
          } satisfies AiOrchestratorMeta,
        });
      }
    }

    // 2. Fallback cepat deterministik HANYA bila tidak ada satupun kunci AI terpasang
    if (
      !hasAnyAiSecret &&
      !rawImage &&
      initialModelExtraction.targetModel &&
      initialModelExtraction.targetModelDisplay &&
      deterministicIntent.officialName
    ) {
      const verified = await executeModelLockedVerifiedPipeline({
        supabase,
        rawQuery,
        officialName: deterministicIntent.officialName,
        intent: deterministicIntent,
        targetModel: initialModelExtraction.targetModel,
        secondaryTargetModels: initialModelExtraction.secondaryTargetModels,
        targetModelDisplay: initialModelExtraction.targetModelDisplay,
        targetYear: initialModelExtraction.targetYear,
        targetVariant,
        sideHint,
        aiKeywords: [],
        vehicleFamily: initialModelExtraction.vehicleFamily,
        generationMode: initialModelExtraction.generationMode,
        targetGenerationCodes: initialModelExtraction.targetGenerationCodes,
        targetGenerationYears: initialModelExtraction.targetGenerationYears,
      });

      const displayLabel = formatDisplayTranslatedQuery(
        deterministicIntent.officialName,
        initialModelExtraction.targetModelDisplay,
        initialModelExtraction.targetYear,
        targetVariant,
        initialModelExtraction.isAllCcInFamily,
        initialModelExtraction.targetGenerationLabel
      );

      return jsonResponse(req, {
        isHondaPart: true,
        translatedQuery: displayLabel,
        originalQuery: rawQuery,
        source: 'gemini-free',
        confidence: 'high',
        catalogTier: verified.catalogTier,
        sourceUrl: verified.sourceUrl,
        visualNotes: verified.emptyMessage,
        correctionNote: initialModelExtraction.modelCorrectionNote,
        citations: verified.citations,
        results: verified.results,
        aiMeta: {
          mode: 'deterministic-workshop',
          winnerProvider: null,
          winnerModel: null,
          refinedByProvider: null,
          refinedByModel: null,
          refinementReason: null,
          providersAttempted: [],
          selectedCategories: [],
          excludedCategories: [],
          generationMode: initialModelExtraction.generationMode,
        } satisfies AiOrchestratorMeta,
      });
    }

    // 3. Fallback cepat kategori umum tanpa model HANYA bila tidak ada satupun kunci AI terpasang
    if (
      !hasAnyAiSecret &&
      !rawImage &&
      initialModelExtraction.targetModel === null &&
      deterministicIntent.officialName
    ) {
      const broad = await executeBroadPartTypePipeline({
        supabase,
        rawQuery,
        officialName: deterministicIntent.officialName,
        intent: deterministicIntent,
        targetVariant,
        sideHint,
      });

      const displayLabel = formatDisplayTranslatedQuery(
        deterministicIntent.officialName,
        null,
        null,
        targetVariant
      );

      return jsonResponse(req, {
        isHondaPart: true,
        translatedQuery: displayLabel,
        originalQuery: rawQuery,
        source: 'gemini-free',
        confidence: 'high',
        catalogTier: broad.catalogTier,
        sourceUrl: broad.sourceUrl,
        visualNotes: null,
        correctionNote: null,
        citations: broad.citations,
        results: broad.results,
        aiMeta: {
          mode: 'deterministic-workshop',
          winnerProvider: null,
          winnerModel: null,
          refinedByProvider: null,
          refinedByModel: null,
          refinementReason: null,
          providersAttempted: [],
          selectedCategories: [],
          excludedCategories: [],
          generationMode: null,
        } satisfies AiOrchestratorMeta,
      });
    }

    // Stage 0a: Zero-Quota Direct Warehouse Lookup hanya untuk kueri tanpa model & bukan intent part spesifik
    if (
      normalizedQuery &&
      !rawImage &&
      !simulateIncompleteFastDraft &&
      initialModelExtraction.targetModel === null &&
      deterministicIntent.partTypeGroup === 'general' &&
      !hasAnyAiSecret
    ) {
      let directRows: WarehouseRow[] = [];

      const { data: aliasMatches } = await supabase
        .from('warehouse_parts')
        .select('*')
        .contains('aliases', [normalizedQuery])
        .limit(30);

      if (Array.isArray(aliasMatches) && aliasMatches.length > 0) {
        directRows = aliasMatches as WarehouseRow[];
      }

      if (directRows.length === 0 && normalizedQuery.length >= 4) {
        const { data: fuzzyMatches } = await supabase.rpc('search_warehouse_parts_fuzzy', {
          p_query: normalizedQuery,
          p_limit: 20,
        });

        if (Array.isArray(fuzzyMatches)) {
          const strongMatches = (fuzzyMatches as WarehouseRow[]).filter(
            (r) => typeof r.match_score === 'number' && r.match_score >= 0.55
          );
          if (strongMatches.length > 0) {
            directRows = strongMatches;
          }
        }
      }

      if (directRows.length > 0) {
        const { rows: enrichedDirect, lastCatalogTier } = await enrichWarehouseRowsOnDemand(
          supabase,
          directRows
        );
        const mappedDirect = await mapWarehouseRowsToResults(
          supabase,
          enrichedDirect,
          null,
          null,
          rawQuery
        );
        return jsonResponse(req, {
          isHondaPart: true,
          translatedQuery: cleanOfficialNameTypos(enrichedDirect[0].official_name),
          originalQuery: rawQuery,
          source: 'warehouse-direct',
          confidence: 'high',
          catalogTier: lastCatalogTier,
          sourceUrl: enrichedDirect[0].catalog_url || null,
          visualNotes: null,
          correctionNote: null,
          citations: [],
          results: mappedDirect,
        });
      }
    }

    // Stage 0b: Cek catalog_cache (30 hari, 0 kuota AI) untuk query non-model
    let officialName = '';
    let candidateCodes: string[] = [];
    let catalogPhotoUrl: string | null = null;
    let sourceUrl: string | null = null;
    let citations: CitationItem[] = [];
    let confidence: 'high' | 'medium' | 'low' = 'medium';
    let visualNotes: string | null = null;
    let modelHint: string | null = inferModelHintFromQuery(rawQuery);
    let aiKeywords: string[] = [];
    let aiMetaPayload: AiOrchestratorMeta | null = null;
    let source: 'gemini-free' | 'catalog-cache' = 'gemini-free';
    let catalogCandidates: CengkarengCandidate[] = [];
    let catalogTier: CengkarengLookupResult['tierUsed'] | 'jina-markdown' | null = null;
    let catalogSearchUrl: string | null = null;

    const versionedCacheKey = normalizedQuery ? `search:v3:${normalizedQuery}` : '';

    if (
      versionedCacheKey &&
      !rawImage &&
      initialModelExtraction.targetModel === null
    ) {
      const cutoffIso = new Date(Date.now() - CACHE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
      const { data: cached } = await supabase
        .from('catalog_cache')
        .select('official_name, part_codes, catalog_photo_url, source_url, citations')
        .eq('query_normalized', versionedCacheKey)
        .gte('cached_at', cutoffIso)
        .maybeSingle();

      if (cached) {
        source = 'catalog-cache';
        officialName = cached.official_name;
        candidateCodes = Array.isArray(cached.part_codes) ? cached.part_codes : [];
        catalogPhotoUrl = cached.catalog_photo_url || null;
        sourceUrl = cached.source_url || null;
        citations = Array.isArray(cached.citations) ? (cached.citations as CitationItem[]) : [];
        confidence = 'high';
      }
    }

    // Stage 1: Multi-AI Orchestrator (Groq + Gemini Dual-Key Fastest-First & Cross-AI Refinement)
    if (!officialName) {
      if (!checkAndRecordIpThrottle(getClientIp(req))) {
        return jsonResponse(
          req,
          {
            errorType: 'ai_error',
            message: 'Terlalu banyak pencarian dalam 1 menit. Tunggu sebentar lalu coba lagi.',
            retryAfterSeconds: 60,
          },
          429
        );
      }

      const hasAnyAiSecret = Boolean(
        geminiApiKey ||
          (Deno.env.get('GEMINI_API_KEY_2') || '').trim() ||
          (Deno.env.get('GROQ_API_KEY') || '').trim()
      );

      if (!hasAnyAiSecret && rawImage) {
        return jsonResponse(
          req,
          {
            errorType: 'ai_error',
            message: 'Kunci AI (GEMINI_API_KEY / GROQ_API_KEY) belum diatur di Supabase Secrets.',
            retryAfterSeconds: 30,
          },
          503
        );
      }

      const availableCategories = await getOfficialCatalogCategories(supabase);
      const hasVehicleInQuery = Boolean(
        initialModelExtraction.targetModel ||
          initialModelExtraction.vehicleFamily ||
          inferModelHintFromQuery(rawQuery)
      );
      const hasRelativeTimeInQuery = Boolean(initialModelExtraction.generationMode);

      const probeDatabaseCount = async (cand: MultiAiQueryAnalysis): Promise<number> => {
        try {
          if (cand.expected_ahm_codes && cand.expected_ahm_codes.length > 0) {
            const normExpected = cand.expected_ahm_codes.map(normalizePartCode).filter((c) => c.length >= 6);
            if (normExpected.length > 0) {
              const { data: expRows } = await supabase
                .from('honda_catalog_index')
                .select('part_code')
                .in('part_code', normExpected)
                .limit(20);
              if (Array.isArray(expRows) && expRows.length > 0) return expRows.length;
            }
          }

          if (cand.selected_categories.length > 0) {
            const famRaw = (
              cand.vehicle_family ||
              initialModelExtraction.vehicleFamily ||
              ''
            )
              .trim()
              .toLowerCase();
            let q = supabase
              .from('honda_catalog_index')
              .select('part_code, title, category_name, compatible_models')
              .in('category_name', cand.selected_categories);

            if (famRaw.length >= 3 && famRaw !== 'cb') {
              q = q.ilike('search_text', `%${escapeIlikePattern(famRaw)}%`);
            }

            const { data } = await q.limit(60);
            if (Array.isArray(data) && data.length > 0) {
              const filtered = data.filter((r) =>
                matchesPartTypeAndPosition(
                  r.title,
                  r.part_code,
                  deterministicIntent,
                  cand.official_name || '',
                  sideHint,
                  r.category_name,
                  cand.selected_categories,
                  cand.exclude_categories,
                  rawQuery
                )
              );
              if (filtered.length > 0) return filtered.length;
            }
          }

          if (cand.part_family_terms.length > 0) {
            const term = escapeIlikePattern(cand.part_family_terms[0].toLowerCase());
            const { data } = await supabase
              .from('honda_catalog_index')
              .select('part_code')
              .ilike('search_text', `%${term}%`)
              .limit(15);
            if (Array.isArray(data) && data.length > 0) return data.length;
          }
        } catch {}
        return 0;
      };

      const orchestratorRes = hasAnyAiSecret
        ? await orchestrateSearchQueryAnalysis({
            rawQuery,
            imageBase64: rawImage || undefined,
            mimeType,
            availableCategories,
            hasVehicleInQuery,
            hasRelativeTimeInQuery,
            probeDatabaseCount,
            simulateIncompleteFastDraft,
          })
        : {
            analysis: null,
            meta: {
              mode: 'fallback-deterministic' as const,
              winnerProvider: null,
              winnerModel: null,
              refinedByProvider: null,
              refinedByModel: null,
              refinementReason: 'no_ai_keys_configured',
              providersAttempted: [],
              selectedCategories: [],
              excludedCategories: [],
              generationMode: initialModelExtraction.generationMode,
            },
          };

      let aiAnalysis = orchestratorRes.analysis;
      aiMetaPayload = orchestratorRes.meta;

      // Fallback deterministik lokal bila SEMUA penyedia AI gagal/unreachable
      if (!aiAnalysis) {
        const lowerQ = rawQuery.toLowerCase();
        const isRearLightQuery =
          /\b(lampu\s*(?:rem|stop|belakang)|bohlam\s*(?:rem|stop|belakang)|stop\s*lamp)\b/i.test(
            lowerQ
          ) && !/\b(switch|swit|saklar|soket|socket|kabel|mika)\b/i.test(lowerQ);

        if (isRearLightQuery) {
          aiAnalysis = {
            is_honda_motorcycle_part: true,
            rejection_reason: null,
            official_name: 'BULB TAILLIGHT / LAMPU BELAKANG',
            selected_categories: [
              'Bohlam (Bulb) Depan, Sein & Belakang',
              'Lampu Belakang (Back Light)',
            ].filter((c) => availableCategories.includes(c)),
            exclude_categories: ['Switch'].filter((c) => availableCategories.includes(c)),
            part_family_terms: ['BOHLAM BELAKANG', 'LAMPU BELAKANG', 'BULB TAILLIGHT', 'LIGHT ASSY'],
            required_platforms: initialModelExtraction.targetModelDisplay
              ? [initialModelExtraction.targetModelDisplay]
              : [],
            expected_ahm_codes: ['34906GB6921', '33707K1AN81', '33707K1AN01', '33700K81N01'],
            part_code_prefixes: ['34906', '33707', '33700', '3370A'],
            workshop_advisory: null,
            vehicle_family: initialModelExtraction.vehicleFamily,
            target_cc: initialModelExtraction.targetCc,
            target_year: initialModelExtraction.targetYear,
            generation_mode: initialModelExtraction.generationMode,
            model_hint: initialModelExtraction.targetModelDisplay,
            side_hint: 'rear',
            search_keywords: ['bohlam belakang', 'lampu belakang'],
            guessed_part_codes: [],
            confidence: 0.75,
            correction_note: initialModelExtraction.modelCorrectionNote,
            visual_notes: null,
          };
          aiMetaPayload = {
            ...orchestratorRes.meta,
            mode: 'fallback-deterministic',
            selectedCategories: aiAnalysis.selected_categories,
            excludedCategories: aiAnalysis.exclude_categories,
          };
        } else {
          aiAnalysis = {
            is_honda_motorcycle_part: true,
            rejection_reason: null,
            official_name: deterministicIntent.officialName || rawQuery.toUpperCase(),
            selected_categories: [],
            exclude_categories: [],
            part_family_terms:
              deterministicIntent.partFamilyTerms.length > 0
                ? deterministicIntent.partFamilyTerms
                : [rawQuery.toUpperCase()],
            required_platforms: initialModelExtraction.targetModelDisplay
              ? [initialModelExtraction.targetModelDisplay]
              : [],
            expected_ahm_codes: [],
            part_code_prefixes: deterministicIntent.warehouseCodePrefixes,
            workshop_advisory: null,
            vehicle_family: initialModelExtraction.vehicleFamily,
            target_cc: initialModelExtraction.targetCc,
            target_year: initialModelExtraction.targetYear,
            generation_mode: initialModelExtraction.generationMode,
            model_hint: initialModelExtraction.targetModelDisplay,
            side_hint: sideHint,
            search_keywords:
              deterministicIntent.baseSearchTerms.length > 0
                ? deterministicIntent.baseSearchTerms
                : [rawQuery],
            guessed_part_codes: [],
            confidence: 0.5,
            correction_note: initialModelExtraction.modelCorrectionNote,
            visual_notes: null,
          };
        }
      }

      if (!aiAnalysis.is_honda_motorcycle_part) {
        return jsonResponse(req, {
          isHondaPart: false,
          rejectionTitle: 'Bukan Sparepart Motor Honda',
          rejectionMessage:
            aiAnalysis.rejection_reason ||
            'PaP Asist hanya melayani pencarian suku cadang motor Honda berdasarkan data gudang Menara Agung Padang Panjang dan katalog Honda Cengkareng.',
          results: [],
          aiMeta: aiMetaPayload,
          aiTrace: {
            stage1Winner: orchestratorRes.meta.winnerProvider,
            stage1Refined: orchestratorRes.meta.mode === 'cross-ai-refined',
            stage1Refiner: orchestratorRes.meta.refinedByProvider,
            stage3Winner: null,
            stage3Refined: false,
            stage3Refiner: null,
            latencyMs: Date.now() - requestStartedAt,
          } satisfies AiTraceTelemetry,
        });
      }

      officialName =
        deterministicIntent.officialName ||
        aiAnalysis.official_name ||
        rawQuery.toUpperCase();
      confidence =
        aiAnalysis.confidence >= 0.8 ? 'high' : aiAnalysis.confidence >= 0.5 ? 'medium' : 'low';
      visualNotes = aiAnalysis.visual_notes;
      sideHint = aiAnalysis.side_hint ?? sideHint;
      modelHint =
        aiAnalysis.model_hint ??
        ([aiAnalysis.vehicle_family, aiAnalysis.target_cc ? `${aiAnalysis.target_cc}` : '']
          .filter(Boolean)
          .join(' ') || modelHint);
      aiKeywords = aiAnalysis.search_keywords;

      const resolvedModelInfo = extractTargetModelAndYearFromQuery(
        rawQuery,
        modelHint,
        aiAnalysis.generation_mode
      );
      const effectiveTargetYear = resolvedModelInfo.targetYear ?? aiAnalysis.target_year ?? null;
      const effectiveCorrectionNote = sanitizeCleanIndonesianText(
        resolvedModelInfo.modelCorrectionNote || aiAnalysis.correction_note || null
      );
      const effectiveIntent: DeterministicPartIntent =
        deterministicIntent.partTypeGroup === 'general' &&
        (aiAnalysis.part_family_terms.length > 0 || officialName)
          ? {
              ...deterministicIntent,
              partFamilyTerms: Array.from(
                new Set([...aiAnalysis.part_family_terms, officialName])
              ).slice(0, 8),
              baseSearchTerms:
                aiAnalysis.search_keywords.length > 0
                  ? aiAnalysis.search_keywords.slice(0, 2)
                  : deterministicIntent.baseSearchTerms,
              warehouseCodePrefixes: Array.from(
                new Set([
                  ...deterministicIntent.warehouseCodePrefixes,
                  ...(aiAnalysis.part_code_prefixes ?? []),
                ])
              ),
            }
          : {
              ...deterministicIntent,
              warehouseCodePrefixes: Array.from(
                new Set([
                  ...deterministicIntent.warehouseCodePrefixes,
                  ...(aiAnalysis.part_code_prefixes ?? []),
                ])
              ),
            };

      // Jalankan 3-Stage AHASS Specialist Pipeline (Stage 2 4-Channel High-Recall + Stage 3 AI Reviewer/Critic)
      if (
        resolvedModelInfo.targetModel ||
        aiAnalysis.selected_categories.length > 0 ||
        (aiAnalysis.expected_ahm_codes?.length ?? 0) > 0
      ) {
        const threeStage = await executeThreeStageAhassPipeline({
          supabase,
          rawQuery: rawQuery || officialName,
          officialName,
          intent: effectiveIntent,
          targetModel: resolvedModelInfo.targetModel,
          secondaryTargetModels: resolvedModelInfo.secondaryTargetModels,
          targetModelDisplay: resolvedModelInfo.targetModelDisplay,
          targetYear: effectiveTargetYear,
          targetVariant,
          sideHint,
          analysis: aiAnalysis,
          vehicleFamily: resolvedModelInfo.vehicleFamily || aiAnalysis.vehicle_family,
          generationMode: resolvedModelInfo.generationMode,
          targetGenerationCodes: resolvedModelInfo.targetGenerationCodes,
          targetGenerationYears: resolvedModelInfo.targetGenerationYears,
          simulateIncompleteFastDraft,
        });

        const displayLabel = formatDisplayTranslatedQuery(
          officialName,
          resolvedModelInfo.targetModelDisplay,
          effectiveTargetYear,
          targetVariant,
          resolvedModelInfo.isAllCcInFamily,
          resolvedModelInfo.targetGenerationLabel
        );

        const aiTrace: AiTraceTelemetry = {
          stage1Winner: orchestratorRes.meta.winnerProvider
            ? `${orchestratorRes.meta.winnerProvider}${orchestratorRes.meta.winnerModel ? ` (${orchestratorRes.meta.winnerModel})` : ''}`
            : null,
          stage1Refined: orchestratorRes.meta.mode === 'cross-ai-refined',
          stage1Refiner: orchestratorRes.meta.refinedByProvider
            ? `${orchestratorRes.meta.refinedByProvider}${orchestratorRes.meta.refinedByModel ? ` (${orchestratorRes.meta.refinedByModel})` : ''}`
            : null,
          stage3Winner: threeStage.stage3Winner,
          stage3Refined: threeStage.stage3Refined,
          stage3Refiner: threeStage.stage3Refiner,
          latencyMs: Date.now() - requestStartedAt,
        };

        return jsonResponse(req, {
          isHondaPart: true,
          translatedQuery: displayLabel,
          originalQuery: rawQuery,
          source: 'gemini-free',
          confidence,
          catalogTier: threeStage.catalogTier,
          sourceUrl: threeStage.sourceUrl,
          visualNotes: threeStage.emptyMessage || visualNotes,
          correctionNote: effectiveCorrectionNote,
          workshopAdvisory: threeStage.workshopAdvisory,
          citations: threeStage.citations,
          results: threeStage.results,
          aiTrace,
          aiMeta: {
            ...aiMetaPayload,
            generationMode: resolvedModelInfo.generationMode,
          },
        });
      }

      // Stage 2 (Non-Model Query): Lookup katalog Honda Cengkareng
      const lookupRes = await lookupHondaCengkarengCatalog({
        partCodes: aiAnalysis.guessed_part_codes,
        officialName,
        keywords: aiAnalysis.search_keywords,
        modelHint: null,
        sideHint,
        maxResults: 4,
      });

      catalogCandidates = lookupRes.candidates;
      catalogTier = lookupRes.tierUsed;
      catalogSearchUrl = lookupRes.catalogSearchUrl;

      const extractedCodes = catalogCandidates.flatMap((c) => c.partCodes);
      candidateCodes = Array.from(
        new Set([...extractedCodes, ...aiAnalysis.guessed_part_codes])
      ).slice(0, 6);

      catalogPhotoUrl = catalogCandidates.find((c) => c.photoUrl)?.photoUrl || null;
      sourceUrl = catalogCandidates.find((c) => c.url)?.url || catalogSearchUrl;
      citations = catalogCandidates
        .filter((c) => c.url)
        .map((c) => ({ title: c.title, url: c.url }));

      if (versionedCacheKey && !rawImage && officialName) {
        await supabase.from('catalog_cache').upsert(
          {
            query_normalized: versionedCacheKey,
            official_name: officialName,
            part_codes: candidateCodes,
            catalog_photo_url: catalogPhotoUrl,
            source_url: sourceUrl,
            citations,
            cached_at: new Date().toISOString(),
          },
          { onConflict: 'query_normalized' }
        );
      }
    }

    // Stage 3 (Non-Model Query): Cross-check dengan warehouse_parts
    const normalizedCodes = Array.from(
      new Set(candidateCodes.map(normalizePartCode).filter(Boolean))
    );

    let warehouseMatches: WarehouseRow[] = [];

    if (normalizedCodes.length > 0) {
      const { data: exactRows } = await supabase
        .from('warehouse_parts')
        .select('*')
        .in('part_code', normalizedCodes);

      if (Array.isArray(exactRows) && exactRows.length > 0) {
        warehouseMatches = exactRows as WarehouseRow[];
      }
    }

    if (warehouseMatches.length === 0 && officialName) {
      const { data: nameRows } = await supabase
        .from('warehouse_parts')
        .select('*')
        .ilike('official_name', `%${escapeIlikePattern(officialName)}%`)
        .limit(5);

      if (Array.isArray(nameRows) && nameRows.length > 0) {
        warehouseMatches = nameRows as WarehouseRow[];
      }
    }

    if (warehouseMatches.length === 0 && officialName) {
      const { data: fuzzyRows } = await supabase.rpc('search_warehouse_parts_fuzzy', {
        p_query: officialName,
        p_limit: 5,
      });

      if (Array.isArray(fuzzyRows)) {
        const matched = (fuzzyRows as WarehouseRow[]).filter(
          (r) =>
            typeof r.match_score === 'number' &&
            r.match_score >= 0.48 &&
            hasDistinctiveTokenOverlap(officialName, r.official_name)
        );
        if (matched.length > 0) {
          warehouseMatches = matched;
        }
      }
    }

    let mergedResults: MergedPartResult[] = [];

    if (warehouseMatches.length > 0) {
      const { rows: enrichedMatches, lastCatalogTier } = await enrichWarehouseRowsOnDemand(
        supabase,
        warehouseMatches
      );
      if (lastCatalogTier) catalogTier = lastCatalogTier;
      mergedResults = await mapWarehouseRowsToResults(
        supabase,
        enrichedMatches,
        catalogPhotoUrl,
        sourceUrl || catalogSearchUrl,
        rawQuery
      );
    } else if (catalogCandidates.length > 0) {
      mergedResults = await mapCatalogCandidatesToResults(
        supabase,
        catalogCandidates,
        candidateCodes,
        officialName,
        catalogPhotoUrl,
        sourceUrl || catalogSearchUrl,
        rawQuery
      );
    } else if (officialName) {
      if (source === 'catalog-cache') {
        const cacheLookup = await lookupHondaCengkarengCatalog({
          partCodes: candidateCodes,
          officialName,
          keywords: rawQuery ? [rawQuery] : [],
          modelHint,
          sideHint,
          maxResults: 4,
        });
        catalogTier = cacheLookup.tierUsed;
        catalogSearchUrl = cacheLookup.catalogSearchUrl;

        if (cacheLookup.candidates.length > 0) {
          const freshPhoto =
            cacheLookup.candidates.find((c) => c.photoUrl)?.photoUrl || catalogPhotoUrl;
          const freshUrl =
            cacheLookup.candidates.find((c) => c.url)?.url || cacheLookup.catalogSearchUrl;
          const freshCitations = cacheLookup.candidates
            .filter((c) => c.url)
            .map((c) => ({ title: c.title, url: c.url }));
          const freshCodes = Array.from(
            new Set([...cacheLookup.candidates.flatMap((c) => c.partCodes), ...candidateCodes])
          ).slice(0, 6);

          catalogPhotoUrl = freshPhoto;
          sourceUrl = freshUrl;
          citations = freshCitations;
          candidateCodes = freshCodes;

          if (versionedCacheKey) {
            await supabase
              .from('catalog_cache')
              .update({
                part_codes: freshCodes,
                catalog_photo_url: freshPhoto,
                source_url: freshUrl,
                citations: freshCitations,
              })
              .eq('query_normalized', versionedCacheKey);
          }

          const freshNormCodes = Array.from(
            new Set(freshCodes.map(normalizePartCode).filter(Boolean))
          );
          let freshWarehouseRows: WarehouseRow[] = [];
          if (freshNormCodes.length > 0) {
            const { data: recheckRows } = await supabase
              .from('warehouse_parts')
              .select('*')
              .in('part_code', freshNormCodes);
            if (Array.isArray(recheckRows) && recheckRows.length > 0) {
              freshWarehouseRows = recheckRows as WarehouseRow[];
            }
          }

          if (freshWarehouseRows.length > 0) {
            const { rows: enrichedFresh } = await enrichWarehouseRowsOnDemand(
              supabase,
              freshWarehouseRows
            );
            mergedResults = await mapWarehouseRowsToResults(
              supabase,
              enrichedFresh,
              freshPhoto,
              freshUrl,
              rawQuery
            );
          } else {
            mergedResults = await mapCatalogCandidatesToResults(
              supabase,
              cacheLookup.candidates,
              freshCodes,
              officialName,
              freshPhoto,
              freshUrl,
              rawQuery
            );
          }
        } else if (!sourceUrl) {
          sourceUrl = cacheLookup.catalogSearchUrl;
        }
      }

      if (mergedResults.length === 0 && candidateCodes.length > 0) {
        const fallbackUrl =
          sourceUrl ||
          catalogSearchUrl ||
          buildCatalogSearchUrl(candidateCodes[0] || officialName);
        sourceUrl = fallbackUrl;
        const syntheticCandidates: CengkarengCandidate[] = candidateCodes
          .slice(0, 3)
          .map((code) => ({
            title: officialName,
            partCodes: [code],
            url: fallbackUrl,
            photoUrl: catalogPhotoUrl,
            priceIdr: null,
          }));
        mergedResults = await mapCatalogCandidatesToResults(
          supabase,
          syntheticCandidates,
          candidateCodes.slice(0, 3),
          officialName,
          catalogPhotoUrl,
          fallbackUrl,
          rawQuery
        );
      }
    }

    return jsonResponse(req, {
      isHondaPart: true,
      translatedQuery: officialName || rawQuery.toUpperCase(),
      originalQuery: rawQuery,
      source,
      confidence,
      catalogTier,
      sourceUrl,
      visualNotes,
      citations,
      results: mergedResults,
      aiMeta: aiMetaPayload,
    });
  } catch (err) {
    const status = (err as { status?: number })?.status || 502;
    const retryAfterSeconds =
      (err as { retryAfterSeconds?: number })?.retryAfterSeconds || (status === 429 ? 120 : 30);
    const message =
      err instanceof Error
        ? err.message
        : 'Maaf, layanan AI sedang mengalami gangguan sementara.';
    return jsonResponse(
      req,
      {
        errorType: 'ai_error',
        message,
        retryAfterSeconds,
      },
      status
    );
  }
});
