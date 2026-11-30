import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const envPath = fs.existsSync(path.join(projectRoot, '.env.local'))
  ? path.join(projectRoot, '.env.local')
  : path.join(projectRoot, '.env.production');

const envText = fs.readFileSync(envPath, 'utf8');
const urlMatch = /^VITE_SUPABASE_URL=(.+)$/m.exec(envText);
const keyMatch = /^VITE_SUPABASE_(?:PUBLISHABLE|ANON)_KEY=(.+)$/m.exec(envText);

if (!urlMatch || !keyMatch) {
  console.error('Konfigurasi VITE_SUPABASE_URL atau VITE_SUPABASE_PUBLISHABLE_KEY tidak ditemukan.');
  process.exit(1);
}

const supabaseUrl = urlMatch[1].trim();
const anonKey = keyMatch[1].trim();

function parseCliArgs(argv) {
  const flags = {
    warehouseOnly: false,
    reset: false,
    startPage: null,
    endPage: null,
    delayMs: 350,
  };

  for (const raw of argv) {
    const arg = raw.trim();
    if (arg === '--warehouse-only') {
      flags.warehouseOnly = true;
    } else if (arg === '--reset') {
      flags.reset = true;
    } else if (arg.startsWith('--start=')) {
      const n = Number.parseInt(arg.slice('--start='.length), 10);
      if (Number.isFinite(n) && n >= 1) flags.startPage = n;
    } else if (arg.startsWith('--end=')) {
      const n = Number.parseInt(arg.slice('--end='.length), 10);
      if (Number.isFinite(n) && n >= 1) flags.endPage = n;
    } else if (arg.startsWith('--max-pages=')) {
      const n = Number.parseInt(arg.slice('--max-pages='.length), 10);
      if (Number.isFinite(n) && n >= 1) flags.endPage = n;
    } else if (arg.startsWith('--delay=')) {
      const n = Number.parseInt(arg.slice('--delay='.length), 10);
      if (Number.isFinite(n) && n >= 0) flags.delayMs = n;
    }
  }

  return flags;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatDuration(totalSeconds) {
  const sec = Math.max(0, Math.round(totalSeconds));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function formatNumber(n) {
  return Number(n || 0).toLocaleString('en-US');
}

async function invokeSyncWithRetry(body, maxRetries = 3) {
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (attempt > 0) {
      const backoffMs = 800 * Math.pow(2, attempt - 1);
      console.warn(`  [Retry ${attempt}/${maxRetries}] Menunggu ${backoffMs}ms sebelum mencoba ulang...`);
      await sleep(backoffMs);
    }

    try {
      const res = await fetch(`${supabaseUrl}/functions/v1/sync-honda-catalog`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45000),
      });

      if (res.status === 429 || res.status >= 500) {
        lastError = new Error(`HTTP ${res.status}`);
        continue;
      }

      const data = await res.json();
      if (!res.ok || data?.ok === false) {
        lastError = new Error(data?.error || `HTTP ${res.status}`);
        continue;
      }

      return data;
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error('Gagal menghubungi sync-honda-catalog setelah 3 percobaan.');
}

async function runStage1DiscoverMotors() {
  console.log(
    '[Stage 1/3] Discovering master motor catalog links (#katalog-motor-bebek, #katalog-motor-matic, #katalog-motor-sport)...'
  );
  const motorRes = await invokeSyncWithRetry({ action: 'discover_motors' });
  console.log('Motor directory discovered:', JSON.stringify(motorRes.counts));
  return motorRes;
}

async function runStage2WarehouseSync(forceAll = false) {
  console.log(
    '[Stage 2/3] Syncing all live warehouse_parts codes into honda_catalog_index & backfilling missing price/photo_url...'
  );
  let offset = 0;
  const limit = 120;
  let totalMatched = 0;
  let totalUpserted = 0;
  let totalBackfilled = 0;
  let lastTotalIndexed = 0;
  let totalWarehouseRows = 0;

  while (true) {
    const res = await invokeSyncWithRetry({
      action: 'sync_warehouse',
      offset,
      limit,
      forceAll,
    });

    totalWarehouseRows = res.totalWarehouseRows || totalWarehouseRows;
    totalMatched += res.catalogMatchedCount || 0;
    totalUpserted += res.catalogUpsertedCount || 0;
    totalBackfilled += res.warehouseBackfilledCount || 0;
    lastTotalIndexed = res.totalIndexed || lastTotalIndexed;

    const doneCount = Math.min(res.targetCount || 0, offset + (res.processedCount || 0));
    console.log(
      `  [Warehouse Batch ${doneCount}/${res.targetCount || 0}] matched in catalog: ${
        res.catalogMatchedCount || 0
      } | upserted to index: ${res.catalogUpsertedCount || 0} | backfilled in warehouse: ${
        res.warehouseBackfilledCount || 0
      } | total in DB: ${formatNumber(lastTotalIndexed)}`
    );

    if (!res.hasMore || (res.processedCount || 0) === 0) {
      break;
    }
    offset = res.nextOffset;
    await sleep(350);
  }

  console.log(
    `Warehouse sync finished -> warehouse rows: ${totalWarehouseRows} | catalog upserted: ${totalUpserted} | warehouse backfilled: ${totalBackfilled} | total in DB: ${formatNumber(
      lastTotalIndexed
    )}`
  );
}

async function main() {
  const flags = parseCliArgs(process.argv.slice(2));

  if (flags.reset) {
    console.log('[Reset] Resetting sync checkpoint last_product_page = 0...');
    await invokeSyncWithRetry({ action: 'reset_state', clearIndex: false });
  }

  // Stage 1: Master Motor Directory
  await runStage1DiscoverMotors();

  // Stage 2: Warehouse-First Sync (584 live warehouse_parts)
  await runStage2WarehouseSync(flags.warehouseOnly);

  if (flags.warehouseOnly) {
    console.log('Mode --warehouse-only selesai.');
    return;
  }

  // Stage 3: Resumable Page-by-Page Full Catalog Pagination
  const stateRes = await invokeSyncWithRetry({ action: 'get_state' });
  const savedLastPage = Number(stateRes?.state?.last_product_page || 0);
  let totalPages = Number(stateRes?.state?.total_pages || 228);
  if (totalPages < 1) totalPages = 228;

  let startPage;
  if (flags.startPage !== null) {
    startPage = flags.startPage;
  } else if (flags.reset) {
    startPage = 1;
  } else if (savedLastPage > 0 && savedLastPage < totalPages) {
    startPage = savedLastPage + 1;
    console.log(
      `[Resume] Melanjutkan otomatis dari halaman ${startPage}/${totalPages} (last_product_page = ${savedLastPage})...`
    );
  } else {
    startPage = 1;
  }

  let endPage = flags.endPage !== null ? flags.endPage : totalPages;

  console.log(
    `[Stage 3/3] Syncing paginated catalog pages ${startPage}..${endPage} from WooCommerce Store API (delay: ${flags.delayMs}ms)...`
  );

  const loopStartTime = Date.now();
  let pagesCompleted = 0;
  let previousFirstCode = null;

  for (let page = startPage; page <= endPage; page += 1) {
    const pageRes = await invokeSyncWithRetry({
      action: 'sync_page',
      page,
    });

    if (pageRes.totalPages && pageRes.totalPages > 0) {
      totalPages = pageRes.totalPages;
      if (flags.endPage === null) {
        endPage = totalPages;
      }
    }

    pagesCompleted += 1;
    const elapsedSec = (Date.now() - loopStartTime) / 1000;
    const avgSecPerPage = elapsedSec / Math.max(1, pagesCompleted);
    const remainingPages = Math.max(0, endPage - page);
    const etaSec = remainingPages * avgSecPerPage;

    const firstSampleCode = pageRes.samplePartCodes?.[0] || '-';
    if (previousFirstCode && firstSampleCode !== '-' && firstSampleCode === previousFirstCode) {
      console.warn(
        `  [Peringatan] Halaman ${page} memiliki sample part_code pertama yang sama (${firstSampleCode}).`
      );
    }
    previousFirstCode = firstSampleCode;

    console.log(
      `[Page ${page}/${totalPages}] fetched: ${pageRes.fetchedCount ?? 0} | valid part_code: ${
        pageRes.validPartCodeCount ?? 0
      } | total in DB: ${formatNumber(pageRes.totalIndexed)} | elapsed: ${formatDuration(
        elapsedSec
      )} | ETA: ${formatDuration(etaSec)}`
    );

    if ((pageRes.fetchedCount ?? 0) === 0) {
      console.log(`Halaman ${page} kosong, menghentikan paginasi.`);
      break;
    }

    if (page < endPage && flags.delayMs > 0) {
      await sleep(flags.delayMs);
    }
  }

  const finalState = await invokeSyncWithRetry({ action: 'get_state' });
  console.log(
    `Sync katalog selesai -> halaman terakhir diproses: ${
      finalState?.state?.last_product_page ?? endPage
    }/${totalPages} | total produk di public.honda_catalog_index: ${formatNumber(
      finalState?.liveCatalogCount
    )}`
  );
}

main().catch((err) => {
  console.error('Error saat menjalankan sync-honda-cengkareng:', err?.message || err);
  process.exit(1);
});
