// Gemini AI 实盘行情分析与策略辅助模块（支持独立开关 + 定时自动分析 + 手动即时分析 + 开单方向过滤）
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'ai_config.json');
const DEFAULT_API_KEY = process.env.GEMINI_API_KEY || '';
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

function calcEMA(values, period) {
  if (!values || !values.length) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) out.push(values[i] * k + out[i - 1] * (1 - k));
  return out;
}

function calcRSI(values, period = 14) {
  if (!values || values.length < period + 1) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gains += d;
    else losses -= d;
  }
  if (losses === 0) return 100;
  return 100 - 100 / (1 + (gains / period) / (losses / period));
}

class AiAdvisor {
  constructor(feed, engine, intel = null) {
    this.feed = feed;
    this.engine = engine;
    this.intel = intel;
    this.config = this._loadConfig();
    this.analyzing = false;
    this.lastAnalysis = null;
    this.lastAnalyzedAt = 0;
    this.lastError = '';
    this.callCount = 0;
    this.history = [];
    this._timer = null;
    this._strategyRunning = false;

    if (this.config.enabled) {
      this._startTimer();
    }
  }

  hasOpenPosition() {
    if (!this.engine || !this.engine.state || !this.engine.state.positions) return false;
    return Object.values(this.engine.state.positions).some((p) => p && p.qty > 1e-10);
  }

  isTradingActive() {
    // 只有真正「有持仓」时才定时盯盘防反转；空仓蹲守时靠免费本地规则监听，绝不每分钟空烧 Token！
    return this.hasOpenPosition();
  }

  setStrategyRunning(running) {
    const prev = this._strategyRunning;
    this._strategyRunning = !!running;
    if (this._strategyRunning && !prev && this.config.enabled) {
      // 点击启动策略时立刻让 AI 先分析一次；之后空仓不每分钟空烧，仅开单触发或持仓期间再分析
      if (!this.getFreshVerdict(30) && !this.analyzing) {
        this.analyzeNow((this.feed && this.feed.activeInstId) || 'XAU-USDT-SWAP').catch(() => {});
      }
    }
  }

  _loadConfig() {
    const defaults = {
      enabled: true,
      gateStrategy: true,
      model: DEFAULT_MODEL,
      intervalSec: 60,
      apiKey: DEFAULT_API_KEY,
      tokenBudget: 1000000, // 默认 100万 Token 预算上限，可随时在界面修改
      usedTokens: 0,
      promptTokens: 0,
      outputTokens: 0,
      thoughtTokens: 0,
      lastCallTokens: 0,
    };
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
        return {
          enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled,
          gateStrategy: typeof raw.gateStrategy === 'boolean' ? raw.gateStrategy : defaults.gateStrategy,
          model: raw.model || defaults.model,
          intervalSec: Math.min(600, Math.max(20, Number(raw.intervalSec) || defaults.intervalSec)),
          apiKey: raw.apiKey || defaults.apiKey,
          tokenBudget: Math.max(1000, Number(raw.tokenBudget) || defaults.tokenBudget),
          usedTokens: Math.max(0, Number(raw.usedTokens) || 0),
          promptTokens: Math.max(0, Number(raw.promptTokens) || 0),
          outputTokens: Math.max(0, Number(raw.outputTokens) || 0),
          thoughtTokens: Math.max(0, Number(raw.thoughtTokens) || 0),
          lastCallTokens: Math.max(0, Number(raw.lastCallTokens) || 0),
        };
      }
    } catch (_) {}
    this._saveConfig(defaults);
    return defaults;
  }

  _saveConfig(cfg = this.config) {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
    } catch (_) {}
  }

  _startTimer() {
    this._stopTimer();
    const ms = Math.max(20, Number(this.config.intervalSec) || 60) * 1000;
    // 仅在「当前有持仓」时才定时分析防反转；空仓时靠本地规则触发后再按需调用1次AI把关，省Token！
    this._timer = setInterval(() => {
      if (this.config.enabled && this.hasOpenPosition()) {
        this.analyzeNow((this.feed && this.feed.activeInstId) || 'XAU-USDT-SWAP').catch(() => {});
      }
    }, ms);
  }

  _stopTimer() {
    if (this._initTimer) { clearTimeout(this._initTimer); this._initTimer = null; }
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
  }

  stop() {
    this._stopTimer();
  }

  updateConfig(patch = {}) {
    const prevEnabled = this.config.enabled;
    const prevInterval = this.config.intervalSec;
    if (typeof patch.enabled === 'boolean') this.config.enabled = patch.enabled;
    if (typeof patch.gateStrategy === 'boolean') this.config.gateStrategy = patch.gateStrategy;
    if (typeof patch.model === 'string' && patch.model.trim()) this.config.model = patch.model.trim();
    if (patch.intervalSec !== undefined) {
      this.config.intervalSec = Math.min(600, Math.max(20, Number(patch.intervalSec) || 60));
    }
    if (typeof patch.apiKey === 'string' && patch.apiKey.trim() && !patch.apiKey.includes('****')) {
      this.config.apiKey = patch.apiKey.trim();
    }
    if (patch.tokenBudget !== undefined) {
      this.config.tokenBudget = Math.max(1000, Math.round(Number(patch.tokenBudget) || 1000000));
    }
    if (patch.resetTokens === true) {
      this.config.usedTokens = 0;
      this.config.promptTokens = 0;
      this.config.outputTokens = 0;
      this.config.thoughtTokens = 0;
      this.config.lastCallTokens = 0;
      this.engine.addLog('INFO', '[Gemini AI] 已清零累计 Token 统计');
    }
    this._saveConfig();

    if (!this.config.enabled) {
      this._stopTimer();
      if (prevEnabled) {
        this.engine.addLog('INFO', '[Gemini AI] AI 分析开关已关闭（策略将按纯技术指标独立运行）');
      }
    } else if (!prevEnabled || prevInterval !== this.config.intervalSec) {
      this._startTimer();
      if (!prevEnabled) {
        this.engine.addLog('INFO', `[Gemini AI] AI 分析开关已开启（模型=${this.config.model}，每${this.config.intervalSec}秒自动研判）`);
      }
    }
    return this.getStatus();
  }

  getFreshVerdict(maxAgeSec = 180) {
    if (!this.config.enabled || !this.lastAnalysis) return null;
    if (Date.now() - this.lastAnalyzedAt > maxAgeSec * 1000) return null;
    return this.lastAnalysis;
  }

  getStatus() {
    const k = this.config.apiKey || '';
    const maskedKey = k.length > 10 ? `${k.slice(0, 6)}****${k.slice(-4)}` : (k ? '****' : '');
    return {
      enabled: this.config.enabled,
      gateStrategy: this.config.gateStrategy,
      tradingActive: this.isTradingActive(),
      model: this.config.model,
      intervalSec: this.config.intervalSec,
      hasApiKey: !!k,
      maskedKey,
      analyzing: this.analyzing,
      lastAnalyzedAt: this.lastAnalyzedAt,
      lastError: this.lastError,
      callCount: this.callCount,
      tokenBudget: this.config.tokenBudget || 1000000,
      usedTokens: this.config.usedTokens || 0,
      promptTokens: this.config.promptTokens || 0,
      outputTokens: this.config.outputTokens || 0,
      thoughtTokens: this.config.thoughtTokens || 0,
      lastCallTokens: this.config.lastCallTokens || 0,
      lastAnalysis: this.lastAnalysis,
      history: this.history.slice(0, 8),
    };
  }

  async analyzeNow(instId = 'XAU-USDT-SWAP', force = false) {
    if (!this.config.enabled && !force) {
      throw new Error('AI 开关未开启，请先打开 Gemini AI 开关');
    }
    if (!force && this.config.tokenBudget > 0 && this.config.usedTokens >= this.config.tokenBudget) {
      this.lastError = `已达到设定 Token 预算上限 (${this.config.usedTokens}/${this.config.tokenBudget})，已自动暂停`;
      return this.lastAnalysis;
    }
    if (!this.config.apiKey) {
      throw new Error('未配置 Gemini API Key');
    }
    if (this.analyzing) return this.lastAnalysis;

    this.analyzing = true;
    this.lastError = '';
    try {
      const [c15, c1] = await Promise.all([
        this.feed.getCandles(instId, '15m', 35),
        this.feed.getCandles(instId, '1m', 25),
      ]);
      const tk = this.feed.tickers[instId] || {};
      const bk = this.feed.books[instId] || { bids: [], asks: [] };
      const fr = this.feed.fundingRates[instId] || { rate: 0 };

      let bidVol = 0;
      let askVol = 0;
      for (const r of (bk.bids || []).slice(0, 5)) bidVol += Number(r[1]) || 0;
      for (const r of (bk.asks || []).slice(0, 5)) askVol += Number(r[1]) || 0;
      const obi = askVol > 0 ? (bidVol / askVol) : 1;

      const close15 = (c15 || []).map((x) => x.c);
      const close1 = (c1 || []).map((x) => x.c);
      const e9_15 = calcEMA(close15, 9);
      const e21_15 = calcEMA(close15, 21);
      const rsi14_15 = calcRSI(close15, 14);
      const rsi6_1 = calcRSI(close1, 6);

      const last15 = (c15 || []).slice(-10).map((k) => `${k.o}/${k.h}/${k.l}/${k.c}`).join(', ');
      const last1 = (c1 || []).slice(-10).map((k) => `${k.o}/${k.h}/${k.l}/${k.c}`).join(', ');

      const longPos = this.engine.state.positions[`${instId}:long`];
      const shortPos = this.engine.state.positions[`${instId}:short`];
      const activePos = (longPos && longPos.qty > 1e-10) ? longPos : ((shortPos && shortPos.qty > 1e-10) ? shortPos : null);
      let posTxt = '当前空仓';
      if (activePos) {
        const curMark = tk.last || activePos.avgEntry;
        const rawPnl = activePos.direction === 'long'
          ? (curMark - activePos.avgEntry) * activePos.qty
          : (activePos.avgEntry - curMark) * activePos.qty;
        const estRoundTripFee = (activePos.openFee || 0) + activePos.qty * curMark * 0.0005;
        const estNetPnl = rawPnl - estRoundTripFee - (activePos.fundingPaid || 0);
        const holdSec = Math.max(0, Math.round((Date.now() - (activePos.openedAt || Date.now())) / 1000));
        posTxt = `当前持仓: ${activePos.direction === 'long' ? '做多' : '做空'} ${activePos.leverage}x, 开仓均价=${activePos.avgEntry.toFixed(2)}, 保证金=${activePos.margin.toFixed(2)}U, 毛浮盈=${rawPnl >= 0 ? '+' : ''}${rawPnl.toFixed(2)}U, 双边市价平仓总手续费=${estRoundTripFee.toFixed(2)}U, 若现在平仓净盈亏=${estNetPnl >= 0 ? '+' : ''}${estNetPnl.toFixed(2)}U, 已持仓=${holdSec}秒`;
      }

      const prompt = [
        `你是专业黄金永续合约(${instId})超短线量化风控分析师，服务于100U实盘模拟剥头皮系统。`,
        `【风控与耐心双原则——必须严格遵守】：`,
        `1. 真反转绝不硬扛（本金第一）：若持仓期间 15m 结构明确破坏、关键支撑(多单)被有效跌破或阻力(空单)被放量突破、反向趋势确立，果断返回 "closeNow": true 保护本金！`,
        `2. 正常震荡必须有耐心（严禁洗盘乱割）：严禁因为 1m 正常回踩、RSI 短期回落或盘口瞬时波动就喊 "closeNow": true！市价平仓要扣双边手续费，原地“保本平仓”会白亏手续费，只要大结构没破或价格仍在成本附近震荡，必须耐心拿单返回 "closeNow": false！`,
        `3. 空仓宁缺毋滥：不明朗时给 "bias": "wait"，"closeNow": false。`,
        `请基于以下最新实时市场数据给出客观交易与风控研判，严格只返回 JSON（不要 Markdown 代码块）：`,
        `- 最新价: ${tk.last || '--'} | 买一: ${tk.bidPx || '--'} | 卖一: ${tk.askPx || '--'} | 24h涨跌: ${(tk.changePct || 0).toFixed(2)}% | 资金费率: ${(fr.rate * 100).toFixed(4)}%/8h`,
        `- 5档盘口买卖量比(OBI=买/卖): ${obi.toFixed(2)}x (买总量=${bidVol.toFixed(2)}, 卖总量=${askVol.toFixed(2)})`,
        `- 15m 指标: EMA9=${(e9_15[e9_15.length - 1] || 0).toFixed(2)}, EMA21=${(e21_15[e21_15.length - 1] || 0).toFixed(2)}, RSI14=${rsi14_15.toFixed(1)}`,
        `- 1m 指标: RSI6=${rsi6_1.toFixed(1)}`,
        `- 最近10根15m K线(O/H/L/C): ${last15}`,
        `- 最近10根1m K线(O/H/L/C): ${last1}`,
        `- 欧易头部带单员实盘参考: ${(this.intel && this.intel.xauConsensus && this.intel.xauConsensus.summary) || '暂无'}`,
        `- 账户状态: 可用${this.engine.state.usdt.toFixed(2)}U | ${posTxt}`,
        `返回 JSON 字段：`,
        `{"bias":"long|short|wait","closeNow":false,"confidence":0到100整数,"regime":"上涨趋势|下跌趋势|震荡区间|行情反转|高波动风险","support":数字,"resistance":数字,"entryAdvice":"20字以内操作/离场建议","reason":"45字以内中文核心依据"}`,
      ].join('\n');

      const model = this.config.model || DEFAULT_MODEL;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.config.apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
          },
        }),
        signal: AbortSignal.timeout(20000),
      });

      const data = await res.json();
      if (!res.ok) {
        const msg = (data && data.error && data.error.message) ? data.error.message : `HTTP ${res.status}`;
        throw new Error(msg);
      }

      const usage = data && data.usageMetadata ? data.usageMetadata : {};
      const pTok = Number(usage.promptTokenCount) || 0;
      const cTok = Number(usage.candidatesTokenCount) || 0;
      const tTok = Number(usage.thoughtsTokenCount) || 0;
      const callTotal = Number(usage.totalTokenCount) || (pTok + cTok + tTok);
      this.config.promptTokens = (this.config.promptTokens || 0) + pTok;
      this.config.outputTokens = (this.config.outputTokens || 0) + cTok;
      this.config.thoughtTokens = (this.config.thoughtTokens || 0) + tTok;
      this.config.usedTokens = (this.config.usedTokens || 0) + callTotal;
      this.config.lastCallTokens = callTotal;
      this._saveConfig();

      const rawText = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      const cleanJson = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      const parsed = JSON.parse(cleanJson);

      const bias = ['long', 'short', 'wait'].includes(parsed.bias) ? parsed.bias : 'wait';
      const closeNow = Boolean(parsed.closeNow) && !!activePos;
      const confidence = Math.min(100, Math.max(0, Math.round(Number(parsed.confidence) || 50)));
      const result = {
        ts: Date.now(),
        instId,
        price: tk.last || 0,
        model,
        bias,
        closeNow,
        confidence,
        regime: String(parsed.regime || '震荡区间'),
        support: Number(parsed.support) || 0,
        resistance: Number(parsed.resistance) || 0,
        entryAdvice: String(parsed.entryAdvice || ''),
        reason: String(parsed.reason || ''),
      };

      this.lastAnalysis = result;
      this.lastAnalyzedAt = result.ts;
      this.callCount += 1;
      this.history.unshift(result);
      if (this.history.length > 20) this.history.length = 20;

      const biasCn = bias === 'long' ? '看多' : (bias === 'short' ? '看空' : '观望');
      const warnTag = closeNow ? ' ⚠️反转撤退!' : '';
      this.engine.addLog(closeNow ? 'WARN' : 'INFO', `[Gemini AI] ${biasCn}(${confidence}%)${warnTag} · ${result.regime} | 支撑 ${result.support || '--'} / 阻力 ${result.resistance || '--'} | ${result.reason}`);
      return result;
    } catch (err) {
      this.lastError = err.message || String(err);
      this.engine.addLog('WARN', `[Gemini AI] 分析失败: ${this.lastError}`);
      throw err;
    } finally {
      this.analyzing = false;
    }
  }

  /**
   * 一键刷新并「抄」欧易策略广场 + 顶级带单员 + 实时行情的最优可执行策略参数
   */
  async suggestBestStrategy(instId = 'XAU-USDT-SWAP') {
    if (!this.config.apiKey) throw new Error('未配置 Gemini API Key');
    if (this.intel && typeof this.intel.refreshNow === 'function') {
      await this.intel.refreshNow().catch(() => {});
    }

    const [c15, c1] = await Promise.all([
      this.feed.getCandles(instId, '15m', 35),
      this.feed.getCandles(instId, '1m', 25),
    ]);
    const tk = this.feed.tickers[instId] || {};
    const close15 = (c15 || []).map((x) => x.c);
    const close1 = (c1 || []).map((x) => x.c);
    const e9 = calcEMA(close15, 9).pop() || 0;
    const e21 = calcEMA(close15, 21).pop() || 0;
    const rsi14 = calcRSI(close15, 14);
    const rsi6 = calcRSI(close1, 6);
    const hi1m = close1.length ? Math.max(...close1.slice(-20)) : 0;
    const lo1m = close1.length ? Math.min(...close1.slice(-20)) : 0;
    const range20Usd = hi1m > 0 && lo1m > 0 ? (hi1m - lo1m) : 0;

    const snap = this.intel ? this.intel.getSnapshot() : {};
    const g = snap.aiGrid || {};
    const gridTxt = [
      g.long ? `做多网格7日年化+${g.long.annualizedPct}%(${g.long.lever}x,区间${g.long.minPx}~${g.long.maxPx})` : '',
      g.short ? `做空网格7日年化+${g.short.annualizedPct}%(${g.short.lever}x,区间${g.short.minPx}~${g.short.maxPx})` : '',
      g.neutral ? `中性网格7日年化+${g.neutral.annualizedPct}%(${g.neutral.lever}x,区间${g.neutral.minPx}~${g.neutral.maxPx})` : '',
    ].filter(Boolean).join('；') || '暂无';

    const topTxt = (snap.topTraders || []).slice(0, 4).map((t) =>
      `${t.nickName}(胜率${t.winRatioPct}%,收益+${t.pnlRatioPct}%,XAU=${t.xauDir}${t.xauLever ? t.xauLever + 'x' : ''})`
    ).join('；') || '暂无';

    const prompt = [
      `你是顶级黄金永续合约(${instId})量化策略总监，请综合「欧易官方策略广场最新数据」「欧易顶级带单员实盘」「当前黄金实时波动率」，从下面4个策略模板中抄选并调校出**此刻胜率与盈亏比最高**的一套可执行参数！`,
      `可选 strategyId（只能选这3个之一）：`,
      `- "copy_trader"：真人跟单策略（实时同步欧易头部黄金带单员实盘持仓，0 Token）`,
      `- "mimic_pro_swing"：模仿策略（复刻 Disti 等黄金高手 1H+15m 大波段 + 3:1 盈亏比追踪止盈）`,
      `- "custom_strategy"：自定义策略（默认智能合约网格 0.02% Maker 低买高卖，适合震荡市）`,
      `最新实盘与欧易情报：`,
      `- 现价: ${tk.last || '--'} | 24h涨跌: ${(tk.changePct || 0).toFixed(2)}% | 最近20分钟振幅: $${range20Usd.toFixed(1)}`,
      `- 15m EMA9=${e9.toFixed(2)}, EMA21=${e21.toFixed(2)}, RSI14=${rsi14.toFixed(1)} | 1m RSI6=${rsi6.toFixed(1)}`,
      `- 欧易官方AI黄金网格7日回测: ${gridTxt}`,
      `- 欧易顶级带单员实盘: ${snap.xauConsensus?.summary || '暂无'} | ${topTxt}`,
      `规则约束：本金第一！杠杆建议 10~20x（欧易模拟盘最高50x），网格间距 gridStepUsd 建议 2.5~8.0 美元（贴合当前20分钟振幅），止损要覆盖双边手续费且控制回撤。`,
      `严格只返回 JSON（不要 Markdown 代码块）：`,
      `{"strategyId":"mimic_pro_swing","marginPct":30,"leverage":10,"stopLossPct":3.0,"takeProfitPct":9.0,"gridStepUsd":4.0,"cooldownSec":10,"reason":"50字以内中文说明为什么此刻抄这套策略参数最优"}`,
    ].join('\n');

    const model = this.config.model || DEFAULT_MODEL;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.config.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.25, responseMimeType: 'application/json' },
      }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
    }

    const usage = data && data.usageMetadata ? data.usageMetadata : {};
    const pTok = Number(usage.promptTokenCount) || 0;
    const cTok = Number(usage.candidatesTokenCount) || 0;
    const tTok = Number(usage.thoughtsTokenCount) || 0;
    const callTotal = Number(usage.totalTokenCount) || (pTok + cTok + tTok);
    this.config.promptTokens = (this.config.promptTokens || 0) + pTok;
    this.config.outputTokens = (this.config.outputTokens || 0) + cTok;
    this.config.thoughtTokens = (this.config.thoughtTokens || 0) + tTok;
    this.config.usedTokens = (this.config.usedTokens || 0) + callTotal;
    this.config.lastCallTokens = callTotal;
    this._saveConfig();
    this.callCount += 1;

    const rawText = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    const parsed = JSON.parse(rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim());
    const allowed = ['copy_trader', 'mimic_pro_swing', 'custom_strategy'];
    const strategyId = allowed.includes(parsed.strategyId) ? parsed.strategyId : 'custom_strategy';
    const picked = {
      ts: Date.now(),
      model,
      strategyId,
      marginPct: Math.min(100, Math.max(10, Math.round(Number(parsed.marginPct) || 30))),
      leverage: Math.min(50, Math.max(5, Math.round(Number(parsed.leverage) || 10))),
      stopLossPct: Math.min(15, Math.max(1, Number(Number(parsed.stopLossPct || 3).toFixed(1)))),
      takeProfitPct: Math.min(20, Math.max(1, Number(Number(parsed.takeProfitPct || 2).toFixed(1)))),
      gridStepUsd: Math.min(20, Math.max(2, Number(Number(parsed.gridStepUsd || 4).toFixed(1)))),
      cooldownSec: Math.min(60, Math.max(5, Math.round(Number(parsed.cooldownSec) || 10))),
      maxHoldSec: 0,
      reason: String(parsed.reason || '已结合欧易最新策略广场与实盘波动调校最优参数'),
    };
    this.engine.addLog('INFO', `[AI抄策略] 推荐 ${picked.strategyId} (${picked.marginPct}%×${picked.leverage}x, 止损${picked.stopLossPct}%/止盈${picked.takeProfitPct}%, 格距$${picked.gridStepUsd})：${picked.reason}`);
    return picked;
  }
}

module.exports = { AiAdvisor };
