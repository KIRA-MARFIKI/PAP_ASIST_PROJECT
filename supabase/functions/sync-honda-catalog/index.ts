import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { getCorsHeaders } from '../_shared/cors.ts';
import {
  CengkarengCandidate,
  fetchDetailPageMeta,
  fetchWcStoreBySkus,
  fetchWcStorePage,
  isStrongPartCodeMatch,
  normalizePartCode,
  scrapeMasterMotorCatalogDirectory,
  searchCengkarengCatalogTerm,
  upsertCandidatesToCatalogIndex,
} from '../_shared/cengkarengCatalog.ts';

interface SyncCatalogRequest {
  action?:
    | 'get_state'
    | 'reset_state'
    | 'discover_motors'
    | 'sync_warehouse'
    | 'sync_page'
    | 'sync_batch'
    | 'sync_terms';
  page?: number;
  startPage?: number;
  maxPages?: number;
  offset?: number;
  limit?: number;
  forceAll?: boolean;
  clearIndex?: boolean;
  terms?: string[];
  enrichDetails?: boolean;
}

interface WarehousePartRow {
  part_code: string;
  substituted_by: string | null;
  official_name: string;
  price: number | null;
  price_source: string | null;
  photo_url: string | null;
  catalog_url: string | null;
}

interface ExistingCatalogRow {
  part_code: string;
  price: number | null;
  photo_url: string | null;
  compatible_models: unknown[];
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

async function getLiveCatalogCount(
  // deno-lint-ignore no-explicit-any
  supabase: any
): Promise<number> {
  const { count } = await supabase
    .from('honda_catalog_index')
    .select('part_code', { count: 'exact', head: true });
  return typeof count === 'number' ? count : 0;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Gunakan metode POST.' }, 405);
  }

  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim();
  const supabaseServiceKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();

  if (!supabaseUrl || !supabaseServiceKey) {
    return jsonResponse(req, { error: 'Konfigurasi Supabase belum lengkap.' }, 500);
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false },
  });

  let body: SyncCatalogRequest = {};
  try {
    body = (await req.json()) as SyncCatalogRequest;
  } catch {}

  const action = body.action || 'sync_batch';

  if (action === 'get_state') {
    const [{ data: stateRow }, liveCatalogCount, { count: liveWarehouseCount }] =
      await Promise.all([
        supabase
          .from('honda_catalog_sync_state')
          .select('*')
          .eq('id', 'default')
          .maybeSingle(),
        getLiveCatalogCount(supabase),
        supabase
          .from('warehouse_parts')
          .select('part_code', { count: 'exact', head: true }),
      ]);

    return jsonResponse(req, {
      ok: true,
      action: 'get_state',
      state: stateRow || {
        id: 'default',
        last_product_page: 0,
        total_pages: 228,
        total_indexed: liveCatalogCount,
        status: 'idle',
      },
      liveCatalogCount,
      liveWarehouseCount: liveWarehouseCount ?? 0,
    });
  }

  if (action === 'reset_state') {
    if (body.clearIndex) {
      await supabase
        .from('honda_catalog_index')
        .delete()
        .neq('part_code', '__never__');
    }

    const liveCatalogCount = await getLiveCatalogCount(supabase);
    await supabase.from('honda_catalog_sync_state').upsert(
      {
        id: 'default',
        last_product_page: 0,
        total_indexed: liveCatalogCount,
        last_synced_at: new Date().toISOString(),
        status: 'reset',
      },
      { onConflict: 'id' }
    );

    return jsonResponse(req, {
      ok: true,
      action: 'reset_state',
      lastProductPage: 0,
      totalIndexed: liveCatalogCount,
    });
  }

  if (action === 'discover_motors') {
    const discovered = await scrapeMasterMotorCatalogDirectory();
    await supabase.from('honda_catalog_sync_state').upsert(
      {
        id: 'default',
        discovered_motor_links: discovered.motors,
        last_synced_at: new Date().toISOString(),
        status: 'motors_discovered',
      },
      { onConflict: 'id' }
    );

    return jsonResponse(req, {
      ok: true,
      action: 'discover_motors',
      counts: discovered.counts,
      sampleMotors: discovered.motors.slice(0, 10),
    });
  }

  if (action === 'sync_warehouse') {
    const { data: whData, error: whErr } = await supabase
      .from('warehouse_parts')
      .select(
        'part_code, substituted_by, official_name, price, price_source, photo_url, catalog_url'
      )
      .order('part_code', { ascending: true })
      .limit(2000);

    if (whErr || !Array.isArray(whData)) {
      return jsonResponse(
        req,
        { ok: false, error: whErr?.message || 'Gagal membaca warehouse_parts' },
        500
      );
    }

    const allWarehouseRows = whData as WarehousePartRow[];
    const allWhCodes = allWarehouseRows.map((r) => normalizePartCode(r.part_code)).filter(Boolean);

    const existingIndexMap = new Map<string, ExistingCatalogRow>();
    for (let i = 0; i < allWhCodes.length; i += 200) {
      const slice = allWhCodes.slice(i, i + 200);
      const { data: idxRows } = await supabase
        .from('honda_catalog_index')
        .select('part_code, price, photo_url, compatible_models')
        .in('part_code', slice);
      for (const row of (idxRows ?? []) as ExistingCatalogRow[]) {
        existingIndexMap.set(normalizePartCode(row.part_code), row);
      }
    }

    const targetWarehouseRows = body.forceAll
      ? allWarehouseRows
      : allWarehouseRows.filter((w) => {
          const code = normalizePartCode(w.part_code);
          const idx = existingIndexMap.get(code);
          if (!idx) return true;
          const idxMissingFields =
            idx.price === null ||
            !idx.photo_url ||
            !Array.isArray(idx.compatible_models) ||
            idx.compatible_models.length === 0;
          const whMissingFields =
            w.price === null || w.price <= 0 || !w.photo_url;
          return idxMissingFields || whMissingFields;
        });

    const offset = Math.max(0, Math.floor(body.offset ?? 0));
    const limit = Math.max(1, Math.min(200, Math.floor(body.limit ?? 120)));
    const batchRows = targetWarehouseRows.slice(offset, offset + limit);

    const warehouseOfficialNameMap = new Map<string, string>();
    const skuSet = new Set<string>();

    for (const row of batchRows) {
      const norm = normalizePartCode(row.part_code);
      if (norm.length >= 5) {
        skuSet.add(norm);
        if (row.official_name && !row.official_name.startsWith('Kode Pengganti:')) {
          warehouseOfficialNameMap.set(norm, row.official_name);
        }
      }
      if (row.substituted_by) {
        const subNorm = normalizePartCode(row.substituted_by);
        if (subNorm.length >= 5) {
          skuSet.add(subNorm);
        }
      }
    }

    const skuList = Array.from(skuSet);
    const collectedCandidates: CengkarengCandidate[] = [];
    const candidateByCode = new Map<string, CengkarengCandidate>();

    // Batch query comma-separated SKUs (40 SKUs per HTTP call)
    for (let i = 0; i < skuList.length; i += 40) {
      const chunk = skuList.slice(i, i + 40);
      const found = await fetchWcStoreBySkus(chunk);
      for (const cand of found) {
        collectedCandidates.push(cand);
        for (const cCode of cand.partCodes) {
          const norm = normalizePartCode(cCode);
          if (norm.length >= 5 && !candidateByCode.has(norm)) {
            candidateByCode.set(norm, cand);
          }
        }
      }
    }

    const catalogUpsertedCount = await upsertCandidatesToCatalogIndex(
      supabase,
      collectedCandidates,
      warehouseOfficialNameMap
    );

    // Backfill price & photo_url on public.warehouse_parts ONLY where price IS NULL or photo_url IS NULL
    let warehouseBackfilledCount = 0;
    for (const row of batchRows) {
      const normCode = normalizePartCode(row.part_code);
      const subCode = row.substituted_by ? normalizePartCode(row.substituted_by) : '';
      const cand =
        candidateByCode.get(normCode) ||
        (subCode ? candidateByCode.get(subCode) : undefined);

      if (!cand) continue;
      if (!isStrongPartCodeMatch(cand, [normCode, subCode].filter(Boolean))) {
        continue;
      }

      const patch: Record<string, unknown> = {};
      if (row.price === null && cand.priceIdr !== null && cand.priceIdr > 0) {
        patch.price = cand.priceIdr;
        patch.price_source = 'cengkareng';
      }
      if (row.photo_url === null && cand.photoUrl) {
        patch.photo_url = cand.photoUrl;
      }
      if (row.catalog_url === null && cand.url) {
        patch.catalog_url = cand.url;
      }

      if (Object.keys(patch).length > 0) {
        const { error: upErr } = await supabase
          .from('warehouse_parts')
          .update(patch)
          .eq('part_code', row.part_code);
        if (!upErr) {
          warehouseBackfilledCount += 1;
        }
      }
    }

    const totalIndexed = await getLiveCatalogCount(supabase);
    await supabase.from('honda_catalog_sync_state').upsert(
      {
        id: 'default',
        total_indexed: totalIndexed,
        last_synced_at: new Date().toISOString(),
        status: 'warehouse_synced',
      },
      { onConflict: 'id' }
    );

    return jsonResponse(req, {
      ok: true,
      action: 'sync_warehouse',
      totalWarehouseRows: allWarehouseRows.length,
      targetCount: targetWarehouseRows.length,
      offset,
      limit,
      processedCount: batchRows.length,
      hasMore: offset + batchRows.length < targetWarehouseRows.length,
      nextOffset: offset + batchRows.length,
      catalogMatchedCount: collectedCandidates.length,
      catalogUpsertedCount,
      warehouseBackfilledCount,
      totalIndexed,
    });
  }

  if (action === 'sync_terms') {
    const terms =
      Array.isArray(body.terms) && body.terms.length > 0
        ? body.terms.slice(0, 8)
        : ['22535', '06455', '44711', '23100', '31919', '88210'];

    const collected: CengkarengCandidate[] = [];
    for (const term of terms) {
      const res = await searchCengkarengCatalogTerm(term, 50);
      collected.push(...res.candidates);
    }

    if (body.enrichDetails) {
      await Promise.all(
        collected.slice(0, 12).map(async (c) => {
          if (c.url) {
            const detail = await fetchDetailPageMeta(c.url);
            if (detail.compatibleModels.length > 0) {
              c.compatibleModels = detail.compatibleModels;
            }
            if (detail.substituteCodes.length > 0) {
              c.substituteCodes = detail.substituteCodes;
            }
            if (detail.officialName) {
              c.officialName = detail.officialName;
            }
            if (detail.categoryName) {
              c.categoryName = detail.categoryName;
            }
          }
        })
      );
    }

    const upserted = await upsertCandidatesToCatalogIndex(supabase, collected);
    const totalIndexed = await getLiveCatalogCount(supabase);

    await supabase.from('honda_catalog_sync_state').upsert(
      {
        id: 'default',
        total_indexed: totalIndexed,
        last_synced_at: new Date().toISOString(),
        status: 'synced_terms',
      },
      { onConflict: 'id' }
    );

    return jsonResponse(req, {
      ok: true,
      action: 'sync_terms',
      termsProcessed: terms,
      upsertedCount: upserted,
      totalIndexed,
    });
  }

  if (action === 'sync_page') {
    const page = Math.max(1, Math.floor(body.page ?? body.startPage ?? 1));
    const pageRes = await fetchWcStorePage(page, 100);
    const upsertedCount = await upsertCandidatesToCatalogIndex(
      supabase,
      pageRes.candidates
    );
    const totalIndexed = await getLiveCatalogCount(supabase);

    if (pageRes.status === 200 && pageRes.rawCount > 0) {
      await supabase.from('honda_catalog_sync_state').upsert(
        {
          id: 'default',
          last_product_page: page,
          total_pages: pageRes.totalPages > 0 ? pageRes.totalPages : 228,
          total_indexed: totalIndexed,
          last_synced_at: new Date().toISOString(),
          status:
            pageRes.totalPages > 0 && page >= pageRes.totalPages
              ? 'completed'
              : 'in_progress',
        },
        { onConflict: 'id' }
      );
    }

    return jsonResponse(req, {
      ok: pageRes.status === 200,
      action: 'sync_page',
      page,
      httpStatus: pageRes.status,
      totalPages: pageRes.totalPages,
      totalProducts: pageRes.totalProducts,
      fetchedCount: pageRes.rawCount,
      validPartCodeCount: pageRes.validPartCodeCount,
      upsertedCount,
      totalIndexed,
      samplePartCodes: pageRes.distinctPartCodes.slice(0, 5),
      sampleProductIds: pageRes.productIds.slice(0, 5),
    });
  }

  // Default action: sync_batch
  const { data: stateRow } = await supabase
    .from('honda_catalog_sync_state')
    .select('last_product_page, total_pages')
    .eq('id', 'default')
    .maybeSingle();

  const startPage =
    typeof body.startPage === 'number' && body.startPage >= 1
      ? Math.floor(body.startPage)
      : ((stateRow?.last_product_page as number) || 0) + 1;
  const maxPages = Math.max(1, Math.min(5, Math.floor(body.maxPages ?? 1)));

  let totalUpserted = 0;
  let totalFetched = 0;
  let totalValidCodes = 0;
  let lastPageProcessed = startPage - 1;
  let detectedTotalPages = (stateRow?.total_pages as number) || 0;
  let detectedTotalProducts = 0;

  for (let p = startPage; p < startPage + maxPages; p += 1) {
    const pageRes = await fetchWcStorePage(p, 100);
    if (pageRes.totalPages > 0) {
      detectedTotalPages = pageRes.totalPages;
    }
    if (pageRes.totalProducts > 0) {
      detectedTotalProducts = pageRes.totalProducts;
    }
    if (pageRes.candidates.length === 0) break;

    const upserted = await upsertCandidatesToCatalogIndex(supabase, pageRes.candidates);
    totalFetched += pageRes.rawCount;
    totalValidCodes += pageRes.validPartCodeCount;
    totalUpserted += upserted;
    lastPageProcessed = p;

    if (detectedTotalPages > 0 && p >= detectedTotalPages) {
      break;
    }
  }

  const totalIndexed = await getLiveCatalogCount(supabase);

  await supabase.from('honda_catalog_sync_state').upsert(
    {
      id: 'default',
      last_product_page: lastPageProcessed,
      total_pages: detectedTotalPages,
      total_indexed: totalIndexed,
      last_synced_at: new Date().toISOString(),
      status:
        detectedTotalPages > 0 && lastPageProcessed >= detectedTotalPages
          ? 'completed'
          : 'in_progress',
    },
    { onConflict: 'id' }
  );

  return jsonResponse(req, {
    ok: true,
    action: 'sync_batch',
    startPage,
    lastPageProcessed,
    totalPages: detectedTotalPages,
    totalProducts: detectedTotalProducts,
    fetchedCount: totalFetched,
    validPartCodeCount: totalValidCodes,
    upsertedCount: totalUpserted,
    totalIndexed,
  });
});
