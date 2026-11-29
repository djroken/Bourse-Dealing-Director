import { describe, expect, it } from 'vitest';
import { AgentChatMsgSchema } from 'shared';
import { createEngine, type FloorSocket } from '../src/engine';
import { createTalk, parseTalk } from '../src/talk';
import type { Advisor } from '../src/models';
import type { Headline } from '../src/news';

class FakeSocket implements FloorSocket {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  on() {
    return this;
  }
  of(t: string) {
    return this.sent.filter((m) => m.type === t);
  }
}
const NOW = Date.UTC(2026, 10, 4, 22, 0);
const tick = (price: number, change24h: number) => ({ price, change24h, source: 'binance' });
const SYMS = ['BTC-USDT', 'SOL-USDT'];

describe('how a seat says it feels', () => {
  it('reads mood, stance and picks, keeping only known moods and floor symbols', () => {
    expect(parseTalk('{"say":"I like SOL.","mood":"Confident","stance":{"symbol":"sol-usdt","view":"bull","conviction":1.7},"picks":["SOL-USDT","DOGE-USDT","sol-usdt","BTC-USDT"]}', SYMS)).toEqual({
      say: 'I like SOL.', idea: null, mood: 'confident', stance: { symbol: 'SOL-USDT', view: 'BULL', conviction: 1 }, picks: ['SOL-USDT', 'BTC-USDT'],
    });
    expect(parseTalk('{"say":"Meh.","mood":"furious","stance":{"symbol":"DOGE-USDT","view":"BULL"}}', SYMS)).toEqual({ say: 'Meh.', idea: null });
  });
});

function floor(converse: NonNullable<Advisor['converse']>, headlines: Headline[] = []) {
  const prompts: Array<{ model: string; user: string }> = [];
  const advisor: Advisor = {
    handles: (id) => id.startsWith('ollama:'),
    advise: async () => ({ ok: false, reason: 'unused' }),
    status: () => ({ ollama: { host: '', used: 0, cap: 0 }, openrouter: { keySet: false, used: 0, cap: 0 } }),
    converse: async (model, p, t, m) => (prompts.push({ model, user: p.user }), converse(model, p, t, m)),
  };
  const engine = createEngine({ now: () => NOW, cooldownMs: 1e12, advisor });
  const ws = new FakeSocket();
  engine.addClient(ws);
  engine.pushTick('SOL-USDT', tick(215, 4.1));
  engine.pushTick('BTC-USDT', tick(96_000, -0.4));
  ws.sent.length = 0;
  const set = (role: string, model: string) => (engine.agents.find((a) => a.config.role === role)!.config.model = model);
  return { engine, ws, prompts, set, talk: (replies?: number) => createTalk({ engine, now: () => NOW, intervalMs: 0, headlines: () => headlines, ...(replies === undefined ? {} : { replies }) }) };
}

const SOL_NEWS: Headline = { id: 'h1', source: 'CoinDesk', title: 'Solana DEX volume jumps as SOL leads majors', url: null, publishedAt: NOW - 600_000, tag: 'ON-CHAIN', symbols: ['SOL-USDT'] };

describe('a round where the floor talks it out', () => {
  it('Research speaks right after the Director, and its picks reach every later speaker', async () => {
    const { ws, prompts, set, talk } = floor(async () => ({ ok: true, text: '{"say":"Noted.","mood":"calm","stance":null,"idea":null}' }), [SOL_NEWS]);
    set('Quant / Signals', 'ollama:quant');
    await talk().runRound();
    const roles = ws.of('chat').map((m) => m.role);
    expect(roles.slice(0, 2)).toEqual(['Dealing Director', 'Research / News']);
    const research = ws.of('chat')[1]!;
    expect(research).toMatchObject({ stub: true, mood: 'unsure', picks: ['SOL-USDT'] });
    expect(String(research.text)).toContain('Worth a look: SOL-USDT');
    expect(prompts.find((p) => p.model === 'ollama:quant')!.user).toContain("Research's picks this round: SOL-USDT. Say what you make of them.");
    for (const m of ws.of('chat')) expect(AgentChatMsgSchema.safeParse(m).success, JSON.stringify(m)).toBe(true);
  });

  it('seats that disagree answer each other by name, with how they feel now; the close says who is bull and who is bear', async () => {
    const replies: Record<string, string[]> = {
      'ollama:quant': [
        '{"say":"SOL momentum is clean, Kite. I am buying.","mood":"confident","stance":{"symbol":"SOL-USDT","view":"BULL","conviction":0.8},"idea":{"symbol":"SOL-USDT","side":"BUY","confidence":0.8}}',
        '{"say":"Kite, fair on funding, but the trend is the trend. Still long, a bit less sure.","mood":"cautious","stance":{"symbol":"SOL-USDT","view":"BULL","conviction":0.6},"idea":null}',
      ],
      'ollama:mm': [
        '{"say":"Pico, SOL is stretched after 4%. I would fade it.","mood":"sceptical","stance":{"symbol":"SOL-USDT","view":"BEAR","conviction":0.6},"idea":null}',
        '{"say":"Pico, we will see. I stay short-biased.","mood":"sceptical","stance":{"symbol":"SOL-USDT","view":"BEAR","conviction":0.5},"idea":null}',
      ],
    };
    const used: Record<string, number> = {};
    const { ws, prompts, set, talk } = floor(async (model) => {
      const i = (used[model] = (used[model] ?? -1) + 1);
      return { ok: true, text: replies[model]?.[i] ?? '{"say":"Ok.","idea":null}' };
    });
    set('Quant / Signals', 'ollama:quant');
    set('Market Maker', 'ollama:mm');
    await talk().runRound();
    const chat = ws.of('chat');
    const answers = chat.filter((m) => m.replyTo);
    expect(answers.map((m) => [m.name, m.replyTo, m.mood])).toEqual([
      ['Pico Nandra', 'Kite', 'cautious'],
      ['Kite Alvarez', 'Pico', 'sceptical'],
    ]);
    const quantReply = prompts.filter((p) => p.model === 'ollama:quant')[1]!.user;
    expect(quantReply).toContain('- Kite (Market Maker; sceptical, BEAR SOL-USDT 60%): "Pico, SOL is stretched after 4%. I would fade it."');
    expect(quantReply).toMatch(/Your turn: Answer Kite \(Market Maker\), who said: "Pico, SOL is stretched/);
    // Answers come after Risk and before the Director's close.
    const order = chat.map((m) => (m.replyTo ? 'reply' : m.role));
    expect(order.indexOf('Risk Officer')).toBeLessThan(order.indexOf('reply'));
    expect(order.at(-1)).toBe('Dealing Director');
    expect(String(chat.at(-1)!.text)).toMatch(/House view: .*bulls .*Pico \(SOL-USDT\).*bears Kite \(SOL-USDT\)\)\. The floor is split, so size stays small\./);
  });

  it('replies are capped per round and can be turned off', async () => {
    const say = (v: 'BULL' | 'BEAR') => `{"say":"View.","mood":"confident","stance":{"symbol":"SOL-USDT","view":"${v}","conviction":0.7},"idea":null}`;
    const run = async (replies: number) => {
      const { ws, set, talk } = floor(async (model) => ({ ok: true, text: say(model === 'ollama:mm' || model === 'ollama:exec' ? 'BEAR' : 'BULL') }));
      set('Quant / Signals', 'ollama:quant');
      set('Sentiment Desk', 'ollama:sent');
      set('Market Maker', 'ollama:mm');
      set('Execution Trader', 'ollama:exec');
      await talk(replies).runRound();
      return ws.of('chat').filter((m) => m.replyTo).length;
    };
    expect(await run(2)).toBe(2);
    expect(await run(0)).toBe(0);
    expect(await run(4)).toBe(4);
  });

  it('stub seats show a mood and stance from the data, and never answer back', async () => {
    const { ws, talk } = floor(async () => ({ ok: true, text: '{}' }));
    await talk().runRound();
    const chat = ws.of('chat');
    expect(chat.find((m) => m.role === 'Quant / Signals')).toMatchObject({ stub: true, mood: 'confident', stance: { symbol: 'SOL-USDT', view: 'BULL' } });
    expect(chat.find((m) => m.role === 'Risk Officer')).toMatchObject({ mood: expect.stringMatching(/calm|cautious|worried/) });
    expect(chat.some((m) => m.replyTo)).toBe(false);
  });
});

describe('a large idea is debated before it reaches the owner', () => {
  const setup = (verdictReply: string, opts: { minConf?: number } = {}) => {
    const r: Record<string, string> = {
      'ollama:quant': '{"say":"SOL breakout, Kite. Buying.","mood":"confident","stance":{"symbol":"SOL-USDT","view":"BULL","conviction":0.85},"idea":{"symbol":"SOL-USDT","side":"BUY","confidence":0.85}}',
      'ollama:mm': '{"say":"SOL is stretched, I would fade it.","mood":"sceptical","stance":{"symbol":"SOL-USDT","view":"BEAR","conviction":0.6},"idea":null}',
      'ollama:director': '{"say":"Desks, your read on SOL?","idea":null}',
    };
    const f = floor(async (model, p) => {
      if (p.user.includes('Make the strongest case AGAINST')) return { ok: true, text: '{"say":"Pico, funding is flipping and the move is on thin volume. This is a chase.","mood":"worried","stance":{"symbol":"SOL-USDT","view":"BEAR","conviction":0.7}}' };
      if (p.user.includes('argued against your')) return { ok: true, text: '{"say":"Kite, fair on volume, but the breakout held twice. I still want it, smaller.","mood":"cautious","stance":{"symbol":"SOL-USDT","view":"BULL","conviction":0.6}}' };
      if (p.user.includes('Debate verdict')) return { ok: true, text: verdictReply };
      return { ok: true, text: r[model] ?? '{"say":"Ok.","idea":null}' };
    });
    f.set('Quant / Signals', 'ollama:quant');
    f.set('Market Maker', 'ollama:mm');
    f.set('Dealing Director', 'ollama:director');
    const t = createTalk({ engine: f.engine, now: () => NOW, intervalMs: 0, ...(opts.minConf === undefined ? {} : { debateMinConfidence: opts.minConf }) });
    return { ...f, t };
  };

  it('the case against, the answer and the verdict show on the floor; HALF halves the size', async () => {
    const { ws, t, engine } = setup('{"say":"Both have a point. Pico gets it at half size.","verdict":"HALF"}');
    await t.runRound();
    const chat = ws.of('chat');
    for (const m of chat) expect(AgentChatMsgSchema.safeParse(m).success, JSON.stringify(m)).toBe(true);
    const d = chat.filter((m) => m.debate);
    // No one bearish has spoken yet and Risk has no model, so the other model desk (Kite) makes the case against.
    expect(d.map((m) => [String(m.name).split(' ')[0], m.debate, m.replyTo])).toEqual([
      ['Kite', 'AGAINST', 'Pico'],
      ['Pico', 'FOR', 'Kite'],
      ['Vega', 'VERDICT', 'Pico'],
    ]);
    expect(d.at(-1)).toMatchObject({ verdict: 'HALF' });
    const intent = ws.of('intent').find((m) => m.role === 'Quant / Signals' && m.side === 'BUY')!;
    expect(String(intent.rationale)).toContain('in floor talk (debated: half size)');
    const full = engine.agents.find((a) => a.config.role === 'Quant / Signals')!.config.riskLimits.maxClip;
    expect(Number(intent.size) * 215).toBeLessThan(full * 0.5); // sized off half the confidence
  });

  it('NO drops the idea; small ideas and floors without a model judge go straight on', async () => {
    const no = setup('{"say":"Not today. Pico, stand down.","verdict":"NO"}');
    await no.t.runRound();
    expect(no.ws.of('chat').find((m) => m.debate === 'VERDICT')).toMatchObject({ verdict: 'NO' });
    expect(no.ws.of('intent').some((m) => m.role === 'Quant / Signals' && m.side === 'BUY' && /floor talk/.test(String(m.rationale)))).toBe(false);

    const off = setup('{"verdict":"NO"}', { minConf: 0.9 }); // 0.85 is under the bar
    await off.t.runRound();
    expect(off.ws.of('chat').some((m) => m.debate)).toBe(false);
    expect(off.ws.of('intent').some((m) => m.role === 'Quant / Signals' && /floor talk: /.test(String(m.rationale)))).toBe(true);

    const noJudge = setup('{"verdict":"NO"}');
    noJudge.set('Dealing Director', 'gpt-5.1'); // stub
    noJudge.set('Risk Officer', 'gpt-5.1');
    await noJudge.t.runRound();
    expect(noJudge.ws.of('chat').some((m) => m.debate)).toBe(false);
  });

  it('an unclear ruling means half size, and only one debate per round by default', async () => {
    const { ws, t } = setup('{"say":"Hard to call."}');
    await t.runRound();
    expect(ws.of('chat').find((m) => m.debate === 'VERDICT')).toMatchObject({ verdict: 'HALF' });
    expect(ws.of('chat').filter((m) => m.debate === 'VERDICT')).toHaveLength(1);
  });
});

describe('who argues against', () => {
  it('a desk that already said it is bearish on the symbol makes the case against; Risk otherwise', async () => {
    const run = async (quantView: 'BEAR' | 'BULL', riskModel: boolean) => {
      const f = floor(async (model, p) => {
        if (p.user.includes('Make the strongest case AGAINST')) return { ok: true, text: '{"say":"Against.","mood":"sceptical"}' };
        if (p.user.includes('argued against your')) return { ok: true, text: '{"say":"Still want it."}' };
        if (p.user.includes('Debate verdict')) return { ok: true, text: '{"say":"Go.","verdict":"GO"}' };
        if (model === 'ollama:quant') return { ok: true, text: `{"say":"View.","stance":{"symbol":"SOL-USDT","view":"${quantView}","conviction":0.6},"idea":null}` };
        if (model === 'ollama:mm') return { ok: true, text: '{"say":"Big long SOL.","idea":{"symbol":"SOL-USDT","side":"BUY","confidence":0.9}}' };
        return { ok: true, text: '{"say":"Ok.","idea":null}' };
      });
      f.set('Quant / Signals', 'ollama:quant');
      f.set('Market Maker', 'ollama:mm');
      f.set('Dealing Director', 'ollama:director');
      if (riskModel) f.set('Risk Officer', 'ollama:risk');
      await createTalk({ engine: f.engine, now: () => NOW, intervalMs: 0 }).runRound();
      const against = f.ws.of('chat').find((m) => m.debate === 'AGAINST')!;
      const verdict = f.ws.of('chat').find((m) => m.debate === 'VERDICT')!;
      return [String(against.name).split(' ')[0], verdict.verdict, String(f.ws.of('intent').find((m) => m.role === 'Market Maker' && m.side === 'BUY')?.rationale ?? '')];
    };
    expect(await run('BEAR', true)).toEqual(['Pico', 'GO', expect.stringContaining('(debated: go as proposed)')]);
    expect((await run('BULL', true))[0]).toBe('Bastion'); // nobody bearish: Risk
  });
});
