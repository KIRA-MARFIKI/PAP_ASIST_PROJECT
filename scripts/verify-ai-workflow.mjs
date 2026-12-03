import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

function loadEnvConfig() {
  const candidates = ['.env.local', '.env.production', '.env'];
  let supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
  let anonKey =
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    '';

  for (const name of candidates) {
    const fullPath = path.join(projectRoot, name);
    if (!fs.existsSync(fullPath)) continue;
    const raw = fs.readFileSync(fullPath, 'utf8');
    if (!supabaseUrl) {
      const m = /^VITE_SUPABASE_URL=(.+)$/m.exec(raw);
      if (m) supabaseUrl = m[1].trim().replace(/^["']|["']$/g, '');
    }
    if (!anonKey) {
      const m = /^VITE_SUPABASE_(?:PUBLISHABLE|ANON)_KEY=(.+)$/m.exec(raw);
      if (m) anonKey = m[1].trim().replace(/^["']|["']$/g, '');
    }
  }

  if (!supabaseUrl || !anonKey) {
    throw new Error(
      'Missing VITE_SUPABASE_URL or VITE_SUPABASE_PUBLISHABLE_KEY / VITE_SUPABASE_ANON_KEY in .env files.'
    );
  }

  return { supabaseUrl: supabaseUrl.replace(/\/+$/, ''), anonKey };
}

const { supabaseUrl, anonKey } = loadEnvConfig();
const endpoint = `${supabaseUrl}/functions/v1/search-part`;

async function callSearchPart(payload) {
  const startedAt = Date.now();
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
    },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON (HTTP ${response.status}): ${text.slice(0, 300)}`);
  }
  return {
    status: response.status,
    elapsedMs: Date.now() - startedAt,
    data: json,
  };
}

function normCode(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function getCode(r) {
  return r?.partCode || r?.kodePart || '';
}

function getName(r) {
  return r?.officialName || r?.namaResmi || '';
}

function topCodesSummary(results, limit = 5) {
  return (results || [])
    .slice(0, limit)
    .map((r) => `${getCode(r)}${r.inWarehouse ? '*' : ''}`)
    .join(', ');
}

function sanitizeCell(value) {
  return String(value ?? '-')
    .replace(/\|/g, '/')
    .replace(/\r?\n/g, ' ')
    .trim();
}

async function runAudit1HealthCheck() {
  console.log('\n## Audit 1: AI Provider Health Check (`mode: "ai_health_check"`)');
  const { status, elapsedMs, data } = await callSearchPart({ mode: 'ai_health_check' });
  if (status !== 200 || !data?.ok || !Array.isArray(data?.providers)) {
    throw new Error(`Audit 1 failed (HTTP ${status}): ${JSON.stringify(data)}`);
  }

  console.log(`HTTP ${status} (${elapsedMs} ms)`);
  console.log('| Secret Slot | Configured | Key Type | Model | HTTP | OK | Latency (ms) | Error Code |');
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const p of data.providers) {
    console.log(
      `| ${sanitizeCell(p.slot)} | ${p.configured ? 'YES' : 'NO'} | ${sanitizeCell(p.keyType)} | ${sanitizeCell(p.model)} | ${sanitizeCell(p.httpStatus)} | ${p.ok ? 'PASS' : 'FAIL'} | ${sanitizeCell(p.latencyMs)} | ${sanitizeCell(p.errorCode || 'NONE')} |`
    );
  }

  const healthyCount = data.providers.filter((p) => p.ok).length;
  if (healthyCount === 0) {
    throw new Error('Audit 1 failed: zero AI providers returned ok=true.');
  }
  console.log(`Audit 1 Summary: ${healthyCount}/${data.providers.length} configured provider slots healthy.`);
  return data.providers;
}

async function runAudit2RefinementProof() {
  console.log('\n## Audit 2: Simulated Incomplete Draft & Cross-AI Refinement Proof');

  const cases = [
    {
      label: 'busi untuk beat (simulateIncompleteFastDraft=true)',
      payload: { query: 'busi untuk beat', simulateIncompleteFastDraft: true },
      verify(res) {
        const trace = res.aiTrace || {};
        const codes = (res.results || []).map((r) => normCode(getCode(r)));
        const hasK25 = codes.some((c) => c.startsWith('31919K25'));
        const hasCrossKarbu = codes.some(
          (c) => c.startsWith('31916KRM') || c.startsWith('31926KRM') || c.startsWith('98059')
        );
        const refinedAny = Boolean(trace.stage1Refined || trace.stage3Refined);
        const refinerAny = Boolean(trace.stage1Refiner || trace.stage3Refiner);
        return {
          pass: refinedAny && refinerAny && hasK25 && hasCrossKarbu,
          reason: `refined=${refinedAny}, refiner=${trace.stage1Refiner || trace.stage3Refiner || '-'}, hasK25=${hasK25}, hasCrossKarbu=${hasCrossKarbu}`,
        };
      },
    },
    {
      label: 'busi untuk beat (live)',
      payload: { query: 'busi untuk beat' },
      verify(res) {
        const codes = (res.results || []).map((r) => normCode(getCode(r)));
        const hasK25 = codes.some((c) => c.startsWith('31919K25'));
        const hasCrossKarbu = codes.some(
          (c) => c.startsWith('31916KRM') || c.startsWith('31926KRM') || c.startsWith('98059')
        );
        return {
          pass: hasK25 && hasCrossKarbu,
          reason: `hasK25=${hasK25}, hasCrossKarbu=${hasCrossKarbu}`,
        };
      },
    },
    {
      label: 'lampu rem beat terbaru (live)',
      payload: { query: 'lampu rem beat terbaru' },
      verify(res) {
        const results = res.results || [];
        const badBrakePad = results.some((r) => /^(06430|06455|35340)/.test(normCode(getCode(r))));
        return {
          pass: res.isHondaPart === true && results.length > 0 && !badBrakePad,
          reason: `count=${results.length}, badBrakePad=${badBrakePad}`,
        };
      },
    },
  ];

  console.log('| Case | Stage 1 Winner | S1 Refined | S1 Refiner | Stage 3 Winner | S3 Refined | Top Codes | Verdict |');
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- |');

  let failed = 0;
  for (const item of cases) {
    const { status, data } = await callSearchPart(item.payload);
    const trace = data.aiTrace || {};
    const check = status === 200 ? item.verify(data) : { pass: false, reason: `HTTP ${status}` };
    if (!check.pass) failed += 1;
    console.log(
      `| ${sanitizeCell(item.label)} | ${sanitizeCell(trace.stage1Winner)} | ${trace.stage1Refined ? 'YES' : 'NO'} | ${sanitizeCell(trace.stage1Refiner)} | ${sanitizeCell(trace.stage3Winner)} | ${trace.stage3Refined ? 'YES' : 'NO'} | ${sanitizeCell(topCodesSummary(data.results, 5))} | ${check.pass ? 'PASS' : 'FAIL'} (${sanitizeCell(check.reason)}) |`
    );
  }

  if (failed > 0) {
    throw new Error(`Audit 2 failed: ${failed} case(s) did not pass.`);
  }
}

async function runAudit3AhassBenchmarks() {
  console.log('\n## Audit 3: AHASS Sparepart Specialist Live Benchmarks');

  const benchmarks = [
    {
      query: 'busi untuk beat',
      assert(res) {
        const codes = (res.results || []).map((r) => normCode(getCode(r)));
        const hasK25 = codes.some((c) => c.startsWith('31919K25'));
        const hasKarbu = codes.some(
          (c) => c.startsWith('31916KRM') || c.startsWith('31926KRM') || c.startsWith('98059')
        );
        return {
          pass: res.isHondaPart === true && hasK25 && hasKarbu,
          note: `K25=${hasK25}, KRM/98059=${hasKarbu}`,
        };
      },
    },
    {
      query: 'busi beat 2010',
      assert(res) {
        const codes = (res.results || []).map((r) => normCode(getCode(r)));
        const hasKarbu = codes.some(
          (c) => c.startsWith('31916KRM') || c.startsWith('31926KRM') || c.startsWith('98059')
        );
        const topIsKarbu = codes.length > 0 && /^(31916KRM|31926KRM|98059)/.test(codes[0]);
        return {
          pass: res.isHondaPart === true && hasKarbu && topIsKarbu,
          note: `top=${codes[0] || '-'}, topIsKarbu=${topIsKarbu}`,
        };
      },
    },
    {
      query: 'busi beat 2022',
      assert(res) {
        const codes = (res.results || []).map((r) => normCode(getCode(r)));
        const hasEsp = codes.some((c) => c.startsWith('31919K25') || c.startsWith('31919K0J'));
        const topIsNotKarbu = codes.length > 0 && !/^(31916KRM|31926KRM|98059)/.test(codes[0]);
        return {
          pass: res.isHondaPart === true && hasEsp && topIsNotKarbu,
          note: `top=${codes[0] || '-'}, hasEsp=${hasEsp}`,
        };
      },
    },
    {
      query: 'lampu rem beat',
      assert(res) {
        const results = res.results || [];
        const codes = results.map((r) => normCode(getCode(r)));
        const hasLamp = codes.some((c) => /^(34906|34901|337)/.test(c));
        const hasBad = codes.some((c) => /^(06430|06455|35340)/.test(c));
        return {
          pass: res.isHondaPart === true && hasLamp && !hasBad,
          note: `hasLamp=${hasLamp}, badBrake=${hasBad}`,
        };
      },
    },
    {
      query: 'lampu rem beat terbaru',
      assert(res) {
        const results = res.results || [];
        const codes = results.map((r) => normCode(getCode(r)));
        const hasLamp =
          codes.some((c) => /^(34906|34901|337)/.test(c)) ||
          results.some((r) => /LAMPU|BULB|STOP|TAIL|STOPLAMP/i.test(`${getName(r)} ${r.fitmentGroup || ''}`));
        const hasBad = codes.some((c) => /^(06430|06455|35340)/.test(c));
        return {
          pass: res.isHondaPart === true && results.length > 0 && hasLamp && !hasBad,
          note: `count=${results.length}, hasLamp=${hasLamp}`,
        };
      },
    },
    {
      query: 'perpak deksel vario 125 tahun 2020',
      assert(res) {
        const results = res.results || [];
        const codes = results.map((r) => normCode(getCode(r)));
        const headIdx = codes.findIndex((c) => c.startsWith('12251'));
        const coverIdx = codes.findIndex((c) => c.startsWith('12391'));
        const headBeforeCover = headIdx !== -1 && (coverIdx === -1 || headIdx < coverIdx);
        return {
          pass: res.isHondaPart === true && headBeforeCover,
          note: `12251@${headIdx}, 12391@${coverIdx}`,
        };
      },
    },
    {
      query: 'kampas rem depan stylo',
      assert(res) {
        const results = res.results || [];
        const codes = results.map((r) => normCode(getCode(r)));
        const hasFrontPad = codes.some((c) => c.startsWith('06455'));
        const hasRearShoe = codes.some((c) => /^(06430|43130|43125)/.test(c));
        return {
          pass: res.isHondaPart === true && hasFrontPad && !hasRearShoe,
          note: `has06455=${hasFrontPad}, hasRear=${hasRearShoe}`,
        };
      },
    },
    {
      query: 'filter udara vario 160',
      assert(res) {
        const results = res.results || [];
        const codes = results.map((r) => normCode(getCode(r)));
        const hasElement = codes.some((c) => c.startsWith('17220K2S'));
        const hasCoverOrPipe = results.some(
          (r) =>
            /^(17225|17253|19105|17236)/.test(normCode(getCode(r))) ||
            /COVER SARINGAN|PIPA SARINGAN|SELANG PEMBUANGAN/i.test(getName(r))
        );
        return {
          pass: res.isHondaPart === true && hasElement && !hasCoverOrPipe,
          note: `has17220K2S=${hasElement}, coverOrPipe=${hasCoverOrPipe}`,
        };
      },
    },
    {
      query: 'kampas rem belakang beat',
      assert(res) {
        const results = res.results || [];
        const codes = results.map((r) => normCode(getCode(r)));
        const hasRear = codes.some((c) => /^(06430|43130|43125)/.test(c));
        const hasFront = codes.some((c) => c.startsWith('06455'));
        return {
          pass: res.isHondaPart === true && hasRear && !hasFront,
          note: `hasRear=${hasRear}, hasFront=${hasFront}`,
        };
      },
    },
  ];

  console.log('| Query | Results | Top 5 Codes | Latency (ms) | Advisory | Status |');
  console.log('| --- | --- | --- | --- | --- | --- |');

  let passCount = 0;
  for (const bench of benchmarks) {
    const { status, elapsedMs, data } = await callSearchPart({ query: bench.query });
    const verdict = status === 200 ? bench.assert(data) : { pass: false, note: `HTTP ${status}` };
    if (verdict.pass) passCount += 1;
    console.log(
      `| ${sanitizeCell(bench.query)} | ${(data.results || []).length} | ${sanitizeCell(topCodesSummary(data.results, 5))} | ${elapsedMs} | ${sanitizeCell((data.workshopAdvisory || '').slice(0, 55))} | ${verdict.pass ? 'PASS' : 'FAIL'} (${sanitizeCell(verdict.note)}) |`
    );
  }

  console.log(`\nAudit 3 Summary: ${passCount}/${benchmarks.length} benchmarks PASSED.`);
  if (passCount !== benchmarks.length) {
    throw new Error(`Audit 3 failed: only ${passCount}/${benchmarks.length} benchmarks passed.`);
  }
}

async function main() {
  console.log(`Running PaP Asist 3-Stage AHASS Live QA against ${endpoint}`);
  await runAudit1HealthCheck();
  await runAudit2RefinementProof();
  await runAudit3AhassBenchmarks();
  console.log('\nALL QA AUDITS PASSED cleanly.');
}

main().catch((err) => {
  console.error('\nQA VERIFICATION FAILED:', err.message || err);
  process.exit(1);
});
