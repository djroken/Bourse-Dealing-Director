import { describe, expect, it } from 'vitest';
import { NewsMsgSchema } from 'shared';
import { DEFAULT_SEC_AGENT, createEdgar, fundamentalsLine, latestQuarter, money, parseConcept, parseFilings, parseTickers } from '../src/edgar';
import { createEngine, type FloorSocket } from '../src/engine';
import { createTalk } from '../src/talk';
import { DEFAULT_CRYPTO, type Instrument } from '../src/instruments';
import type { Advisor } from '../src/models';

const NOW = Date.UTC(2026, 10, 29, 23, 0);
const TICKERS = { 0: { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' }, 1: { cik_str: 1045810, ticker: 'NVDA', title: 'NVIDIA CORP' }, 2: { cik_str: 'x', ticker: 'BAD' } };
const SUBMISSIONS = {
  cik: '0000320193', name: 'Apple Inc.',
  filings: { recent: {
    accessionNumber: ['0000320193-26-000101', '0000320193-26-000100', '0000320193-26-000090', '0000320193-26-000050', 'not-an-accession'],
    filingDate: ['2026-11-28', '2026-11-27', '2026-11-27', '2026-10-01', '2026-11-28'],
    form: ['8-K', '4', 'SD', '10-Q', '8-K'],
    primaryDocument: ['aapl-8k_20261128.htm', 'xslF345X05/form4.xml', 'sd.htm', 'aapl-20260927.htm', 'x.htm'],
    items: ['2.02,9.01', '', '', '', '2.02'],
  } },
};
const fact = (start: string, end: string, val: number, form = '10-Q', filed = end) => ({ start, end, val, form, filed, fy: 2026, fp: 'Q3' });
const REVENUE = { units: { USD: [
  fact('2025-06-29', '2025-09-27', 94_930_000_000, '10-K', '2025-10-31'),
  fact('2024-10-01', '2025-09-27', 391_000_000_000, '10-K', '2025-10-31'), // a full year: ignored
  fact('2026-06-28', '2026-09-26', 100_400_000_000, '10-K', '2026-10-30'),
  fact('2026-06-28', '2026-09-26', 100_500_000_000, '10-K/A', '2026-11-15'), // restated: the later filing wins
] } };
const NET = { units: { USD: [fact('2025-06-29', '2025-09-27', 14_740_000_000), fact('2026-06-28', '2026-09-26', 13_100_000_000, '10-K')] } };
const EPS = { units: { 'USD/shares': [fact('2026-06-28', '2026-09-26', 0.87, '10-K')] } };

describe('parsing EDGAR', () => {
  it('maps tickers to CIKs, skipping junk', () => {
    expect([...parseTickers(TICKERS)]).toEqual([['AAPL', 320193], ['NVDA', 1045810]]);
  });
  it('turns recent filings into headlines: only forms worth one, only since the cutoff, 8-K items in words, a link to the document', () => {
    const h = parseFilings(SUBMISSIONS, 'AAPL', 320193, '2026-11-26', NOW);
    expect(h.map((x) => x.title)).toEqual(['AAPL filed a current report (8-K): results of operations', 'AAPL filed an insider trade (Form 4)']);
    expect(h[0]).toMatchObject({ source: 'SEC EDGAR', tag: 'FILING', symbols: ['AAPL'], url: 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000101/aapl-8k_20261128.htm' });
    expect(h[1]!.url).toBeNull(); // a path in primaryDocument isn't a plain file name: no link rather than a wrong one
    for (const x of h) expect(NewsMsgSchema.safeParse({ type: 'news', ...x, ts: 1 }).success).toBe(true);
    expect(parseFilings({ nope: 1 }, 'AAPL', 1, '2026-01-01', NOW)).toEqual([]);
  });
  it('takes the latest three-month quarter, with the same quarter a year before, preferring the latest filing of a period', () => {
    const q = latestQuarter(parseConcept(REVENUE, 'USD'))!;
    expect(q.cur).toMatchObject({ end: '2026-09-26', val: 100_500_000_000, form: '10-K/A' });
    expect(q.prev).toMatchObject({ end: '2025-09-27', val: 94_930_000_000 });
    expect(latestQuarter(parseConcept({ units: { USD: [fact('2025-01-01', '2025-12-31', 1, '10-K')] } }, 'USD'))).toBeNull(); // no quarter
    expect(parseConcept({ units: { USD: [{ end: 'soon', val: 1 }] } }, 'USD')).toEqual([]);
    expect([money(100_500_000_000), money(812_000_000), money(-1_234_000_000)]).toEqual(['$100.5B', '$812M', '-$1.2B']);
  });
});

describe('the EDGAR desk', () => {
  const sec = (fail?: number) => {
    const calls: Array<{ url: string; ua: string }> = [];
    const get = async (url: string, headers: Record<string, string>) => {
      calls.push({ url, ua: headers['User-Agent']! });
      if (fail) throw new Error(`HTTP ${fail}`);
      if (url.endsWith('company_tickers.json')) return TICKERS;
      if (url.includes('/submissions/CIK0000320193.json')) return SUBMISSIONS;
      if (url.includes('/submissions/')) return { filings: { recent: { form: [] } } };
      if (url.includes('CIK0000320193/us-gaap/RevenueFromContractWithCustomerExcludingAssessedTax')) return REVENUE;
      if (url.includes('CIK0000320193/us-gaap/NetIncomeLoss')) return NET;
      if (url.includes('CIK0000320193/us-gaap/EarningsPerShareDiluted')) return EPS;
      throw new Error('HTTP 404');
    };
    return { calls, get };
  };

  it('posts new filings once, builds a fundamentals line, says who it is, and paces itself', async () => {
    const { calls, get } = sec();
    const posted: string[][] = [];
    const gaps: number[] = [];
    const ed = createEdgar({ get, symbols: () => ['AAPL', 'NVDA'], now: () => NOW, onFilings: (h) => posted.push(h.map((x) => x.title)), sleep: async (ms) => void gaps.push(ms) });
    await ed.poll();
    expect(posted).toEqual([['AAPL filed an insider trade (Form 4)', 'AAPL filed a current report (8-K): results of operations']]);
    expect(ed.lineFor('AAPL')).toBe('AAPL last quarter to 2026-09-26 (SEC filing 2026-11-15): revenue $100.5B (+5.9% y/y), net income $13.1B (-11.1% y/y), diluted EPS 0.87');
    expect(ed.lineFor('NVDA')).toBeNull();
    expect(new Set(calls.map((c) => c.ua))).toEqual(new Set([DEFAULT_SEC_AGENT]));
    expect(gaps.every((g) => g === 200)).toBe(true);
    const n = calls.length;
    await ed.poll();
    expect(posted).toHaveLength(1); // nothing new
    expect(calls.length - n).toBe(2); // only the two submissions: tickers and fundamentals are cached
  });

  it('a refusal is reported with what to do about it, and a set User-Agent is sent', async () => {
    const { calls, get } = sec(403);
    const warned: string[] = [];
    const ed = createEdgar({ get, userAgent: 'Jo Bloggs jo@example.com', symbols: () => ['AAPL'], now: () => NOW, onFilings: () => {}, log: { warn: (m) => warned.push(m) }, sleep: async () => {} });
    await ed.poll();
    expect(calls[0]!.ua).toBe('Jo Bloggs jo@example.com');
    expect(warned[0]).toContain('set BOURSE_SEC_USER_AGENT');
    expect(ed.status()).toMatchObject({ lastError: 'HTTP 403', userAgentSet: true });
  });
});

class FakeSocket implements FloorSocket {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  on() {
    return this;
  }
}

describe('fundamentals reach the floor', () => {
  it('model seats see each stock\'s latest quarter next to the prices', async () => {
    const prompts: string[] = [];
    const advisor: Advisor = {
      handles: (id) => id.startsWith('ollama:'),
      advise: async () => ({ ok: false, reason: 'unused' }),
      status: () => ({ ollama: { host: '', used: 0, cap: 0 }, openrouter: { keySet: false, used: 0, cap: 0 } }),
      converse: async (_m, p) => (prompts.push(p.user), { ok: true, text: '{"say":"Ok.","idea":null}' }),
    };
    const aapl: Instrument = { symbol: 'AAPL', kind: 'stock', label: 'AAPL', dp: 2, tv: 'AAPL' };
    const engine = createEngine({ now: () => NOW, advisor, instruments: [...DEFAULT_CRYPTO, aapl] });
    engine.addClient(new FakeSocket());
    engine.agents.find((a) => a.config.role === 'Quant / Signals')!.config.model = 'ollama:q';
    engine.pushTick('BTC-USDT', { price: 96_000, change24h: 1, source: 'binance' });
    await createTalk({ engine, now: () => NOW, intervalMs: 0, fundamentalsFor: (s) => (s === 'AAPL' ? 'AAPL last quarter to 2026-09-26 (SEC filing 2026-11-15): revenue $100.5B (+5.9% y/y)' : null) }).runRound();
    expect(prompts[0]).toContain("Fundamentals (from the companies' own SEC filings):\n- AAPL last quarter to 2026-09-26 (SEC filing 2026-11-15): revenue $100.5B (+5.9% y/y)");
  });
});
