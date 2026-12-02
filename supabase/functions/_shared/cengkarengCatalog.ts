/**
 * Shared fault-tolerant catalog lookup module for hondacengkareng.com.
 * Used by both `search-part` and `enrich-parts` Edge Functions.
 *
 * Extraction pipeline:
 * - Tier 1: Official public WooCommerce Store API (`/wp-json/wc/store/v1/products`, fallback `/wp-json/wc/store/products`)
 * - Tier 2: Direct HTML product search + JSON-LD & entity-cleaned WooCommerce price parser (with optional 1 detail page fetch)
 * - Honesty rule: Never fabricates or guesses a Rupiah price. Always returns `catalogSearchUrl` for 1-click user verification.
 */

import {
  expandYearTokens,
  extractAhmModelCodeFromText,
  extractCanonicalModelFamiliesFromText,
  extractMiddleAhmCodeFromPartCode,
  HondaCompatibleModel,
} from './hondaModelMap.ts';

export type { HondaCompatibleModel };

const FETCH_TIMEOUT_MS = 8000;
const DETAIL_TIMEOUT_MS = 5000;

const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
};

export type SideHint = 'right' | 'left' | 'front' | 'rear' | null;
export type BrakeOrFeatureVariant =
  | 'ABS'
  | 'CBS'
  | 'ISS'
  | 'STD'
  | 'TOKICO'
  | 'NISSIN'
  | null;

export interface CompatibleDetailItem {
  label: string;
  years: number[];
}

export interface CengkarengCandidate {
  title: string;
  officialName?: string | null;
  categoryName?: string | null;
  allCategoryNames?: string[];
  descriptionText?: string;
  partCodes: string[];
  url: string;
  photoUrl: string | null;
  priceIdr: number | null;
  compatibleModels?: HondaCompatibleModel[];
  substituteCodes?: string[];
  variantTags?: string[];
  variantNotes?: string | null;
}

export interface DiscoveredMotorCatalogItem {
  segment: 'bebek' | 'matic' | 'sport';
  motorName: string;
  modelFamily: string | null;
  modelCodes: string[];
  years: number[];
  catalogUrl: string;
}

export interface CengkarengLookupResult {
  candidates: CengkarengCandidate[];
  tierUsed: 'wc-store-v1' | 'wc-store-legacy' | 'html-jsonld' | 'none';
  httpStatus: number;
  catalogSearchUrl: string;
  queryUsed: string;
}

export interface CengkarengLookupOptions {
  partCodes?: string[];
  officialName?: string;
  keywords?: string[];
  modelHint?: string | null;
  sideHint?: SideHint;
  maxResults?: number;
}

export function normalizePartCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatHondaHyphenCode(code: string): string {
  const norm = normalizePartCode(code);
  const match = norm.match(/^([A-Z0-9]{5})([A-Z0-9]{3})([A-Z0-9]{2,})$/);
  if (!match) return norm;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

export function buildCatalogSearchUrl(term: string): string {
  const clean = term.trim() || 'honda';
  return `https://www.hondacengkareng.com/?s=${encodeURIComponent(clean)}&post_type=product`;
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#82;&#112;/gi, 'Rp')
    .replace(/&#160;|&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#8211;|&#8212;|&ndash;|&mdash;/gi, '-')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isHttpUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed);
}

export function isStrongPartCodeMatch(
  candidate: CengkarengCandidate,
  targetCodes: string[]
): boolean {
  const normalizedTargets = targetCodes.map(normalizePartCode).filter((c) => c.length >= 8);
  if (normalizedTargets.length === 0) return false;

  const candidateCodes = candidate.partCodes.map(normalizePartCode).filter(Boolean);
  for (const target of normalizedTargets) {
    if (candidateCodes.includes(target)) return true;
    const modelPrefix = target.slice(0, 8);
    if (candidateCodes.some((code) => code.length >= 8 && code.startsWith(modelPrefix))) {
      return true;
    }
  }
  return false;
}

export function extractHondaPartCodes(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();

  const hyphenMatches = text.match(/\b[0-9A-Z]{5}-[0-9A-Z]{3}-[0-9A-Z]{2,5}\b/gi) || [];
  for (const m of hyphenMatches) {
    const clean = m.toUpperCase();
    const norm = normalizePartCode(clean);
    if (norm.length >= 10 && !seen.has(norm)) {
      seen.add(norm);
      found.push(clean);
    }
  }

  const compactMatches = text.match(/\b[0-9]{4,5}[A-Z0-9]{5,10}\b/gi) || [];
  for (const m of compactMatches) {
    const clean = m.toUpperCase();
    const norm = normalizePartCode(clean);
    if (norm.length >= 10 && /[A-Z]/.test(norm) && /[0-9]/.test(norm) && !seen.has(norm)) {
      seen.add(norm);
      found.push(formatHondaHyphenCode(norm));
    }
  }

  return found.slice(0, 4);
}

function parsePriceAmount(raw: unknown, minorUnit = 0): number | null {
  if (raw === null || raw === undefined) return null;

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const divisor = minorUnit > 0 ? Math.pow(10, minorUnit) : 1;
    const adjusted = Math.round(raw / divisor);
    return adjusted >= 500 && adjusted <= 50_000_000 ? adjusted : null;
  }

  let text = String(raw).trim();
  if (!text) return null;

  // Saat minorUnit = 0 (mis. JSON-LD "125000.00" atau HTML "125.000,00"), buang 1-2 digit desimal di akhir agar tidak dikali 100.
  if (minorUnit === 0) {
    text = text.replace(/[.,]\d{1,2}$/, '');
  }

  const digits = text.replace(/[^0-9]/g, '');
  if (!digits) return null;
  const rawNum = Number(digits);
  if (!Number.isFinite(rawNum) || rawNum <= 0) return null;

  const divisor = minorUnit > 0 ? Math.pow(10, minorUnit) : 1;
  const adjusted = Math.round(rawNum / divisor);
  if (adjusted >= 500 && adjusted <= 50_000_000) {
    return adjusted;
  }
  return null;
}

function extractIdrPriceFromHtml(html: string): number | null {
  // Prioritaskan harga diskon aktif (<ins>) bila ada
  const insMatch = html.match(/<ins[^>]*>([\s\S]*?)<\/ins>/i);
  if (insMatch?.[1]) {
    const insText = decodeHtmlEntities(insMatch[1]);
    const insPrice = insText.match(/Rp\.?\s*([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]{4,8})/i);
    if (insPrice?.[1]) {
      const parsed = parsePriceAmount(insPrice[1], 0);
      if (parsed !== null) return parsed;
    }
  }

  // Buang harga coret (<del>) agar tidak terbaca sebagai harga aktif
  const htmlWithoutDel = html.replace(/<del[^>]*>[\s\S]*?<\/del>/gi, ' ');

  // WooCommerce modern membungkus angka harga di dalam <bdi><span class="woocommerce-Price-currencySymbol">Rp</span>&nbsp;125.000</bdi>
  const wooBdiMatch = htmlWithoutDel.match(
    /woocommerce-Price-amount[^>]*>\s*<bdi[^>]*>([\s\S]{0,220}?)<\/bdi>/i
  );
  if (wooBdiMatch?.[1]) {
    const wooText = decodeHtmlEntities(wooBdiMatch[1]);
    const wooPrice = wooText.match(/Rp\.?\s*([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]{4,8})/i);
    if (wooPrice?.[1]) {
      const parsed = parsePriceAmount(wooPrice[1], 0);
      if (parsed !== null) return parsed;
    }
  }

  const wooMatch = htmlWithoutDel.match(/woocommerce-Price-amount[^>]*>([\s\S]{0,180}?)<\/span>/i);
  if (wooMatch?.[1]) {
    const wooText = decodeHtmlEntities(wooMatch[1]);
    const wooPrice = wooText.match(/Rp\.?\s*([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]{4,8})/i);
    if (wooPrice?.[1]) {
      const parsed = parsePriceAmount(wooPrice[1], 0);
      if (parsed !== null) return parsed;
    }
  }

  const plain = decodeHtmlEntities(htmlWithoutDel);
  const genericMatches = plain.match(/Rp\.?\s*([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]{4,8})/gi);
  if (genericMatches) {
    for (const raw of genericMatches) {
      const parsed = parsePriceAmount(raw, 0);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

function isChallengeHtml(html: string): boolean {
  const lower = html.toLowerCase();
  return (
    lower.includes('just a moment') ||
    lower.includes('cf-browser-verification') ||
    lower.includes('attention required') ||
    lower.includes('error 403 forbidden')
  );
}

function scoreCandidateRelevance(
  candidate: CengkarengCandidate,
  modelHint: string | null,
  sideHint: SideHint,
  targetCodes: string[]
): number {
  let score = 0;
  const upperTitle = candidate.title.toUpperCase();
  const candidateNormCodes = candidate.partCodes.map(normalizePartCode);

  for (const target of targetCodes) {
    const normTarget = normalizePartCode(target);
    if (!normTarget) continue;
    if (candidateNormCodes.includes(normTarget)) {
      score += 20;
    } else if (
      normTarget.length >= 8 &&
      candidateNormCodes.some((c) => c.startsWith(normTarget.slice(0, 8)))
    ) {
      score += 8;
    }
  }

  if (modelHint) {
    const modelTokens = modelHint
      .toUpperCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2);
    for (const tok of modelTokens) {
      if (upperTitle.includes(tok)) score += 3;
    }
  }

  if (sideHint === 'right') {
    if (/\b(R\.?|RH|KANAN|RIGHT)\b/.test(upperTitle)) score += 5;
    if (/\b(L\.?|LH|KIRI|LEFT)\b/.test(upperTitle)) score -= 3;
  } else if (sideHint === 'left') {
    if (/\b(L\.?|LH|KIRI|LEFT)\b/.test(upperTitle)) score += 5;
    if (/\b(R\.?|RH|KANAN|RIGHT)\b/.test(upperTitle)) score -= 3;
  } else if (sideHint === 'front') {
    if (/\b(FR\.?|FRONT|DEPAN)\b/.test(upperTitle)) score += 4;
    if (/\b(RR\.?|REAR|BELAKANG)\b/.test(upperTitle)) score -= 2;
  } else if (sideHint === 'rear') {
    if (/\b(RR\.?|REAR|BELAKANG)\b/.test(upperTitle)) score += 4;
    if (/\b(FR\.?|FRONT|DEPAN)\b/.test(upperTitle)) score -= 2;
  }

  if (candidate.priceIdr !== null) score += 2;
  if (candidate.photoUrl) score += 1;

  return score;
}

function cleanOfficialNameForSearch(name: string): string {
  return name
    .replace(/[.,()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildSearchTerms(options: CengkarengLookupOptions): {
  exactSkus: string[];
  terms: string[];
} {
  const exactSkus: string[] = [];
  const seenSku = new Set<string>();
  const terms: string[] = [];
  const seenTerm = new Set<string>();

  const pushTerm = (value: string) => {
    const clean = value.trim().replace(/\s+/g, ' ');
    const key = clean.toLowerCase();
    if (clean.length >= 2 && !seenTerm.has(key)) {
      seenTerm.add(key);
      terms.push(clean);
    }
  };

  for (const rawCode of options.partCodes ?? []) {
    const norm = normalizePartCode(rawCode);
    if (norm.length >= 9 && !seenSku.has(norm)) {
      seenSku.add(norm);
      exactSkus.push(norm);
    }
  }

  // 1. Prefix 8-karakter keluarga motor Honda dari SKU utama (mis. 83550K60, 51410K1A)
  const firstSku = exactSkus[0];
  const secondSku = exactSkus[1];
  if (firstSku && firstSku.length >= 8) {
    pushTerm(firstSku.slice(0, 8));
  }

  // 2. Nama resmi bersih tanpa tanda baca (mis. PIPE COMP FR FORK)
  if (options.officialName) {
    const cleanedOfficial = cleanOfficialNameForSearch(options.officialName);
    if (options.modelHint) {
      pushTerm(`${cleanedOfficial} ${options.modelHint}`);
    }
    pushTerm(cleanedOfficial);
  }

  // 3. Keyword bahasa Indonesia + model hint (maks 2 keyword)
  for (const kw of (options.keywords ?? []).slice(0, 2)) {
    pushTerm(kw);
  }

  // 4. Prefix 8-karakter SKU kedua bila berbeda
  if (secondSku && secondSku.length >= 8) {
    pushTerm(secondSku.slice(0, 8));
  }

  // 5. Prefix 5-karakter grup part Honda sebagai fallback terakhir bila semua kosong
  if (firstSku && firstSku.length >= 5) {
    pushTerm(firstSku.slice(0, 5));
  }

  return {
    exactSkus: exactSkus.slice(0, 2),
    terms: terms.slice(0, 6),
  };
}

interface WcStoreProduct {
  id?: number;
  name?: string;
  slug?: string;
  sku?: string;
  permalink?: string;
  description?: string;
  short_description?: string;
  categories?: Array<{ name?: string; slug?: string }>;
  prices?: {
    price?: string | number;
    sale_price?: string | number;
    regular_price?: string | number;
    currency_minor_unit?: number;
  };
  images?: Array<{ src?: string }>;
}

export function parseHondaSubstituteCodes(
  htmlOrText: string,
  selfPartCode = ''
): string[] {
  if (!htmlOrText || !htmlOrText.trim()) return [];
  const normSelf = normalizePartCode(selfPartCode);
  const subSectionMatch = htmlOrText.match(
    /produk\s+ini\s+bisa\s+disubstitusi\s+dengan\s+produk\s*:?\s*([\s\S]{0,2500})/i
  );
  if (!subSectionMatch?.[1]) return [];

  let block = subSectionMatch[1];
  const ulMatch = block.match(/<ul[^>]*>([\s\S]*?)<\/ul>/i);
  if (ulMatch?.[1]) {
    block = ulMatch[1];
  } else {
    const endIdx = block.search(/Nama\s+Resmi\s+Produk|Produk\s+ini\s+bisa\s+digunakan/i);
    if (endIdx !== -1) {
      block = block.slice(0, endIdx);
    }
  }

  const plain = decodeHtmlEntities(block);
  const extracted = new Set<string>();

  // Tangkap kode di dalam tanda kurung seperti (22535K16A40) maupun pola kode part Honda
  const parenCodes = plain.match(/\(([0-9A-Z-]{9,18})\)/gi) || [];
  for (const raw of parenCodes) {
    const norm = normalizePartCode(raw);
    if (norm.length >= 9 && norm !== normSelf) {
      extracted.add(norm);
    }
  }

  for (const code of extractHondaPartCodes(plain)) {
    const norm = normalizePartCode(code);
    if (norm.length >= 9 && norm !== normSelf) {
      extracted.add(norm);
    }
  }

  return Array.from(extracted);
}

const PREFIX_OFFICIAL_NAME_MAP: Record<string, string> = {
  '06455': 'PAD SET, FR BRAKE',
  '45105': 'PAD SET, FR BRAKE',
  '06430': 'SHOE SET, BRAKE',
  '43130': 'SHOE SET, BRAKE',
  '06435': 'PAD SET, RR BRAKE',
  '22535': 'WEIGHT SET CLUTCH',
  '22600': 'WEIGHT SET CLUTCH',
  '22123': 'ROLLER SET, WEIGHT',
  '44711': 'TIRE, FR',
  '42711': 'TIRE, RR',
  '42710': 'TIRE, RR',
  '45530': 'CYLINDER SET MASTER',
  '88210': 'MIRROR COMP, R',
  '88220': 'MIRROR COMP, L',
  '17210': 'ELEMENT COMP, AIR CLEANER',
  '17220': 'ELEMENT COMP, AIR CLEANER',
  '31919': 'PLUG, SPARK',
  '98059': 'PLUG, SPARK',
  '31917': 'PLUG, SPARK',
  '98069': 'PLUG, SPARK',
  '51490': 'SEAL SET, FR FORK',
  '31500': 'BATTERY ASSY',
};

function extractOfficialNameFromSlug(slugOrUrl: string, partCode: string): string | null {
  if (!slugOrUrl) return null;
  let slug = slugOrUrl.trim().toLowerCase();
  const urlMatch = slug.match(/\/produk\/([^/?#]+)/i);
  if (urlMatch?.[1]) {
    slug = urlMatch[1].toLowerCase();
  }
  slug = slug.replace(/^\/+|\/+$/g, '');
  if (!slug) return null;

  const normCode = normalizePartCode(partCode).toLowerCase();
  if (normCode && slug === normCode) return null;

  // Buang kode part di akhir slug (mis. "cylinder-set-master-45530kvy911" -> "cylinder-set-master")
  if (normCode && slug.endsWith(`-${normCode}`)) {
    slug = slug.slice(0, -(normCode.length + 1));
  } else {
    slug = slug.replace(/-[0-9]{4,5}[a-z0-9]{5,10}$/i, '');
  }

  // Buang ekor "-honda-..." bila ada pada slug
  const hondaIdx = slug.indexOf('-honda-');
  if (hondaIdx > 2) {
    slug = slug.slice(0, hondaIdx);
  }

  // Jika slug diawali frasa Indonesia diikuti nama resmi Inggris (mis. "kampas-rem-depan-pad-set-fr-brake")
  const englishSubMatch = slug.match(
    /\b(weight-set-(?:primary-)?clutch|weight-set-prim|pad-set-(?:fr|rr)(?:-brake)?|shoe-set-brake|cylinder-set-(?:fr-)?master|van-belt-drive-kit|belt-drive(?:-kit)?|drive-belt|seal-set-fr-fork|boss-drive-face|muffler-protector|spark-plug|tire-fr|tire-rr|element-comp-air-cleaner|plate-comp-clutch)\b/i
  );
  if (englishSubMatch?.[1]) {
    return englishSubMatch[1].replace(/-/g, ' ').toUpperCase();
  }

  if (!slug || /^[0-9a-z]{9,16}$/i.test(slug)) return null;

  // Gunakan slug jika mengandung istilah part resmi Inggris Honda
  if (
    /\b(set|comp|assy|cylinder|master|clutch|weight|pad|brake|shoe|belt|drive|tire|plug|spark|mirror|seal|fork|filter|element|cleaner|valve|spring|cable|switch|relay|sensor|cover|fender|stay|holder|bracket|shaft|gear|bearing|bush|collar|nut|bolt|screw|washer|gasket|ring|piston|chain|sprocket|oil|coolant)\b/i.test(
      slug.replace(/-/g, ' ')
    )
  ) {
    return slug.replace(/-/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
  }

  return null;
}

export function parseOfficialProductName(
  htmlOrText: string,
  fallbackTitle = '',
  slugOrUrl = '',
  partCode = ''
): string {
  if (htmlOrText) {
    const match = htmlOrText.match(/Nama\s+Resmi\s+Produk\s*:\s*([^<\n\r]{2,90})/i);
    if (match?.[1]) {
      const cleaned = decodeHtmlEntities(match[1])
        .replace(/[\u2013\u2014]/g, '-')
        .trim()
        .toUpperCase();
      if (cleaned.length >= 2) return cleaned;
    }
  }

  const fromSlug = extractOfficialNameFromSlug(slugOrUrl, partCode);
  if (fromSlug) return fromSlug;

  const cleanTitle = decodeHtmlEntities(fallbackTitle)
    .replace(/[\u2013\u2014]/g, '-')
    .trim();

  // Cek nama resmi Inggris di dalam tanda kurung pada judul (mis. "Ban Luar Depan (Tire FR) - Sonic 150R")
  const parenMatches = Array.from(cleanTitle.matchAll(/\(([^()]{3,60})\)/g)).map((m) =>
    m[1].trim()
  );
  for (const p of parenMatches) {
    if (
      /\b(set|comp|assy|cylinder|master|clutch|weight|pad|brake|shoe|belt|drive|tire|plug|spark|mirror|seal|fork|filter|element|cleaner|plate|muffler|protector|battery|shock|absorber|caliper|disk|disc)\b/i.test(
        p
      ) &&
      !/^(tubeless|tube\s*type|irc|fdr|federal|old|new)$/i.test(p)
    ) {
      return p.toUpperCase();
    }
  }

  const normCode = normalizePartCode(partCode);
  const prefix5 = normCode.slice(0, 5);
  if (prefix5 === '23100') {
    if (/\b(kit|roller|set)\b/i.test(cleanTitle) || /(?:BA0|PA0)$/.test(normCode)) {
      return 'BELT DRIVE KIT';
    }
    return 'BELT, DRIVE';
  }
  if (PREFIX_OFFICIAL_NAME_MAP[prefix5]) {
    return PREFIX_OFFICIAL_NAME_MAP[prefix5];
  }

  // Ambil frasa nama part sebelum kata "Honda " bila ada
  const hondaIdx = cleanTitle.indexOf('Honda ');
  if (hondaIdx > 2) {
    const beforeHonda = cleanTitle
      .slice(0, hondaIdx)
      .replace(/[-–—:\s]+$/, '')
      .trim();
    if (beforeHonda.length >= 3) {
      return beforeHonda.toUpperCase();
    }
  }

  return cleanTitle.toUpperCase() || 'HONDA GENUINE PART';
}

export function parseCategoryInfo(
  categories?: Array<{ name?: string; slug?: string }>,
  htmlOrText = ''
): { primaryCategory: string | null; allCategories: string[] } {
  const all: string[] = [];
  const seen = new Set<string>();

  for (const cat of categories ?? []) {
    if (!cat?.name) continue;
    const clean = decodeHtmlEntities(String(cat.name)).trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      all.push(clean);
    }
  }

  if (htmlOrText) {
    const katMatch = htmlOrText.match(/Kategori\s*:\s*([\s\S]{1,220}?)(?:<\/span>|<section|\n|\r)/i);
    if (katMatch?.[1]) {
      const clean = decodeHtmlEntities(katMatch[1]).trim();
      if (clean && !seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        all.push(clean);
      }
    }
  }

  const specific = all.find(
    (c) => !/^suku\s+cadang\s+resmi\s+motor\s+honda$/i.test(c)
  );

  return {
    primaryCategory: specific || all[0] || null,
    allCategories: all,
  };
}

const TOKICO_BRAKE_PAD_CODES = new Set<string>([
  '06455K59A71',
  '06455K56N01',
]);

const NISSIN_BRAKE_PAD_CODES = new Set<string>([
  '06455KVBT01',
  '06455K46N21',
  '06455KVB912',
  '06455K84902',
  '06455K84901',
  '06455KREK02',
  '06455KREK01',
  '06455KWB601',
  '06455KR3404',
  '06455KWC901',
  '06455KPPN02',
  '06455KPPN01',
  '06455KPP901',
  '06455KPP902',
  '06455KYE901',
  '06455KVY911',
  '06435KPP901',
  '06435KPP902',
  '06435KSPB02',
  '06435KSPB01',
  '06435K97N01',
  '06435KREG31',
  '06435KREG32',
]);

export function parseHondaVariantInfo(
  title: string,
  htmlOrText = '',
  partCode = ''
): {
  variantTags: string[];
  variantNotes: string | null;
  globalTitleVariant: 'ABS' | 'CBS' | null;
  perModelVariant: Record<string, 'ABS' | 'CBS' | 'ISS'>;
} {
  const cleanTitle = decodeHtmlEntities(title || '');
  const cleanHtmlText = decodeHtmlEntities(htmlOrText || '');
  const combinedText = `${cleanTitle} ${cleanHtmlText}`;
  const normCode = normalizePartCode(partCode);
  const tags = new Set<string>();
  const perModelVariant: Record<string, 'ABS' | 'CBS' | 'ISS'> = {};

  // Ekstrak tag spesifikasi & merek rem/CVT (TOKICO, NISSIN, STD, KIT)
  if (/\bTOKICO\b/i.test(combinedText) || TOKICO_BRAKE_PAD_CODES.has(normCode)) {
    tags.add('TOKICO');
  }
  if (/\bNISSIN\b/i.test(combinedText) || NISSIN_BRAKE_PAD_CODES.has(normCode)) {
    tags.add('NISSIN');
  }
  if (/\b(?:STD|STANDARD)\b/i.test(combinedText)) tags.add('STD');
  if (
    /\b(?:DRIVE\s*KIT|BELT\s*KIT|V-?BELT\s*KIT)\b/i.test(combinedText) ||
    /\+\s*ROLLER/i.test(combinedText) ||
    (normCode.startsWith('23100') && /(?:BA0|PA0)$/.test(normCode))
  ) {
    tags.add('KIT');
  }

  // Cek apakah varian ABS atau CBS ditulis di awal judul sebelum kata "Honda" (mis. "Kampas Rem Depan ABS Honda ADV 150 / ... / Stylo 160")
  const beforeHonda = cleanTitle.includes('Honda ')
    ? cleanTitle.slice(0, cleanTitle.indexOf('Honda '))
    : '';
  let globalTitleVariant: 'ABS' | 'CBS' | null = null;
  if (/\bABS\b/i.test(beforeHonda) && !/\bCBS\b/i.test(beforeHonda)) {
    globalTitleVariant = 'ABS';
    tags.add('ABS');
  } else if (/\bCBS\b/i.test(beforeHonda) && !/\bABS\b/i.test(beforeHonda)) {
    globalTitleVariant = 'CBS';
    tags.add('CBS');
  }

  // Periksa setiap segmen model yang dipisahkan "/" pada judul
  const afterHonda = cleanTitle.includes('Honda ')
    ? cleanTitle.slice(cleanTitle.indexOf('Honda ') + 6)
    : cleanTitle;
  const segments = afterHonda.split(/\s*\/\s*|\s*,\s*/);

  for (const seg of segments) {
    const fams = extractCanonicalModelFamiliesFromText(seg);
    const hasAbs = /\bABS\b/i.test(seg);
    const hasCbs = /\bCBS\b/i.test(seg);
    const hasIss = /\bISS\b/i.test(seg);

    if (hasAbs) tags.add('ABS');
    if (hasCbs) tags.add('CBS');
    if (hasIss) tags.add('ISS');

    for (const fam of fams) {
      if (globalTitleVariant) {
        perModelVariant[fam] = globalTitleVariant;
      } else if (hasAbs && !hasCbs) {
        perModelVariant[fam] = 'ABS';
      } else if (hasCbs && !hasAbs) {
        perModelVariant[fam] = 'CBS';
      } else if (hasIss) {
        perModelVariant[fam] = 'ISS';
      }
    }
  }

  // Cek catatan khusus di short_description seperti "Produk ini digunakan pada sepeda motor Vario 160 ABS"
  let variantNotes: string | null = null;
  const noteMatch = cleanHtmlText.match(
    /Produk\s+ini\s+digunakan\s+pada\s+(?:sepeda\s+motor\s+)?([^.<\n\r]{3,90})/i
  );
  if (noteMatch?.[1]) {
    variantNotes = `Produk ini digunakan pada ${noteMatch[1].trim()}`;
    const noteFams = extractCanonicalModelFamiliesFromText(noteMatch[1]);
    if (/\bABS\b/i.test(noteMatch[1])) {
      tags.add('ABS');
      for (const fam of noteFams) {
        perModelVariant[fam] = 'ABS';
      }
    } else if (/\bCBS\b/i.test(noteMatch[1])) {
      tags.add('CBS');
      for (const fam of noteFams) {
        perModelVariant[fam] = 'CBS';
      }
    }
  }

  // Aturan kontras varian Stylo 160 / Vario 160 / PCX / ADV pada Kampas Rem Depan:
  // Jika judul memuat Stylo 160 tanpa label ABS global (mis. 06455KVBT01 / 06455K46N21 di mana ABS hanya menempel pada "Vario 160 ABS"),
  // maka untuk Stylo 160 part tersebut adalah varian CBS (Non-ABS)!
  const lowerTitle = cleanTitle.toLowerCase();
  if (
    !globalTitleVariant &&
    /\b(kampas\s*rem|pad\s*set)\b/i.test(lowerTitle) &&
    segments.some((s) => /\bstylo\s*160\b/i.test(s) && !/\babs\b/i.test(s)) &&
    segments.some((s) => /\bvario\s*160\s*abs\b/i.test(s))
  ) {
    perModelVariant['stylo 160'] = 'CBS';
    tags.add('CBS');
  }

  return {
    variantTags: Array.from(tags),
    variantNotes,
    globalTitleVariant,
    perModelVariant,
  };
}

export function getVariantLabelForModel(
  item: {
    title?: string;
    variantTags?: string[];
    variantNotes?: string | null;
    partCode?: string;
  },
  targetModel: string | null,
  targetVariant: BrakeOrFeatureVariant = null
): BrakeOrFeatureVariant {
  const title = item.title || '';
  const notes = item.variantNotes || '';
  const code = item.partCode || '';
  const parsed = parseHondaVariantInfo(title, notes, code);
  const allTags = new Set<string>([...(item.variantTags ?? []), ...parsed.variantTags]);

  if (targetVariant && allTags.has(targetVariant)) {
    return targetVariant;
  }

  if (targetModel) {
    const key = targetModel.trim().toLowerCase();
    if (parsed.perModelVariant[key]) {
      return parsed.perModelVariant[key];
    }
  }

  if (parsed.globalTitleVariant) {
    return parsed.globalTitleVariant;
  }

  if (!targetModel) {
    if (allTags.has('ABS') && !allTags.has('CBS')) return 'ABS';
    if (allTags.has('CBS') && !allTags.has('ABS')) return 'CBS';
    if (allTags.has('ISS')) return 'ISS';
    if (allTags.has('TOKICO') && !allTags.has('NISSIN')) return 'TOKICO';
  }

  return null;
}

export function parseHondaCompatibilityList(
  htmlOrText: string,
  fallbackTitle = '',
  fallbackPartCode = ''
): HondaCompatibleModel[] {
  const results: HondaCompatibleModel[] = [];
  const seenKey = new Set<string>();

  const pushModelEntry = (
    rawLine: string,
    modelFamily: string,
    modelCode: string | null,
    years: number[],
    source: 'catalog_list' | 'title'
  ) => {
    const cleanRaw = rawLine
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/\s+/g, ' ')
      .trim();
    const key = `${modelFamily}::${modelCode || ''}::${years.join(',')}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    results.push({
      raw: cleanRaw,
      modelFamily,
      modelCode,
      years,
      source,
    });
  };

  // 1. Parse blok kompatibilitas eksplisit dari HTML/markdown bila ada ("Produk ini bisa digunakan oleh motor", "Produk ini digunakan pada", "Katalog Honda ...")
  if (htmlOrText && htmlOrText.trim()) {
    const hasExplicitCompatSection =
      /produk\s+ini\s+(?:bisa\s+)?digunakan\s+(?:oleh|pada)/i.test(htmlOrText) ||
      /katalog\s+(?:suku\s+cadang\s+)?honda/i.test(htmlOrText);

    if (hasExplicitCompatSection) {
      let targetBlock = htmlOrText;
      const compatSectionMatch = htmlOrText.match(
        /produk\s+ini\s+(?:bisa\s+)?digunakan\s+(?:oleh|pada)\s+[^:<]*:?\s*([\s\S]{0,6000})/i
      );
      if (compatSectionMatch?.[1]) {
        targetBlock = compatSectionMatch[1];
      }

      const bulletLines: string[] = [];
      const liRegex = /<li[^>]*>([\s\S]*?)<\/li>/gi;
      let liMatch: RegExpExecArray | null;
      while ((liMatch = liRegex.exec(targetBlock)) !== null) {
        const line = decodeHtmlEntities(liMatch[1]);
        if (line.length >= 3 && line.length <= 160 && !/\b(perhatikan|bersihkan|hindari|sebaiknya|selalu\s+periksa|lakukan\s+pemeriksaan)\b/i.test(line)) {
          bulletLines.push(line);
        }
      }

      // Tangkap juga baris "Katalog Honda <Model>" dari halaman detail
      const catalogRegex = /Katalog\s+(?:Suku\s+Cadang\s+)?Honda\s+([^\n\r<"\]]{3,80})/gi;
      let catMatch: RegExpExecArray | null;
      while ((catMatch = catalogRegex.exec(htmlOrText)) !== null) {
        const cleanCat = decodeHtmlEntities(catMatch[1]).trim();
        if (cleanCat.length >= 3) {
          bulletLines.push(cleanCat);
        }
      }

      if (bulletLines.length === 0) {
        const plainLines = targetBlock
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/p>|<\/li>/gi, '\n')
          .split(/\r?\n/);
        for (const rawLine of plainLines) {
          const cleaned = decodeHtmlEntities(rawLine).replace(/^[-*•\s]+/, '').trim();
          if (
            cleaned.length >= 3 &&
            cleaned.length <= 150 &&
            !/\b(perhatikan|bersihkan|hindari|sebaiknya|selalu\s+periksa|lakukan\s+pemeriksaan)\b/i.test(
              cleaned
            )
          ) {
            bulletLines.push(cleaned);
          }
        }
      }

      for (const line of bulletLines) {
        const segments = line.split(/\s*\/\s*/);
        for (const seg of segments) {
          const families = extractCanonicalModelFamiliesFromText(seg);
          if (families.length === 0) continue;
          const modelCode = extractAhmModelCodeFromText(seg);
          const years = expandYearTokens(seg, modelCode);
          for (const fam of families) {
            pushModelEntry(seg, fam, modelCode, years, 'catalog_list');
          }
        }
      }
    }
  }

  // 2. Selalu parse segmen model yang dipisahkan tanda "/", ",", atau "&" pada judul produk
  if (fallbackTitle.trim()) {
    let titleSlice = fallbackTitle.trim();
    const hondaIdx = titleSlice.indexOf('Honda ');
    if (hondaIdx !== -1) {
      titleSlice = titleSlice.slice(hondaIdx + 6);
    } else if (titleSlice.includes(' - ')) {
      titleSlice = titleSlice.slice(titleSlice.indexOf(' - ') + 3);
    }

    const rawSegments = titleSlice.split(/\s*\/\s*|\s*,\s*|\s+&\s+/);
    const partMidCode = fallbackPartCode ? extractMiddleAhmCodeFromPartCode(fallbackPartCode) : null;

    for (const seg of rawSegments) {
      const cleanSeg = seg.trim();
      if (!cleanSeg) continue;
      const segFamilies = extractCanonicalModelFamiliesFromText(cleanSeg);
      if (segFamilies.length === 0) continue;
      const segCode =
        extractAhmModelCodeFromText(cleanSeg) ||
        (rawSegments.length === 1 ? partMidCode : null);
      const segYears = expandYearTokens(cleanSeg, segCode);
      const displaySeg = segCode && segYears.length > 0 && !/\(\d{4}/.test(cleanSeg)
        ? `${cleanSeg} (${segYears[0]}-${segYears[segYears.length - 1]})`
        : cleanSeg;
      for (const fam of segFamilies) {
        pushModelEntry(displaySeg, fam, segCode, segYears, 'title');
      }
    }
  }

  return results;
}

export function cleanCompatibleModelLabel(raw: string): string {
  let clean = decodeHtmlEntities(raw || '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean) return '';

  // Jika berformat "<Nama Part> - <Nama Motor>" (mis. "Paking (Gasket Cylinder Head) - New Vario 150 eSP K59")
  const dashIdx = clean.indexOf(' - ');
  if (
    dashIdx > 2 &&
    /\b(gasket|paking|packing|switch|ban|kampas|seal|vanbelt|van\s*belt|handle|handel|master|kaca|spion|busi|filter|roller|lever|pad|shoe|cylinder)\b/i.test(
      clean.slice(0, dashIdx)
    )
  ) {
    clean = clean.slice(dashIdx + 3).trim();
  }

  // Hapus awalan "Honda " bila ada di label motor
  clean = clean.replace(/^Honda\s+/i, '').trim();

  // Hapus suffix tahun di dalam tanda kurung agar label bersih (mis. "Stylo 160 K3V (2024-2026)" -> "Stylo 160 K3V")
  clean = clean
    .replace(/\s*\(\s*(?:199\d|20[0-2]\d)[^)]*\)/gi, '')
    .replace(/\s+\b(?:199\d|20[0-2]\d)\s*-\s*(?:199\d|20[0-2]\d|sekarang|now|kini|current)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  return clean;
}

export function buildStructuredCompatibilityDetails(
  models: HondaCompatibleModel[],
  allowedTargetModels?: string[] | string | null,
  targetYear?: number | null
): CompatibleDetailItem[] {
  if (!models || models.length === 0) return [];

  const targetList = Array.isArray(allowedTargetModels)
    ? allowedTargetModels.map((m) => m.trim().toLowerCase()).filter(Boolean)
    : typeof allowedTargetModels === 'string' && allowedTargetModels.trim()
      ? [allowedTargetModels.trim().toLowerCase()]
      : [];

  const grouped = new Map<
    string,
    { label: string; years: Set<number>; matchesModel: boolean; matchesYear: boolean }
  >();

  for (const item of models) {
    const label = cleanCompatibleModelLabel(item.raw);
    if (!label) continue;
    const key = label.toLowerCase();
    const famLower = (item.modelFamily || '').trim().toLowerCase();
    const isModelMatch = targetList.length > 0 && targetList.includes(famLower);
    const yearsArr = Array.isArray(item.years)
      ? item.years.filter((y) => Number.isFinite(y))
      : [];
    const isYearMatch =
      isModelMatch &&
      targetYear !== null &&
      targetYear !== undefined &&
      yearsArr.includes(targetYear);

    const existing = grouped.get(key);
    if (existing) {
      for (const y of yearsArr) existing.years.add(y);
      if (isModelMatch) existing.matchesModel = true;
      if (isYearMatch) existing.matchesYear = true;
    } else {
      grouped.set(key, {
        label,
        years: new Set(yearsArr),
        matchesModel: isModelMatch,
        matchesYear: isYearMatch,
      });
    }
  }

  const entries = Array.from(grouped.values());
  entries.sort((a, b) => {
    if (a.matchesYear !== b.matchesYear) return a.matchesYear ? -1 : 1;
    if (a.matchesModel !== b.matchesModel) return a.matchesModel ? -1 : 1;
    const hasYearsA = a.years.size > 0 ? 1 : 0;
    const hasYearsB = b.years.size > 0 ? 1 : 0;
    if (hasYearsA !== hasYearsB) return hasYearsB - hasYearsA;
    return 0;
  });

  return entries.map((e) => ({
    label: e.label,
    years: Array.from(e.years).sort((x, y) => x - y),
  }));
}

export function doesCompatibilityMatch(
  models: HondaCompatibleModel[],
  targetModel: string,
  targetYear: number | null
): boolean {
  if (!targetModel || models.length === 0) return false;
  const normalizedTarget = targetModel.trim().toLowerCase();

  for (const entry of models) {
    if (entry.modelFamily.toLowerCase() !== normalizedTarget) {
      continue;
    }
    if (targetYear !== null) {
      if (entry.years.length > 0 && entry.years.includes(targetYear)) {
        return true;
      }
      continue;
    }
    return true;
  }

  return false;
}

export function formatCompatibilitySummary(
  models: HondaCompatibleModel[],
  targetModel?: string | string[] | null,
  targetYear?: number | null
): string | null {
  if (!models || models.length === 0) return null;

  const targetList = Array.isArray(targetModel)
    ? targetModel.map((m) => m.trim().toLowerCase()).filter(Boolean)
    : typeof targetModel === 'string' && targetModel.trim()
      ? [targetModel.trim().toLowerCase()]
      : [];

  const filtered =
    targetList.length > 0
      ? models.filter((m) => {
          if (!targetList.includes(m.modelFamily.toLowerCase())) return false;
          if (targetYear !== null && targetYear !== undefined && m.years.length > 0) {
            return m.years.includes(targetYear);
          }
          return true;
        })
      : models;

  const listToUse = filtered.length > 0 ? filtered : models;
  const seenRaw = new Set<string>();
  const labels: string[] = [];

  for (const item of listToUse) {
    const clean = item.raw.replace(/[\u2013\u2014]/g, '-').trim();
    if (!clean || seenRaw.has(clean.toLowerCase())) continue;
    seenRaw.add(clean.toLowerCase());
    labels.push(clean);
    if (labels.length >= 3) break;
  }

  return labels.length > 0 ? labels.join(', ') : null;
}

function mapWcStoreProducts(items: WcStoreProduct[]): CengkarengCandidate[] {
  const candidates: CengkarengCandidate[] = [];
  for (const item of items) {
    const title = decodeHtmlEntities(String(item?.name || ''));
    const url = typeof item?.permalink === 'string' ? item.permalink.trim() : '';
    const slug = typeof item?.slug === 'string' ? item.slug.trim() : '';
    if (!title && !url) continue;

    const minorUnit =
      typeof item?.prices?.currency_minor_unit === 'number'
        ? item.prices.currency_minor_unit
        : 0;
    const priceIdr =
      parsePriceAmount(item?.prices?.price, minorUnit) ??
      parsePriceAmount(item?.prices?.sale_price, minorUnit) ??
      parsePriceAmount(item?.prices?.regular_price, minorUnit);

    const rawSku = typeof item?.sku === 'string' ? item.sku.trim() : '';
    const extracted = extractHondaPartCodes(`${rawSku} ${title} ${url}`);
    const partCodes = rawSku
      ? Array.from(new Set([formatHondaHyphenCode(rawSku), ...extracted]))
      : extracted;

    const imgSrc = item?.images?.[0]?.src;
    const photoUrl = typeof imgSrc === 'string' && imgSrc.startsWith('http') ? imgSrc.trim() : null;

    const descHtml = [
      typeof item?.description === 'string' ? item.description : '',
      typeof item?.short_description === 'string' ? item.short_description : '',
    ]
      .filter(Boolean)
      .join('\n');

    const primaryCode = partCodes[0] || rawSku;
    const compatibleModels = parseHondaCompatibilityList(descHtml, title, primaryCode);
    const substituteCodes = parseHondaSubstituteCodes(descHtml, primaryCode);
    const variantInfo = parseHondaVariantInfo(title, descHtml, primaryCode);
    const catInfo = parseCategoryInfo(item?.categories, descHtml);
    const officialName = parseOfficialProductName(
      descHtml,
      title,
      slug || url,
      primaryCode
    );
    const descriptionText = decodeHtmlEntities(descHtml);

    candidates.push({
      title: title || rawSku,
      officialName,
      categoryName: catInfo.primaryCategory,
      allCategoryNames: catInfo.allCategories,
      descriptionText,
      partCodes: partCodes.slice(0, 3),
      url,
      photoUrl,
      priceIdr,
      compatibleModels,
      substituteCodes,
      variantTags: variantInfo.variantTags,
      variantNotes: variantInfo.variantNotes,
    });
  }
  return candidates;
}

async function queryWcStoreApi(
  paramKey: 'sku' | 'search',
  value: string,
  perPage = 5
): Promise<{
  candidates: CengkarengCandidate[];
  tier: 'wc-store-v1' | 'wc-store-legacy' | null;
  status: number;
}> {
  const safePerPage = Math.max(1, Math.min(100, Math.floor(perPage)));
  const endpoints: Array<{ url: string; tier: 'wc-store-v1' | 'wc-store-legacy' }> = [
    {
      url: `https://www.hondacengkareng.com/wp-json/wc/store/v1/products?${paramKey}=${encodeURIComponent(
        value
      )}&per_page=${safePerPage}`,
      tier: 'wc-store-v1',
    },
    {
      url: `https://www.hondacengkareng.com/wp-json/wc/store/products?${paramKey}=${encodeURIComponent(
        value
      )}&per_page=${safePerPage}`,
      tier: 'wc-store-legacy',
    },
  ];

  let lastStatus = 0;

  for (const ep of endpoints) {
    try {
      const res = await fetch(ep.url, {
        method: 'GET',
        headers: {
          ...BROWSER_HEADERS,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });

      lastStatus = res.status;
      if (!res.ok) continue;

      const data = await res.json();
      if (!Array.isArray(data)) continue;

      const mapped = mapWcStoreProducts(data as WcStoreProduct[]);
      if (mapped.length > 0) {
        return { candidates: mapped, tier: ep.tier, status: res.status };
      }
      // Endpoint v1 merespons 200 dengan array kosong -> tidak perlu ulang ke legacy
      return { candidates: [], tier: ep.tier, status: res.status };
    } catch {
      lastStatus = 0;
    }
  }

  return { candidates: [], tier: null, status: lastStatus };
}

function extractCandidatesFromJsonLd(html: string): CengkarengCandidate[] {
  const candidates: CengkarengCandidate[] = [];
  const scriptRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;

  const processNode = (node: Record<string, unknown>) => {
    const typeVal = node['@type'];
    const types = Array.isArray(typeVal) ? typeVal : [typeVal];

    if (types.includes('Product')) {
      const title = decodeHtmlEntities(String(node.name || ''));
      const url = isHttpUrl(node.url) ? node.url.trim() : '';
      const sku = typeof node.sku === 'string' ? node.sku.trim() : '';
      const imageVal = node.image;
      const extractImageUrl = (val: unknown): string | null => {
        if (isHttpUrl(val)) return val.trim();
        if (val && typeof val === 'object' && 'url' in val) {
          const objUrl = (val as { url?: unknown }).url;
          if (isHttpUrl(objUrl)) return objUrl.trim();
        }
        return null;
      };
      const photoUrl = Array.isArray(imageVal)
        ? extractImageUrl(imageVal[0])
        : extractImageUrl(imageVal);
      const offers = node.offers as Record<string, unknown> | Array<Record<string, unknown>> | undefined;
      const firstOffer = Array.isArray(offers) ? offers[0] : offers;
      const priceIdr =
        parsePriceAmount(firstOffer?.price, 0) ??
        parsePriceAmount(firstOffer?.lowPrice, 0);

      if (title || url) {
        const codes = extractHondaPartCodes(`${sku} ${title} ${url}`);
        candidates.push({
          title: title || sku,
          partCodes: sku ? Array.from(new Set([formatHondaHyphenCode(sku), ...codes])) : codes,
          url,
          photoUrl,
          priceIdr,
        });
      }
      return;
    }

    if (types.includes('ItemList') && Array.isArray(node.itemListElement)) {
      for (const el of node.itemListElement as Array<Record<string, unknown>>) {
        const inner = (el.item as Record<string, unknown>) || el;
        if (inner && typeof inner === 'object') {
          processNode(inner);
        }
      }
    }

    if (Array.isArray(node['@graph'])) {
      for (const g of node['@graph'] as Array<Record<string, unknown>>) {
        if (g && typeof g === 'object') processNode(g);
      }
    }
  };

  while ((match = scriptRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object') processNode(item as Record<string, unknown>);
        }
      } else if (parsed && typeof parsed === 'object') {
        processNode(parsed as Record<string, unknown>);
      }
    } catch {
      // Abaikan JSON-LD yang tidak valid
    }
  }

  return candidates;
}

export async function fetchDetailPageMeta(url: string): Promise<{
  priceIdr: number | null;
  photoUrl: string | null;
  partCodes: string[];
  compatibleModels: HondaCompatibleModel[];
  substituteCodes: string[];
  variantTags: string[];
  variantNotes: string | null;
  officialName: string;
  categoryName: string | null;
  title: string;
}> {
  const empty = {
    priceIdr: null,
    photoUrl: null,
    partCodes: [] as string[],
    compatibleModels: [] as HondaCompatibleModel[],
    substituteCodes: [] as string[],
    variantTags: [] as string[],
    variantNotes: null as string | null,
    officialName: '',
    categoryName: null as string | null,
    title: '',
  };

  try {
    let html = '';
    const res = await fetch(url, {
      method: 'GET',
      headers: { ...BROWSER_HEADERS, Accept: 'text/html' },
      signal: AbortSignal.timeout(DETAIL_TIMEOUT_MS),
    }).catch(() => null);

    if (res && res.ok) {
      const text = await res.text();
      if (!isChallengeHtml(text)) {
        html = text;
      }
    }

    // Jika direct HTML diblokir WAF (403), ambil blok .summary via Jina Reader HTML (6 KB, <400ms)
    if (!html) {
      const jinaRes = await fetch(`https://r.jina.ai/${url}`, {
        method: 'GET',
        headers: {
          Accept: 'text/plain',
          'X-Return-Format': 'html',
          'X-Target-Selector': '.summary',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      }).catch(() => null);

      if (jinaRes && jinaRes.ok) {
        html = await jinaRes.text();
      }
    }

    if (!html) return empty;

    const jsonLd = extractCandidatesFromJsonLd(html)[0];
    const ogImg =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)?.[1] ||
      null;
    const h1Title = decodeHtmlEntities(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
    const title = jsonLd?.title || h1Title;
    const skuMatch = decodeHtmlEntities(
      html.match(/<span[^>]*class=["'][^"']*sku[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || ''
    );
    const catMatch = decodeHtmlEntities(
      html.match(/<span[^>]*class=["'][^"']*posted_in[^"']*["'][^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i)?.[1] || ''
    );

    const rawCodes = jsonLd?.partCodes ?? extractHondaPartCodes(`${skuMatch} ${title} ${url}`);
    const partCodes = skuMatch
      ? Array.from(new Set([formatHondaHyphenCode(skuMatch), ...rawCodes]))
      : rawCodes;
    const primaryCode = partCodes[0] || skuMatch || '';

    const compatibleModels = parseHondaCompatibilityList(html, title, primaryCode);
    const substituteCodes = parseHondaSubstituteCodes(html, primaryCode);
    const variantInfo = parseHondaVariantInfo(title, html);
    const officialName = parseOfficialProductName(html, title);

    return {
      priceIdr: jsonLd?.priceIdr ?? extractIdrPriceFromHtml(html),
      photoUrl: jsonLd?.photoUrl ?? (ogImg && ogImg.startsWith('http') ? ogImg.trim() : null),
      partCodes,
      compatibleModels,
      substituteCodes,
      variantTags: variantInfo.variantTags,
      variantNotes: variantInfo.variantNotes,
      officialName,
      categoryName: catMatch || null,
      title,
    };
  } catch {
    return empty;
  }
}

async function queryHtmlSearchFallback(term: string, maxItems = 5): Promise<{
  candidates: CengkarengCandidate[];
  status: number;
}> {
  const url = buildCatalogSearchUrl(term);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { ...BROWSER_HEADERS, Accept: 'text/html' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!res.ok) {
      return { candidates: [], status: res.status };
    }

    const html = await res.text();
    if (isChallengeHtml(html)) {
      return { candidates: [], status: 403 };
    }

    // a. JSON-LD terstruktur terlebih dahulu
    let candidates = extractCandidatesFromJsonLd(html);

    // b. Parsing kartu produk WooCommerce (<li class="product ...">)
    if (candidates.length === 0) {
      const seenUrls = new Set<string>();
      const productBlockRegex = /<li[^>]*class="[^"]*product[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
      let blockMatch: RegExpExecArray | null;

      while ((blockMatch = productBlockRegex.exec(html)) !== null && candidates.length < maxItems) {
        const block = blockMatch[1];
        const linkMatch = block.match(
          /href=["'](https?:\/\/(?:www\.)?hondacengkareng\.com\/(?:produk|product)\/[^"'#?]+)["']/i
        );
        const prodUrl = linkMatch?.[1]?.trim() || '';
        if (!prodUrl || seenUrls.has(prodUrl)) continue;

        const titleRaw =
          block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1] ||
          block.match(/title=["']([^"']+)["']/i)?.[1] ||
          '';
        const title = decodeHtmlEntities(titleRaw);
        if (!title) continue;

        const imgMatch =
          block.match(/data-src=["'](https?:\/\/[^"']+)["']/i)?.[1] ||
          block.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i)?.[1] ||
          null;
        const priceIdr = extractIdrPriceFromHtml(block);

        seenUrls.add(prodUrl);
        candidates.push({
          title,
          partCodes: extractHondaPartCodes(`${title} ${decodeHtmlEntities(block)} ${prodUrl}`),
          url: prodUrl,
          photoUrl: imgMatch,
          priceIdr,
        });
      }
    }

    // 1 follow-up halaman detail produk teratas bila harga atau foto belum ada di listing
    if (candidates.length > 0 && candidates[0].url && (candidates[0].priceIdr === null || !candidates[0].photoUrl)) {
      const detail = await fetchDetailPageMeta(candidates[0].url);
      if (candidates[0].priceIdr === null) candidates[0].priceIdr = detail.priceIdr;
      if (!candidates[0].photoUrl) candidates[0].photoUrl = detail.photoUrl;
      if (candidates[0].partCodes.length === 0 && detail.partCodes.length > 0) {
        candidates[0].partCodes = detail.partCodes;
      }
    }

    return { candidates, status: res.status };
  } catch {
    return { candidates: [], status: 0 };
  }
}

export async function lookupHondaCengkarengCatalog(
  options: CengkarengLookupOptions
): Promise<CengkarengLookupResult> {
  const maxResults = options.maxResults ?? 4;
  const { exactSkus, terms } = buildSearchTerms(options);
  const primarySearchTerm =
    terms[0] || options.officialName || exactSkus[0] || 'honda';
  const catalogSearchUrl = buildCatalogSearchUrl(primarySearchTerm);

  let lastStatus = 0;
  let lastQuery = primarySearchTerm;
  const targetCodes = [...(options.partCodes ?? []), ...exactSkus];

  // Tier 1a: Exact SKU query pada WooCommerce Store API
  for (const sku of exactSkus) {
    lastQuery = sku;
    const res = await queryWcStoreApi('sku', sku);
    lastStatus = res.status;
    if (res.candidates.length > 0 && res.tier) {
      const ranked = [...res.candidates]
        .sort(
          (a, b) =>
            scoreCandidateRelevance(b, options.modelHint ?? null, options.sideHint ?? null, targetCodes) -
            scoreCandidateRelevance(a, options.modelHint ?? null, options.sideHint ?? null, targetCodes)
        )
        .slice(0, maxResults);

      const pricesFound = ranked.filter((c) => c.priceIdr !== null).length;
      console.log(
        '[cengkarengCatalog]',
        JSON.stringify({
          query: sku,
          tierUsed: res.tier,
          httpStatus: res.status,
          productsFound: ranked.length,
          pricesFound,
        })
      );
      return {
        candidates: ranked,
        tierUsed: res.tier,
        httpStatus: res.status,
        catalogSearchUrl: buildCatalogSearchUrl(sku),
        queryUsed: sku,
      };
    }
  }

  // Tier 1b: Multi-term search pada WooCommerce Store API
  for (const term of terms) {
    lastQuery = term;
    const res = await queryWcStoreApi('search', term);
    lastStatus = res.status;
    if (res.candidates.length > 0 && res.tier) {
      const ranked = [...res.candidates]
        .sort(
          (a, b) =>
            scoreCandidateRelevance(b, options.modelHint ?? null, options.sideHint ?? null, targetCodes) -
            scoreCandidateRelevance(a, options.modelHint ?? null, options.sideHint ?? null, targetCodes)
        )
        .slice(0, maxResults);

      const pricesFound = ranked.filter((c) => c.priceIdr !== null).length;
      console.log(
        '[cengkarengCatalog]',
        JSON.stringify({
          query: term,
          tierUsed: res.tier,
          httpStatus: res.status,
          productsFound: ranked.length,
          pricesFound,
        })
      );
      return {
        candidates: ranked,
        tierUsed: res.tier,
        httpStatus: res.status,
        catalogSearchUrl: buildCatalogSearchUrl(term),
        queryUsed: term,
      };
    }
  }

  // Tier 2: Direct HTML search + JSON-LD parser (maks 1 term utama bila Store API non-200 / kosong)
  if (terms[0]) {
    lastQuery = terms[0];
    const htmlRes = await queryHtmlSearchFallback(terms[0]);
    lastStatus = htmlRes.status;
    if (htmlRes.candidates.length > 0) {
      const ranked = [...htmlRes.candidates]
        .sort(
          (a, b) =>
            scoreCandidateRelevance(b, options.modelHint ?? null, options.sideHint ?? null, targetCodes) -
            scoreCandidateRelevance(a, options.modelHint ?? null, options.sideHint ?? null, targetCodes)
        )
        .slice(0, maxResults);

      const pricesFound = ranked.filter((c) => c.priceIdr !== null).length;
      console.log(
        '[cengkarengCatalog]',
        JSON.stringify({
          query: terms[0],
          tierUsed: 'html-jsonld',
          httpStatus: htmlRes.status,
          productsFound: ranked.length,
          pricesFound,
        })
      );
      return {
        candidates: ranked,
        tierUsed: 'html-jsonld',
        httpStatus: htmlRes.status,
        catalogSearchUrl: buildCatalogSearchUrl(terms[0]),
        queryUsed: terms[0],
      };
    }
  }

  console.log(
    '[cengkarengCatalog]',
    JSON.stringify({
      query: lastQuery,
      tierUsed: 'none',
      httpStatus: lastStatus,
      productsFound: 0,
      pricesFound: 0,
    })
  );

  return {
    candidates: [],
    tierUsed: 'none',
    httpStatus: lastStatus,
    catalogSearchUrl,
    queryUsed: lastQuery,
  };
}

async function queryJinaMarkdownFallback(term: string, maxItems = 12): Promise<{
  candidates: CengkarengCandidate[];
  status: number;
}> {
  const targetUrl = buildCatalogSearchUrl(term);
  const jinaUrl = `https://r.jina.ai/${targetUrl}`;
  try {
    const res = await fetch(jinaUrl, {
      method: 'GET',
      headers: {
        Accept: 'text/plain',
        'X-Return-Format': 'markdown',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!res.ok) {
      return { candidates: [], status: res.status };
    }

    const markdown = await res.text();
    const candidates: CengkarengCandidate[] = [];
    const seenUrls = new Set<string>();
    const linkRegex = /\[([^\]]{4,160})\]\((https?:\/\/(?:www\.)?hondacengkareng\.com\/(?:produk|product)\/[^)\s#?]+)\)/gi;
    let match: RegExpExecArray | null;

    while ((match = linkRegex.exec(markdown)) !== null && candidates.length < maxItems) {
      const rawTitle = match[1].replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim();
      const prodUrl = match[2].trim();
      if (!rawTitle || seenUrls.has(prodUrl)) continue;
      seenUrls.add(prodUrl);

      const windowSlice = markdown.slice(Math.max(0, match.index - 220), match.index + 320);
      const imgMatch = windowSlice.match(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/i)?.[1] ?? null;
      const priceMatch = windowSlice.match(/Rp\.?\s*([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]{4,8})/i);
      const priceIdr = priceMatch?.[1] ? parsePriceAmount(priceMatch[1], 0) : null;

      candidates.push({
        title: decodeHtmlEntities(rawTitle),
        partCodes: extractHondaPartCodes(`${rawTitle} ${prodUrl}`),
        url: prodUrl,
        photoUrl: isHttpUrl(imgMatch) ? imgMatch.trim() : null,
        priceIdr,
      });
    }

    return { candidates, status: res.status };
  } catch {
    return { candidates: [], status: 0 };
  }
}

export async function searchCengkarengCatalogTerm(
  term: string,
  perPage = 12
): Promise<{
  candidates: CengkarengCandidate[];
  tierUsed: 'wc-store-v1' | 'wc-store-legacy' | 'html-jsonld' | 'jina-markdown' | 'none';
  httpStatus: number;
}> {
  const cleanTerm = term.trim();
  if (!cleanTerm) {
    return { candidates: [], tierUsed: 'none', httpStatus: 0 };
  }

  // Tier 1: WooCommerce Store API (v1 -> legacy)
  const storeRes = await queryWcStoreApi('search', cleanTerm, perPage);
  if (storeRes.candidates.length > 0 && storeRes.tier) {
    return {
      candidates: storeRes.candidates.slice(0, perPage),
      tierUsed: storeRes.tier,
      httpStatus: storeRes.status,
    };
  }

  // Tier 2: Direct HTML search + JSON-LD / WooCommerce card parser
  const htmlRes = await queryHtmlSearchFallback(cleanTerm, perPage);
  if (htmlRes.candidates.length > 0) {
    return {
      candidates: htmlRes.candidates.slice(0, perPage),
      tierUsed: 'html-jsonld',
      httpStatus: htmlRes.status,
    };
  }

  // Tier 3: Jina Reader markdown fallback
  const jinaRes = await queryJinaMarkdownFallback(cleanTerm, perPage);
  if (jinaRes.candidates.length > 0) {
    return {
      candidates: jinaRes.candidates.slice(0, perPage),
      tierUsed: 'jina-markdown',
      httpStatus: jinaRes.status,
    };
  }

  return {
    candidates: [],
    tierUsed: 'none',
    httpStatus: jinaRes.status || htmlRes.status || storeRes.status,
  };
}

export interface MinimalSupabaseCacheClient {
  from: (table: string) => {
    select: (cols: string) => {
      eq: (col: string, val: string) => {
        gte: (col: string, val: string) => {
          maybeSingle: () => Promise<{ data: Record<string, unknown> | null }>;
        };
      };
    };
    upsert: (
      row: Record<string, unknown>,
      opts?: { onConflict?: string }
    ) => Promise<{ error: unknown }>;
  };
}

const COMPAT_CACHE_TTL_DAYS = 7;

function parseCachedCompatArray(raw: unknown): HondaCompatibleModel[] {
  if (!Array.isArray(raw)) return [];
  const parsed: HondaCompatibleModel[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const rawLine = typeof obj.raw === 'string' ? obj.raw.trim() : '';
    const modelFamily = typeof obj.modelFamily === 'string' ? obj.modelFamily.trim() : '';
    if (!rawLine || !modelFamily) continue;
    const modelCode = typeof obj.modelCode === 'string' ? obj.modelCode.trim() : null;
    const years = Array.isArray(obj.years)
      ? obj.years.filter((y): y is number => typeof y === 'number' && Number.isFinite(y))
      : [];
    parsed.push({
      raw: rawLine,
      modelFamily,
      modelCode,
      years,
    });
  }
  return parsed;
}

export async function fetchProductCompatibilityByUrl(
  url: string,
  // deno-lint-ignore no-explicit-any
  supabase?: any
): Promise<{
  compatibleModels: HondaCompatibleModel[];
  priceIdr: number | null;
  photoUrl: string | null;
  partCodes: string[];
}> {
  const cleanUrl = (url || '').trim();
  if (!isHttpUrl(cleanUrl)) {
    return { compatibleModels: [], priceIdr: null, photoUrl: null, partCodes: [] };
  }

  const cacheKey = `compat:v2:url:${cleanUrl.toLowerCase()}`;
  if (supabase) {
    try {
      const cutoffIso = new Date(
        Date.now() - COMPAT_CACHE_TTL_DAYS * 24 * 60 * 60 * 1000
      ).toISOString();
      const { data: cached } = await supabase
        .from('catalog_cache')
        .select('official_name, part_codes, catalog_photo_url, citations')
        .eq('query_normalized', cacheKey)
        .gte('cached_at', cutoffIso)
        .maybeSingle();

      if (cached) {
        return {
          compatibleModels: parseCachedCompatArray(cached.citations),
          priceIdr: null,
          photoUrl:
            typeof cached.catalog_photo_url === 'string' ? cached.catalog_photo_url : null,
          partCodes: Array.isArray(cached.part_codes)
            ? (cached.part_codes as string[])
            : [],
        };
      }
    } catch {}
  }

  const detail = await fetchDetailPageMeta(cleanUrl);
  if (supabase && detail.compatibleModels.length > 0) {
    try {
      await supabase.from('catalog_cache').upsert(
        {
          query_normalized: cacheKey,
          official_name: detail.title || 'COMPATIBILITY_URL',
          part_codes: detail.partCodes,
          catalog_photo_url: detail.photoUrl,
          source_url: cleanUrl,
          citations: detail.compatibleModels,
          cached_at: new Date().toISOString(),
        },
        { onConflict: 'query_normalized' }
      );
    } catch {}
  }

  return {
    compatibleModels: detail.compatibleModels,
    priceIdr: detail.priceIdr,
    photoUrl: detail.photoUrl,
    partCodes: detail.partCodes,
  };
}

export async function fetchProductCompatibilityByPartCode(
  partCode: string,
  // deno-lint-ignore no-explicit-any
  supabase?: any
): Promise<{
  compatibleModels: HondaCompatibleModel[];
  candidate: CengkarengCandidate | null;
}> {
  const normCode = normalizePartCode(partCode);
  if (normCode.length < 5) {
    return { compatibleModels: [], candidate: null };
  }

  const cacheKey = `compat:v2:code:${normCode}`;
  if (supabase) {
    try {
      const cutoffIso = new Date(
        Date.now() - COMPAT_CACHE_TTL_DAYS * 24 * 60 * 60 * 1000
      ).toISOString();
      const { data: cached } = await supabase
        .from('catalog_cache')
        .select('official_name, part_codes, catalog_photo_url, source_url, citations')
        .eq('query_normalized', cacheKey)
        .gte('cached_at', cutoffIso)
        .maybeSingle();

      if (cached) {
        const models = parseCachedCompatArray(cached.citations);
        const cachedUrl = typeof cached.source_url === 'string' ? cached.source_url : '';
        const cachedTitle = typeof cached.official_name === 'string' ? cached.official_name : '';
        const cachedPhoto =
          typeof cached.catalog_photo_url === 'string' ? cached.catalog_photo_url : null;
        return {
          compatibleModels: models,
          candidate: cachedTitle
            ? {
                title: cachedTitle,
                partCodes: [formatHondaHyphenCode(normCode)],
                url: cachedUrl,
                photoUrl: cachedPhoto,
                priceIdr: null,
                compatibleModels: models,
              }
            : null,
        };
      }
    } catch {}
  }

  // 1. Cek via WooCommerce Store API (sku -> search)
  let foundCandidate: CengkarengCandidate | null = null;
  const skuRes = await queryWcStoreApi('sku', normCode, 3);
  if (skuRes.candidates.length > 0) {
    foundCandidate =
      skuRes.candidates.find((c) => isStrongPartCodeMatch(c, [normCode])) ||
      skuRes.candidates[0];
  } else {
    const searchRes = await queryWcStoreApi('search', normCode, 3);
    if (searchRes.candidates.length > 0) {
      foundCandidate =
        searchRes.candidates.find((c) => isStrongPartCodeMatch(c, [normCode])) ||
        null;
    }
  }

  let compatibleModels = foundCandidate?.compatibleModels ?? [];

  // 2. Jika belum dapat list kompatibilitas dari Store API JSON tetapi ada URL produk, ambil dari halaman detail
  if (compatibleModels.length === 0 && foundCandidate?.url) {
    const detail = await fetchDetailPageMeta(foundCandidate.url);
    compatibleModels = detail.compatibleModels;
    if (foundCandidate.priceIdr === null) foundCandidate.priceIdr = detail.priceIdr;
    if (!foundCandidate.photoUrl) foundCandidate.photoUrl = detail.photoUrl;
    foundCandidate.compatibleModels = compatibleModels;
  }

  // 3. Jika Store API tidak menemukan kandidat, coba HTML search fallback
  if (!foundCandidate) {
    const htmlRes = await queryHtmlSearchFallback(normCode, 3);
    const matched = htmlRes.candidates.find((c) => isStrongPartCodeMatch(c, [normCode]));
    if (matched) {
      foundCandidate = matched;
      if (matched.url) {
        const detail = await fetchDetailPageMeta(matched.url);
        compatibleModels = detail.compatibleModels;
        if (foundCandidate.priceIdr === null) foundCandidate.priceIdr = detail.priceIdr;
        if (!foundCandidate.photoUrl) foundCandidate.photoUrl = detail.photoUrl;
        foundCandidate.compatibleModels = compatibleModels;
      }
    }
  }

  if (supabase && foundCandidate) {
    try {
      await supabase.from('catalog_cache').upsert(
        {
          query_normalized: cacheKey,
          official_name: foundCandidate.title,
          part_codes: foundCandidate.partCodes,
          catalog_photo_url: foundCandidate.photoUrl,
          source_url: foundCandidate.url || buildCatalogSearchUrl(normCode),
          citations: compatibleModels,
          cached_at: new Date().toISOString(),
        },
        { onConflict: 'query_normalized' }
      );
    } catch {}
  }

  return {
    compatibleModels,
    candidate: foundCandidate,
  };
}

async function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchWcStorePage(
  page = 1,
  perPage = 100
): Promise<{
  candidates: CengkarengCandidate[];
  rawCount: number;
  validPartCodeCount: number;
  distinctPartCodes: string[];
  productIds: number[];
  totalPages: number;
  totalProducts: number;
  status: number;
}> {
  const safePage = Math.max(1, Math.floor(page));
  const safePerPage = Math.max(1, Math.min(100, Math.floor(perPage)));
  const url = `https://www.hondacengkareng.com/wp-json/wc/store/v1/products?per_page=${safePerPage}&page=${safePage}`;

  let lastStatus = 0;

  for (let attempt = 0; attempt <= 3; attempt += 1) {
    if (attempt > 0) {
      await sleepMs(600 * Math.pow(2, attempt - 1));
    }
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          ...BROWSER_HEADERS,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12000),
      });

      lastStatus = res.status;

      if (res.status === 429 || res.status >= 500) {
        continue;
      }

      if (!res.ok) {
        return {
          candidates: [],
          rawCount: 0,
          validPartCodeCount: 0,
          distinctPartCodes: [],
          productIds: [],
          totalPages: 0,
          totalProducts: 0,
          status: res.status,
        };
      }

      const totalPages = Number.parseInt(res.headers.get('x-wp-totalpages') || '0', 10) || 0;
      const totalProducts = Number.parseInt(res.headers.get('x-wp-total') || '0', 10) || 0;
      const data = await res.json();
      if (!Array.isArray(data)) {
        return {
          candidates: [],
          rawCount: 0,
          validPartCodeCount: 0,
          distinctPartCodes: [],
          productIds: [],
          totalPages,
          totalProducts,
          status: res.status,
        };
      }

      const typedItems = data as WcStoreProduct[];
      const productIds = typedItems
        .map((it) => (typeof it?.id === 'number' ? it.id : 0))
        .filter((id) => id > 0);
      const candidates = mapWcStoreProducts(typedItems);
      const distinctSet = new Set<string>();
      for (const c of candidates) {
        const code = normalizePartCode(c.partCodes[0] || '');
        if (code.length >= 5) distinctSet.add(code);
      }

      return {
        candidates,
        rawCount: typedItems.length,
        validPartCodeCount: distinctSet.size,
        distinctPartCodes: Array.from(distinctSet),
        productIds,
        totalPages,
        totalProducts,
        status: res.status,
      };
    } catch {
      lastStatus = 0;
    }
  }

  return {
    candidates: [],
    rawCount: 0,
    validPartCodeCount: 0,
    distinctPartCodes: [],
    productIds: [],
    totalPages: 0,
    totalProducts: 0,
    status: lastStatus,
  };
}

export async function fetchWcStoreBySkus(
  skus: string[]
): Promise<CengkarengCandidate[]> {
  const cleanSkus = Array.from(
    new Set(skus.map(normalizePartCode).filter((s) => s.length >= 5))
  );
  if (cleanSkus.length === 0) return [];

  const skuParam = cleanSkus.join(',');
  const url = `https://www.hondacengkareng.com/wp-json/wc/store/v1/products?sku=${encodeURIComponent(
    skuParam
  )}&per_page=100`;

  for (let attempt = 0; attempt <= 3; attempt += 1) {
    if (attempt > 0) {
      await sleepMs(600 * Math.pow(2, attempt - 1));
    }
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          ...BROWSER_HEADERS,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12000),
      });

      if (res.status === 429 || res.status >= 500) {
        continue;
      }
      if (!res.ok) return [];

      const data = await res.json();
      if (!Array.isArray(data)) return [];
      return mapWcStoreProducts(data as WcStoreProduct[]);
    } catch {
      // Lanjut retry pada timeout/error jaringan
    }
  }
  return [];
}

const VERIFIED_MASTER_MOTOR_DIRECTORY_SEED: ReadonlyArray<{
  segment: 'bebek' | 'matic' | 'sport';
  motorName: string;
  modelFamily: string | null;
  modelCodes: string[];
  years: number[];
  slug: string;
}> = [
  // Bebek (#katalog-motor-bebek: 25 models)
  { segment: 'bebek', motorName: 'Honda WIN', modelFamily: null, modelCodes: ['GF6'], years: [1984, 1995, 2005], slug: 'katalog-suku-cadang-honda-win-gf6' },
  { segment: 'bebek', motorName: 'Honda Astrea Grand', modelFamily: null, modelCodes: ['GN5'], years: [1991, 1995, 1998], slug: 'katalog-suku-cadang-honda-astrea-grand' },
  { segment: 'bebek', motorName: 'Honda Karisma', modelFamily: 'supra x 125', modelCodes: ['KPH'], years: [2002, 2003, 2004, 2005], slug: 'katalog-suku-cadang-honda-karisma' },
  { segment: 'bebek', motorName: 'Honda Kirana', modelFamily: null, modelCodes: ['KPW'], years: [2002, 2003, 2004, 2005], slug: 'katalog-suku-cadang-honda-kirana' },
  { segment: 'bebek', motorName: 'Honda Astrea Legenda', modelFamily: null, modelCodes: ['KFV'], years: [2001, 2002, 2003], slug: 'katalog-suku-cadang-honda-astrea-legenda' },
  { segment: 'bebek', motorName: 'Honda Revo 100', modelFamily: 'revo', modelCodes: ['KVR'], years: [2007, 2008, 2009], slug: 'katalog-suku-cadang-honda-revo-100' },
  { segment: 'bebek', motorName: 'Honda Absolute Revo 110 Karbu', modelFamily: 'revo', modelCodes: ['KWW'], years: [2009, 2010, 2011, 2012, 2013, 2014], slug: 'katalog-suku-cadang-honda-revo-110' },
  { segment: 'bebek', motorName: 'Honda Revo AT', modelFamily: 'revo', modelCodes: ['KWZ'], years: [2010, 2011, 2012], slug: 'katalog-suku-cadang-honda-revo-at' },
  { segment: 'bebek', motorName: 'Honda Revo FI', modelFamily: 'revo', modelCodes: ['K03'], years: [2014, 2016, 2018, 2020, 2022, 2024, 2026], slug: 'katalog-suku-cadang-honda-revo-fi-k03' },
  { segment: 'bebek', motorName: 'Honda Supra X 100', modelFamily: 'supra x 125', modelCodes: ['KEV'], years: [1997, 2000, 2002], slug: 'katalog-suku-cadang-honda-supra' },
  { segment: 'bebek', motorName: 'Honda Supra Fit', modelFamily: 'supra x 125', modelCodes: ['KFL'], years: [2003, 2004, 2005], slug: 'katalog-suku-cadang-honda-supra-fit' },
  { segment: 'bebek', motorName: 'Honda Supra Fit New', modelFamily: 'supra x 125', modelCodes: ['KTL'], years: [2006, 2007], slug: 'katalog-suku-cadang-honda-supra-fit-new' },
  { segment: 'bebek', motorName: 'Honda Supra X 125 Karbu', modelFamily: 'supra x 125', modelCodes: ['KPH'], years: [2005, 2006, 2007, 2008, 2009, 2010, 2011, 2012, 2013], slug: 'katalog-suku-cadang-honda-supra-x-125' },
  { segment: 'bebek', motorName: 'Honda Supra X 125 PGM-FI', modelFamily: 'supra x 125', modelCodes: ['KTM', 'KVL'], years: [2005, 2007, 2009, 2011, 2013], slug: 'katalog-suku-cadang-honda-supra-x-125-fi' },
  { segment: 'bebek', motorName: 'Honda Supra X 125 Helm In Karbu', modelFamily: 'supra x 125', modelCodes: ['KYZ'], years: [2011], slug: 'katalog-suku-cadang-honda-supra-x-125-helm-in' },
  { segment: 'bebek', motorName: 'Honda Supra X 125 Helm In FI', modelFamily: 'supra x 125', modelCodes: ['KYZ'], years: [2011, 2012, 2013, 2014, 2015, 2016, 2017, 2018], slug: 'katalog-suku-cadang-honda-supra-x-125-helm-in-fi' },
  { segment: 'bebek', motorName: 'Honda Supra X 125 FI New', modelFamily: 'supra x 125', modelCodes: ['K41'], years: [2014, 2016, 2018, 2020, 2022, 2024, 2026], slug: 'katalog-suku-cadang-honda-supra-x-125-fi-k41' },
  { segment: 'bebek', motorName: 'Honda Supra GTR 150', modelFamily: 'supra gtr 150', modelCodes: ['K56F', 'K56W'], years: [2016, 2018, 2019, 2021, 2023, 2025], slug: 'katalog-suku-cadang-honda-supra-gtr-150' },
  { segment: 'bebek', motorName: 'Honda Blade 110 Karbu', modelFamily: 'blade', modelCodes: ['KWB'], years: [2008, 2009, 2010, 2011], slug: 'katalog-suku-cadang-honda-blade-110' },
  { segment: 'bebek', motorName: 'Honda New Blade 110', modelFamily: 'blade', modelCodes: ['K07'], years: [2011, 2012, 2013], slug: 'katalog-suku-cadang-honda-new-blade-110' },
  { segment: 'bebek', motorName: 'Honda Blade 125 FI', modelFamily: 'blade', modelCodes: ['K47'], years: [2014, 2015, 2016, 2017, 2018], slug: 'katalog-suku-cadang-honda-blade-125-fi' },
  { segment: 'bebek', motorName: 'Honda City Sport 1 (CS1)', modelFamily: null, modelCodes: ['KWC'], years: [2008, 2009, 2010, 2011, 2012, 2013], slug: 'katalog-suku-cadang-honda-cs1' },
  { segment: 'bebek', motorName: 'Honda Super Cub C125', modelFamily: null, modelCodes: ['K0G'], years: [2018, 2020, 2022, 2024], slug: 'katalog-suku-cadang-honda-super-cub-c125' },
  { segment: 'bebek', motorName: 'Honda CT125', modelFamily: null, modelCodes: ['K2E'], years: [2020, 2022, 2024], slug: 'katalog-suku-cadang-honda-ct125' },
  { segment: 'bebek', motorName: 'Honda ST125 Dax', modelFamily: null, modelCodes: ['K2W'], years: [2022, 2023, 2024], slug: 'katalog-suku-cadang-honda-st125-dax' },

  // Matic (#katalog-motor-matic: 30 representative models)
  { segment: 'matic', motorName: 'Honda BeAT Karbu', modelFamily: 'beat', modelCodes: ['KVY'], years: [2008, 2009, 2010, 2011, 2012], slug: 'katalog-suku-cadang-honda-beat-karbu-kvy' },
  { segment: 'matic', motorName: 'Honda BeAT FI', modelFamily: 'beat', modelCodes: ['K25A'], years: [2012, 2013, 2014], slug: 'katalog-suku-cadang-honda-beat-fi-k25' },
  { segment: 'matic', motorName: 'Honda BeAT Sporty eSP', modelFamily: 'beat', modelCodes: ['K25G'], years: [2014, 2015, 2016], slug: 'katalog-suku-cadang-honda-beat-esp-k25g' },
  { segment: 'matic', motorName: 'Honda BeAT POP eSP', modelFamily: 'beat', modelCodes: ['K61'], years: [2014, 2015, 2016, 2017, 2018, 2019], slug: 'katalog-suku-cadang-honda-beat-pop-esp-k61' },
  { segment: 'matic', motorName: 'Honda All New BeAT Sporty eSP', modelFamily: 'beat', modelCodes: ['K81'], years: [2016, 2017, 2018, 2019, 2020], slug: 'katalog-suku-cadang-honda-beat-sporty-esp-k81' },
  { segment: 'matic', motorName: 'Honda BeAT Street eSP', modelFamily: 'beat', modelCodes: ['K81'], years: [2016, 2017, 2018, 2019, 2020], slug: 'katalog-suku-cadang-honda-beat-street-esp-k81' },
  { segment: 'matic', motorName: 'Honda All New BeAT K1A', modelFamily: 'beat', modelCodes: ['K1A'], years: [2020, 2021, 2022, 2023, 2024], slug: 'katalog-suku-cadang-honda-new-beat-k1a' },
  { segment: 'matic', motorName: 'Honda All New BeAT Street K1A', modelFamily: 'beat', modelCodes: ['K1A'], years: [2020, 2021, 2022, 2023, 2024], slug: 'katalog-suku-cadang-honda-new-beat-street-esp-k1a' },
  { segment: 'matic', motorName: 'Honda All New BeAT K1AL', modelFamily: 'beat', modelCodes: ['K1AL'], years: [2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-beat-k1al' },
  { segment: 'matic', motorName: 'Honda Genio', modelFamily: 'genio', modelCodes: ['K0J', 'K0JN'], years: [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-genio' },
  { segment: 'matic', motorName: 'Honda Scoopy Karbu', modelFamily: 'scoopy', modelCodes: ['KYT'], years: [2010, 2011, 2012, 2013], slug: 'katalog-suku-cadang-honda-scoopy-karbu-kyt' },
  { segment: 'matic', motorName: 'Honda Scoopy FI', modelFamily: 'scoopy', modelCodes: ['K16'], years: [2013, 2014, 2015], slug: 'katalog-suku-cadang-honda-scoopy-fi-k16' },
  { segment: 'matic', motorName: 'Honda Scoopy eSP K16G', modelFamily: 'scoopy', modelCodes: ['K16G'], years: [2015, 2016, 2017], slug: 'katalog-suku-cadang-honda-scoopy-esp-k16g' },
  { segment: 'matic', motorName: 'Honda Scoopy eSP K93', modelFamily: 'scoopy', modelCodes: ['K93'], years: [2017, 2018, 2019, 2020], slug: 'katalog-suku-cadang-honda-scoopy-esp-k93' },
  { segment: 'matic', motorName: 'Honda All New Scoopy K2F', modelFamily: 'scoopy', modelCodes: ['K2F', 'K2FP'], years: [2020, 2021, 2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-all-new-scoopy-k2f' },
  { segment: 'matic', motorName: 'Honda Spacy Karbu & FI', modelFamily: 'spacy', modelCodes: ['KZL', 'KZLN'], years: [2011, 2012, 2013, 2014, 2015, 2016, 2017, 2018], slug: 'katalog-suku-cadang-honda-spacy' },
  { segment: 'matic', motorName: 'Honda Vario 110 Karbu & Techno', modelFamily: 'vario 110', modelCodes: ['KVB'], years: [2006, 2007, 2008, 2009, 2010, 2011, 2012, 2013, 2014], slug: 'katalog-suku-cadang-honda-vario-110-karbu' },
  { segment: 'matic', motorName: 'Honda Vario 110 FI & eSP', modelFamily: 'vario 110', modelCodes: ['K46'], years: [2014, 2015, 2016, 2017, 2018, 2019], slug: 'katalog-suku-cadang-honda-vario-110-esp' },
  { segment: 'matic', motorName: 'Honda Vario Techno 125 FI', modelFamily: 'vario 125', modelCodes: ['KZR'], years: [2012, 2013, 2014, 2015], slug: 'katalog-suku-cadang-honda-vario-125-fi-kzr' },
  { segment: 'matic', motorName: 'Honda Vario 125 eSP K60', modelFamily: 'vario 125', modelCodes: ['K60'], years: [2015, 2016, 2017, 2018], slug: 'katalog-suku-cadang-honda-vario-125-esp-k60' },
  { segment: 'matic', motorName: 'Honda Vario 125 eSP K60R', modelFamily: 'vario 125', modelCodes: ['K60R'], years: [2018, 2019, 2020, 2021, 2022], slug: 'katalog-suku-cadang-honda-vario-125-esp-k60r' },
  { segment: 'matic', motorName: 'Honda New Vario 125 K2V', modelFamily: 'vario 125', modelCodes: ['K2V', 'K2VB'], years: [2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-vario-125-k2v' },
  { segment: 'matic', motorName: 'Honda Vario 150 eSP K59', modelFamily: 'vario 150', modelCodes: ['K59'], years: [2015, 2016, 2017, 2018], slug: 'katalog-suku-cadang-honda-vario-150-esp-k59' },
  { segment: 'matic', motorName: 'Honda Vario 150 eSP K59J', modelFamily: 'vario 150', modelCodes: ['K59J'], years: [2018, 2019, 2020, 2021, 2022], slug: 'katalog-suku-cadang-honda-vario-150-esp-k59j' },
  { segment: 'matic', motorName: 'Honda Vario 160 K2S', modelFamily: 'vario 160', modelCodes: ['K2S', 'K2SM'], years: [2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-vario-160-k2s' },
  { segment: 'matic', motorName: 'Honda Stylo 160 K3V', modelFamily: 'stylo 160', modelCodes: ['K3V'], years: [2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-stylo-160' },
  { segment: 'matic', motorName: 'Honda PCX 150 K36 & K97', modelFamily: 'pcx 150', modelCodes: ['K36', 'K97'], years: [2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021], slug: 'katalog-suku-cadang-honda-pcx-150-k97' },
  { segment: 'matic', motorName: 'Honda PCX 160 K1Z', modelFamily: 'pcx 160', modelCodes: ['K1Z', 'K1ZV'], years: [2021, 2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-pcx-160-k1z' },
  { segment: 'matic', motorName: 'Honda ADV 150 K0W', modelFamily: 'adv 150', modelCodes: ['K0W'], years: [2019, 2020, 2021, 2022], slug: 'katalog-suku-cadang-honda-adv-150' },
  { segment: 'matic', motorName: 'Honda ADV 160 K0WL', modelFamily: 'adv 160', modelCodes: ['K1W', 'K0WL'], years: [2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-adv-160' },
  { segment: 'matic', motorName: 'Honda SH150i', modelFamily: 'sh150i', modelCodes: ['K77'], years: [2017, 2018, 2019, 2020, 2021], slug: 'katalog-suku-cadang-honda-sh150i' },
  { segment: 'matic', motorName: 'Honda Forza 250', modelFamily: 'forza', modelCodes: ['K0B', 'K1B'], years: [2018, 2019, 2020, 2021, 2022, 2023, 2024], slug: 'katalog-suku-cadang-honda-forza-250' },

  // Sport (#katalog-motor-sport: 20 representative models)
  { segment: 'sport', motorName: 'Honda Verza 150', modelFamily: 'verza', modelCodes: ['K18'], years: [2013, 2014, 2015, 2016, 2017, 2018], slug: 'katalog-suku-cadang-honda-verza-150' },
  { segment: 'sport', motorName: 'Honda CB150 Verza', modelFamily: 'verza', modelCodes: ['K18H', 'K02'], years: [2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-cb150-verza' },
  { segment: 'sport', motorName: 'Honda CB150R StreetFire Old', modelFamily: 'cb150r', modelCodes: ['K15'], years: [2012, 2013, 2014, 2015], slug: 'katalog-suku-cadang-honda-cb150r-streetfire' },
  { segment: 'sport', motorName: 'Honda All New CB150R StreetFire', modelFamily: 'cb150r', modelCodes: ['K15G', 'K15M', 'K15P'], years: [2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-new-cb150r-streetfire' },
  { segment: 'sport', motorName: 'Honda CB150X', modelFamily: 'cb150x', modelCodes: ['K3B'], years: [2021, 2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-cb150x' },
  { segment: 'sport', motorName: 'Honda CBR 150R CBU', modelFamily: 'cbr150r', modelCodes: ['KPP'], years: [2011, 2012, 2013], slug: 'katalog-suku-cadang-honda-cbr-150r-cbu' },
  { segment: 'sport', motorName: 'Honda CBR 150R K45A', modelFamily: 'cbr150r', modelCodes: ['K45A'], years: [2014, 2015, 2016], slug: 'katalog-suku-cadang-honda-cbr-150r-k45' },
  { segment: 'sport', motorName: 'Honda CBR 150R K45G & K45N', modelFamily: 'cbr150r', modelCodes: ['K45G', 'K45N'], years: [2016, 2017, 2018, 2019, 2020], slug: 'katalog-suku-cadang-honda-all-new-cbr-150r-k45g' },
  { segment: 'sport', motorName: 'Honda All New CBR 150R K45R', modelFamily: 'cbr150r', modelCodes: ['K45R'], years: [2021, 2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-cbr150r-k45r' },
  { segment: 'sport', motorName: 'Honda CBR 250R CBU', modelFamily: 'cbr250rr', modelCodes: ['KYJ'], years: [2011, 2012, 2013, 2014], slug: 'katalog-suku-cadang-honda-cbr-250r' },
  { segment: 'sport', motorName: 'Honda CBR 250RR', modelFamily: 'cbr250rr', modelCodes: ['K64', 'K64J', 'K64N'], years: [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-cbr-250rr' },
  { segment: 'sport', motorName: 'Honda CRF150L', modelFamily: 'crf150l', modelCodes: ['K84'], years: [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-crf150l' },
  { segment: 'sport', motorName: 'Honda CRF250 Rally', modelFamily: null, modelCodes: ['KZZ'], years: [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024], slug: 'katalog-suku-cadang-honda-crf250-rally' },
  { segment: 'sport', motorName: 'Honda Sonic 150R', modelFamily: 'sonic 150r', modelCodes: ['K56A', 'K56R'], years: [2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026], slug: 'katalog-suku-cadang-honda-sonic-150r' },
  { segment: 'sport', motorName: 'Honda Mega Pro Karbu', modelFamily: 'mega pro', modelCodes: ['KEH'], years: [1999, 2002, 2005, 2008], slug: 'katalog-suku-cadang-honda-mega-pro' },
  { segment: 'sport', motorName: 'Honda New Mega Pro Karbu & FI', modelFamily: 'mega pro', modelCodes: ['KYE', 'K48'], years: [2010, 2011, 2012, 2013, 2014, 2015, 2016, 2017], slug: 'katalog-suku-cadang-honda-new-mega-pro' },
  { segment: 'sport', motorName: 'Honda Tiger 2000 & Revolution', modelFamily: 'tiger', modelCodes: ['KGDM', 'KCJ'], years: [1993, 2000, 2006, 2008, 2010, 2012, 2013], slug: 'katalog-suku-cadang-honda-tiger' },
  { segment: 'sport', motorName: 'Honda Monkey', modelFamily: null, modelCodes: ['K0F'], years: [2019, 2021, 2023, 2024], slug: 'katalog-suku-cadang-honda-monkey' },
];

export async function scrapeMasterMotorCatalogDirectory(): Promise<{
  motors: DiscoveredMotorCatalogItem[];
  counts: { bebek: number; matic: number; sport: number; total: number };
}> {
  const targetUrl = 'https://www.hondacengkareng.com/katalog-suku-cadang-motor-honda/';
  const jinaUrl = `https://r.jina.ai/${targetUrl}`;
  const motors: DiscoveredMotorCatalogItem[] = [];

  try {
    const res = await fetch(jinaUrl, {
      method: 'GET',
      headers: {
        Accept: 'text/plain',
        'X-Return-Format': 'html',
      },
      signal: AbortSignal.timeout(10000),
    });

    if (res.ok) {
      const html = await res.text();
      if (!isChallengeHtml(html)) {
        const idxBebek = html.lastIndexOf('katalog-motor-bebek');
        const idxMatic = html.lastIndexOf('katalog-motor-matic');
        const idxSport = html.lastIndexOf('katalog-motor-sport');

        const parseSectionRows = (
          sectionHtml: string,
          segment: 'bebek' | 'matic' | 'sport'
        ) => {
          const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
          let trMatch: RegExpExecArray | null;
          while ((trMatch = trRegex.exec(sectionHtml)) !== null) {
            const rowHtml = trMatch[1];
            const tds = Array.from(rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)).map((m) =>
              m[1].trim()
            );
            if (tds.length < 4) continue;
            const motorName = decodeHtmlEntities(tds[1]);
            if (!motorName || motorName.toLowerCase() === 'tipe motor') continue;

            const linkMatch =
              tds[1].match(/href=["'](https?:\/\/[^"']+)["']/i) ||
              rowHtml.match(
                /href=["'](https?:\/\/(?:www\.)?hondacengkareng\.com\/catalogs\/[^"']+)["']/i
              );
            const catalogUrl = linkMatch?.[1]?.trim() || targetUrl;

            const rawCodesText = decodeHtmlEntities(tds[2]);
            const modelCodes = Array.from(
              new Set(
                (rawCodesText.match(/\b[A-Z0-9]{3,5}\b/gi) || []).map((c) => c.toUpperCase())
              )
            );
            const rawYearsText = decodeHtmlEntities(tds[3]);
            const years = expandYearTokens(rawYearsText, modelCodes[0] || null);
            const families = extractCanonicalModelFamiliesFromText(
              `${motorName} ${rawCodesText}`
            );

            motors.push({
              segment,
              motorName,
              modelFamily: families[0] || null,
              modelCodes,
              years,
              catalogUrl,
            });
          }
        };

        if (idxBebek !== -1 && idxMatic !== -1 && idxSport !== -1) {
          parseSectionRows(html.slice(idxBebek, idxMatic), 'bebek');
          parseSectionRows(html.slice(idxMatic, idxSport), 'matic');
          parseSectionRows(html.slice(idxSport), 'sport');
        } else {
          parseSectionRows(html, 'matic');
        }
      }
    }
  } catch {}

  // Apabila halaman HTML katalog diblokir WAF (403), gunakan direktori katalog terverifikasi (#katalog-motor-bebek, #katalog-motor-matic, #katalog-motor-sport)
  if (motors.length === 0) {
    for (const seed of VERIFIED_MASTER_MOTOR_DIRECTORY_SEED) {
      motors.push({
        segment: seed.segment,
        motorName: seed.motorName,
        modelFamily: seed.modelFamily,
        modelCodes: [...seed.modelCodes],
        years: [...seed.years],
        catalogUrl: `https://www.hondacengkareng.com/catalogs/${seed.slug}/`,
      });
    }
  }

  const bebek = motors.filter((m) => m.segment === 'bebek').length;
  const matic = motors.filter((m) => m.segment === 'matic').length;
  const sport = motors.filter((m) => m.segment === 'sport').length;

  return {
    motors,
    counts: {
      bebek,
      matic,
      sport,
      total: motors.length,
    },
  };
}

export function buildCatalogIndexRow(
  candidate: CengkarengCandidate,
  existingWarehouseOfficialName?: string | null
): Record<string, unknown> | null {
  const rawCode = candidate.partCodes[0] || '';
  const partCode = normalizePartCode(rawCode);
  if (partCode.length < 5) return null;

  const displayPartCode = formatHondaHyphenCode(partCode);
  const title = (candidate.title || displayPartCode).trim();
  const parsedOfficial = (
    candidate.officialName ||
    parseOfficialProductName('', title, candidate.url || '', partCode)
  ).trim();

  const cleanWarehouseOfficial =
    existingWarehouseOfficialName &&
    !existingWarehouseOfficialName.startsWith('Kode Pengganti:')
      ? existingWarehouseOfficialName.trim().toUpperCase()
      : null;

  const officialName =
    parsedOfficial && parsedOfficial.toUpperCase() !== title.toUpperCase()
      ? parsedOfficial
      : cleanWarehouseOfficial || parsedOfficial;

  const productUrl = (
    candidate.url || buildCatalogSearchUrl(partCode)
  ).trim();
  const compatibleModels = candidate.compatibleModels ?? [];
  const substituteCodes = Array.from(
    new Set((candidate.substituteCodes ?? []).map(normalizePartCode).filter((c) => c.length >= 7))
  );
  const variantInfo = parseHondaVariantInfo(
    title,
    `${candidate.variantNotes || ''} ${candidate.descriptionText || ''}`,
    partCode
  );
  const variantTags = Array.from(
    new Set([...(candidate.variantTags ?? []), ...variantInfo.variantTags])
  );
  const variantNotes = candidate.variantNotes ?? variantInfo.variantNotes ?? null;

  const modelSearchParts = compatibleModels.map(
    (m) => `${m.raw} ${m.modelFamily} ${m.modelCode || ''} ${m.years.join(' ')}`
  );

  const searchText = [
    partCode,
    displayPartCode,
    title,
    officialName,
    candidate.categoryName || '',
    (candidate.allCategoryNames ?? []).join(' '),
    candidate.descriptionText || '',
    substituteCodes.join(' '),
    variantTags.join(' '),
    variantNotes || '',
    ...modelSearchParts,
  ]
    .join(' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

  return {
    part_code: partCode,
    display_part_code: displayPartCode,
    title,
    official_name: officialName,
    category_name: candidate.categoryName ?? null,
    price: candidate.priceIdr,
    photo_url: candidate.photoUrl,
    product_url: productUrl,
    compatible_models: compatibleModels,
    substitute_codes: substituteCodes,
    variant_tags: variantTags,
    variant_notes: variantNotes,
    motor_segments: [],
    search_text: searchText,
    scraped_at: new Date().toISOString(),
  };
}

export async function upsertCandidatesToCatalogIndex(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  candidates: CengkarengCandidate[],
  warehouseOfficialNameMap?: Map<string, string>
): Promise<number> {
  if (!supabase || !candidates || candidates.length === 0) return 0;
  const rowsByCode = new Map<string, Record<string, unknown>>();

  for (const c of candidates) {
    const firstCode = normalizePartCode(c.partCodes[0] || '');
    const whOfficial = warehouseOfficialNameMap?.get(firstCode) || null;
    const row = buildCatalogIndexRow(c, whOfficial);
    if (!row) continue;
    const code = String(row.part_code);
    rowsByCode.set(code, row);
  }

  const rows = Array.from(rowsByCode.values());
  if (rows.length === 0) return 0;

  try {
    const { error } = await supabase
      .from('honda_catalog_index')
      .upsert(rows, { onConflict: 'part_code' });
    if (error) return 0;
    return rows.length;
  } catch {
    return 0;
  }
}
