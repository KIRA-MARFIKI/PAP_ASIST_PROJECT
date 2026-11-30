export interface HondaCompatibleModel {
  raw: string;
  modelFamily: string;
  modelCode: string | null;
  years: number[];
  source?: 'catalog_list' | 'title';
}

export interface AhmModelCodeMeta {
  code: string;
  primaryFamily: string;
  compatibleFamilies: string[];
  yearStart: number;
  yearEnd: number;
  isSharedConsumablePrefix?: boolean;
}

const CURRENT_MAX_YEAR = 2026;

export const CANONICAL_MODEL_DISPLAY_LABELS: Record<string, string> = {
  beat: 'BeAT',
  'vario 110': 'Vario 110',
  'vario 125': 'Vario 125',
  'vario 150': 'Vario 150',
  'vario 160': 'Vario 160',
  'stylo 160': 'Stylo 160',
  'pcx 150': 'PCX 150',
  'pcx 160': 'PCX 160',
  scoopy: 'Scoopy',
  genio: 'Genio',
  'adv 150': 'ADV 150',
  'adv 160': 'ADV 160',
  'supra x 125': 'Supra X 125',
  'supra gtr 150': 'Supra GTR 150',
  revo: 'Revo',
  blade: 'Blade',
  cb150r: 'CB150R',
  cb150x: 'CB150X',
  cbr150r: 'CBR150R',
  cbr250rr: 'CBR250RR',
  crf150l: 'CRF150L',
  verza: 'Verza',
  'sonic 150r': 'Sonic 150R',
  'mega pro': 'Mega Pro',
  tiger: 'Tiger',
  spacy: 'Spacy',
  forza: 'Forza',
  sh150i: 'SH150i',
};

export const HONDA_MODEL_CODE_MAP: Record<string, AhmModelCodeMeta> = {
  // BeAT series
  KVY: {
    code: 'KVY',
    primaryFamily: 'beat',
    compatibleFamilies: ['beat', 'spacy'],
    yearStart: 2008,
    yearEnd: 2012,
  },
  K25: {
    code: 'K25',
    primaryFamily: 'beat',
    compatibleFamilies: ['beat'],
    yearStart: 2012,
    yearEnd: 2016,
  },
  K25A: {
    code: 'K25A',
    primaryFamily: 'beat',
    compatibleFamilies: ['beat'],
    yearStart: 2012,
    yearEnd: 2014,
  },
  K25G: {
    code: 'K25G',
    primaryFamily: 'beat',
    compatibleFamilies: ['beat'],
    yearStart: 2014,
    yearEnd: 2016,
  },
  K61: {
    code: 'K61',
    primaryFamily: 'beat',
    compatibleFamilies: ['beat'],
    yearStart: 2014,
    yearEnd: 2019,
  },
  K81: {
    code: 'K81',
    primaryFamily: 'beat',
    compatibleFamilies: ['beat'],
    yearStart: 2016,
    yearEnd: 2020,
  },
  K44: {
    code: 'K44',
    primaryFamily: 'beat',
    compatibleFamilies: ['beat', 'vario 110', 'scoopy'],
    yearStart: 2014,
    yearEnd: 2020,
    isSharedConsumablePrefix: true,
  },
  K1A: {
    code: 'K1A',
    primaryFamily: 'beat',
    compatibleFamilies: ['beat'],
    yearStart: 2020,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K1AL: {
    code: 'K1AL',
    primaryFamily: 'beat',
    compatibleFamilies: ['beat'],
    yearStart: 2024,
    yearEnd: CURRENT_MAX_YEAR,
  },

  // Vario 110 series (KVB / K46 base codes are also used on shared brake/CVT consumables across BeAT/Scoopy/Vario)
  KVB: {
    code: 'KVB',
    primaryFamily: 'vario 110',
    compatibleFamilies: ['vario 110'],
    yearStart: 2006,
    yearEnd: 2014,
    isSharedConsumablePrefix: true,
  },
  K46: {
    code: 'K46',
    primaryFamily: 'vario 110',
    compatibleFamilies: ['vario 110'],
    yearStart: 2014,
    yearEnd: 2019,
    isSharedConsumablePrefix: true,
  },

  // Vario 125 series
  KZR: {
    code: 'KZR',
    primaryFamily: 'vario 125',
    compatibleFamilies: ['vario 125'],
    yearStart: 2012,
    yearEnd: 2015,
  },
  K60: {
    code: 'K60',
    primaryFamily: 'vario 125',
    compatibleFamilies: ['vario 125'],
    yearStart: 2015,
    yearEnd: 2018,
  },
  K60R: {
    code: 'K60R',
    primaryFamily: 'vario 125',
    compatibleFamilies: ['vario 125'],
    yearStart: 2018,
    yearEnd: 2022,
  },
  K2V: {
    code: 'K2V',
    primaryFamily: 'vario 125',
    compatibleFamilies: ['vario 125'],
    yearStart: 2022,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K2VB: {
    code: 'K2VB',
    primaryFamily: 'vario 125',
    compatibleFamilies: ['vario 125'],
    yearStart: 2022,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K35: {
    code: 'K35',
    primaryFamily: 'vario 125',
    compatibleFamilies: ['vario 125'],
    yearStart: 2015,
    yearEnd: CURRENT_MAX_YEAR,
  },

  // Vario 150 series
  K59: {
    code: 'K59',
    primaryFamily: 'vario 150',
    compatibleFamilies: ['vario 150'],
    yearStart: 2015,
    yearEnd: 2018,
    isSharedConsumablePrefix: true,
  },
  K59J: {
    code: 'K59J',
    primaryFamily: 'vario 150',
    compatibleFamilies: ['vario 150'],
    yearStart: 2018,
    yearEnd: 2022,
  },

  // Vario 160 & Stylo 160 (strictly separated)
  K2S: {
    code: 'K2S',
    primaryFamily: 'vario 160',
    compatibleFamilies: ['vario 160'],
    yearStart: 2022,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K2SM: {
    code: 'K2SM',
    primaryFamily: 'vario 160',
    compatibleFamilies: ['vario 160'],
    yearStart: 2022,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K3V: {
    code: 'K3V',
    primaryFamily: 'stylo 160',
    compatibleFamilies: ['stylo 160'],
    yearStart: 2024,
    yearEnd: CURRENT_MAX_YEAR,
  },

  // Scoopy & Genio
  KYT: {
    code: 'KYT',
    primaryFamily: 'scoopy',
    compatibleFamilies: ['scoopy'],
    yearStart: 2010,
    yearEnd: 2013,
  },
  K16: {
    code: 'K16',
    primaryFamily: 'scoopy',
    compatibleFamilies: ['scoopy'],
    yearStart: 2013,
    yearEnd: 2017,
  },
  K93: {
    code: 'K93',
    primaryFamily: 'scoopy',
    compatibleFamilies: ['scoopy'],
    yearStart: 2017,
    yearEnd: 2020,
  },
  K2F: {
    code: 'K2F',
    primaryFamily: 'scoopy',
    compatibleFamilies: ['scoopy'],
    yearStart: 2020,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K0J: {
    code: 'K0J',
    primaryFamily: 'genio',
    compatibleFamilies: ['genio'],
    yearStart: 2019,
    yearEnd: CURRENT_MAX_YEAR,
  },
  KZL: {
    code: 'KZL',
    primaryFamily: 'spacy',
    compatibleFamilies: ['spacy'],
    yearStart: 2011,
    yearEnd: 2018,
    isSharedConsumablePrefix: true,
  },

  // PCX & ADV series
  K36: {
    code: 'K36',
    primaryFamily: 'pcx 150',
    compatibleFamilies: ['pcx 150'],
    yearStart: 2014,
    yearEnd: 2017,
  },
  K97: {
    code: 'K97',
    primaryFamily: 'pcx 150',
    compatibleFamilies: ['pcx 150'],
    yearStart: 2017,
    yearEnd: 2021,
  },
  K1Z: {
    code: 'K1Z',
    primaryFamily: 'pcx 160',
    compatibleFamilies: ['pcx 160'],
    yearStart: 2021,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K0W: {
    code: 'K0W',
    primaryFamily: 'adv 150',
    compatibleFamilies: ['adv 150'],
    yearStart: 2019,
    yearEnd: 2022,
  },
  K1W: {
    code: 'K1W',
    primaryFamily: 'adv 160',
    compatibleFamilies: ['adv 160'],
    yearStart: 2022,
    yearEnd: CURRENT_MAX_YEAR,
  },
  KRE: {
    code: 'KRE',
    primaryFamily: 'pcx 150',
    compatibleFamilies: ['pcx 150', 'pcx 160', 'adv 150', 'adv 160'],
    yearStart: 2014,
    yearEnd: CURRENT_MAX_YEAR,
  },

  // Sport & Cub series (NEVER BeAT / Vario / Scoopy)
  K84: {
    code: 'K84',
    primaryFamily: 'crf150l',
    compatibleFamilies: ['crf150l'],
    yearStart: 2017,
    yearEnd: CURRENT_MAX_YEAR,
  },
  KPP: {
    code: 'KPP',
    primaryFamily: 'cbr150r',
    compatibleFamilies: ['cbr150r', 'cb150r', 'verza'],
    yearStart: 2011,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K45: {
    code: 'K45',
    primaryFamily: 'cbr150r',
    compatibleFamilies: ['cbr150r'],
    yearStart: 2014,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K15: {
    code: 'K15',
    primaryFamily: 'cb150r',
    compatibleFamilies: ['cb150r'],
    yearStart: 2012,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K3B: {
    code: 'K3B',
    primaryFamily: 'cb150x',
    compatibleFamilies: ['cb150x'],
    yearStart: 2021,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K64: {
    code: 'K64',
    primaryFamily: 'cbr250rr',
    compatibleFamilies: ['cbr250rr'],
    yearStart: 2016,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K56: {
    code: 'K56',
    primaryFamily: 'sonic 150r',
    compatibleFamilies: ['sonic 150r', 'supra gtr 150'],
    yearStart: 2015,
    yearEnd: CURRENT_MAX_YEAR,
  },
  KPH: {
    code: 'KPH',
    primaryFamily: 'supra x 125',
    compatibleFamilies: ['supra x 125'],
    yearStart: 2005,
    yearEnd: 2014,
  },
  KTM: {
    code: 'KTM',
    primaryFamily: 'supra x 125',
    compatibleFamilies: ['supra x 125'],
    yearStart: 2005,
    yearEnd: 2014,
  },
  KVL: {
    code: 'KVL',
    primaryFamily: 'supra x 125',
    compatibleFamilies: ['supra x 125'],
    yearStart: 2007,
    yearEnd: 2014,
  },
  K41: {
    code: 'K41',
    primaryFamily: 'supra x 125',
    compatibleFamilies: ['supra x 125'],
    yearStart: 2014,
    yearEnd: CURRENT_MAX_YEAR,
  },
  KWW: {
    code: 'KWW',
    primaryFamily: 'revo',
    compatibleFamilies: ['revo', 'blade'],
    yearStart: 2009,
    yearEnd: CURRENT_MAX_YEAR,
  },
  KWB: {
    code: 'KWB',
    primaryFamily: 'blade',
    compatibleFamilies: ['blade', 'revo'],
    yearStart: 2008,
    yearEnd: 2014,
  },
  K03: {
    code: 'K03',
    primaryFamily: 'revo',
    compatibleFamilies: ['revo'],
    yearStart: 2014,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K18: {
    code: 'K18',
    primaryFamily: 'verza',
    compatibleFamilies: ['verza'],
    yearStart: 2013,
    yearEnd: CURRENT_MAX_YEAR,
  },
  K02: {
    code: 'K02',
    primaryFamily: 'verza',
    compatibleFamilies: ['verza'],
    yearStart: 2018,
    yearEnd: CURRENT_MAX_YEAR,
  },
  KYE: {
    code: 'KYE',
    primaryFamily: 'mega pro',
    compatibleFamilies: ['mega pro'],
    yearStart: 2010,
    yearEnd: 2018,
  },
  K77: {
    code: 'K77',
    primaryFamily: 'sh150i',
    compatibleFamilies: ['sh150i'],
    yearStart: 2017,
    yearEnd: CURRENT_MAX_YEAR,
  },
};

const MODEL_FAMILY_PATTERNS: ReadonlyArray<{ family: string; regex: RegExp }> = [
  { family: 'stylo 160', regex: /\bstylo(?:\s*160)?\b/i },
  { family: 'vario 160', regex: /\bvario\s*160\b/i },
  { family: 'vario 150', regex: /\bvario\s*(?:150|esp\s*150)\b/i },
  { family: 'vario 125', regex: /\bvario\s*(?:125|techno\s*125|esp\s*125)\b/i },
  { family: 'vario 110', regex: /\bvario\s*(?:110|karbu|cw|techno\s*110|fi\b(?!\s*125|\s*150|\s*160)|\besp\b(?!\s*125|\s*150|\s*160))\b/i },
  { family: 'pcx 160', regex: /\bpcx\s*160\b/i },
  { family: 'pcx 150', regex: /\bpcx(?:\s*150)?\b/i },
  { family: 'adv 160', regex: /\badv\s*160\b/i },
  { family: 'adv 150', regex: /\badv(?:\s*150)?\b/i },
  { family: 'beat', regex: /\bbeat(?:\s*(?:fi|esp|street|pop|deluxe|sporty|karbu|cbs|iss))?\b/i },
  { family: 'scoopy', regex: /\bscoopy(?:\s*(?:fi|esp|prestige|stylish|karbu))?\b/i },
  { family: 'genio', regex: /\bgenio\b/i },
  { family: 'supra gtr 150', regex: /\b(?:supra\s*gtr(?:\s*150)?|gtr\s*150)\b/i },
  { family: 'supra x 125', regex: /\bsupra(?:\s*x)?(?:\s*125|\s*fi|\s*helm\s*in)?\b/i },
  { family: 'crf150l', regex: /\bcrf\s*(?:150\s*l|150)?\b/i },
  { family: 'cbr250rr', regex: /\bcbr\s*250(?:\s*rr|r)?\b/i },
  { family: 'cbr150r', regex: /\bcbr(?:\s*150\s*r|\s*150)?\b/i },
  { family: 'cb150x', regex: /\bcb\s*150\s*x\b/i },
  { family: 'verza', regex: /\b(?:cb\s*150\s*verza|verza(?:\s*150)?)\b/i },
  { family: 'cb150r', regex: /\bcb\s*150(?:\s*r|\s*streetfire)?\b/i },
  { family: 'sonic 150r', regex: /\bsonic(?:\s*150\s*r|\s*150)?\b/i },
  { family: 'revo', regex: /\brevo(?:\s*(?:fi|x|fit|absolute|110))?\b/i },
  { family: 'blade', regex: /\bblade(?:\s*(?:110|125|fi))?\b/i },
  { family: 'mega pro', regex: /\bmega\s*pro\b/i },
  { family: 'tiger', regex: /\btiger\b/i },
  { family: 'spacy', regex: /\bspacy\b/i },
  { family: 'forza', regex: /\bforza(?:\s*250)?\b/i },
  { family: 'sh150i', regex: /\bsh\s*150(?:i)?\b/i },
];

export function extractCanonicalModelFamiliesFromText(text: string): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const found: string[] = [];

  for (const entry of MODEL_FAMILY_PATTERNS) {
    if (entry.regex.test(cleaned)) {
      if (
        entry.family === 'pcx 150' &&
        found.includes('pcx 160') &&
        !/\bpcx\s*150\b/i.test(cleaned)
      ) {
        continue;
      }
      if (
        entry.family === 'adv 150' &&
        found.includes('adv 160') &&
        !/\badv\s*150\b/i.test(cleaned)
      ) {
        continue;
      }
      if (
        entry.family === 'supra x 125' &&
        found.includes('supra gtr 150') &&
        !/\bsupra\s*x\b/i.test(cleaned)
      ) {
        continue;
      }
      if (
        entry.family === 'cb150r' &&
        found.includes('verza') &&
        !/\bcb\s*150\s*(?:r|streetfire)\b/i.test(cleaned)
      ) {
        continue;
      }
      found.push(entry.family);
    }
  }

  // Fallback jika hanya menulis "Vario" tanpa angka cc tetapi ada kode KZR/K60/K2V/K59/K2S/KVB/K46
  if (
    found.length === 0 &&
    /\bvario\b/i.test(cleaned)
  ) {
    if (/\b(KZR|K60R?|K2V)\b/i.test(cleaned)) found.push('vario 125');
    else if (/\b(K59J?)\b/i.test(cleaned)) found.push('vario 150');
    else if (/\bK2S\b/i.test(cleaned)) found.push('vario 160');
    else if (/\b(KVB|K46)\b/i.test(cleaned)) found.push('vario 110');
  }

  return Array.from(new Set(found));
}

export function extractTargetModelAndYearFromQuery(
  rawQuery: string,
  aiModelHint?: string | null
): {
  targetModel: string | null;
  secondaryTargetModels: string[];
  targetModelDisplay: string | null;
  targetYear: number | null;
  modelCorrectionNote: string | null;
} {
  let targetYear: number | null = null;
  const yearMatch =
    rawQuery.match(/\b(?:tahun|thn|th)\s*(199\d|20[0-2]\d)\b/i) ||
    rawQuery.match(/\b(200\d|201\d|202[0-6])\b/);
  if (yearMatch?.[1]) {
    const parsedYear = Number.parseInt(yearMatch[1], 10);
    if (parsedYear >= 1995 && parsedYear <= CURRENT_MAX_YEAR) {
      targetYear = parsedYear;
    }
  }

  // Deteksi tipe/kubikasi motor yang tidak ada di lini resmi Honda Indonesia (mis. "CB 160" / "cb 160cc")
  const lowerRaw = rawQuery.trim().toLowerCase();
  if (/\bcbr?\s*160(?:\s*cc|\s*r|\s*x)?\b/i.test(lowerRaw)) {
    return {
      targetModel: 'cb150r',
      secondaryTargetModels: ['cb150x'],
      targetModelDisplay: 'CB150R / CB150X',
      targetYear,
      modelCorrectionNote:
        'Tipe CB 160 tidak tersedia di lini Honda Indonesia. Menampilkan hasil untuk CB150R dan CB150X.',
    };
  }
  if (/\bbeat\s*(?:125|150|160)(?:\s*cc)?\b/i.test(lowerRaw)) {
    return {
      targetModel: 'beat',
      secondaryTargetModels: [],
      targetModelDisplay: 'BeAT',
      targetYear,
      modelCorrectionNote:
        'Tipe Honda BeAT di Indonesia hanya tersedia dalam mesin 110cc. Menampilkan hasil untuk Honda BeAT.',
    };
  }
  if (/\bscoopy\s*(?:125|150|160)(?:\s*cc)?\b/i.test(lowerRaw)) {
    return {
      targetModel: 'scoopy',
      secondaryTargetModels: [],
      targetModelDisplay: 'Scoopy',
      targetYear,
      modelCorrectionNote:
        'Tipe Honda Scoopy di Indonesia hanya tersedia dalam mesin 110cc. Menampilkan hasil untuk Honda Scoopy.',
    };
  }
  if (/\bgenio\s*(?:125|150|160)(?:\s*cc)?\b/i.test(lowerRaw)) {
    return {
      targetModel: 'genio',
      secondaryTargetModels: [],
      targetModelDisplay: 'Genio',
      targetYear,
      modelCorrectionNote:
        'Tipe Honda Genio di Indonesia hanya tersedia dalam mesin 110cc. Menampilkan hasil untuk Honda Genio.',
    };
  }
  if (/\bstylo\s*(?:110|125|150)(?:\s*cc)?\b/i.test(lowerRaw)) {
    return {
      targetModel: 'stylo 160',
      secondaryTargetModels: [],
      targetModelDisplay: 'Stylo 160',
      targetYear,
      modelCorrectionNote:
        'Tipe Honda Stylo di Indonesia hanya tersedia dalam mesin 160cc. Menampilkan hasil untuk Honda Stylo 160.',
    };
  }

  const rawFamilies = extractCanonicalModelFamiliesFromText(rawQuery);
  const hintFamilies = aiModelHint ? extractCanonicalModelFamiliesFromText(aiModelHint) : [];
  const targetModel = rawFamilies[0] || hintFamilies[0] || null;
  const secondaryTargetModels = rawFamilies.length > 1 ? rawFamilies.slice(1) : [];

  const targetModelDisplay = targetModel
    ? CANONICAL_MODEL_DISPLAY_LABELS[targetModel] || targetModel.toUpperCase()
    : null;

  return {
    targetModel,
    secondaryTargetModels,
    targetModelDisplay,
    targetYear,
    modelCorrectionNote: null,
  };
}

export function extractAhmModelCodeFromText(text: string): string | null {
  const match = text.toUpperCase().match(/\b(K[0-9A-Z]{2,3})\b/);
  if (match?.[1]) {
    const candidate = match[1];
    if (HONDA_MODEL_CODE_MAP[candidate]) return candidate;
    const base3 = candidate.slice(0, 3);
    if (HONDA_MODEL_CODE_MAP[base3]) return candidate;
    return candidate;
  }

  // Infer kode AHM generasional dari penamaan sub-model eksplisit pada judul
  const lower = text.toLowerCase();
  if (/\bbeat\s*karbu\b/.test(lower)) return 'KVY';
  if (/\bbeat\s*pop\b/.test(lower)) return 'K61';
  if (/\bbeat\s*fi\b/.test(lower) && !/\besp\b/.test(lower)) return 'K25';
  if (/\bscoopy\s*karbu\b/.test(lower)) return 'KYT';
  if (/\bscoopy\s*fi\b/.test(lower) && !/\besp\b/.test(lower)) return 'K16';
  if (/\bvario\s*(?:110\s*)?karbu\b/.test(lower)) return 'KVB';
  if (/\bvario\s*110\s*(?:fi|esp)\b/.test(lower)) return 'K46';
  if (/\bspacy\s*(?:karbu|fi)\b/.test(lower)) return 'KZL';
  if (/\bvario\s*160\b/.test(lower)) return 'K2S';
  if (/\bstylo(?:\s*160)?\b/.test(lower)) return 'K3V';
  if (/\badv\s*150\b/.test(lower)) return 'K0W';
  if (/\badv\s*160\b/.test(lower)) return 'K1W';
  if (/\bpcx\s*160\b/.test(lower)) return 'K1Z';
  if (/\bgenio\b/.test(lower)) return 'K0J';
  if (/\brevo\s*fi\b/.test(lower)) return 'K03';
  if (/\b(?:supra\s*gtr|gtr\s*150)\b/.test(lower)) return 'K56';
  if (/\bsonic\s*150\b/.test(lower)) return 'K56';
  if (/\bcrf\s*150\b/.test(lower)) return 'K84';
  if (/\bcb\s*150\s*x\b/.test(lower)) return 'K3B';
  if (/\bsh\s*150\b/.test(lower)) return 'K77';

  return null;
}

export function extractMiddleAhmCodeFromPartCode(partCode: string): string | null {
  const norm = partCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (norm.length < 10) return null;
  const mid = norm.slice(5, 8);
  return /^[A-Z0-9]{3}$/.test(mid) ? mid : null;
}

export function expandYearTokens(line: string, fallbackModelCode?: string | null): number[] {
  const years = new Set<number>();

  // Cari ekspresi di dalam tanda kurung yang memuat tahun 4 digit
  const parenRegex = /\(([^)]*(?:199\d|20[0-2]\d)[^)]*)\)/gi;
  let parenMatch: RegExpExecArray | null;

  const parseYearChunk = (chunk: string) => {
    // 1. Rentang terbuka: 2022 - Sekarang / 2020 - Now
    const openRangeRegex = /\b(199\d|20[0-2]\d)\s*(?:[-–—]|s\/?d|sampai|to)\s*(?:sekarang|now|kini|current)\b/gi;
    let m: RegExpExecArray | null;
    while ((m = openRangeRegex.exec(chunk)) !== null) {
      const start = Number.parseInt(m[1], 10);
      for (let y = start; y <= CURRENT_MAX_YEAR; y += 1) {
        years.add(y);
      }
    }

    // 2. Rentang tertutup: 2016 - 2020
    const closedRangeRegex = /\b(199\d|20[0-2]\d)\s*(?:[-–—]|s\/?d|sampai|to)\s*(199\d|20[0-2]\d)\b/gi;
    while ((m = closedRangeRegex.exec(chunk)) !== null) {
      const a = Number.parseInt(m[1], 10);
      const b = Number.parseInt(m[2], 10);
      const start = Math.min(a, b);
      const end = Math.min(CURRENT_MAX_YEAR, Math.max(a, b));
      for (let y = start; y <= end; y += 1) {
        years.add(y);
      }
    }

    // 3. Tahun individual (mis. 2012, 2013, 2014)
    const singleYears = chunk.match(/\b(199\d|20[0-2]\d)\b/g) || [];
    for (const yStr of singleYears) {
      const y = Number.parseInt(yStr, 10);
      if (y >= 1990 && y <= CURRENT_MAX_YEAR) {
        years.add(y);
      }
    }
  };

  let foundParen = false;
  while ((parenMatch = parenRegex.exec(line)) !== null) {
    foundParen = true;
    parseYearChunk(parenMatch[1]);
  }

  if (!foundParen) {
    parseYearChunk(line);
  }

  if (years.size === 0 && fallbackModelCode) {
    const meta =
      HONDA_MODEL_CODE_MAP[fallbackModelCode] ||
      HONDA_MODEL_CODE_MAP[fallbackModelCode.slice(0, 3)];
    if (meta) {
      for (let y = meta.yearStart; y <= meta.yearEnd; y += 1) {
        years.add(y);
      }
    }
  }

  return Array.from(years).sort((a, b) => a - b);
}

export function evaluatePartCodeVsTargetModel(
  partCode: string,
  targetModel: string,
  targetYear: number | null
): 'direct_match' | 'possible_shared' | 'unrelated_conflict' | 'unknown' {
  const mid = extractMiddleAhmCodeFromPartCode(partCode);
  if (!mid) return 'unknown';

  const meta = HONDA_MODEL_CODE_MAP[mid];
  if (!meta) return 'unknown';

  if (meta.compatibleFamilies.includes(targetModel)) {
    if (targetYear !== null) {
      if (targetYear >= meta.yearStart && targetYear <= meta.yearEnd) {
        return 'direct_match';
      }
      // Kode model generasi berbeda untuk motor yang sama (mis. KZR 2012-2015 vs Vario 125 tahun 2023)
      return 'unrelated_conflict';
    }
    return 'direct_match';
  }

  // Consumable prefix bersama (seperti KVB / K46 / K59 / KZL pada kampas rem / roller) perlu diverifikasi via halaman kompatibilitas
  if (
    meta.isSharedConsumablePrefix &&
    (targetModel === 'beat' ||
      targetModel === 'scoopy' ||
      targetModel === 'spacy' ||
      targetModel === 'vario 110' ||
      targetModel === 'vario 125' ||
      targetModel === 'vario 150' ||
      targetModel === 'genio')
  ) {
    return 'possible_shared';
  }

  return 'unrelated_conflict';
}
