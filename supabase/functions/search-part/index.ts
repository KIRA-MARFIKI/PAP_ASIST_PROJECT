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
} from '../_shared/hondaModelMap.ts';
import {
  assignCatalogDummyRacks,
  classifyHondaPartCategory,
  ItemGroup,
  resolveAccessoryApparelRack,
} from '../_shared/rackRules.ts';

const CACHE_TTL_DAYS = 30;
const MAX_AI_CALLS_PER_MIN_PER_IP = 15;
const IP_WINDOW_MS = 60_000;
const GEMINI_TIMEOUT_MS = 15_000;
const FALLBACK_FREE_MODELS = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
] as const;

const ipHitsMap = new Map<string, number[]>();

interface SearchPartRequest {
  query?: string;
  imageBase64?: string;
  mimeType?: string;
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
  sideHint: SideHint
): boolean {
  const upper = cleanOfficialNameTypos(titleOrOfficialName || '');
  const normCode = normalizePartCode(partCode);
  const prefix5 = normCode.slice(0, 5);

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
    const isFilter =
      prefix5 === '17210' ||
      prefix5 === '17220' ||
      /\b(FILTER\s*UDARA|SARINGAN\s*UDARA|ELEMENT\s*(?:COMP\s*)?AIR\s*CLEANER)\b/.test(upper);
    if (!isFilter) return false;
    const isBoxOrCover = /\b(CASE\s*SUB|COVER\s*SUB|DUCT|TUBE|SEAL|BAUT|BOLT)\b/.test(upper);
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
  isAllCcInFamily = false
): string {
  const cleanName = cleanOfficialNameTypos(officialName || '');
  const qualifiers: string[] = [];
  if (targetModelDisplay) {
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
  } else if (targetModelDisplay && isAllCcInFamily) {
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

async function queryLocalCatalogIndex(
  supabase: SupabaseClient,
  intent: DeterministicPartIntent,
  officialName: string,
  targetVariant: BrakeOrFeatureVariant = null
): Promise<CengkarengCandidate[]> {
  try {
    const orClauses: string[] = [];

    for (const p of intent.warehouseCodePrefixes) {
      orClauses.push(`part_code.ilike.${p}%`);
    }

    const familyTerms = Array.from(
      new Set(
        [
          ...intent.partFamilyTerms,
          ...(officialName ? [cleanOfficialNameTypos(officialName).replace(/[,.-]/g, ' ').trim()] : []),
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

    if (targetVariant === 'TOKICO' || targetVariant === 'NISSIN') {
      const vLower = targetVariant.toLowerCase();
      orClauses.push(`search_text.ilike.%${vLower}%`);
    }

    if (orClauses.length > 0) {
      const { data } = await supabase
        .from('honda_catalog_index')
        .select('*')
        .or(orClauses.join(','))
        .limit(250);
      if (Array.isArray(data) && data.length > 0) {
        return (data as CatalogIndexRow[]).map(mapCatalogIndexRowToCandidate);
      }
    }
  } catch {}
  return [];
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
}): Promise<{
  results: MergedPartResult[];
  catalogTier: CengkarengLookupResult['tierUsed'] | 'jina-markdown' | null;
  sourceUrl: string | null;
  citations: CitationItem[];
}> {
  const { supabase, rawQuery, officialName, intent, targetVariant, sideHint } = params;
  const searchTerms =
    intent.baseSearchTerms.length > 0
      ? intent.baseSearchTerms.slice(0, 2)
      : [officialName];

  // 1. Index-First: Query 22,690 rows in public.honda_catalog_index first
  const indexedCandidates = await queryLocalCatalogIndex(
    supabase,
    intent,
    officialName,
    targetVariant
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
    if (!matchesPartTypeAndPosition(c.title, code, intent, officialName, sideHint)) {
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
    if (matchesPartTypeAndPosition(r.official_name, r.part_code, intent, officialName, sideHint)) {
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

  // Tempatkan HGB5GR di paling bawah bila ada
  const nonHgbWarehouse = warehouseResults.filter((r) => normalizePartCode(r.partCode) !== 'HGB5GR');
  const hgbWarehouse = warehouseResults.filter((r) => normalizePartCode(r.partCode) === 'HGB5GR');

  const combined = [...nonHgbWarehouse, ...catalogResults, ...hgbWarehouse].slice(0, 30);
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
    targetVariant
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

  // 2. Filter tahap awal berdasarkan jenis part & posisi (Depan/Belakang/Kiri/Kanan)
  const typeFilteredCandidates = rawCandidates.filter((c) =>
    matchesPartTypeAndPosition(c.title, c.partCodes[0] || '', intent, officialName, sideHint)
  );

  if (newlyScrapedCandidates.length > 0) {
    await upsertCandidatesToCatalogIndex(supabase, typeFilteredCandidates);
  }

  // 3. Combined Compatibility Verification (compatible_models JSONB + product title check + AHM code)
  const verifiedCatalogCandidates: CengkarengCandidate[] = [];
  const verifiedCatalogByNormCode = new Map<string, CengkarengCandidate>();
  const compatSummaryByCode = new Map<string, string | null>();
  const compatDetailsByCode = new Map<string, CompatibleDetailItem[]>();
  const substitutesByCode = new Map<string, string[]>();
  const variantLabelByCode = new Map<string, BrakeOrFeatureVariant>();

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

    c.compatibleModels = mergedModels;
    verifiedCatalogCandidates.push(c);
    const subs = (c.substituteCodes ?? []).map(normalizePartCode).filter((s) => s.length >= 7);

    for (const rawCode of c.partCodes) {
      const norm = normalizePartCode(rawCode);
      if (norm.length >= 5) {
        if (!verifiedCatalogByNormCode.has(norm)) {
          verifiedCatalogByNormCode.set(norm, c);
        }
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
      matchesPartTypeAndPosition(subCand.title, subCode, intent, officialName, sideHint)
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
      if (!matchesPartTypeAndPosition(revCand.title, revCode, intent, officialName, sideHint)) {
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
        sideHint
      )
    ) {
      return false;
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

  const combinedResults =
    nonHgbWarehouse.length + catalogOnlyResults.length > 0
      ? [...nonHgbWarehouse, ...catalogOnlyResults, ...hgbWarehouse].slice(0, 30)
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

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Metode tidak didukung. Gunakan permintaan POST.' }, 405);
  }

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

  const rawQuery = typeof body.query === 'string' ? body.query.trim() : '';
  const rawImage = typeof body.imageBase64 === 'string' ? stripDataUriPrefix(body.imageBase64) : '';
  const mimeType =
    typeof body.mimeType === 'string' && body.mimeType.trim() ? body.mimeType.trim() : 'image/jpeg';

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

    // 1. Jika pengguna memasukkan kode part persis (>= 8 karakter) tanpa model filter, cek langsung di gudang + katalog indeks lokal
    if (
      normalizedQuery &&
      !rawImage &&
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
        });
      }
    }

    // 2. Jika targetModel sudah terdeteksi dan jenis part sudah dikenali secara deterministik (tanpa gambar), jalankan Verified Model-Locked Pipeline
    if (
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
      });

      const displayLabel = formatDisplayTranslatedQuery(
        deterministicIntent.officialName,
        initialModelExtraction.targetModelDisplay,
        initialModelExtraction.targetYear,
        targetVariant,
        initialModelExtraction.isAllCcInFamily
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
      });
    }

    // 3. Jika kueri kategori part umum tanpa model (mis. "kampas ganda", "kampas rem tokico", "ban depan", "vanbelt"), gabungkan seluruh stok gudang + katalog Honda Cengkareng (hingga 30 hasil)
    if (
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
      });
    }

    // Stage 0a: Zero-Quota Direct Warehouse Lookup untuk kueri non-deterministik tanpa model
    if (normalizedQuery && !rawImage && initialModelExtraction.targetModel === null) {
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
    let source: 'gemini-free' | 'catalog-cache' = 'gemini-free';
    let catalogCandidates: CengkarengCandidate[] = [];
    let catalogTier: CengkarengLookupResult['tierUsed'] | 'jina-markdown' | null = null;
    let catalogSearchUrl: string | null = null;

    const versionedCacheKey = normalizedQuery ? `search:v2:${normalizedQuery}` : '';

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

    // Stage 1: Gemini Free Tier Domain Guardrail + Translation / Vision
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

      if (!geminiApiKey) {
        return jsonResponse(
          req,
          {
            errorType: 'ai_error',
            message: 'GEMINI_API_KEY belum diatur di Supabase Secrets. Hubungi admin sistem.',
            retryAfterSeconds: 30,
          },
          503
        );
      }

      const { output: aiOutput } = await callGeminiFreeTier(
        geminiApiKey,
        preferredModel,
        rawQuery,
        rawImage || undefined,
        mimeType
      );

      if (!aiOutput.is_honda_motorcycle_part) {
        return jsonResponse(req, {
          isHondaPart: false,
          rejectionTitle: 'Bukan Sparepart Motor Honda',
          rejectionMessage:
            aiOutput.rejection_reason ||
            'PaP Asist hanya melayani pencarian suku cadang motor Honda berdasarkan data gudang Menara Agung Padang Panjang dan katalog Honda Cengkareng.',
          results: [],
        });
      }

      officialName =
        deterministicIntent.officialName ||
        aiOutput.official_name ||
        rawQuery.toUpperCase();
      confidence = aiOutput.confidence;
      visualNotes = aiOutput.visual_notes;
      sideHint = aiOutput.side_hint ?? sideHint;
      modelHint =
        aiOutput.model_hint ??
        ([aiOutput.vehicle_family, aiOutput.target_cc ? `${aiOutput.target_cc}` : '']
          .filter(Boolean)
          .join(' ') || modelHint);
      aiKeywords = aiOutput.search_keywords;

      const resolvedModelInfo = extractTargetModelAndYearFromQuery(rawQuery, modelHint);
      const effectiveTargetYear = resolvedModelInfo.targetYear ?? aiOutput.target_year ?? null;
      const effectiveCorrectionNote =
        resolvedModelInfo.modelCorrectionNote || aiOutput.correction_note || null;
      const effectiveIntent: DeterministicPartIntent =
        deterministicIntent.partTypeGroup === 'general' &&
        (aiOutput.part_family_terms?.length || aiOutput.part_context || officialName)
          ? {
              ...deterministicIntent,
              partFamilyTerms: Array.from(
                new Set([
                  ...(aiOutput.part_family_terms ?? []),
                  ...(aiOutput.part_context ? [aiOutput.part_context] : []),
                  officialName,
                ])
              ).slice(0, 5),
            }
          : deterministicIntent;

      // Jika model motor spesifik terdeteksi (baik dari query maupun dari AI model_hint), wajib gunakan Verified Model-Locked Pipeline!
      if (resolvedModelInfo.targetModel && resolvedModelInfo.targetModelDisplay) {
        const verified = await executeModelLockedVerifiedPipeline({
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
          aiKeywords,
        });

        const displayLabel = formatDisplayTranslatedQuery(
          officialName,
          resolvedModelInfo.targetModelDisplay,
          effectiveTargetYear,
          targetVariant,
          resolvedModelInfo.isAllCcInFamily
        );

        return jsonResponse(req, {
          isHondaPart: true,
          translatedQuery: displayLabel,
          originalQuery: rawQuery,
          source: 'gemini-free',
          confidence,
          catalogTier: verified.catalogTier,
          sourceUrl: verified.sourceUrl,
          visualNotes: verified.emptyMessage || visualNotes,
          correctionNote: effectiveCorrectionNote,
          citations: verified.citations,
          results: verified.results,
        });
      }

      // Stage 2 (Non-Model Query): Lookup katalog Honda Cengkareng
      const lookupRes = await lookupHondaCengkarengCatalog({
        partCodes: aiOutput.guessed_part_codes,
        officialName,
        keywords: aiOutput.search_keywords,
        modelHint: null,
        sideHint,
        maxResults: 4,
      });

      catalogCandidates = lookupRes.candidates;
      catalogTier = lookupRes.tierUsed;
      catalogSearchUrl = lookupRes.catalogSearchUrl;

      const extractedCodes = catalogCandidates.flatMap((c) => c.partCodes);
      candidateCodes = Array.from(
        new Set([...extractedCodes, ...aiOutput.guessed_part_codes])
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
