export type RackZone = 'wall_display' | 'etalase' | 'aquarium' | 'ruang_b';
export type ItemGroup = 'sparepart' | 'aksesoris' | 'apparel';

export interface WarehouseRackDefinition {
  rackCode: string;
  zone: RackZone;
  zoneLabel: 'Wall Display' | 'Etalase Pajangan' | 'Aquarium Part' | 'Ruang B';
  aisle: 'B-01' | 'B-02' | null;
  slotNumber: number;
  scope: 'aksesoris_apparel';
  allowedItemsSummary: string;
  sortOrder: number;
}

export interface RackResolutionResult {
  isAccessoryOrApparel: boolean;
  itemGroup: ItemGroup;
  suggestedRackCode: string | null;
  zoneLabel: WarehouseRackDefinition['zoneLabel'] | null;
  matchedRule: string | null;
  isDummyRack: boolean;
}

export const ACCESSORY_APPAREL_RACKS: readonly WarehouseRackDefinition[] = [
  {
    rackCode: 'Wall Display Baju',
    zone: 'wall_display',
    zoneLabel: 'Wall Display',
    aisle: null,
    slotNumber: 1,
    scope: 'aksesoris_apparel',
    allowedItemsSummary:
      'Semua pakaian dan atasan apparel Honda (baju, kaos, t-shirt, polo, jaket, jersey, hoodie, kemeja, rompi, vest).',
    sortOrder: 1,
  },
  {
    rackCode: 'Wall Display Helm',
    zone: 'wall_display',
    zoneLabel: 'Wall Display',
    aisle: null,
    slotNumber: 2,
    scope: 'aksesoris_apparel',
    allowedItemsSummary: 'Semua helm resmi Honda (half face, full face, TRX).',
    sortOrder: 2,
  },
  {
    rackCode: 'Etalase 1',
    zone: 'etalase',
    zoneLabel: 'Etalase Pajangan',
    aisle: null,
    slotNumber: 1,
    scope: 'aksesoris_apparel',
    allowedItemsSummary:
      'Sarung tangan (gloves), serta pouch/tas kecil dan topi (dapat ditukar dengan Etalase 2).',
    sortOrder: 3,
  },
  {
    rackCode: 'Etalase 2',
    zone: 'etalase',
    zoneLabel: 'Etalase Pajangan',
    aisle: null,
    slotNumber: 2,
    scope: 'aksesoris_apparel',
    allowedItemsSummary:
      'Pouch/poct, waistbag, sling bag, tas kecil, dan topi/cap (dapat ditukar dengan Etalase 1).',
    sortOrder: 4,
  },
  {
    rackCode: 'Etalase 3',
    zone: 'etalase',
    zoneLabel: 'Etalase Pajangan',
    aisle: null,
    slotNumber: 3,
    scope: 'aksesoris_apparel',
    allowedItemsSummary:
      'Khusus aksesoris kecil: dompet, gelang, patch, stiker baju, emblem kain, pin, lanyard, gantungan kunci.',
    sortOrder: 5,
  },
  {
    rackCode: 'Aquarium Part',
    zone: 'aquarium',
    zoneLabel: 'Aquarium Part',
    aisle: null,
    slotNumber: 1,
    scope: 'aksesoris_apparel',
    allowedItemsSummary:
      'Khusus paket bundling aksesoris motor Honda dengan awalan kode part 0800A.',
    sortOrder: 6,
  },
  ...Array.from({ length: 8 }, (_, idx): WarehouseRackDefinition => {
    const slot = idx + 1;
    const code = `B-01-${String(slot).padStart(3, '0')}`;
    return {
      rackCode: code,
      zone: 'ruang_b',
      zoneLabel: 'Ruang B',
      aisle: 'B-01',
      slotNumber: slot,
      scope: 'aksesoris_apparel',
      allowedItemsSummary: `Aksesoris motor besar dan aksesoris bodi/garnish/visor non-0800A (Baris B-01 Slot ${slot}).`,
      sortOrder: 6 + slot,
    };
  }),
  ...Array.from({ length: 8 }, (_, idx): WarehouseRackDefinition => {
    const slot = idx + 1;
    const code = `B-02-${String(slot).padStart(3, '0')}`;
    return {
      rackCode: code,
      zone: 'ruang_b',
      zoneLabel: 'Ruang B',
      aisle: 'B-02',
      slotNumber: slot,
      scope: 'aksesoris_apparel',
      allowedItemsSummary: `Aksesoris motor besar seperti step floor, karpet, seat cover, rear carrier, top box, crash bar (Baris B-02 Slot ${slot}).`,
      sortOrder: 14 + slot,
    };
  }),
] as const;

const NON_ACCESSORY_08_PREFIXES = [
  '08232',
  '08234',
  '08203',
  '08294',
  '08226',
  '08CLN',
  '08CLA',
  '08798',
  '08880',
];

function normalizeCode(raw?: string): string {
  return (raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function stableHash(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const MECHANICAL_CAP_CONTEXT =
  /\b(comp|assy|oil|fuel|filler|noise|suppressor|spark|plug|radiator|valve|bleeder|tappet|hole|master|cylinder|fork|handle|wheel|battery|tank|reserve|socket|rubber|dust|steering|swingarm|crankcase|gear|hub|nut|bolt|lock|fuse|relay|mirror|brake|clutch|drain|air|cleaner|filter|exhaust|muffler|caliper|shock|grip)\b/i;

const RUANG_B_AISLE_B2_KEYWORDS =
  /\b(step\s*floor|panel\s*step|karpet|rubber\s*step|seat\s*cover|cover\s*jok|rear\s*carrier|rak\s*belakang|bracket\s*box|top\s*box|crash\s*bar|hand\s*guard|handguard|frame\s*slider)\b/i;

const RUANG_B_GENERAL_ACCESSORY_KEYWORDS =
  /\b(garnish|visor|windshield|step\s*floor|karpet|rubber\s*step|seat\s*cover|cover\s*jok|rear\s*carrier|rak\s*belakang|bracket\s*box|top\s*box|crash\s*bar|hand\s*guard|handguard|tank\s*pad|side\s*pad|panel\s*step|aksesoris\s*motor|cover\s*knalpot\s*aksesoris|mud\s*flap|frame\s*slider)\b/i;

export function resolveAccessoryApparelRack(input: {
  partCode?: string;
  officialName?: string;
  userQuery?: string;
}): RackResolutionResult {
  const normCode = normalizeCode(input.partCode);
  const combinedText = [input.officialName || '', input.userQuery || '']
    .join(' ')
    .trim()
    .replace(/\s+/g, ' ');

  if (
    normCode.startsWith('0800A') ||
    /\b(bundling|paket\s+aksesoris)\b/i.test(combinedText)
  ) {
    return {
      isAccessoryOrApparel: true,
      itemGroup: 'aksesoris',
      suggestedRackCode: 'Aquarium Part',
      zoneLabel: 'Aquarium Part',
      matchedRule: 'Aturan 5: Bundling aksesoris motor awalan kode 0800A',
      isDummyRack: true,
    };
  }

  if (
    /\b(dompet|wallet|gelang|bracelet|wristband|patch|stiker\s*baju|sticker\s*baju|emblem\s*(?:baju|kain)|gantungan\s*kunci|key\s*chain|lanyard|pin\s*apparel)\b/i.test(
      combinedText
    )
  ) {
    return {
      isAccessoryOrApparel: true,
      itemGroup: 'apparel',
      suggestedRackCode: 'Etalase 3',
      zoneLabel: 'Etalase Pajangan',
      matchedRule: 'Aturan 4: Aksesoris kecil (dompet, gelang, patch, stiker baju, pin, lanyard)',
      isDummyRack: true,
    };
  }

  if (
    /\b(baju|kaos|t-?shirt|polo|jaket|jacket|jersey|hoodie|kemeja|rompi|vest|sweater|apparel\s+shirt)\b/i.test(
      combinedText
    )
  ) {
    return {
      isAccessoryOrApparel: true,
      itemGroup: 'apparel',
      suggestedRackCode: 'Wall Display Baju',
      zoneLabel: 'Wall Display',
      matchedRule: 'Aturan 1: Semua baju, kaos, jaket, dan apparel atasan',
      isDummyRack: true,
    };
  }

  if (
    /\b(helm|helmet|trx-?\s*3|half\s*face|full\s*face)\b/i.test(combinedText) &&
    !/\b(hook\s*helm|kunci\s*helm|holder\s*helm|helmet\s*holder|helmet\s*lock|kaitan\s*helm|box\s*helm|bagasi\s*helm)\b/i.test(
      combinedText
    )
  ) {
    return {
      isAccessoryOrApparel: true,
      itemGroup: 'apparel',
      suggestedRackCode: 'Wall Display Helm',
      zoneLabel: 'Wall Display',
      matchedRule: 'Aturan 2: Semua helm resmi Honda',
      isDummyRack: true,
    };
  }

  if (/\b(sarung\s*tangan|gloves?)\b/i.test(combinedText)) {
    return {
      isAccessoryOrApparel: true,
      itemGroup: 'apparel',
      suggestedRackCode: 'Etalase 1',
      zoneLabel: 'Etalase Pajangan',
      matchedRule: 'Aturan 3: Sarung tangan pada Etalase 1 (dapat ditukar Etalase 2)',
      isDummyRack: true,
    };
  }

  const isPouchOrHat =
    /\b(pouch|poct|waist\s*bag|sling\s*bag|tas\s*kecil|topi|hat|beanie|baseball\s*cap|trucker\s*cap)\b/i.test(
      combinedText
    ) ||
    (/\bcap\b/i.test(combinedText) && !MECHANICAL_CAP_CONTEXT.test(combinedText));

  if (isPouchOrHat) {
    return {
      isAccessoryOrApparel: true,
      itemGroup: 'apparel',
      suggestedRackCode: 'Etalase 2',
      zoneLabel: 'Etalase Pajangan',
      matchedRule: 'Aturan 3: Pouch/poct, tas kecil, dan topi pada Etalase 2 (dapat ditukar Etalase 1)',
      isDummyRack: true,
    };
  }

  const isNonChemical08Code =
    normCode.length >= 8 &&
    normCode.startsWith('08') &&
    !normCode.startsWith('0800A') &&
    !NON_ACCESSORY_08_PREFIXES.some((prefix) => normCode.startsWith(prefix));

  const isMotorcycleAccessoryKeyword = RUANG_B_GENERAL_ACCESSORY_KEYWORDS.test(combinedText);

  if (isNonChemical08Code || isMotorcycleAccessoryKeyword) {
    const aisle: 'B-01' | 'B-02' = RUANG_B_AISLE_B2_KEYWORDS.test(combinedText) ? 'B-02' : 'B-01';
    const hashSeed =
      normCode.length >= 5 ? normCode : combinedText.toLowerCase().replace(/[^a-z0-9]/g, '');
    const slot = (stableHash(hashSeed || 'accessory') % 8) + 1;
    const rackCode = `${aisle}-${String(slot).padStart(3, '0')}`;

    return {
      isAccessoryOrApparel: true,
      itemGroup: 'aksesoris',
      suggestedRackCode: rackCode,
      zoneLabel: 'Ruang B',
      matchedRule:
        aisle === 'B-01'
          ? 'Aturan 6: Aksesoris motor besar/bodi/garnish/visor pada Ruang B (Baris B-01)'
          : 'Aturan 6: Aksesoris motor besar (step floor/karpet/jok/rak/box) pada Ruang B (Baris B-02)',
      isDummyRack: true,
    };
  }

  return {
    isAccessoryOrApparel: false,
    itemGroup: 'sparepart',
    suggestedRackCode: null,
    zoneLabel: null,
    matchedRule: null,
    isDummyRack: false,
  };
}

export function formatRuangARackCode(category: 'fast' | 'slow', sequence: number): string {
  const prefix = category === 'fast' ? 'A-01-' : 'A-02-';
  const safeSeq = Math.max(1, Math.floor(Number.isFinite(sequence) ? sequence : 1));
  return `${prefix}${String(safeSeq).padStart(3, '0')}`;
}

export function isRuangARackCode(rackCode: string): {
  valid: boolean;
  category?: 'fast' | 'slow';
  sequence?: number;
} {
  const trimmed = (rackCode || '').trim();
  const match = /^A-(01|02)-(\d{3,})$/i.exec(trimmed);
  if (!match) return { valid: false };
  return {
    valid: true,
    category: match[1] === '01' ? 'fast' : 'slow',
    sequence: Number(match[2]),
  };
}

const FAST_MOVING_PREFIX_5 = new Set([
  '06455', // Pad Set Front Brake
  '06435', // Pad Set Rear Brake
  '06430', // Shoe Set Brake
  '43130', // Brake Shoe
  '45105', // Pad Comp Brake
  '98056', // Spark Plug
  '98059', // Spark Plug
  '98069', // Spark Plug
  '98079', // Spark Plug
  '31916', // Spark Plug
  '31917', // Spark Plug
  '31926', // Spark Plug
  '17210', // Element Comp Air Cleaner
  '17220', // Element Air Cleaner
  '23100', // Belt Drive (V-Belt)
  '22123', // Roller Set Weight
  '22011', // Piece Set Slide
  '08232', // AHM Engine Oil
  '08234', // AHM Gear Oil
  '08203', // Brake Fluid
  '08294', // Coolant
  '15410', // Oil Filter Element
  '15412', // Oil Filter
  '31500', // Battery / Aki
  '34901', // Bulb Headlight
  '34905', // Bulb Winker
  '34906', // Bulb Stop/Tail
  '42711', // Tire
  '44711', // Tire Front
  '91051', // Wheel Bearing
  '06406', // Drive Chain Kit
]);

const SLOW_OVERRIDE_PATTERN =
  /\b(caliper\s+sub\s+assy|master\s+cylinder|cylinder\s+sub\s+assy|case\s+sub\s+assy\s+air|cover\s+sub\s+assy\s+air|duct\s+air\s+cleaner|tube\s+air\s+cleaner|seal\s+air\s+cleaner|housing\s+air\s+cleaner|stay\s+battery|box\s+battery|cover\s+battery|cap\s+noise\s+suppressor|cap\s+assy\s+noise|pump\s+assy\s+oil|seal\s+oil|bolt\s+drain|cap\s+oil\s+filler|gauge\s+oil\s+level)\b/i;

const FAST_MOVING_NAME_PATTERN =
  /\b(pad\s+set|shoe\s+set|brake\s+pad|brake\s+shoe|kampas\s+rem|kanvas\s+rem|dispad|spark\s+plug|busi\b|element\s+(?:comp\s+)?air\s+cleaner|filter\s+udara|saringan\s+udara|belt\s+drive|v-?belt|van\s*belt|roller\s+(?:set|comp)|weight\s+set\s+clutch|kampas\s+ganda|piece\s+set\s+slide|slider\s+cvt|mpx\s*[123]?|spx\s*[12]?|engine\s+oil|oli\s+mesin|gear\s+oil|oli\s+gardan|transmission\s+gear\s+oil|brake\s+fluid|minyak\s+rem|coolant|air\s+radiator|chain\s+lube|injector\s+cleaner|element\s+oil\s+filter|filter\s+oli|battery\b|aki\b|accu\b|bulb\b|bohlam|drive\s+chain\s+kit|paket\s+gir|gear\s+set|tire\b|ban\s+luar|ban\s+dalam|tube\s+tire|cable\s+(?:comp\s+)?(?:throttle|brake|clutch)|kabel\s+(?:gas|rem|kopling))\b/i;

export function classifyHondaPartCategory(
  officialName: string,
  partCode?: string
): 'fast' | 'slow' {
  const cleanName = (officialName || '').trim();
  const normCode = normalizeCode(partCode);
  const prefix5 = normCode.slice(0, 5);

  if (SLOW_OVERRIDE_PATTERN.test(cleanName)) {
    return 'slow';
  }
  if (prefix5.length === 5 && FAST_MOVING_PREFIX_5.has(prefix5)) {
    return 'fast';
  }
  if (FAST_MOVING_NAME_PATTERN.test(cleanName)) {
    return 'fast';
  }
  return 'slow';
}

export interface CatalogDummyRackInput {
  partCode: string;
  officialName: string;
  userQuery?: string;
}

export interface CatalogDummyRackOutput {
  rackCode: string;
  isDummyRack: boolean;
  itemGroup: ItemGroup;
  zoneLabel: string | null;
  category: 'fast' | 'slow';
}

// deno-lint-ignore no-explicit-any
export async function assignCatalogDummyRacks(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  items: CatalogDummyRackInput[]
): Promise<CatalogDummyRackOutput[]> {
  if (items.length === 0) return [];

  const outputs: Array<CatalogDummyRackOutput | null> = new Array(items.length).fill(null);
  const pendingSpareparts: Array<{
    index: number;
    cacheKey: string;
    partCode: string;
    officialName: string;
    category: 'fast' | 'slow';
  }> = [];

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const acc = resolveAccessoryApparelRack({
      partCode: item.partCode,
      officialName: item.officialName,
      userQuery: item.userQuery,
    });
    const cat = classifyHondaPartCategory(item.officialName, item.partCode);

    if (acc.suggestedRackCode) {
      outputs[i] = {
        rackCode: acc.suggestedRackCode,
        isDummyRack: true,
        itemGroup: acc.itemGroup,
        zoneLabel: acc.zoneLabel,
        category: cat,
      };
      continue;
    }

    const normKey =
      normalizeCode(item.partCode && item.partCode !== '-' ? item.partCode : '') ||
      normalizeCode(item.officialName) ||
      `ITEM${i + 1}`;

    pendingSpareparts.push({
      index: i,
      cacheKey: `dummyrack:${normKey}`,
      partCode: item.partCode,
      officialName: item.officialName,
      category: cat,
    });
  }

  if (pendingSpareparts.length === 0) {
    return outputs as CatalogDummyRackOutput[];
  }

  const occupiedSet = new Set<string>();
  let maxWarehouseFast = 144;
  let maxWarehouseSlow = 440;

  try {
    const [{ data: whRows }, { data: cachedDummyRows }] = await Promise.all([
      supabase.from('warehouse_parts').select('rack_code').limit(2000),
      supabase
        .from('catalog_cache')
        .select('query_normalized, official_name')
        .like('query_normalized', 'dummyrack:%')
        .limit(1000),
    ]);

    if (Array.isArray(whRows)) {
      maxWarehouseFast = 0;
      maxWarehouseSlow = 0;
      for (const r of whRows as Array<{ rack_code?: string }>) {
        const clean = (r.rack_code || '').trim().toUpperCase();
        if (!clean || clean === '-') continue;
        occupiedSet.add(clean);
        const parsed = isRuangARackCode(clean);
        if (parsed.valid && parsed.sequence) {
          if (parsed.category === 'fast' && parsed.sequence > maxWarehouseFast) {
            maxWarehouseFast = parsed.sequence;
          } else if (parsed.category === 'slow' && parsed.sequence > maxWarehouseSlow) {
            maxWarehouseSlow = parsed.sequence;
          }
        }
      }
    }

    const validCachedByKey = new Map<string, string>();
    if (Array.isArray(cachedDummyRows)) {
      for (const row of cachedDummyRows as Array<{
        query_normalized?: string;
        official_name?: string;
      }>) {
        const key = (row.query_normalized || '').trim();
        const code = (row.official_name || '').trim().toUpperCase();
        const parsed = isRuangARackCode(code);
        if (!key || !parsed.valid || !parsed.sequence) continue;
        const minAllowed =
          parsed.category === 'fast' ? maxWarehouseFast + 1 : maxWarehouseSlow + 1;
        if (parsed.sequence >= minAllowed && !occupiedSet.has(code)) {
          validCachedByKey.set(key, code);
          occupiedSet.add(code);
        }
      }
    }

    let nextFastSeq = maxWarehouseFast + 1;
    let nextSlowSeq = maxWarehouseSlow + 1;
    const upserts: Array<Record<string, unknown>> = [];
    const newlyAllocatedByKey = new Map<string, string>();

    for (const sp of pendingSpareparts) {
      const existingCached =
        validCachedByKey.get(sp.cacheKey) || newlyAllocatedByKey.get(sp.cacheKey);
      if (existingCached) {
        outputs[sp.index] = {
          rackCode: existingCached,
          isDummyRack: true,
          itemGroup: 'sparepart',
          zoneLabel: 'Ruang A',
          category: sp.category,
        };
        continue;
      }

      let seq = sp.category === 'fast' ? nextFastSeq : nextSlowSeq;
      let candidate = formatRuangARackCode(sp.category, seq);
      while (occupiedSet.has(candidate)) {
        seq += 1;
        candidate = formatRuangARackCode(sp.category, seq);
      }
      occupiedSet.add(candidate);
      newlyAllocatedByKey.set(sp.cacheKey, candidate);
      if (sp.category === 'fast') {
        nextFastSeq = seq + 1;
      } else {
        nextSlowSeq = seq + 1;
      }

      outputs[sp.index] = {
        rackCode: candidate,
        isDummyRack: true,
        itemGroup: 'sparepart',
        zoneLabel: 'Ruang A',
        category: sp.category,
      };

      upserts.push({
        query_normalized: sp.cacheKey,
        official_name: candidate,
        part_codes: sp.partCode && sp.partCode !== '-' ? [sp.partCode] : [],
        catalog_photo_url: null,
        source_url: null,
        citations: [],
        cached_at: new Date().toISOString(),
      });
    }

    if (upserts.length > 0) {
      await supabase.from('catalog_cache').upsert(upserts, {
        onConflict: 'query_normalized',
      });
    }
  } catch {
    let fallbackFast = maxWarehouseFast + 1;
    let fallbackSlow = maxWarehouseSlow + 1;
    for (const sp of pendingSpareparts) {
      if (outputs[sp.index]) continue;
      const code =
        sp.category === 'fast'
          ? formatRuangARackCode('fast', fallbackFast++)
          : formatRuangARackCode('slow', fallbackSlow++);
      outputs[sp.index] = {
        rackCode: code,
        isDummyRack: true,
        itemGroup: 'sparepart',
        zoneLabel: 'Ruang A',
        category: sp.category,
      };
    }
  }

  return outputs as CatalogDummyRackOutput[];
}

