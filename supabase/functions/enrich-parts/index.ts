import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { getCorsHeaders } from '../_shared/cors.ts';
import {
  isStrongPartCodeMatch,
  lookupHondaCengkarengCatalog,
} from '../_shared/cengkarengCatalog.ts';

const MAX_FULL_BATCH_SIZE = 10;
const MAX_CLASSIFY_ONLY_BATCH_SIZE = 30;
const MAX_ANALYZE_UPLOAD_BATCH_SIZE = 30;
const GEMINI_TIMEOUT_MS = 20_000;
const FALLBACK_FREE_MODELS = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
] as const;

type EnrichMode = 'full' | 'classify_only' | 'analyze_upload';

interface GeminiInputRow {
  part_code: string;
  part_code_display: string;
  official_name: string;
  substituted_by: string | null;
}

interface AnalyzeUploadRequestItem {
  partCode?: string;
  officialName?: string;
  substitutedBy?: string | null;
}

interface PendingPartRow {
  part_code: string;
  part_code_display: string;
  official_name: string;
  price: number | null;
  price_source: 'warehouse' | 'cengkareng' | 'none';
  category: 'fast' | 'slow';
  substituted_by: string | null;
  photo_url: string | null;
  catalog_url: string | null;
  aliases: string[] | null;
  ai_enriched: boolean;
}

interface GeminiBatchItem {
  part_code: string;
  official_name?: string;
  category?: 'fast' | 'slow';
  aliases?: string[];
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

async function enrichBatchWithGemini(
  apiKey: string,
  preferredModel: string,
  rows: GeminiInputRow[]
): Promise<{
  items: Map<string, GeminiBatchItem>;
  modelUsed: string | null;
  failed: boolean;
  rateLimited: boolean;
}> {
  const resultMap = new Map<string, GeminiBatchItem>();
  if (!apiKey || rows.length === 0) {
    return { items: resultMap, modelUsed: null, failed: false, rateLimited: false };
  }

  const modelChain = Array.from(new Set([preferredModel, ...FALLBACK_FREE_MODELS]));
  let sawRateLimit = false;

  const inputItems = rows.map((r) => ({
    part_code: r.part_code,
    part_code_display: r.part_code_display,
    official_name: r.official_name,
    substituted_by: r.substituted_by,
  }));

  const systemPrompt = `Anda adalah spesialis kepala bengkel resmi Honda AHASS dan gudang suku cadang Honda Genuine Parts (AHM) untuk Honda Motor Padang Panjang.
Untuk setiap item dalam array input, berikan:
1. "official_name": nama resmi Honda dalam HURUF KAPITAL (jika input diawali "Kode Pengganti:" atau berupa kode angka/alfanumerik substitusi, ubah ke nama resmi Honda yang tepat berdasarkan kode part / substituted_by).
2. "category": klasifikasikan secara ketat menurut standar bengkel resmi Honda AHASS:
   - "fast" (Fast Moving - komponen aus rutin & bahan habis pakai servis berkala):
     * Ban luar/dalam (TIRE, TUBE)
     * Busi (SPARK PLUG, PLUG SPARK)
     * Kampas rem cakram & tromol (PAD SET, SHOE SET, BRAKE SHOE)
     * V-Belt, roller, dan kampas ganda CVT (BELT DRIVE, WEIGHT SET CLUTCH = kampas ganda CVT)
     * Plat kampas kopling (DISK CLUTCH FRICTION, DISK B CLUTCH FRICTION, DISK COMP CLUTCH FRICTION)
     * Oli mesin/gardan & cairan/kimia servis rutin termasuk kode pendek AHM (HBF50ML / BRAKE FLUID, ACL70ML / CHAIN LUBE, ACG10GR / CVT GREASE, HGB5GR / MASTER CYL & CLPR SPCL = Honda Genuine Brake Grease 5gr, HIC60ML / INJECTOR CLEANER, HPC480ML / PARTS CLEANER, COOLANT)
     * Filter udara & saringan bensin (ELEMENT AIR CLEANER, FILTER SET)
     * Bohlam lampu (BULB), sekring (FUSE, BLADE FUSE), arang dinamo starter (BRUSH SET, BRUSH TERMINAL SET)
     * Seal servis rutin (SEAL SET FR FORK, OIL SEAL, SEAL BRAKE CAM DUST), kabel gas/rem/kopling (CABLE COMP), rantai roda luar (DRIVE CHAIN, CHAIN KIT), paking servis (GASKET), aki (BATTERY).
   - "slow" (Slow Moving - komponen struktural, logam keras, bodi, rakitan kelistrikan, & komponen turun mesin/overhaul):
     * Koil pengapian (COIL ASSY IGN, COIL COMP IGN - JANGAN tertukar dengan OIL!)
     * Rumah/mangkok kopling logam (OUTER COMP CLUTCH)
     * Piringan cakram besi (DISK FR BRAKE, DISK RR BRAKE)
     * Master rem & kaliper (CYLINDER SET MASTER, CALIPER ASSY/SUB ASSY)
     * Handel rem, pengunci rem, & dudukan handel (LEVER R/L STRG HANDLE, LEVER COMP BRAKE LOCK, BRACKET L BRAKE LEVER)
     * As paha rem tromol (CAM REAR BRAKE, CAM RR BRAKE), selang rem hidrolik (HOSE COMP RR BRAKE), per rem (SPRING BRAKE)
     * Komponen internal rantai keteng mesin (SPROCKET CAM CHAIN GUIDE)
     * Knalpot & pelindung knalpot (MUFFLER, PROTECTOR MUFFLER), bodi/cover/fender/garnish/emblem
     * Shockbreaker, tabung & as pipa fork depan, segitiga stang (FORK ASSY, PIPE COMP FR FORK, CUSHION ASSY RR, STEM SUB ASSY, CASE BOTTOM)
     * Pompa bensin (UNIT ASSY FUEL PUMP), speedometer (METER ASSY COMB, LENS), saklar/switch (SWITCH FR/RR STOP, KEY SET, FOB ASSY), relay, stator, ECU/CDI, klakson.
3. "aliases": 3 sampai 5 istilah sehari-hari bengkel Indonesia huruf kecil (contoh: "ban belakang beat", "kampas rem depan", "gemuk rem kaliper").

Balas HANYA JSON valid:
{
  "items": [
    {
      "part_code": "KODE_SAMA_PERSIS_INPUT",
      "official_name": "NAMA RESMI HONDA",
      "category": "fast" | "slow",
      "aliases": ["alias 1", "alias 2", "alias 3"]
    }
  ]
}`;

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
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [
            {
              role: 'user',
              parts: [{ text: `Lengkapi batch suku cadang Honda berikut:\n${JSON.stringify(inputItems)}` }],
            },
          ],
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
        continue;
      }
      if (!res.ok) continue;

      const data = await res.json();
      const rawText =
        data?.candidates?.[0]?.content?.parts
          ?.map((p: { text?: string }) => (typeof p?.text === 'string' ? p.text : ''))
          .join('\n') || '';

      const start = rawText.indexOf('{');
      const end = rawText.lastIndexOf('}');
      if (start === -1 || end === -1) continue;

      const parsed = JSON.parse(rawText.slice(start, end + 1));
      const items = Array.isArray(parsed?.items) ? parsed.items : [];
      for (const item of items) {
        if (typeof item?.part_code === 'string') {
          const cleanCode = item.part_code.trim().toUpperCase();
          const compactCode = cleanCode.replace(/[^A-Z0-9]/g, '');
          const parsedItem: GeminiBatchItem = {
            part_code: cleanCode,
            official_name:
              typeof item.official_name === 'string'
                ? item.official_name.trim().toUpperCase()
                : undefined,
            category: item.category === 'fast' || item.category === 'slow' ? item.category : undefined,
            aliases: Array.isArray(item.aliases)
              ? item.aliases
                  .filter((a: unknown): a is string => typeof a === 'string' && a.trim().length >= 2)
                  .map((a: string) => a.trim().toLowerCase())
                  .slice(0, 6)
              : [],
          };
          resultMap.set(cleanCode, parsedItem);
          if (compactCode) {
            resultMap.set(compactCode, parsedItem);
          }
        }
      }
      return { items: resultMap, modelUsed: model, failed: false, rateLimited: false };
    } catch {
      // Coba model fallback berikutnya
    }
  }

  return { items: resultMap, modelUsed: null, failed: true, rateLimited: sawRateLimit };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Metode tidak didukung. Gunakan permintaan POST.' }, 405);
  }

  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim();
  const supabaseServiceKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();
  const geminiApiKey = (Deno.env.get('GEMINI_API_KEY') || '').trim();
  const preferredModel = (Deno.env.get('GEMINI_MODEL') || 'gemini-2.5-flash-lite').trim();

  if (!supabaseUrl || !supabaseServiceKey) {
    return jsonResponse(req, { error: 'Konfigurasi server belum lengkap.' }, 500);
  }

  const authHeader = req.headers.get('Authorization') || '';
  const accessToken = authHeader.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || '';
  if (!accessToken) {
    return jsonResponse(req, { error: 'Sesi login admin tidak ditemukan.' }, 401);
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false },
  });

  const { data: userData, error: userErr } = await supabase.auth.getUser(accessToken);
  if (userErr || !userData?.user) {
    return jsonResponse(req, { error: 'Sesi admin tidak valid atau sudah berakhir.' }, 401);
  }

  const { data: adminProfile } = await supabase
    .from('admin_profiles')
    .select('user_id')
    .eq('user_id', userData.user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (!adminProfile) {
    return jsonResponse(req, { error: 'Akses ditolak. Fitur ini khusus admin gudang.' }, 403);
  }

  let mode: EnrichMode = 'full';
  let requestedBatch = MAX_FULL_BATCH_SIZE;
  let uploadItems: AnalyzeUploadRequestItem[] = [];
  try {
    const body = (await req.json()) as {
      batchSize?: number;
      mode?: string;
      items?: AnalyzeUploadRequestItem[];
    };
    if (body?.mode === 'analyze_upload') {
      mode = 'analyze_upload';
      uploadItems = Array.isArray(body.items)
        ? body.items.slice(0, MAX_ANALYZE_UPLOAD_BATCH_SIZE)
        : [];
    } else if (body?.mode === 'classify_only') {
      mode = 'classify_only';
      requestedBatch = MAX_CLASSIFY_ONLY_BATCH_SIZE;
    }
    const maxAllowed =
      mode === 'classify_only' ? MAX_CLASSIFY_ONLY_BATCH_SIZE : MAX_FULL_BATCH_SIZE;
    if (typeof body?.batchSize === 'number' && Number.isFinite(body.batchSize)) {
      requestedBatch = Math.min(maxAllowed, Math.max(1, Math.floor(body.batchSize)));
    }
  } catch {}

  if (mode === 'analyze_upload') {
    const normalizeKey = (raw: string) => raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const batchInput: GeminiInputRow[] = uploadItems
      .map((item) => {
        const display = typeof item?.partCode === 'string' ? item.partCode.trim().toUpperCase() : '';
        const code = normalizeKey(display);
        const name =
          typeof item?.officialName === 'string' ? item.officialName.trim().toUpperCase() : '';
        const sub =
          typeof item?.substitutedBy === 'string' && item.substitutedBy.trim()
            ? normalizeKey(item.substitutedBy)
            : null;
        return {
          part_code: code,
          part_code_display: display || code,
          official_name: name,
          substituted_by: sub,
        };
      })
      .filter((row) => Boolean(row.part_code && row.official_name));

    if (batchInput.length === 0) {
      return jsonResponse(req, { results: [], modelUsed: null });
    }

    if (!geminiApiKey) {
      return jsonResponse(
        req,
        {
          errorType: 'ai_error',
          retryAfterSeconds: 30,
          message: 'GEMINI_API_KEY belum diatur di Supabase Secrets.',
        },
        503
      );
    }

    const aiResult = await enrichBatchWithGemini(geminiApiKey, preferredModel, batchInput);
    if (aiResult.failed) {
      return jsonResponse(
        req,
        {
          errorType: aiResult.rateLimited ? 'rate_limit' : 'ai_error',
          retryAfterSeconds: aiResult.rateLimited ? 60 : 30,
          message: aiResult.rateLimited
            ? 'Kuota AI sementara tercapai. Hasil batch sebelumnya tetap disimpan dan sisanya memakai klasifikasi standar AHASS lokal.'
            : 'Layanan AI sedang mengalami gangguan sementara.',
        },
        aiResult.rateLimited ? 429 : 502
      );
    }

    const results = batchInput.map((row) => {
      const aiInfo =
        aiResult.items.get(row.part_code) || aiResult.items.get(row.part_code_display);
      const needsName =
        row.official_name.startsWith('KODE PENGGANTI:') ||
        /^\d{10,12}$/.test(row.official_name.trim());
      const resolvedOfficialName =
        needsName && aiInfo?.official_name && !aiInfo.official_name.startsWith('KODE PENGGANTI')
          ? aiInfo.official_name
          : row.official_name;

      return {
        partCode: row.part_code,
        category:
          aiInfo?.category === 'fast' || aiInfo?.category === 'slow' ? aiInfo.category : null,
        officialName: resolvedOfficialName,
        aliases: aiInfo?.aliases ?? [],
      };
    });

    return jsonResponse(req, {
      results,
      modelUsed: aiResult.modelUsed || preferredModel,
    });
  }

  const { data: pendingRows, error: fetchErr } = await supabase
    .from('warehouse_parts')
    .select(
      'part_code, part_code_display, official_name, price, price_source, category, substituted_by, photo_url, catalog_url, aliases, ai_enriched'
    )
    .eq('ai_enriched', false)
    .order('updated_at', { ascending: true })
    .limit(requestedBatch);

  if (fetchErr) {
    return jsonResponse(
      req,
      { error: `Gagal membaca daftar part yang perlu dilengkapi (${fetchErr.message}).` },
      500
    );
  }

  const batch = (pendingRows || []) as PendingPartRow[];
  if (batch.length === 0) {
    return jsonResponse(req, {
      processed: 0,
      priceUpdated: 0,
      aliasesUpdated: 0,
      remainingPending: 0,
      details: [],
    });
  }

  // a. 1 panggilan batch Gemini Free Tier untuk seluruh batch sekaligus
  const aiResult = await enrichBatchWithGemini(geminiApiKey, preferredModel, batch);
  if (geminiApiKey && aiResult.failed) {
    return jsonResponse(
      req,
      {
        error: aiResult.rateLimited
          ? 'Layanan AI sedang mencapai batas kuota sementara. Coba lagi beberapa saat tanpa kehilangan antrean pengayaan.'
          : 'Layanan AI sedang mengalami gangguan sementara. Antrean pengayaan dipertahankan agar dapat dicoba ulang.',
      },
      aiResult.rateLimited ? 429 : 502
    );
  }

  const aiMap = aiResult.items;

  let priceUpdated = 0;
  let aliasesUpdated = 0;
  const details: Array<{
    partCode: string;
    officialName: string;
    priceUpdated: boolean;
    aliasesCount: number;
  }> = [];

  // b. Jika mode === 'full', lookup Honda Cengkareng via modul bersama; jika 'classify_only', simpan klasifikasi & alias secara instan
  for (const row of batch) {
    const aiInfo = aiMap.get(row.part_code);
    const needsName =
      row.official_name.startsWith('Kode Pengganti:') || /^\d{10,12}$/.test(row.official_name.trim());
    const targetCodes = [row.substituted_by || '', row.part_code_display, row.part_code].filter(Boolean);

    const lookupRes =
      mode === 'full'
        ? await lookupHondaCengkarengCatalog({
            partCodes: targetCodes,
            officialName: needsName ? aiInfo?.official_name : row.official_name,
            keywords: aiInfo?.aliases ?? [],
            maxResults: 2,
          })
        : { candidates: [], tierUsed: 'none' as const, catalogSearchUrl: '' };
    const best = lookupRes.candidates[0] || null;
    const codeVerified = best ? isStrongPartCodeMatch(best, targetCodes) : false;

    const existingAliases = Array.isArray(row.aliases) ? row.aliases : [];
    const newAliases = aiInfo?.aliases ?? [];
    const mergedAliases = Array.from(new Set([...existingAliases, ...newAliases]));

    const hasExistingPrice = row.price !== null && row.price_source !== 'none';
    const patch: Record<string, unknown> = {
      ai_enriched: mode === 'full' ? true : hasExistingPrice,
      aliases: mergedAliases,
    };

    let resolvedName = row.official_name;
    if (needsName) {
      if (aiInfo?.official_name && !aiInfo.official_name.startsWith('KODE PENGGANTI')) {
        resolvedName = aiInfo.official_name;
        patch.official_name = resolvedName;
      } else if (codeVerified && best?.title && best.title.length >= 4) {
        resolvedName = best.title.toUpperCase();
        patch.official_name = resolvedName;
      }
    }

    if (aiInfo?.category) {
      patch.category = aiInfo.category;
    }

    let didUpdatePrice = false;
    if (
      codeVerified &&
      (row.price === null || row.price_source === 'none') &&
      row.price_source !== 'warehouse' &&
      best &&
      best.priceIdr !== null
    ) {
      patch.price = best.priceIdr;
      patch.price_source = 'cengkareng';
      didUpdatePrice = true;
      priceUpdated += 1;
    }

    if (codeVerified && !row.photo_url && best?.photoUrl) {
      patch.photo_url = best.photoUrl;
    }
    if (!row.catalog_url && ((codeVerified && best?.url) || lookupRes.catalogSearchUrl)) {
      patch.catalog_url = (codeVerified && best?.url) || lookupRes.catalogSearchUrl;
    }

    if (mergedAliases.length > existingAliases.length) {
      aliasesUpdated += 1;
    }

    const { error: updateErr } = await supabase
      .from('warehouse_parts')
      .update(patch)
      .eq('part_code', row.part_code);

    if (updateErr) {
      continue;
    }

    details.push({
      partCode: row.part_code_display,
      officialName: resolvedName,
      priceUpdated: didUpdatePrice,
      aliasesCount: mergedAliases.length,
    });
  }

  const { count: remainingCount } = await supabase
    .from('warehouse_parts')
    .select('part_code', { count: 'exact', head: true })
    .eq('ai_enriched', false);

  return jsonResponse(req, {
    processed: details.length,
    priceUpdated,
    aliasesUpdated,
    remainingPending: remainingCount ?? 0,
    details,
  });
});
