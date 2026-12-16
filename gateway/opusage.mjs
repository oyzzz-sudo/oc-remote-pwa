#!/usr/bin/env node
// Model usage query for OpenCode — adapted from the CC model-usage plugin's
// model-usage.mjs (zero-dependency Node script, zero token cost).
//
// OPTIONAL MODULE: this powers the "用量" (usage) panel in the web UI. It reads
// provider credential files directly from disk (plain text, chmod 600, never
// commit). Every path is env-overridable — point these at your own files or
// strip/adapt the module to your providers; the gateway runs fine without it
// (the panel just stays empty). Designed to be adapted by an agent reading this repo.
//
// Credential file env vars (all optional, fall back to the author's layout):
//   ZHIPU_KEY_FILE      — file whose contents are the GLM API key (bare token)
//   DS_KEY_FILE         — file whose contents are the DeepSeek API key
//   DS_USAGE_JSONL      — OpenCode usage ledger jsonl (local DeepSeek spend)
//   VOLC_AK_FILE / VOLC_SK_FILE — Volcengine AK/SK pair (speech API billing query)
//
// Differences from the CC original:
//   - GLM credential is read from a key file instead of the
//     ANTHROPIC_AUTH_TOKEN env var (which only exists inside Claude Code).
//   - The CC hook JSON emitters (--prompt-hook / SessionStart) are removed;
//     OpenCode has no hook-JSON contract. Piped stdout now just prints the
//     plain report.
//
// Modes:
//   TTY / --plain -> plain text report, for terminal use
//   --json        -> raw JSON for scripting
//
// Design rules (inherited):
//   - All remote calls run in parallel via Promise.allSettled; a single
//     failure only degrades its own line, never the others.
//   - 8s per-request timeout.
//   - Any unexpected error still exits 0; top-level try/catch as backstop.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MODE_PLAIN = process.argv.includes('--plain');
const MODE_JSON = process.argv.includes('--json');

const REQ_TIMEOUT_MS = 8000;
const HOME = process.env.HOME || '';
// Credential paths: env override first, author's ~/.claude/gateway/ layout as fallback.
const ZHIPU_KEY_FILE = process.env.ZHIPU_KEY_FILE || `${HOME}/.claude/gateway/zhipu.key`;

// ---------------------------------------------------------------------------
// HTTP (GLM / Zhipu)
// ---------------------------------------------------------------------------

async function fetchUsage(path) {
  // GLM APIs live on the Zhipu origin; the key file is the single source of
  // truth shared with the CC gateway.
  const origin = 'https://open.bigmodel.cn';
  const token = fs.readFileSync(ZHIPU_KEY_FILE, 'utf8').trim();
  if (!token) throw new Error('zhipu.key 为空');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQ_TIMEOUT_MS);
  try {
    const res = await fetch(`${origin}${path}`, {
      headers: { Authorization: token }, // bare token, no Bearer prefix
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = JSON.parse(await res.text());
    // Response is wrapped as {code, msg, data}; real payload lives in .data
    return json.data ?? json;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// DeepSeek
// ---------------------------------------------------------------------------

const DS_KEY_FILE = process.env.DS_KEY_FILE || `${HOME}/.claude/gateway/deepseek.key`;
const DS_USAGE_JSONL = process.env.DS_USAGE_JSONL || `${HOME}/.claude/gateway/usage.jsonl`;
const DS_BASE = 'https://api.deepseek.com';
// CNY per million tokens at peak rates; off-peak is half.
// Keep in sync with ~/.claude/gateway/usage-report.mjs.
const DS_PRICES = {
  'deepseek-flash': { inMiss: 2, inHit: 0.04, out: 8 },
  'deepseek-v4-pro': { inMiss: 9, inHit: 0.3, out: 27 },
};

async function fetchDeepSeekBalance() {
  const key = fs.readFileSync(DS_KEY_FILE, 'utf8').trim();
  if (!key) throw new Error('deepseek.key 为空');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQ_TIMEOUT_MS);
  try {
    const res = await fetch(`${DS_BASE}/user/balance`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    const b = j.balance_infos?.[0];
    if (!b) throw new Error('响应无 balance_infos');
    return {
      currency: b.currency || 'CNY',
      total: Number(b.total_balance || 0),
      granted: Number(b.granted_balance || 0),
      toppedUp: Number(b.topped_up_balance || 0),
      available: !!j.is_available,
    };
  } finally {
    clearTimeout(timer);
  }
}

// Aggregate the CC gateway's local ledger (one JSON line per proxied response)
// into spending figures. Pricing follows DeepSeek's peak/off-peak schedule:
// weekday 09-12 & 14-18 Beijing time is full price, everything else is half.
// "Today" also follows Beijing wall clock (ledger timestamps are UTC).
//
// Scope note: the ledger only records traffic proxied through the CC gateway.
// OpenCode talks to DeepSeek directly, so its spend shows up in the balance
// but not in these local estimates.
// Returns null when the ledger doesn't exist yet.
function summarizeDeepSeekLocal() {
  let raw;
  try {
    raw = fs.readFileSync(DS_USAGE_JSONL, 'utf8');
  } catch {
    return null;
  }
  const bj = (iso) => new Date(new Date(iso).getTime() + 8 * 3600000);
  const isPeak = (iso) => {
    const t = bj(iso);
    const h = t.getUTCHours();
    const weekday = t.getUTCDay() >= 1 && t.getUTCDay() <= 5;
    return weekday && ((h >= 9 && h < 12) || (h >= 14 && h < 18));
  };
  const today = bj(new Date().toISOString()).toISOString().slice(0, 10);
  const mk = () => ({ n: 0, cost: 0 });
  const all = mk();
  const tod = mk();
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    const p = DS_PRICES[r.model];
    if (!p) continue;
    const cost =
      ((r.input_tokens || 0) + (r.cache_creation_input_tokens || 0)) * p.inMiss +
      (r.cache_read_input_tokens || 0) * p.inHit +
      (r.output_tokens || 0) * p.out;
    const amt = (cost / 1e6) * (isPeak(r.ts) ? 1 : 0.5);
    all.n += 1;
    all.cost += amt;
    if (bj(r.ts).toISOString().slice(0, 10) === today) {
      tod.n += 1;
      tod.cost += amt;
    }
  }
  return { today: tod, all };
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const fmtInt = (n) => Number(n ?? 0).toLocaleString('en-US');

function fmtCost(c) {
  return c > 0 && c < 0.0001 ? `¥${c.toFixed(5)}` : `¥${c.toFixed(4)}`;
}

// Reset info for a subscription window: relative countdown first (that is
// what one acts on), absolute time in parentheses for reference.
function fmtReset(ms) {
  if (!ms) return '重置时间未知';
  const hoursLeft = (Number(ms) - Date.now()) / 3600000;
  const d = new Date(Number(ms));
  const p = (x) => String(x).padStart(2, '0');
  const abs = `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  let rel;
  if (hoursLeft >= 48) rel = `约${Math.round(hoursLeft / 24)}天后重置`;
  else if (hoursLeft >= 1) rel = `约${hoursLeft.toFixed(1)}小时后重置`;
  else rel = `约${Math.max(0, Math.round(hoursLeft * 60))}分钟后重置`;
  return `${rel}（${abs}）`;
}

// One line per subscription window: used/total (pct) + reset info.
function quotaLine(limit) {
  if (!limit) return null;
  const pct = `${limit.percentage ?? 0}%`;
  return {
    text: `${fmtInt(limit.currentValue)}/${fmtInt(limit.usage)}（${pct}），${fmtReset(limit.nextResetTime)}`,
    short: `${fmtInt(limit.currentValue)}/${fmtInt(limit.usage)}（${pct}）`,
  };
}

// unit:3 + number:5 -> 5-hour limit; unit:6 + number:1 -> monthly limit
function pickLimits(data) {
  const limits = Array.isArray(data?.limits) ? data.limits : [];
  const byKey = (unit, number) => limits.find((l) => l.unit === unit && l.number === number) || null;
  return { fiveHour: byKey(3, 5), monthly: byKey(6, 1) };
}

function failText(err) {
  return `查询失败（${err?.message || err}）`;
}

// ---------------------------------------------------------------------------
// Report building
// ---------------------------------------------------------------------------

// GLM is a subscription: what matters is how much of each window remains and
// when it resets. DeepSeek is pay-as-you-go: what matters is the balance left
// and what we actually spent (peak/off-peak pricing from the local ledger).
function summarizeDoubaoAsr() { // gateway server.mjs appends billed audio ms to asr-usage.json on every doubao success
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'asr-usage.json'), 'utf8'));
  } catch {
    return null;
  }
  const ms = Number(raw.ms) || 0;
  const FREE_MS = 20 * 3600 * 1000; // 录音文件识别 2.0 free quota: 20 hours
  return { ms, count: Number(raw.count) || 0, freeMs: FREE_MS, overMs: Math.max(0, ms - FREE_MS) };
}

// ---------------------------------------------------------------------------
// Volcengine billing OpenAPI (HMAC-SHA256 signature v4, service=billing, region=cn-beijing)
// AK/SK in two files (600, never commit), paths env-overridable (VOLC_AK_FILE / VOLC_SK_FILE) —
// the speech API key (X-Api-Key) CANNOT query billing; this is the only source for real balance/bill.
// ---------------------------------------------------------------------------

const VOLC_AK_FILE = process.env.VOLC_AK_FILE || `${HOME}/.claude/gateway/volc_ak`;
const VOLC_SK_FILE = process.env.VOLC_SK_FILE || `${HOME}/.claude/gateway/volc_sk`;
const VOLC_HOST = 'billing.volcengineapi.com';

function volcHmac(key, msg) { return crypto.createHmac('sha256', key).update(msg).digest(); }
function volcSha256Hex(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

async function volcBilling(action, bodyObj) { // bodyObj given -> POST JSON, else GET; returns parsed Result
  const ak = fs.readFileSync(VOLC_AK_FILE, 'utf8').trim();
  const sk = fs.readFileSync(VOLC_SK_FILE, 'utf8').trim();
  const region = 'cn-beijing', service = 'billing';
  const xdate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); // YYYYMMDDTHHMMSSZ
  const dateShort = xdate.slice(0, 8);
  const payload = bodyObj ? JSON.stringify(bodyObj) : '';
  const qs = `Action=${action}&Version=2022-01-01`; // actions here take no extra params (ListBill uses POST body)
  const canonicalRequest = [
    bodyObj ? 'POST' : 'GET', '/', qs,
    `host:${VOLC_HOST}\nx-date:${xdate}\n`,
    'host;x-date',
    volcSha256Hex(payload),
  ].join('\n');
  const stringToSign = [
    'HMAC-SHA256', xdate,
    `${dateShort}/${region}/${service}/request`,
    volcSha256Hex(canonicalRequest),
  ].join('\n');
  const kDate = volcHmac(sk, dateShort);
  const kSigning = volcHmac(volcHmac(volcHmac(kDate, region), service), 'request');
  const signature = volcHmac(kSigning, stringToSign).toString('hex');
  const auth = `HMAC-SHA256 Credential=${ak}/${dateShort}/${region}/${service}/request, SignedHeaders=host;x-date, Signature=${signature}`;
  const r = await fetch(`https://${VOLC_HOST}/?${qs}`, {
    method: bodyObj ? 'POST' : 'GET',
    headers: { 'X-Date': xdate, Authorization: auth, ...(bodyObj ? { 'Content-Type': 'application/json' } : {}) },
    body: payload || undefined,
    signal: AbortSignal.timeout(REQ_TIMEOUT_MS),
  });
  const j = await r.json();
  if (j?.ResponseMetadata?.Error) throw new Error(`${j.ResponseMetadata.Error.Code}: ${j.ResponseMetadata.Error.Message}`);
  return j?.Result ?? j;
}

async function volcSnapshot() { // real balance + this month's real bill items (per product)
  const bal = await volcBilling('QueryBalanceAcct');
  const period = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit' }).replace('/', '');
  let bill = null;
  try {
    bill = await volcBilling('ListBill', { Limit: 20, BillPeriod: period });
  } catch (e) { // bill data lags (T+1); balance alone still works
    console.error(`opusage: ListBill failed: ${e?.message || e}`);
  }
  const items = (bill?.ItemList || []).map((it) => ({ name: it.ProductName || it.ProductCode, amount: Number(it.PayAsAmount ?? it.Amount ?? 0) }))
    .filter((it) => it.amount !== 0 || /语音|识别|Speech/i.test(it.name));
  return { available: Number(bal?.AvailableBalance || 0), cash: Number(bal?.CashBalance || 0), period, items };
}

function buildReport({ quota, dsBalance, dsLocal, asr, volc }) {
  const lines = [];
  const shortParts = [];
  const level = quota.ok ? quota.value?.level || '' : '';

  lines.push(`【GLM ${level || '套餐'}·订阅】`);
  if (quota.ok) {
    const { fiveHour, monthly } = pickLimits(quota.value);
    const five = quotaLine(fiveHour);
    const mon = quotaLine(monthly);
    if (five) {
      lines.push(`- 5小时: ${five.text}`);
      shortParts.push(`5h ${five.short}`);
    }
    if (mon) {
      lines.push(`- 本月: ${mon.text}`);
      shortParts.push(`月 ${mon.short}`);
    }
    if (!five && !mon) lines.push('- 限额: 无数据');
  } else {
    lines.push(`- 限额: ${failText(quota.err)}`);
  }

  lines.push('');
  lines.push('【DeepSeek·按量计费】');
  if (dsBalance.ok) {
    const b = dsBalance.value;
    const extra = b.granted > 0 ? `（含赠送 ¥${b.granted.toFixed(2)}）` : '';
    lines.push(`- 余额: ¥${b.total.toFixed(2)}${extra}`);
    shortParts.push(`DS ¥${b.total.toFixed(2)}`);
  } else {
    lines.push(`- 余额: ${failText(dsBalance.err)}`);
  }
  if (dsLocal.ok && dsLocal.value) {
    const { today, all } = dsLocal.value;
    lines.push(`- 消耗: 今日 ${fmtCost(today.cost)} / 累计 ${fmtCost(all.cost)}（按峰谷价，仅 CC 网关流量）`);
  } else {
    lines.push(`- 消耗: ${dsLocal.ok ? '暂无记录' : failText(dsLocal.err)}`);
  }
  lines.push('- 充值: https://platform.deepseek.com/usage');

  lines.push('');
  lines.push('【火山引擎·豆包语音】');
  if (volc && volc.ok) {
    lines.push(`- 可用余额: ¥${volc.value.available.toFixed(2)}（实时）`);
    const items = volc.value.items || [];
    if (items.length) {
      for (const it of items.slice(0, 3)) lines.push(`- ${it.name}: ¥${it.amount.toFixed(2)}（${volc.value.period} 账单）`);
    } else {
      lines.push(`- 本月账单: ¥0（${volc.value.period}，免费额度内或当日账单未出）`);
    }
    shortParts.push(`火山 ¥${volc.value.available.toFixed(2)}`);
  } else {
    lines.push(`- 可用余额: ${volc && !volc.ok ? failText(volc.err) : '未配置 AK/SK'}`);
  }
  if (asr && asr.ms > 0) {
    // local tally (audio seconds counted at call time); the bill above is the authoritative money figure
    lines.push(`- 本地统计: ${(asr.ms / 60000).toFixed(1)} 分钟 / ${asr.count} 次（实时计次，费用以账单为准）`);
  }

  return lines.join('\n');
}

async function main() {
  const unwrap = (r) => (r.status === 'fulfilled' ? { ok: true, value: r.value } : { ok: false, err: r.reason });
  const [quota, dsBalance, volc] = await Promise.allSettled([
    fetchUsage('/api/monitor/usage/quota/limit'),
    fetchDeepSeekBalance(),
    volcSnapshot(), // throws when AK/SK files absent -> degrades its own line only
  ]);
  let dsLocal;
  try {
    dsLocal = { ok: true, value: summarizeDeepSeekLocal() }; // value may be null
  } catch (err) {
    dsLocal = { ok: false, err };
  }
  let asr;
  try {
    asr = summarizeDoubaoAsr(); // null when no doubao call has succeeded yet
  } catch (err) {
    asr = null;
  }
  const results = { quota: unwrap(quota), dsBalance: unwrap(dsBalance), dsLocal, asr, volc: unwrap(volc) };

  if (MODE_JSON) {
    process.stdout.write(
      JSON.stringify({
        quota: results.quota.ok ? results.quota.value : { error: String(results.quota.err) },
        deepseekBalance: results.dsBalance.ok ? results.dsBalance.value : { error: String(results.dsBalance.err) },
        deepseekLocal: results.dsLocal.ok ? results.dsLocal.value : { error: String(results.dsLocal.err) },
        asr: results.asr || null,
        volc: results.volc.ok ? results.volc.value : { error: String(results.volc.err) },
      })
    );
    return;
  }

  process.stdout.write(buildReport(results) + '\n');
}

// Never let anything escape: a usage query must never look like a failure.
try {
  await main();
} catch (err) {
  console.error(`opusage: ${err?.message || err}`);
  process.exit(0);
}
