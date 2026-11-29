import {
  LIVE_AVAILABLE, type Agent, type Autonomy, type Mode, type Setup, type Side,
  DEFAULT_SETUP, FILL_TPL, POS, SCRIPT, SEED_AGENTS, TAPE, VENUES,
} from "./data";
import { walk } from "./format";
import type { Candle, FeedName, Quote, Timeframe } from "./market";
import type { Signal } from "./signals";
import type { StocksStatus } from "./instruments";
import { DEFAULT_GLASS_ALPHA, type ThemeName } from "./theme";

export type Tab = "chat" | "approvals" | "blotter" | "scores" | "replay" | "console";
export type MobileTab = "floor" | "chat" | "approvals" | "markets" | "more";
export type Filter = "ALL" | "dir" | "exec" | "res" | "risk";

/** One line in the floor chat. `i` indexes SCRIPT; the others are operator-side events. */
export interface SeqEvent {
  t: number;
  i?: number;
  px?: number | null;
  queued?: boolean;
  user?: string;
  reply?: string;
  sysText?: string;
  /** A seat speaking in core's floor conversation: seat index, what it said, and who wrote it. */
  agent?: number;
  say?: string;
  model?: string;
  stub?: boolean;
  /** Core's conversation round this line belongs to: the chat draws a divider where a new round starts. */
  round?: string;
  /** How the speaker says they feel, where they stand, Research's picks, and who a talk-it-out line answers. */
  mood?: Mood;
  stance?: { symbol: string; view: "BULL" | "BEAR" | "FLAT"; conviction: number };
  picks?: string[];
  replyTo?: string;
  /** A lesson the seat wrote itself after its ideas were scored. */
  lesson?: boolean;
  /** Part of a debate on a large idea, and the verdict when it's the ruling. */
  debate?: "AGAINST" | "FOR" | "VERDICT";
  verdict?: "GO" | "HALF" | "NO";
}
export const MOODS = ["confident", "excited", "calm", "cautious", "unsure", "sceptical", "worried"] as const;
export type Mood = (typeof MOODS)[number];
export interface Fill {
  side: Side;
  k: string;
  q: number;
  agent: string;
  t: number;
  px: number;
  status: "FILLED" | "SETTLED";
  /** Quantity is in real asset units (from core), not the prototype's reference book, so it isn't scaled to paper capital. */
  raw?: boolean;
  /** Filled on a broker paper account instead of core's paper venue. */
  venue?: "alpaca-paper" | "binance-testnet";
}
export interface Approval {
  id: string;
  who: number;
  side: Side;
  k: string;
  q: number;
  why: string;
  t: number;
  kind: Autonomy;
  mult: number;
  /** Quantity is in real asset units (from core): not scaled to paper capital. */
  raw?: boolean;
}

/** A seat's paper book as reported by core. P&L and exposure are USD; positions are asset units keyed by desk symbol. */
export interface CoreBook {
  pnl: number;
  exposure: number;
  positions: Array<{ k: string; qty: number }>;
}

/** A seat's paper track record from core (see the scorecard message). Rates are 0..1, or null before there is data. */
export interface Score {
  agentId: string;
  role: string;
  name: string;
  model: string;
  ideas: number;
  scored: number;
  hits: number;
  hitRate: number | null;
  avgReturnPct: number | null;
  fills: number;
  vetoes: number;
  closes: number;
  wins: number;
  winRate: number | null;
  pnl: number;
  maxDrawdown: number;
}

export interface CoreNews {
  id: string;
  source: string;
  title: string;
  url: string | null;
  publishedAt: number;
  tag: "MACRO" | "FLOW" | "VENUE" | "ON-CHAIN" | "MARKET" | "FILING";
  symbols: string[];
}

export interface DeskState {
  agents: Agent[];
  series: number[][];
  centerOpen: boolean;
  tab: Tab;
  mTab: MobileTab;
  sel: number | null;
  filter: Filter;
  draft: string;
  halted: boolean;
  setup: Setup;
  mode: Mode;
  confirmLive: boolean;
  /** Shows the "Live trading is not available yet" notice. */
  liveNotice: boolean;
  setupNotice: boolean;
  /** Current onboarding step (0-5) while the setup overlay is open. */
  onbStep: number;
  chartSrc: "tv" | "native";
  chartSym: string;
  chartTf: Timeframe;
  /** The chart fills the window. */
  chartFull: boolean;
  /** Show agents' ideas as markers on the native chart. */
  chartSignals: boolean;
  /** Agents' ideas from core, by desk symbol. Empty while core isn't connected. */
  signals: Record<string, Signal[]>;
  /** Bumped when core adds instruments to the tape (see addInstruments in data.ts). */
  instrumentsRev: number;
  /** US stocks: whether core has them, and the market clock. Null until core answers. */
  stocks: StocksStatus | null;
  /** Per desk key, whether that stock's market is open (absent for crypto). */
  market: Record<string, boolean>;
  live: Record<string, Quote>;
  ref: Record<string, number>;
  /** Candles by `${symbol}|${timeframe}`, oldest first. */
  kl: Record<string, Candle[]>;
  feed: FeedName;
  funding: number | null;
  fx: number | null;
  gotLive: boolean;
  /** Link to Bourse Core's agent stream. While "live" the scripted simulation is paused. */
  core: "connecting" | "live" | "offline";
  /** Per-seat books from core, by seat index. Only seats that have traded appear. */
  coreBook: Record<number, CoreBook>;
  /** Track records from core, by core agent id (seats and guest agents). Empty while core isn't connected. */
  scores: Record<string, Score>;
  seq: SeqEvent[];
  fills: Fill[];
  approvals: Approval[];
  /** Seats working on a line in a floor round right now: seat index → when they started. */
  thinking: Record<number, number>;
  /** Headlines from core's news feeds, newest first. Empty without core: the panel shows its sample. */
  news: CoreNews[];
  now: number;
  theme: ThemeName;
  glassAlpha: number;
  sysDark: boolean;
  vw: number;
}

export function makeFills(live: Record<string, Quote>, now: number): Fill[] {
  return FILL_TPL.map((x) => ({
    side: x.side, k: x.k, q: x.q, agent: x.agent, t: now - x.ago * 1000,
    px: live[x.k].px * (1 + x.off), status: x.ago > 2000 ? "SETTLED" : "FILLED",
  }));
}

/** Stamp the current price onto order-type script events. */
export function seqPx(seq: SeqEvent[], live: Record<string, Quote>): SeqEvent[] {
  return seq.map((e) => {
    if (e.i === undefined) return e;
    const ev = SCRIPT[e.i];
    return ev.kind === "trade" || ev.kind === "intent" ? { ...e, px: live[ev.k].px } : e;
  });
}

export function createInitialState(now: number): DeskState {
  const live: Record<string, Quote> = {};
  const ref: Record<string, number> = {};
  for (const t of TAPE) {
    live[t.k] = { px: t.seed, chg: 0, vol: 0 };
    ref[t.k] = t.seed;
  }
  const seq = seqPx([0, 1, 2, 3, 4].map((i, j) => ({ i, t: now - (5 - j) * 47000 })), live);
  return {
    agents: SEED_AGENTS.map((a) => ({ ...a, tools: a.tools.slice(), paused: false })),
    series: SEED_AGENTS.map((a, i) =>
      walk(26, 7 + i * 31, a.pnl >= 0 ? 0.22 : -0.28).map((v) => a.pnl + (POS[i] ? (v - 100) * 140 : 0)),
    ),
    centerOpen: true, tab: "chat", mTab: "floor", sel: null, filter: "ALL", draft: "", halted: false,
    setup: { ...DEFAULT_SETUP, on: { ...DEFAULT_SETUP.on }, vals: {}, agentsOn: DEFAULT_SETUP.agentsOn.slice() },
    mode: "demo", confirmLive: false, liveNotice: false, setupNotice: false, onbStep: 0,
    chartSrc: "tv", chartSym: "BTCUSDT", chartTf: "5m", chartFull: false, chartSignals: true, signals: {}, instrumentsRev: 0, stocks: null, market: {},
    live, ref, kl: {}, feed: "CONNECTING", funding: null, fx: null, gotLive: false, core: "connecting", coreBook: {}, scores: {},
    seq, fills: makeFills(live, now),
    news: [],
    thinking: {},
    approvals: [
      { id: "A1", who: 3, side: "BUY", k: "SOLUSDT", q: 900, why: "SOL ranks top decile on momentum and carry is positive. Confidence 0.68.", t: now - 95000, kind: "SUGGEST", mult: 1 },
      { id: "A2", who: 7, side: "SELL", k: "BTCUSDT", q: 3, why: "Crowd long at the 88th percentile with funding skewed long. Small fade into strength.", t: now - 240000, kind: "SUGGEST", mult: 1 },
    ],
    now, theme: "dark", glassAlpha: DEFAULT_GLASS_ALPHA, sysDark: true, vw: 1280,
  };
}

/** Parsed paper capital. The prototype scales its $12.5M reference book to this. */
export function capitalOf(setup: Setup): number {
  return parseFloat(String(setup.capital).replace(/[^0-9.]/g, "")) || 100000;
}
export const bookScale = (setup: Setup): number => capitalOf(setup) / 12.5e6;

export function venuesReady(setup: Setup): Array<{ id: string; name: string }> {
  if (!LIVE_AVAILABLE) return []; // no venue can be live while live trading does not exist
  return VENUES.filter((v) => {
    if (!setup.on["venue." + v.id]) return false;
    return String(setup.vals["venue." + v.id + "." + v.field] || "").trim().length > 0;
  });
}

/** Mark-to-market P&L of agent i in raw (reference-book) dollars. */
export function rawPnl(i: number, live: Record<string, Quote>, ref: Record<string, number>): number {
  const p = POS[i];
  return SEED_AGENTS[i].pnl + (p ? p.q * (live[p.k].px - ref[p.k]) : 0);
}

/** One simulation step: drift prices (if offline), roll sparklines, and maybe play the next script line. */
export function tickState(s: DeskState, autoplay: boolean): Partial<DeskState> {
  const now = Date.now();
  const out: Partial<DeskState> = { now };
  let live = s.live;
  if (!s.gotLive) {
    live = { ...s.live }; // keep core's instruments; only the built-in tape drifts in simulation
    for (const t of TAPE) {
      const px = s.live[t.k].px * (1 + (Math.random() - 0.49) * 0.0012);
      live[t.k] = { px, chg: (px / t.seed - 1) * 100, vol: 0 };
    }
    out.live = live;
  }
  out.series = s.series.map((ser, i) =>
    s.agents[i].paused ? ser : ser.slice(1).concat([s.core === "live" ? (s.coreBook[i]?.pnl ?? 0) : rawPnl(i, live, s.ref)]),
  );

  if (!s.halted && autoplay && s.core !== "live" && Math.random() < 0.5) {
    let last: SeqEvent | null = null;
    for (let j = s.seq.length - 1; j >= 0; j--) {
      if (s.seq[j].i !== undefined) { last = s.seq[j]; break; }
    }
    const ni = last && last.i !== undefined ? (last.i + 1) % SCRIPT.length : 0;
    const ev = SCRIPT[ni];
    const isOrder = ev.kind === "trade" || ev.kind === "intent";
    const ag = s.agents[ev.who];
    const auto = isOrder && ag.autonomy === "AUTO" && !ag.paused;
    const e: SeqEvent = { i: ni, t: now, px: isOrder ? live[ev.k].px : null, queued: isOrder && !auto };
    out.seq = s.seq.concat([e]).slice(-80);
    if (isOrder && auto) {
      const fill: Fill = { side: ev.side, k: ev.k, q: ev.q, agent: ag.name, t: now, px: e.px as number, status: "FILLED" };
      out.fills = [fill].concat(s.fills).slice(0, 40);
    } else if (isOrder) {
      out.approvals = s.approvals
        .concat([{
          id: "A" + e.t, who: ev.who, side: ev.side, k: ev.k, q: ev.q,
          why: ev.kind === "intent" ? ev.why : "Execute the floor's agreed order.",
          t: e.t, kind: ag.autonomy, mult: 1,
        }])
        .slice(-20);
    }
  }
  return out;
}
