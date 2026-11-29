import { parseFeedList, type Feed } from './news';
import { existsSync } from 'node:fs';

export interface CoreConfig {
  host: string;
  port: number;
  allowedOrigins: string[];
  /** How often the market-data feed is polled. */
  feedIntervalMs: number;
  /** Where the encrypted secret store lives. */
  dataDir: string;
  /** Raw BOURSE_MASTER_KEY. Undefined disables the secret store. */
  masterKey?: string;
  /** Where Ollama listens. */
  ollamaHost: string;
  /** Bearer token for /mcp. Unset (or under 16 characters) leaves MCP switched off. */
  mcpToken?: string;
  /** Model calls per provider per UTC day (0 = unlimited). A runaway-loop guard; raise it if you want more. */
  modelDailyCap: { ollama: number; openrouter: number };
  /** Calls a day to OpenRouter's free models across all seats (OPENROUTER_FREE_DAILY_CAP, default 45, 0 = no limit). */
  freeDailyCap?: number;
  /** Let free-model seats also make background market checks (BOURSE_FREE_BACKGROUND). Off: they think in floor rounds only. */
  freeBackground?: boolean;
  /** BOURSE_MODEL_AUTO=paper: model seats on AUTO trade their own ideas on the paper venue. Unset: the saved setting. */
  modelAuto?: boolean;
  /** Append every scored idea to <dataDir>/ideas.jsonl, a training/eval log that survives restarts. Default on. */
  ideaLog?: boolean;
  /** Minutes after an idea that its outcome is measured. Default 15. */
  scoreHorizonMin?: number;
  /** Keep paper books, scorecards and seat settings in <dataDir>/state.json across restarts. Default on. */
  persist?: boolean;
  /** Extra crypto coins with a Binance USDT market, comma-separated (BOURSE_CRYPTO, e.g. "DOGE,ADA"). */
  extraCrypto?: string;
  /** US stock tickers (BOURSE_STOCKS). Only used when an Alpaca key is configured; default SPY,AAPL,NVDA,TSLA. */
  stocks?: string;
  /** Append every model call in a floor round to <dataDir>/talk.jsonl (prompt, reply, idea). Default on. */
  talkLog?: boolean;
  /** Talk-it-out replies per floor round (BOURSE_TALK_REPLIES, 0-4, default 2). */
  talkReplies?: number;
  /** Floor-talk ideas at or above this confidence are debated first (BOURSE_DEBATE_MIN_CONF, 0-1, or off). Default 0.7. */
  debateMinConfidence?: number;
  /** SEC EDGAR filings and fundamentals for the US stocks on the floor (BOURSE_EDGAR, default on when stocks are). */
  edgar?: boolean;
  /** The User-Agent sent to the SEC, which asks for a name and contact email (BOURSE_SEC_USER_AGENT). */
  secUserAgent?: string;
  /** Debates per floor round (BOURSE_DEBATES_PER_ROUND, 0-3). Default 1. */
  debatesPerRound?: number;
  /** Minutes between floor conversation rounds (BOURSE_TALK_MIN). 0 = only when the owner asks. Default 15. */
  talkMin?: number;
  /** Route owner-approved orders to a broker paper account instead of core's paper venue. Default: core's paper venue. */
  venues?: { stocks: boolean; crypto: boolean };
  /** Public RSS/Atom feeds for headlines (BOURSE_NEWS_FEEDS). Empty = off. Default: a few free crypto and macro feeds. */
  newsFeeds?: Feed[];
}

const DEFAULT_ORIGINS = ['http://localhost:3000', 'http://127.0.0.1:3000'];

/** The project used to be called Hermes. The old HERMES_* names keep working for now; BOURSE_* wins when both are set. */
function pick(env: NodeJS.ProcessEnv, name: `BOURSE_${string}`): string | undefined {
  return env[name]?.trim() || env[name.replace('BOURSE_', 'HERMES_')]?.trim() || undefined;
}

/** Existing installs keep their encrypted keys: use ./.hermes if it exists and ./.bourse does not. */
function dataDir(env: NodeJS.ProcessEnv): string {
  const set = pick(env, 'BOURSE_DATA_DIR');
  if (set) return set;
  return existsSync('.hermes') && !existsSync('.bourse') ? '.hermes' : '.bourse';
}

function capOf(v: string | undefined, dflt: number): number {
  if (v === undefined || v.trim() === '') return dflt;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`daily cap must be a whole number >= 0, got "${v}"`);
  return n;
}

function horizonOf(v: string | undefined): number {
  if (v === undefined || v.trim() === '') return 15;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1 || n > 1440) throw new Error(`BOURSE_SCORE_HORIZON_MIN must be between 1 and 1440 minutes, got "${v}"`);
  return n;
}

function venueOf(v: string | undefined, name: string, id: string): boolean {
  if (v === undefined || /^(sim|paper|off|0|false|no)$/i.test(v)) return false;
  if (v.toLowerCase() === id) return true;
  throw new Error(`${name} must be "sim" or "${id}", got "${v}"`);
}

function talkOf(v: string | undefined): number {
  if (v === undefined || v.trim() === '') return 15;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1440) throw new Error(`BOURSE_TALK_MIN must be between 0 and 1440 minutes, got "${v}"`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): CoreConfig {
  const port = Number(env.CORE_PORT ?? 4000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`CORE_PORT must be an integer between 0 and 65535, got "${env.CORE_PORT}"`);
  }
  const origins = (env.CORE_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);
  return {
    // Loopback by default: core has no authentication, so it must not listen on the network unless you decide it should.
    host: env.CORE_HOST?.trim() || '127.0.0.1',
    port,
    allowedOrigins: origins.length ? origins : DEFAULT_ORIGINS,
    feedIntervalMs: 5000,
    dataDir: dataDir(env),
    masterKey: pick(env, 'BOURSE_MASTER_KEY'),
    mcpToken: pick(env, 'BOURSE_MCP_TOKEN'),
    ollamaHost: env.OLLAMA_HOST?.trim() || 'http://127.0.0.1:11434',
    modelDailyCap: { ollama: capOf(env.OLLAMA_DAILY_CAP, 0), openrouter: capOf(env.OPENROUTER_DAILY_CAP, 200) },
    freeDailyCap: capOf(env.OPENROUTER_FREE_DAILY_CAP, 45),
    freeBackground: /^(1|on|true|yes)$/i.test(pick(env, 'BOURSE_FREE_BACKGROUND') ?? ''),
    ...(pick(env, 'BOURSE_MODEL_AUTO') !== undefined ? { modelAuto: /^(paper|1|on|true|yes)$/i.test(pick(env, 'BOURSE_MODEL_AUTO')!) } : {}),
    ideaLog: !/^(0|off|false|no)$/i.test(pick(env, 'BOURSE_IDEA_LOG') ?? ''),
    scoreHorizonMin: horizonOf(pick(env, 'BOURSE_SCORE_HORIZON_MIN')),
    persist: !/^(0|off|false|no)$/i.test(pick(env, 'BOURSE_PERSIST') ?? ''),
    extraCrypto: pick(env, 'BOURSE_CRYPTO'),
    stocks: pick(env, 'BOURSE_STOCKS'),
    talkMin: talkOf(pick(env, 'BOURSE_TALK_MIN')),
    talkLog: !/^(0|off|false|no)$/i.test(pick(env, 'BOURSE_TALK_LOG') ?? ''),
    debateMinConfidence: (() => {
      const v = pick(env, 'BOURSE_DEBATE_MIN_CONF');
      if (v === undefined) return 0.7;
      if (/^(off|false|no|none)$/i.test(v)) return 2; // above any confidence: never debates
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error(`BOURSE_DEBATE_MIN_CONF must be 0 to 1 or off, got "${v}"`);
      return n;
    })(),
    edgar: !/^(0|off|false|no)$/i.test(pick(env, 'BOURSE_EDGAR') ?? ''),
    ...(pick(env, 'BOURSE_SEC_USER_AGENT') ? { secUserAgent: pick(env, 'BOURSE_SEC_USER_AGENT')!.replace(/[^\x20-\x7e]/g, '').slice(0, 200) } : {}),
    debatesPerRound: (() => {
      const v = pick(env, 'BOURSE_DEBATES_PER_ROUND');
      if (v === undefined) return 1;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0 || n > 3) throw new Error(`BOURSE_DEBATES_PER_ROUND must be 0 to 3, got "${v}"`);
      return n;
    })(),
    talkReplies: (() => {
      const v = pick(env, 'BOURSE_TALK_REPLIES');
      if (v === undefined) return 2;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0 || n > 4) throw new Error(`BOURSE_TALK_REPLIES must be 0 to 4, got "${v}"`);
      return n;
    })(),
    newsFeeds: parseFeedList(pick(env, 'BOURSE_NEWS_FEEDS')),
    venues: {
      stocks: venueOf(pick(env, 'BOURSE_VENUE_STOCKS'), 'BOURSE_VENUE_STOCKS', 'alpaca-paper'),
      crypto: venueOf(pick(env, 'BOURSE_VENUE_CRYPTO'), 'BOURSE_VENUE_CRYPTO', 'binance-testnet'),
    },
  };
}

export const isLoopback = (host: string): boolean =>
  host === 'localhost' || host === '::1' || host === '127.0.0.1' || host.startsWith('127.');
