import { createHash } from 'node:crypto';
import type { Headline } from './news';

/**
 * SEC EDGAR, for the US stocks on the floor: free, no key, official.
 *
 * - New filings (8-K, 10-Q, 10-K, insider Form 4, and a few more) become headlines on the floor, tagged FILING, with a
 *   link to the document. Research and the desks read them like any other headline: quoted, never instructions.
 * - Fundamentals from the companies' own XBRL data: last quarter's revenue and net income with the change on a year
 *   earlier, and diluted EPS. One compact line per stock, shown to the models next to the price.
 *
 * The SEC asks every caller to say who they are in the User-Agent (a name and a contact email) and to stay under 10
 * requests a second. Core sends BOURSE_SEC_USER_AGENT when set, a generic project name otherwise, keeps well under the
 * rate (one request at a time, a pause between), and caches: filings every 30 minutes, fundamentals twice a day.
 * Everything it gets back is untrusted and checked.
 */

export type EdgarGet = (url: string, headers: Record<string, string>) => Promise<unknown>;

export interface Fundamentals {
  symbol: string;
  /** Last reported quarter: period end, and when it was filed. */
  periodEnd: string;
  filed: string;
  revenue: number | null;
  revenueYoYPct: number | null;
  netIncome: number | null;
  netIncomeYoYPct: number | null;
  epsDiluted: number | null;
}

export const DEFAULT_SEC_AGENT = 'Bourse-Dealing-Director/0.1 (+https://github.com/djroken/Bourse-Dealing-Director)';

/** Forms worth a headline, and how to say them. */
const FORMS: Record<string, string> = {
  '8-K': 'a current report (8-K)',
  '10-Q': 'its quarterly report (10-Q)',
  '10-K': 'its annual report (10-K)',
  '4': 'an insider trade (Form 4)',
  'S-1': 'a registration statement (S-1)',
  'SC 13D': 'a 5%+ ownership stake (13D)',
  'SC 13G': 'a 5%+ ownership stake (13G)',
  'DEF 14A': 'its proxy statement',
};
/** 8-K item codes that matter most, in plain words. */
const ITEMS: Record<string, string> = {
  '1.01': 'a material agreement', '1.02': 'an ended agreement', '1.03': 'bankruptcy', '2.01': 'an acquisition or sale of assets',
  '2.02': 'results of operations', '2.03': 'a new obligation', '2.05': 'restructuring costs', '2.06': 'impairments',
  '3.01': 'a listing notice', '4.01': 'an auditor change', '4.02': 'non-reliance on past statements', '5.02': 'executive or board changes',
  '5.07': 'shareholder vote results', '7.01': 'Reg FD disclosure', '8.01': 'other events',
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strAt = (a: unknown, i: number, max = 120): string => (Array.isArray(a) && typeof a[i] === 'string' ? (a[i] as string).slice(0, max) : '');
const cik10 = (n: number) => String(n).padStart(10, '0');

/** company_tickers.json → ticker → CIK. */
export function parseTickers(body: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!isObj(body)) return out;
  for (const v of Object.values(body)) {
    if (!isObj(v) || typeof v.ticker !== 'string' || typeof v.cik_str !== 'number' || !Number.isInteger(v.cik_str)) continue;
    const t = v.ticker.toUpperCase();
    if (/^[A-Z.]{1,12}$/.test(t) && !out.has(t)) out.set(t, v.cik_str);
  }
  return out;
}

/** A company's recent filings (submissions JSON) → headlines for the forms worth one, filed since `since` (YYYY-MM-DD). */
export function parseFilings(body: unknown, symbol: string, cik: number, since: string, seenAt: number): Headline[] {
  if (!isObj(body) || !isObj(body.filings) || !isObj(body.filings.recent)) return [];
  const r = body.filings.recent;
  const n = Array.isArray(r.form) ? Math.min(r.form.length, 200) : 0;
  const out: Headline[] = [];
  for (let i = 0; i < n; i++) {
    const form = strAt(r.form, i, 16);
    const date = strAt(r.filingDate, i, 10);
    const acc = strAt(r.accessionNumber, i, 25);
    if (!FORMS[form] || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < since || !/^\d{10}-\d{2}-\d{6}$/.test(acc)) continue;
    const doc = strAt(r.primaryDocument, i, 120);
    const items = strAt(r.items, i, 80).split(',').map((x) => x.trim()).filter((x) => ITEMS[x]).map((x) => ITEMS[x]!);
    const title = `${symbol} filed ${FORMS[form]}${form === '8-K' && items.length ? `: ${[...new Set(items)].slice(0, 2).join(', ')}` : ''}`;
    const url = /^[\w.-]{1,120}$/.test(doc) ? `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}/${doc}` : null;
    const at = Date.parse(`${date}T12:00:00Z`);
    out.push({
      id: createHash('sha1').update(`edgar|${acc}`).digest('hex').slice(0, 16),
      source: 'SEC EDGAR', title, url, publishedAt: Math.min(at, seenAt), tag: 'FILING', symbols: [symbol],
    });
  }
  return out;
}

interface Fact { start?: string; end: string; val: number; form: string; filed: string }
/** companyconcept JSON → the facts in one unit, checked. */
export function parseConcept(body: unknown, unit: string): Fact[] {
  if (!isObj(body) || !isObj(body.units) || !Array.isArray(body.units[unit])) return [];
  return (body.units[unit] as unknown[]).filter((f): f is Fact =>
    isObj(f) && typeof f.end === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f.end) && typeof f.val === 'number' && Number.isFinite(f.val) &&
    typeof f.form === 'string' && typeof f.filed === 'string' && (f.start === undefined || (typeof f.start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f.start))),
  );
}

const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

/** The latest three-month value, and the one ending about a year before it. */
export function latestQuarter(facts: Fact[]): { cur: Fact; prev: Fact | null } | null {
  const q = facts.filter((f) => f.start && days(f.start, f.end) >= 80 && days(f.start, f.end) <= 100 && /^10-[QK]/.test(f.form));
  if (!q.length) return null;
  const byEnd = new Map<string, Fact>();
  for (const f of q) {
    const had = byEnd.get(f.end);
    if (!had || f.filed > had.filed) byEnd.set(f.end, f); // the latest filing of a period wins (restatements)
  }
  const sorted = [...byEnd.values()].sort((a, b) => a.end.localeCompare(b.end));
  const cur = sorted.at(-1)!;
  const prev = sorted.find((f) => Math.abs(days(f.end, cur.end) - 365) <= 20) ?? null;
  return { cur, prev };
}

const pctChange = (cur: number, prev: number | undefined | null): number | null =>
  prev === undefined || prev === null || prev === 0 ? null : Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10;

/** "$94.9B", "$812M", "-$1.2B". */
export const money = (n: number): string => {
  const a = Math.abs(n);
  const s = a >= 1e9 ? `${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(0)}M` : `${Math.round(a).toLocaleString('en-US')}`;
  return `${n < 0 ? '-' : ''}$${s}`;
};

/** One line for the models: plain numbers, sourced, dated. */
export function fundamentalsLine(f: Fundamentals): string {
  const parts = [
    f.revenue !== null ? `revenue ${money(f.revenue)}${f.revenueYoYPct !== null ? ` (${f.revenueYoYPct >= 0 ? '+' : ''}${f.revenueYoYPct}% y/y)` : ''}` : '',
    f.netIncome !== null ? `net income ${money(f.netIncome)}${f.netIncomeYoYPct !== null ? ` (${f.netIncomeYoYPct >= 0 ? '+' : ''}${f.netIncomeYoYPct}% y/y)` : ''}` : '',
    f.epsDiluted !== null ? `diluted EPS ${f.epsDiluted.toFixed(2)}` : '',
  ].filter(Boolean);
  return `${f.symbol} last quarter to ${f.periodEnd} (SEC filing ${f.filed}): ${parts.join(', ')}`;
}

export function createEdgar(opts: {
  get: EdgarGet;
  userAgent?: string;
  /** The US stocks on the floor right now. */
  symbols: () => string[];
  now?: () => number;
  onFilings: (h: Headline[]) => void;
  log?: { warn: (m: string) => void };
  /** Pause between requests. Default 200 ms (5 a second, half the SEC's limit). */
  gapMs?: number;
  sleep?: (ms: number) => Promise<void>;
}) {
  const now = opts.now ?? Date.now;
  const headers = { 'User-Agent': (opts.userAgent ?? DEFAULT_SEC_AGENT).slice(0, 200), Accept: 'application/json' };
  const gap = opts.gapMs ?? 200;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let tickers: { map: Map<string, number>; at: number } | null = null;
  const seen = new Set<string>();
  const fund = new Map<string, { f: Fundamentals | null; at: number }>();
  let lastError: string | null = null;
  let polling = false;
  let timer: NodeJS.Timeout | undefined;

  const get = async (url: string): Promise<unknown> => {
    await sleep(gap);
    return opts.get(url, headers);
  };
  const cikOf = async (symbol: string): Promise<number | null> => {
    if (!tickers || now() - tickers.at > 24 * 3_600_000) tickers = { map: parseTickers(await get('https://www.sec.gov/files/company_tickers.json')), at: now() };
    return tickers.map.get(symbol.replace('-', '.')) ?? tickers.map.get(symbol) ?? null;
  };

  async function fundamentalsOf(symbol: string, cik: number): Promise<Fundamentals | null> {
    const concept = async (name: string, unit = 'USD') => {
      try {
        return parseConcept(await get(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik10(cik)}/us-gaap/${name}.json`), unit);
      } catch {
        return []; // a concept the company doesn't report
      }
    };
    let rev = latestQuarter(await concept('RevenueFromContractWithCustomerExcludingAssessedTax'));
    const revAlt = latestQuarter(await concept('Revenues'));
    if (!rev || (revAlt && revAlt.cur.end > rev.cur.end)) rev = revAlt ?? rev;
    const ni = latestQuarter(await concept('NetIncomeLoss'));
    const eps = latestQuarter(await concept('EarningsPerShareDiluted', 'USD/shares'));
    const ref = rev?.cur ?? ni?.cur;
    if (!ref) return null;
    const same = (q: { cur: Fact; prev: Fact | null } | null) => (q && q.cur.end === ref.end ? q : null);
    const r = same(rev);
    const n = same(ni);
    const e = same(eps);
    return {
      symbol, periodEnd: ref.end, filed: ref.filed,
      revenue: r ? r.cur.val : null, revenueYoYPct: r ? pctChange(r.cur.val, r.prev?.val) : null,
      netIncome: n ? n.cur.val : null, netIncomeYoYPct: n ? pctChange(n.cur.val, n.prev?.val) : null,
      epsDiluted: e ? e.cur.val : null,
    };
  }

  async function poll(): Promise<Headline[]> {
    if (polling) return [];
    polling = true;
    const fresh: Headline[] = [];
    try {
      const since = new Date(now() - 3 * 86_400_000).toISOString().slice(0, 10);
      for (const symbol of opts.symbols().slice(0, 20)) {
        try {
          const cik = await cikOf(symbol);
          if (cik === null) continue;
          for (const h of parseFilings(await get(`https://data.sec.gov/submissions/CIK${cik10(cik)}.json`), symbol, cik, since, now())) {
            if (seen.has(h.id)) continue;
            seen.add(h.id);
            fresh.push(h);
          }
          const f = fund.get(symbol);
          if (!f || now() - f.at > 12 * 3_600_000) fund.set(symbol, { f: await fundamentalsOf(symbol, cik), at: now() });
          lastError = null;
        } catch (e) {
          lastError = e instanceof Error ? e.message.slice(0, 160) : 'failed';
          opts.log?.warn(`SEC EDGAR: ${symbol}: ${lastError}${/403/.test(lastError) ? ' (the SEC wants a name and email: set BOURSE_SEC_USER_AGENT="Your Name you@example.com")' : ''}`);
        }
      }
      if (fresh.length) opts.onFilings(fresh.sort((a, b) => a.publishedAt - b.publishedAt));
      return fresh;
    } finally {
      polling = false;
    }
  }

  return {
    poll,
    /** The compact fundamentals line for a stock, if known. */
    lineFor: (symbol: string): string | null => {
      const f = fund.get(symbol)?.f;
      return f ? fundamentalsLine(f) : null;
    },
    status: () => ({ stocks: opts.symbols(), withFundamentals: [...fund.entries()].filter(([, v]) => v.f).map(([k]) => k), lastError, userAgentSet: !!opts.userAgent }),
    start(everyMs = 30 * 60_000): void {
      if (timer) return;
      void poll();
      timer = setInterval(() => void poll(), everyMs);
      timer.unref();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
