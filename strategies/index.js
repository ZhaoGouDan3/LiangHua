// 可插拔策略管理器（现货黄金 1m 剥头皮策略 + 20x 趋势策略：限价开仓/止盈 0滑点/0.02% + 市价止损保命 + 扣全费按总本金算盈亏）

const STRATEGIES = [
  {
    id: 'copy_trader',
    name: '① 真人跟单策略 (每5秒同步欧易顶级带单员 · 0 Token)',
    desc: '直接实时盯紧欧易头部真人带单员的 XAU-USDT-SWAP 实盘持仓（走欧易免费公开接口，0 Token 消耗）：他开多/开空立刻同步跟进，他平仓立刻同步平仓，并叠加本地硬止损防止带单员扛单。',
    defaultParams: {
      traderCode: 'AUTO_TOP10',
      traderName: '前10名自动轮询',
      capitalCapUsdt: 14,
      marginPct: 30,
      leverage: 20,
      stopLossPct: 4.0,
      takeProfitPct: 12.0,
      pctMode: 'capital',
      autoSwitchOnLoss: true,
      maxHoldSec: 0,
      cooldownSec: 5,
    },
  },
  {
    id: 'mimic_pro_swing',
    name: '② 模仿高手·1m 极速剥头皮 (5m顺势+1m极值接针 · 20x智能保底1张 · 快进快出)',
    desc: '把欧易高胜率带单员的「极值回踩+补1档拉均价」魔改成 1 分钟极速剥头皮：5m EMA 定方向，1m 布林/RSI6 极值挂 0.02% Maker 限价单；自动适配 12~14U×20x 至少开 1 张，止盈+3%/硬止损-6%（自带防毛刺最小呼吸空间，杜绝 $0.7 瞬间扫损刷手续费）。',
    defaultParams: {
      capitalCapUsdt: 14,
      marginPct: 65,
      leverage: 20,
      stopLossPct: 6.0,
      takeProfitPct: 3.0,
      pctMode: 'capital',
      slPctMode: 'capital',
      tpPctMode: 'capital',
      autoSwitchOnLoss: true,
      maxHoldSec: 0,
      cooldownSec: 15,
      entryTtlSec: 25,
    },
  },
  {
    id: 'custom_strategy',
    name: '③ 自定义策略 (自由配置网格 / 波段 / 杠杆 / 止盈止损)',
    desc: '全参数由你自主定义：可选「智能合约网格(低买高卖0.02%)」或「15m+1m顺势波段」，自由设定本金上限(如14U)、仓位比例、杠杆(1~100x)、格距、止盈止损，也支持点上方按钮让 AI 自动抄参数。',
    defaultParams: {
      customMode: 'grid', // 'grid' 智能网格 | 'scalp' 顺势波段
      capitalCapUsdt: 14,
      marginPct: 30,
      leverage: 10,
      stopLossPct: 3.0,
      takeProfitPct: 2.0,
      pctMode: 'capital',
      gridStepUsd: 4.0,
      autoSwitchOnLoss: true,
      maxHoldSec: 0,
      cooldownSec: 10,
      entryTtlSec: 25,
    },
  },
  {
    id: 'scalp_14u_10x',
    name: '④ 14U专属：10x 黄金剥头皮 (14U满额保证金 · 止盈1.5%/止损2.5%)',
    desc: '严格按你的14U(≈100元)满额保证金适配：每次14U×10x≈140U(约38张)，全限价开仓/止盈(双边费仅0.056U)，黄金走$7即净赚+0.21U(+1.5%)，反向走$6.6硬止损-0.35U(-2.5%)，15m顺势不接飞刀。',
    defaultParams: {
      capitalCapUsdt: 14,
      marginPct: 100,
      leverage: 10,
      stopLossPct: 2.5,
      takeProfitPct: 1.5,
      pctMode: 'capital',
      autoSwitchOnLoss: true,
      maxHoldSec: 0,
      cooldownSec: 15,
      entryTtlSec: 25,
      strictTrendOnly: true,
    },
  },
  {
    id: 'martingale_14u',
    name: '⑤ 14U 迷你合约马丁格尔 (3档补仓拉均价 · 统一止盈止损口径 · 防爆硬止损)',
    desc: '欧易同款合约马丁格尔（0%分润 · 专为14U拆3档）：顺15m趋势+AI开第1档(20%×20x≈15张)，逆势走0.25%(约$9)/0.55%(约$20)自动限价补第2/3档拉近均价，每次补仓自动重挂全仓限价止盈(0.02% Maker)；止盈与止损严格统一按所选口径计算，默认按总本金+1.0%止盈/-12%硬止损保命。',
    defaultParams: {
      capitalCapUsdt: 14,
      marginPct: 20,
      leverage: 20,
      stopLossPct: 12.0,
      takeProfitPct: 1.0,
      pctMode: 'capital',
      martingaleMaxAdds: 2,
      martingaleStepPct: 0.25,
      martingaleMult: 1.5,
      autoSwitchOnLoss: true,
      maxHoldSec: 0,
      cooldownSec: 15,
      entryTtlSec: 25,
    },
  },
  {
    id: 'xau_steady_scalp',
    name: '⑥ 黄金稳健快频剥头皮 (15x低费Maker · 双周期顺势回踩 · 盈利抬保本)',
    desc: '专为 14U 黄金(XAU)打造的稳健快频战法：50%×15x(≈28张，双边Maker费仅0.04U)，严格要求 15m+5m 双周期同向顺势 + 1m 回踩接针挂限价单(0.02%)；默认止盈+1.8%(走~$10.5落袋)/硬止损-3.5%(给足~$18呼吸空间不被毛刺扫损)，浮盈超+1.1%自动抬升保本止损，止损后自动冷静60秒防接飞刀。',
    defaultParams: {
      capitalCapUsdt: 14,
      marginPct: 50,
      leverage: 15,
      stopLossPct: 3.5,
      takeProfitPct: 1.8,
      pctMode: 'capital',
      slPctMode: 'capital',
      tpPctMode: 'capital',
      autoSwitchOnLoss: true,
      maxHoldSec: 0,
      cooldownSec: 20,
      entryTtlSec: 35,
    },
  },
  {
    id: 'ict_fvg_gold',
    name: '⑦ YouTube大神战法：ICT流动性扫损 + FVG缺口 + VWAP (高盈亏比1:2.4)',
    desc: '复刻 YouTube 黄金区最火的 ICT/SMC + 机构 VWAP 战法：自动扫描 5m K 线假突破扫损留下的 FVG 失衡缺口与当日 VWAP 机构均价，等价格回踩缺口/VWAP 时 0.02% Maker 限价埋伏进场；默认止损-2.5% / 目标+6.0%（盈亏比1:2.4），浮盈超+2.0%自动抬升保本止损，专克黄金插针扫损！',
    defaultParams: {
      capitalCapUsdt: 14,
      marginPct: 50,
      leverage: 15,
      stopLossPct: 2.5,
      takeProfitPct: 6.0,
      pctMode: 'capital',
      slPctMode: 'capital',
      tpPctMode: 'capital',
      autoSwitchOnLoss: true,
      maxHoldSec: 0,
      cooldownSec: 20,
      entryTtlSec: 60,
    },
  },
];

function calcEMA(values, period) {
  if (!values || values.length === 0) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcRSI(values, period = 14) {
  if (!values || values.length < period + 1) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  if (losses === 0) return 100;
  const rs = (gains / period) / (losses / period);
  return 100 - 100 / (1 + rs);
}

function calcBollinger(values, period = 20, mult = 2) {
  if (!values || values.length < period) {
    const last = values && values.length ? values[values.length - 1] : 0;
    return { mid: last, upper: last, lower: last, std: 0, widthPct: 0 };
  }
  const slice = values.slice(values.length - period);
  const mid = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((acc, v) => acc + (v - mid) * (v - mid), 0) / period;
  const std = Math.sqrt(variance);
  const upper = mid + mult * std;
  const lower = mid - mult * std;
  const widthPct = mid > 0 ? ((upper - lower) / mid) * 100 : 0;
  return { mid, upper, lower, std, widthPct };
}

class StrategyRunner {
  constructor(feed, engine, ai = null, intel = null) {
    this.feed = feed;
    this.engine = engine;
    this.ai = ai;
    this.intel = intel;
    this.running = false;
    this.activeStrategyId = 'copy_trader';
    this.targetInstId = 'XAU-USDT-SWAP';
    this.params = { ...STRATEGIES[0].defaultParams };
    this._timer = null;
    this._ticking = false;
    this._lastSignal = '待启动（真人跟单 / 模仿大波段 / 自定义策略已就绪）';
    this._trendSummary = '';
    this._activeSlPrice = 0;
    this._activeTpPrice = 0;
    this._lastCloseMs = 0;
    this._lastTrendLogMs = 0;
    this._hadPosLastTick = false;
    this._lastAiCloseTs = 0;
    this._peakNetPnlPct = 0;
    this._gridAnchor = 0;
    this._gridCycles = 0;
    this._lockedLeaderCode = '';
    this._lockedLeaderName = '';
    this._mimicAddCount = 0;
    this._mimicLastTpPx = 0;
    this._martingaleAddCount = 0;
    this._martingaleFirstEntry = 0;
    this._martingaleLastQty = 0;
    this._martingaleLastTpPx = 0;
    this._martingaleLastTpQty = 0;
    this._consecutiveLosses = 0;
    this._totalConsecutiveLosses = 0;
    this._circuitPauseUntil = 0;
    this._lastCopyCheckMs = 0;
    this._lastLeaderDir = 'flat';
    this._lastCommanderCheckMs = 0;
    this._lastCommanderSwitchMs = 0;
    this._lastCloseWasLoss = false;
    this._breakevenArmed = false;
    this._needInstantEntry = false;
  }

  _getMeta(instId) {
    if (this.feed && typeof this.feed.getInstrumentMeta === 'function') {
      return this.feed.getInstrumentMeta(instId || this.targetInstId);
    }
    return { decimals: 1, tickSz: 0.1, ctVal: 0.001 };
  }

  _roundPx(val, instId) {
    const dec = this._getMeta(instId).decimals;
    return Number(Number(val).toFixed(dec));
  }

  _getEffectiveCapital(posMargin = 0, posOpenFee = 0) {
    const cap = Number(this.params.capitalCapUsdt) || 0;
    if (typeof this.engine.getVirtualCapitalState === 'function') {
      if (cap !== this.engine._virtualCapInit) {
        this.engine.setVirtualCap(cap, false);
      }
      const vc = this.engine.getVirtualCapitalState();
      if (vc.enabled) return Math.max(0.1, vc.virtualEquity);
    }
    const realTotal = Math.max(posMargin, (this.engine.state.usdt || 0) + posMargin + posOpenFee);
    if (cap > 0) return Math.min(realTotal, cap);
    return realTotal;
  }

  _calcCappedMargin(marginPct, leverage, orderType = 'maker') {
    const pct = Math.min(100, Math.max(1, Number(marginPct) || 30)) / 100;
    const lev = Math.min(100, Math.max(1, Number(leverage) || 10));
    const feeRate = orderType === 'maker' ? 0.0002 : 0.0005;
    const realAvail = Math.max(0, this.engine.state.usdt || 0);
    const cap = Number(this.params.capitalCapUsdt) || 0;
    let usableBase = realAvail;
    if (typeof this.engine.getVirtualCapitalState === 'function') {
      if (cap !== this.engine._virtualCapInit) {
        this.engine.setVirtualCap(cap, false);
      }
      const vc = this.engine.getVirtualCapitalState();
      // 严格动态复利：赚到 15U 上限就是 15U，亏到 13U 上限就是 13U！
      if (vc.enabled) usableBase = Math.min(realAvail, vc.virtualAvail);
    } else if (cap > 0) {
      usableBase = Math.min(realAvail, cap);
    }
    const maxSafe = usableBase / (1 + lev * feeRate + 1e-6);
    let targetMargin = Math.min(maxSafe, usableBase * pct);
    // 智能 1 张保底：若按比例算出来的仓位略小于当前品种 1 张门槛（如 12U×20x 玩 ETH），但总可用额度够开 1 张，则自动补足到刚好开 1 张！
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const tk = this.feed && this.feed.tickers[instId];
    const meta = this._getMeta(instId);
    if (tk && tk.last > 0 && meta.ctVal > 0) {
      const oneContractUsd = tk.last * meta.ctVal;
      const minMarginFor1 = (oneContractUsd * 1.06) / lev;
      if (targetMargin * lev < oneContractUsd * 1.05 && maxSafe >= minMarginFor1) {
        targetMargin = minMarginFor1;
      }
    }
    return targetMargin;
  }

  async _recordClosedOutcome(netPnl) {
    if (!Number.isFinite(netPnl)) return;
    if (netPnl > 0) {
      this._consecutiveLosses = 0;
      this._totalConsecutiveLosses = 0;
      return;
    }
    this._consecutiveLosses += 1;
    this._totalConsecutiveLosses += 1;
    if (this.params.autoSwitchOnLoss === false) return;

    if (this._totalConsecutiveLosses >= 5) {
      this.engine.addLog('WARN', `[连亏熔断停机] 累计连续亏损 ${this._totalConsecutiveLosses} 单，已自动停止全部策略保护本金！`);
      this.stop(true);
      this._lastSignal = `⚠️ 累计连亏 ${this._totalConsecutiveLosses} 单触发熔断保护，已自动停机保本金！`;
      return;
    }

    if (this._consecutiveLosses >= 3) {
      this._consecutiveLosses = 0;
      this._circuitPauseUntil = Date.now() + 5 * 60 * 1000;
      const prevId = this.activeStrategyId;
      let nextId = prevId === 'mimic_pro_swing' ? 'custom_strategy' : 'mimic_pro_swing';
      let nextCustomMode = (this.params.customMode || 'grid') === 'grid' ? 'scalp' : 'grid';
      let reason = '切换市场体制策略以避开连续挨打';

      if (this.ai && this.ai.config && this.ai.config.enabled && typeof this.ai.suggestBestStrategy === 'function') {
        try {
          const picked = await this.ai.suggestBestStrategy(this.targetInstId || 'XAU-USDT-SWAP');
          if (picked && picked.strategyId && picked.strategyId !== prevId) {
            nextId = picked.strategyId;
            reason = picked.reason || reason;
          }
        } catch (_) {}
      }

      const nextMeta = STRATEGIES.find((s) => s.id === nextId) || STRATEGIES[1];
      const keepCap = this.params.capitalCapUsdt;
      const keepLev = Number(this.params.leverage) || nextMeta.defaultParams.leverage || 20;
      let nextMarginPct = nextMeta.defaultParams.marginPct || 30;
      const instId = this.targetInstId || 'XAU-USDT-SWAP';
      const tk = this.feed && this.feed.tickers[instId];
      const meta = this._getMeta(instId);
      if (tk && tk.last > 0 && meta.ctVal > 0 && keepCap > 0) {
        const oneContractUsd = tk.last * meta.ctVal;
        const minPctFor1 = Math.ceil(((oneContractUsd * 1.06) / (keepCap * keepLev)) * 100);
        if (minPctFor1 > nextMarginPct && minPctFor1 <= 95) {
          nextMarginPct = nextMeta.id === 'martingale_14u' ? Math.min(50, minPctFor1) : minPctFor1;
        }
      }
      this.activeStrategyId = nextMeta.id;
      this.params = {
        ...nextMeta.defaultParams,
        capitalCapUsdt: keepCap,
        leverage: keepLev,
        marginPct: nextMarginPct,
        autoSwitchOnLoss: true,
        aiAutoCommander: Boolean(this.params.aiAutoCommander),
        ...(nextMeta.id === 'custom_strategy' ? { customMode: nextCustomMode } : {}),
      };
      this._gridAnchor = 0;
      this._mimicAddCount = 0;
      this._mimicLastTpPx = 0;
      this.engine.addLog('WARN', `[连亏3单自动换策略] 已强制冷静5分钟，并自动切换为「${nextMeta.name}」：${reason}`);
      this._lastSignal = `⚠️ 连亏3单触发熔断！已切换为「${nextMeta.name}」，强制冷静5分钟后再开单`;
    }
  }

  _checkAiReversalExit(activePos, curPx) {
    if (!this.ai || !this.ai.config || !this.ai.config.enabled || !this.ai.config.gateStrategy) return null;
    const verdict = this.ai.getFreshVerdict(180);
    if (!verdict || verdict.ts <= this._lastAiCloseTs) return null;
    // 只响应开仓之后的最新 AI 研判，避免拿开仓前的旧结论误平新仓
    if (verdict.ts < (activePos.openedAt || 0)) return null;
    const dir = activePos.direction;
    const isOpposite = verdict.bias !== 'wait' && verdict.bias !== dir;
    const rawPnl = dir === 'long'
      ? (curPx - activePos.avgEntry) * activePos.qty
      : (activePos.avgEntry - curPx) * activePos.qty;
    const roundTripFee = (activePos.openFee || 0) + activePos.qty * curPx * 0.0005;

    // 防洗盘耐心保护：仅在 AI 明确翻转到反方向(>=75%)，或 AI 喊撤退且已出现实质性反向跌破(毛亏超双边手续费)时才强制平仓
    if (isOpposite && verdict.confidence >= 75) {
      return `AI确认反转看${verdict.bias === 'long' ? '多' : '空'}(${verdict.confidence}%，果断平${dir === 'long' ? '多' : '空'}保本金)`;
    }
    if (verdict.closeNow && (isOpposite || rawPnl < -roundTripFee)) {
      return `AI反转撤退(${verdict.reason || '结构破坏保护本金'})`;
    }
    return null;
  }

  getStatus() {
    const meta = STRATEGIES.find((s) => s.id === this.activeStrategyId) || STRATEGIES[0];
    return {
      running: this.running,
      activeStrategyId: this.activeStrategyId,
      activeStrategyName: meta.name,
      targetInstId: this.targetInstId,
      params: this.params,
      lastSignal: this._lastSignal,
      trendSummary: this._trendSummary,
      activeSlPrice: this._activeSlPrice,
      activeTpPrice: this._activeTpPrice,
      strategies: STRATEGIES,
    };
  }

  start(strategyId, instId = null, params = {}) {
    const meta = STRATEGIES.find((s) => s.id === strategyId) || STRATEGIES[0];
    this.stop(true);
    this.activeStrategyId = meta.id;
    this.targetInstId = String(instId || (this.feed && this.feed.activeInstId) || 'XAU-USDT-SWAP').trim().toUpperCase();
    this.params = { ...meta.defaultParams, ...params };
    if (typeof this.engine.setVirtualCap === 'function') {
      this.engine.setVirtualCap(Number(this.params.capitalCapUsdt) || 0, false);
    }
    this._activeSlPrice = 0;
    this._activeTpPrice = 0;
    this._lastCloseMs = 0;
    this._hadPosLastTick = false;
    this._gridAnchor = 0;
    this._gridCycles = 0;
    this._lockedLeaderCode = '';
    this._lockedLeaderName = '';
    this._mimicAddCount = 0;
    this._mimicLastTpPx = 0;
    this._martingaleAddCount = 0;
    this._martingaleFirstEntry = 0;
    this._martingaleLastQty = 0;
    this._martingaleLastTpPx = 0;
    this._martingaleLastTpQty = 0;
    this._consecutiveLosses = 0;
    this._totalConsecutiveLosses = 0;
    this._circuitPauseUntil = 0;
    this._lastCommanderCheckMs = Date.now();
    this._lastCommanderSwitchMs = Date.now();
    this._lastCloseWasLoss = false;
    this._breakevenArmed = false;
    this._needInstantEntry = Boolean(this.params.instantEntryOnStart) && this.activeStrategyId !== 'copy_trader';

    this.running = true;
    if (this.ai) {
      // 启动策略时无论 AI 之前是否被关闭，自动开启 AI 并立刻分析一次
      if (this.ai.config && !this.ai.config.enabled && typeof this.ai.updateConfig === 'function') {
        this.ai.updateConfig({ enabled: true });
      }
      if (typeof this.ai.setStrategyRunning === 'function') {
        this.ai.setStrategyRunning(true);
      }
    }
    this._lastSignal = `${this.params.leverage}x 剥头皮策略运行中，正在扫描 15m 趋势 + 1m 布林/RSI + 五档盘口...`;
    const holdTxt = ` | 最长持仓=${this.params.maxHoldSec || 480}s`;
    const sizeTxt = `仓位比例=${this.params.marginPct}%(动态)`;
    this.engine.addLog(
      'INFO',
      `策略启动: ${meta.name} | 标的=${this.targetInstId} | ${sizeTxt} | 杠杆=${this.params.leverage}x | 止损=${this.params.stopLossPct ?? '-'}% | 止盈=${this.params.takeProfitPct ?? '-'}%${holdTxt}`
    );

    this._safeTick();
    this._timer = setInterval(() => this._safeTick(), 2000);
    return this.getStatus();
  }

  stop(silent = false) {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    const wasRunning = this.running;
    this.running = false;
    if (this.ai && typeof this.ai.setStrategyRunning === 'function') {
      this.ai.setStrategyRunning(false);
    }
    this._activeSlPrice = 0;
    this._activeTpPrice = 0;
    if (wasRunning && !silent) {
      this.engine.cancelOrdersByFilter(
        (o) => o.source && (o.source.includes('黄金趋势20x') || o.source.includes('黄金剥头皮') || o.source.includes('黄金网格') || o.source.includes('模仿波段') || o.source.includes('模仿高胜率') || o.source.includes('真人跟单') || o.source.includes('马丁格尔') || o.source.includes('黄金稳健剥头皮') || o.source.includes('ICT_FVG'))
      );
      this._lastSignal = '策略已手动停止（已撤销策略挂单）';
      this.engine.addLog('INFO', '自动策略已停止');
    }
    return this.getStatus();
  }

  /**
   * 🤖 AI 自动总控：仅在空仓时每 5 分钟（或检测到强趋势与当前反转策略冲突时）由 Gemini AI 自动切换最适配当前行情的策略
   * - 单边上涨/下跌趋势 -> 切「⑤ 马丁格尔」(顺势回踩接针，绝不逆势摸顶)
   * - 横盘震荡区间 -> 切「② 模仿高胜率」(15m 极值高抛低吸)
   */
  async _maybeRunAiCommander() {
    if (!this.params.aiAutoCommander) return;
    if (this.activeStrategyId === 'copy_trader') return; // 真人跟单由用户显式指定，不自动覆盖
    if (!this.ai || !this.ai.config || !this.ai.config.enabled) return;

    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const longPos = this.engine.state.positions[`${instId}:long`];
    const shortPos = this.engine.state.positions[`${instId}:short`];
    if ((longPos && longPos.qty > 1e-10) || (shortPos && shortPos.qty > 1e-10)) return; // 持仓期间绝不中途换策略

    const now = Date.now();
    // 切换后至少冷静 2 分钟再评估，防止边界来回抖动切换
    if (this._lastCommanderSwitchMs > 0 && now - this._lastCommanderSwitchMs < 120 * 1000) return;

    let verdict = this.ai.getFreshVerdict(300);
    if (!verdict) {
      if (now - this._lastCommanderCheckMs < 300 * 1000 || this.ai.analyzing) return;
      this._lastCommanderCheckMs = now;
      try {
        verdict = await this.ai.analyzeNow(instId, false);
      } catch (_) {}
    }
    if (!verdict) return;

    const regime = String(verdict.regime || '');
    const isStrongTrend = /趋势|上涨|下跌|突破|单边/.test(regime) || (verdict.bias !== 'wait' && Number(verdict.confidence) >= 72);
    const isRange = !isStrongTrend && (/震荡|横盘|区间/.test(regime) || verdict.bias === 'wait');

    let targetId = null;
    let switchReason = '';
    if (isStrongTrend && this.activeStrategyId === 'custom_strategy' && (this.params.customMode || 'grid') === 'grid') {
      targetId = 'martingale_14u';
      switchReason = `AI识别「${regime || '单边趋势'} · 看${verdict.bias === 'long' ? '多' : (verdict.bias === 'short' ? '空' : '方向')}(${verdict.confidence}%)」，网格易单边扛单，自动切顺势马丁`;
    } else if (isRange && (this.activeStrategyId === 'martingale_14u' || this.activeStrategyId === 'scalp_14u_10x')) {
      targetId = 'mimic_pro_swing';
      switchReason = `AI识别「${regime || '横盘震荡'}」，切1m极速剥头皮高抛低吸`;
    }
    if (!targetId || targetId === this.activeStrategyId) return;

    const prevMeta = STRATEGIES.find((s) => s.id === this.activeStrategyId);
    const nextMeta = STRATEGIES.find((s) => s.id === targetId);
    if (!nextMeta) return;

    // 撤掉旧策略未成交的开仓挂单
    this.engine.cancelOrdersByFilter((o) => o.kind === 'open' && o.instId === instId, true);

    // 保留用户的本金上限与杠杆，同时确保在 ETH/BTC 等高门槛品种下仓位比例足够开 1 张
    const keepCap = this.params.capitalCapUsdt;
    const keepLev = Number(this.params.leverage) || nextMeta.defaultParams.leverage || 20;
    let nextMarginPct = nextMeta.defaultParams.marginPct || 20;
    const tk = this.feed && this.feed.tickers[instId];
    const meta = this._getMeta(instId);
    if (tk && tk.last > 0 && meta.ctVal > 0 && keepCap > 0) {
      const oneContractUsd = tk.last * meta.ctVal;
      const minPctFor1 = Math.ceil(((oneContractUsd * 1.06) / (keepCap * keepLev)) * 100);
      if (minPctFor1 > nextMarginPct && minPctFor1 <= 95) {
        nextMarginPct = targetId === 'martingale_14u' ? Math.min(50, minPctFor1) : minPctFor1;
      }
    }

    this.activeStrategyId = nextMeta.id;
    this.params = {
      ...nextMeta.defaultParams,
      capitalCapUsdt: keepCap,
      leverage: keepLev,
      marginPct: nextMarginPct,
      autoSwitchOnLoss: this.params.autoSwitchOnLoss !== false,
      aiAutoCommander: true,
    };
    this._gridAnchor = 0;
    this._mimicAddCount = 0;
    this._mimicLastTpPx = 0;
    this._martingaleAddCount = 0;
    this._martingaleFirstEntry = 0;
    this._martingaleLastQty = 0;
    this._martingaleLastTpPx = 0;
    this._martingaleLastTpQty = 0;
    this._lastCommanderSwitchMs = now;

    this.engine.addLog(
      'INFO',
      `[🤖 AI自动总控] ${switchReason}（${prevMeta ? prevMeta.name.split(' ')[0] : ''} → ${nextMeta.name.split(' ')[0]} · ${nextMarginPct}%×${keepLev}x）`
    );
    this._lastSignal = `🤖 AI总控已自动切换至「${nextMeta.name.split(' ')[0]}」：${switchReason}`;
  }

  /**
   * ⚡ 启动立即开首单（用户主动勾选时触发一次）：立刻综合 15m/5m 均线 + Gemini AI 判定多空，直接贴盘口下 0.02% Maker 首单，后续止盈/止损/补仓全权交回原策略接管
   */
  async _tryInstantEntryOnStart() {
    if (!this._needInstantEntry) return false;
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const longPos = this.engine.state.positions[`${instId}:long`];
    const shortPos = this.engine.state.positions[`${instId}:short`];
    if ((longPos && longPos.qty > 1e-10) || (shortPos && shortPos.qty > 1e-10)) {
      this._needInstantEntry = false;
      return false;
    }
    const pending = this.engine.state.openOrders.find((o) => o.kind === 'open' && o.instId === instId);
    if (pending) {
      this._needInstantEntry = false;
      return false;
    }

    const [c15, c5] = await Promise.all([
      this.feed.getCandles(instId, '15m', 30),
      this.feed.getCandles(instId, '5m', 30),
    ]);
    if (!c15 || c15.length < 22 || !c5 || c5.length < 22) return false;

    const cl15 = c15.map((x) => x.c);
    const cl5 = c5.map((x) => x.c);
    const e9_15 = calcEMA(cl15, 9)[cl15.length - 1];
    const e21_15 = calcEMA(cl15, 21)[cl15.length - 1];
    const e9_5 = calcEMA(cl5, 9)[cl5.length - 1];
    const e21_5 = calcEMA(cl5, 21)[cl5.length - 1];

    let dir = (e9_15 >= e21_15 ? 1 : -1) + (e9_5 >= e21_5 ? 1 : -1) >= 0 ? 'long' : 'short';
    let aiTag = '';
    if (this.ai && this.ai.config && this.ai.config.enabled) {
      let verdict = this.ai.getFreshVerdict(60);
      if (!verdict && !this.ai.analyzing) {
        try { verdict = await this.ai.analyzeNow(instId, false); } catch (_) {}
      }
      if (verdict && verdict.bias !== 'wait' && Number(verdict.confidence) >= 65) {
        dir = verdict.bias;
        aiTag = ` + AI看${dir === 'long' ? '多' : '空'}(${verdict.confidence}%)`;
      }
    }

    const lev = Math.min(50, Math.max(1, Number(this.params.leverage) || 15));
    const marginPct = Math.min(100, Math.max(5, Number(this.params.marginPct) || 30));
    const useMargin = this._calcCappedMargin(marginPct, lev, 'taker');
    if (useMargin < 0.45) {
      this._needInstantEntry = false;
      return false;
    }

    const dec = this._getMeta(instId).decimals;
    const exec = this.feed.getSlippageExecution(instId, dir, useMargin * lev);
    const fillPx = exec.fillPrice || (this.feed.tickers[instId]?.last || 0);
    if (!fillPx || fillPx <= 0) return false;

    this._needInstantEntry = false;
    this.engine.openPosition({
      instId,
      direction: dir,
      marginUsdt: useMargin,
      leverage: lev,
      price: fillPx,
      slippageCost: exec.slippageCostUsdt,
      orderType: 'taker',
      source: `启动秒开·${dir === 'long' ? '多' : '空'}首单`,
      tickers: this.feed.tickers,
    });
    this._lastSignal = `⚡ 启动立即研判(15m/5m${aiTag})，已市价秒成首单${dir === 'long' ? '开多' : '开空'} @ ${fillPx.toFixed(dec)} (${useMargin.toFixed(2)}U × ${lev}x)`;
    this.engine.addLog('INFO', `[⚡启动秒开] 立即判定${dir === 'long' ? '做多' : '做空'}(15m/5m${aiTag})，已市价秒成首单 @ ${fillPx.toFixed(dec)}`);
    return true;
  }

  async _safeTick() {
    if (!this.running || this._ticking) return;
    if (this._circuitPauseUntil > Date.now()) {
      const left = Math.ceil((this._circuitPauseUntil - Date.now()) / 1000);
      this._lastSignal = `连亏3单熔断冷静中（剩余 ${left}s），随后自动启用新策略：${this.activeStrategyId}`;
      return;
    }
    this._ticking = true;
    try {
      await this._maybeRunAiCommander();
      if (await this._tryInstantEntryOnStart()) return;
      if (this.activeStrategyId === 'copy_trader') {
        await this._runCopyTrader();
      } else if (this.activeStrategyId === 'mimic_pro_swing') {
        await this._runMimicProSwing();
      } else if (this.activeStrategyId === 'martingale_14u') {
        await this._runMartingale14u();
      } else if (this.activeStrategyId === 'xau_steady_scalp') {
        await this._runXauSteadyScalp();
      } else if (this.activeStrategyId === 'ict_fvg_gold') {
        await this._runIctFvgGold();
      } else if (this.activeStrategyId === 'custom_strategy') {
        if ((this.params.customMode || 'grid') === 'grid') {
          await this._runXauGrid();
        } else {
          await this._runXautScalp1m();
        }
      } else {
        await this._runXautScalp1m();
      }
    } catch (err) {
      this.engine.addLog('WARN', `策略执行异常: ${err.message}`);
    } finally {
      this._ticking = false;
    }
  }

  /**
   * ① 真人跟单策略：每 5 秒免费拉取欧易顶级带单员 XAU-USDT-SWAP 实盘持仓并自动同步开平仓（0 Token）
   */
  async _runCopyTrader() {
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const dec = this._getMeta(instId).decimals;
    const rawCode = String(this.params.traderCode || 'AUTO_TOP10').trim();
    const isAutoTop10 = rawCode === 'AUTO_TOP10';
    let traderCode = isAutoTop10 ? this._lockedLeaderCode : rawCode;
    let traderName = isAutoTop10 ? (this._lockedLeaderName || '前10名自动轮询') : String(this.params.traderName || rawCode.slice(0, 8));
    const lev = Math.min(100, Math.max(1, Number(this.params.leverage) || 20));
    const marginPct = Math.min(100, Math.max(5, Number(this.params.marginPct) || 30));
    const slPct = Math.max(0.5, Number(this.params.stopLossPct) || 4.0);

    const longPos = this.engine.state.positions[`${instId}:long`];
    const shortPos = this.engine.state.positions[`${instId}:short`];
    const activePos = (longPos && longPos.qty > 1e-10)
      ? longPos
      : ((shortPos && shortPos.qty > 1e-10) ? shortPos : null);

    // 1) 若当前有跟单持仓，先检查本地硬止损保护（防止带单员死扛把我们拖爆）
    if (activePos) {
      const dir = activePos.direction;
      const entry = activePos.avgEntry;
      const qty = activePos.qty;
      const margin = activePos.margin;
      const openFee = activePos.openFee || 0;
      const fundingPaid = activePos.fundingPaid || 0;
      const totalCapital = this._getEffectiveCapital(margin, openFee);
      const closeSide = dir === 'long' ? 'short' : 'long';
      const curPx = this.feed.getExecutionPrice(instId, closeSide) || (this.feed.tickers[instId]?.last || entry);
      const rawPnl = dir === 'long' ? (curPx - entry) * qty : (entry - curPx) * qty;
      const netPnl = rawPnl - openFee - qty * curPx * 0.0005 - fundingPaid;
      const capPct = totalCapital > 0 ? (netPnl / totalCapital) * 100 : 0;

      if (capPct <= -slPct) {
        const closeExec = this.feed.getSlippageExecution(instId, closeSide, qty * curPx);
        this.engine.closePosition({
          instId,
          direction: dir,
          ratio: 1,
          price: closeExec.fillPrice || curPx,
          slippageCost: closeExec.slippageCostUsdt,
          orderType: 'taker',
          source: `真人跟单(${traderName})·硬止损保护(-${slPct}%)`,
          tickers: this.feed.tickers,
        });
        this._lockedLeaderCode = '';
        this._lockedLeaderName = '';
        this._lastSignal = `触发跟单硬止损(-${slPct}%)已平仓保本金，继续盯盘下一笔机会`;
        return;
      }
    }

    // 2) 每 5 秒查一次欧易公开跟单持仓接口（0 Token，完全免费）
    if (Date.now() - this._lastCopyCheckMs < 4800) return;
    this._lastCopyCheckMs = Date.now();
    if (!this.intel || typeof this.intel.getTraderXauPosition !== 'function') {
      this._lastSignal = '欧易跟单情报模块未就绪';
      return;
    }

    let leader = null;
    try {
      if (isAutoTop10 && (!activePos || !this._lockedLeaderCode)) {
        // 自动扫描前 10 位顶级带单员，谁先开 XAU-USDT-SWAP 单就锁定跟谁！
        const hit = await this.intel.findActiveXauLeader(instId);
        if (!hit) {
          this._lockedLeaderCode = '';
          this._lockedLeaderName = '';
          this._trendSummary = `自动盯盘欧易前10名顶级带单员 (${instId} · 0 Token 每5秒扫描)`;
          this._lastSignal = `前10名带单员此刻均空仓 ${instId}，任意一人开单立刻自动锁定跟进...`;
          return;
        }
        this._lockedLeaderCode = hit.trader.uniqueCode;
        this._lockedLeaderName = hit.trader.nickName;
        traderCode = hit.trader.uniqueCode;
        traderName = hit.trader.nickName;
        leader = hit.pos;
      } else {
        leader = await this.intel.getTraderXauPosition(traderCode, instId);
      }
    } catch (err) {
      this._lastSignal = `同步带单员(${traderName})持仓重试中: ${err.message}`;
      return;
    }

    const leaderDirCn = leader.dir === 'long' ? `持多(${leader.lever}x @ ${leader.avgPx})` : (leader.dir === 'short' ? `持空(${leader.lever}x @ ${leader.avgPx})` : '当前空仓');
    this._trendSummary = `${isAutoTop10 ? '自动锁定' : '盯盘'}带单员: ${traderName} | 黄金实盘状态: ${leaderDirCn} (0 Token 每5秒同步)`;

    // 带单员平仓或翻向 -> 我们立刻同步平掉旧仓并解除锁定
    if (activePos && activePos.direction !== leader.dir) {
      const dir = activePos.direction;
      const closeSide = dir === 'long' ? 'short' : 'long';
      const curPx = this.feed.getExecutionPrice(instId, closeSide) || (this.feed.tickers[instId]?.last || activePos.avgEntry);
      const closeExec = this.feed.getSlippageExecution(instId, closeSide, activePos.qty * curPx);
      const trade = this.engine.closePosition({
        instId,
        direction: dir,
        ratio: 1,
        price: closeExec.fillPrice || curPx,
        slippageCost: closeExec.slippageCostUsdt,
        orderType: 'taker',
        source: `真人跟单(${traderName})·同步平仓`,
        tickers: this.feed.tickers,
      });
      this._lastLeaderDir = leader.dir;
      if (isAutoTop10 && leader.dir === 'flat') {
        this._lockedLeaderCode = '';
        this._lockedLeaderName = '';
      }
      this._lastSignal = `带单员 ${traderName} 已平仓，已同步平${dir === 'long' ? '多' : '空'} @ ${trade.price.toFixed(1)}`;
      return;
    }

    // 我们空仓且带单员有持仓 -> 同步开仓跟进！
    if (!activePos && (leader.dir === 'long' || leader.dir === 'short')) {
      const avail = this.engine.state.usdt;
      if (avail < 1) {
        this._lastSignal = `可用余额不足 (${avail.toFixed(2)} U)，暂停跟单`;
        return;
      }
      const useMargin = this._calcCappedMargin(marginPct, lev, 'taker');
      const exec = this.feed.getSlippageExecution(instId, leader.dir, useMargin * lev);
      const fillPx = exec.fillPrice || (this.feed.tickers[instId]?.last || 0);
      if (!fillPx || fillPx <= 0) return;

      this.engine.openPosition({
        instId,
        direction: leader.dir,
        marginUsdt: useMargin,
        leverage: lev,
        price: fillPx,
        slippageCost: exec.slippageCostUsdt,
        orderType: 'taker',
        source: `真人跟单(${traderName})·同步${leader.dir === 'long' ? '开多' : '开空'}`,
        tickers: this.feed.tickers,
      });
      this._lastLeaderDir = leader.dir;
      this._lastSignal = `捕捉到 ${traderName} ${leaderDirCn}，已同步${leader.dir === 'long' ? '开多' : '开空'} @ ${fillPx.toFixed(1)} (${marginPct}% × ${lev}x)`;
      return;
    }

    this._lastLeaderDir = leader.dir;
    if (activePos) {
      this._lastSignal = `同步持仓中(${activePos.direction === 'long' ? '多' : '空'} ${activePos.leverage}x) | 跟随 ${traderName}，硬止损 -${slPct}% 护航中`;
    } else {
      this._lastSignal = `正在每5秒盯盘 ${traderName}（当前空仓，他一开 XAU-USDT-SWAP 单立刻自动跟进）`;
    }
  }

  /**
   * ② 模仿策略：高胜率 2 档极值回归（15m布林极值+RSI14+5m企稳 + 轻仓首单 + 最多1次拉均价补仓 + 限价回抽止盈 + 硬止损）
   */
  async _runMimicProSwing() {
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const dec = this._getMeta(instId).decimals;
    const tickSz = this._getMeta(instId).tickSz;
    const lev = Math.min(100, Math.max(1, Number(this.params.leverage) || 10));
    const marginPct = Math.min(100, Math.max(5, Number(this.params.marginPct) || 20));
    const slPct = Math.max(0.5, Number(this.params.stopLossPct) || 3.5);
    const tpPct = Math.max(0.1, Number(this.params.takeProfitPct) || 1.5);
    const slMode = this.params.slPctMode || this.params.pctMode || 'capital';
    const tpMode = this.params.tpPctMode || this.params.pctMode || 'capital';
    const cooldownMs = Math.max(5, Number(this.params.cooldownSec) || 20) * 1000;
    const entryTtlSec = Math.max(15, Number(this.params.entryTtlSec) || 30);

    const longPos = this.engine.state.positions[`${instId}:long`];
    const shortPos = this.engine.state.positions[`${instId}:short`];
    const activePos = (longPos && longPos.qty > 1e-10)
      ? longPos
      : ((shortPos && shortPos.qty > 1e-10) ? shortPos : null);

    if (this._hadPosLastTick && !activePos && this._lastCloseMs === 0) {
      this._lastCloseMs = Date.now();
      this._peakNetPnlPct = 0;
      this._mimicAddCount = 0;
      this._mimicLastTpPx = 0;
      this._activeTpPrice = 0;
      this._activeSlPrice = 0;
    }
    if (!activePos) {
      this._activeTpPrice = 0;
      this._activeSlPrice = 0;
    }
    this._hadPosLastTick = !!activePos;

    // 1) 持仓管理：限价回抽止盈 + 最多 1 次关键位补仓拉均价 + 总本金硬止损
    if (activePos) {
      this._lastCloseMs = 0;
      const dir = activePos.direction;
      const entry = activePos.avgEntry;
      const qty = activePos.qty;
      const margin = activePos.margin;
      const openFee = activePos.openFee || 0;
      const fundingPaid = activePos.fundingPaid || 0;
      const totalCapital = this._getEffectiveCapital(margin, openFee);

      const feePerUnit = (openFee + qty * entry * 0.0002 + fundingPaid) / Math.max(qty, 1e-9);
      const takerFeePerUnit = (openFee + qty * entry * 0.0005 + fundingPaid) / Math.max(qty, 1e-9);
      let tpDelta = 0;
      if (tpMode === 'price') {
        tpDelta = entry * (tpPct / 100) + feePerUnit;
      } else if (tpMode === 'roe') {
        tpDelta = (margin * (tpPct / 100)) / Math.max(qty, 1e-9) + feePerUnit;
      } else {
        tpDelta = (totalCapital * (tpPct / 100)) / Math.max(qty, 1e-9) + feePerUnit;
      }
      let slDelta = 0;
      if (slMode === 'price') {
        slDelta = Math.max(takerFeePerUnit, entry * (slPct / 100));
      } else if (slMode === 'roe') {
        const allowLoss = Math.min(margin * 0.85, Math.max(qty * entry * 0.0005, margin * (slPct / 100) - openFee - qty * entry * 0.0005 - fundingPaid));
        slDelta = allowLoss / Math.max(qty, 1e-9);
      } else {
        const targetSlUsdt = totalCapital * (slPct / 100);
        const allowLoss = Math.min(margin * 0.85, Math.max(qty * entry * 0.0005, targetSlUsdt - openFee - qty * entry * 0.0005 - fundingPaid));
        slDelta = allowLoss / Math.max(qty, 1e-9);
      }
      // 防毛刺最小呼吸空间：至少保留 0.25% 价格波动空间（例如 ETH 至少 ~$3.5，防止 20x/30x 被 $0.7 瞬间扫损白交手续费）
      const minBreathDelta = entry * 0.0025;
      slDelta = Math.max(slDelta, minBreathDelta);
      const tpPrice = this._roundPx(dir === 'long' ? entry + tpDelta : entry - tpDelta, instId);
      const slPrice = this._roundPx(dir === 'long' ? entry - slDelta : entry + slDelta, instId);
      this._activeTpPrice = tpPrice;
      this._activeSlPrice = slPrice;

      // 若尚未挂止盈，或补仓拉近均价后止盈价变化 >= 2跳/0.02%，自动更新限价止盈单
      const existingTp = this.engine.state.openOrders.find((o) => o.kind === 'tp' && o.instId === instId && o.direction === dir);
      const mimicTpDiffMin = Math.max(tickSz * 2, entry * 0.0002);
      if (!existingTp || (this._mimicLastTpPx > 0 && Math.abs(tpPrice - this._mimicLastTpPx) >= mimicTpDiffMin)) {
        if (existingTp) {
          this.engine.cancelOrdersByFilter((o) => o.kind === 'tp' && o.instId === instId && o.direction === dir, true);
        }
        try {
          this.engine.placeLimitOrder({
            instId,
            kind: 'tp',
            direction: dir,
            limitPrice: tpPrice,
            leverage: activePos.leverage,
            ratio: 1,
            ttlSec: 0,
            source: `模仿高胜率·限价止盈(+${tpPct}%)`,
          });
          this._mimicLastTpPx = tpPrice;
        } catch (_) {}
      }

      const closeSide = dir === 'long' ? 'short' : 'long';
      const curPx = this.feed.getExecutionPrice(instId, closeSide) || (this.feed.tickers[instId]?.last || entry);
      const rawPnl = dir === 'long' ? (curPx - entry) * qty : (entry - curPx) * qty;
      const netPnlMaker = rawPnl - openFee - qty * curPx * 0.0002 - fundingPaid;
      const netPnlTaker = rawPnl - openFee - qty * curPx * 0.0005 - fundingPaid;
      const capPct = totalCapital > 0 ? (netPnlMaker / totalCapital) * 100 : 0;
      const takerCapPct = totalCapital > 0 ? (netPnlTaker / totalCapital) * 100 : 0;

      // 最多补 1 笔极速拉均价（反向偏离 >= 0.18% 且未接近硬止损，且无未成交补仓挂单）
      const pendingAdd = this.engine.state.openOrders.some(
        (o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('第2档补仓')
      );
      const adversePct = dir === 'long' ? ((entry - curPx) / entry) * 100 : ((curPx - entry) / entry) * 100;
      if (this._mimicAddCount === 0 && !pendingAdd && adversePct >= 0.18 && takerCapPct > -slPct * 0.75) {
        const addPct = Math.min(45, Math.round(marginPct * 1.35));
        const addMargin = this._calcCappedMargin(addPct, lev, 'maker');
        if (addMargin >= 0.6) {
          const book = this.feed.books[instId];
          const tk = this.feed.tickers[instId];
          const addPx = dir === 'long'
            ? ((book && book.bids && book.bids[0]) ? book.bids[0][0] : (tk ? tk.bidPx : curPx))
            : ((book && book.asks && book.asks[0]) ? book.asks[0][0] : (tk ? tk.askPx : curPx));
          if (addPx > 0) {
            this.engine.placeLimitOrder({
              instId,
              kind: 'open',
              direction: dir,
              limitPrice: addPx,
              marginUsdt: addMargin,
              leverage: lev,
              ttlSec: 25,
              source: '模仿高胜率·第2档补仓拉均价',
            });
            this._mimicAddCount = 1;
            this.engine.addLog('INFO', `[模仿剥头皮] 反向偏离${adversePct.toFixed(2)}%，触发第2档限价补仓(${addPct}% × ${lev}x) @ ${addPx.toFixed(dec)} 拉近均价`);
          }
        }
      }

      // 仅当止盈目标设得较大(>=2.5%)时才启用移动锁利；小止盈(如1%)严格等 0.02% Maker 限价止盈单成交，绝不提前市价平仓多交手续费！
      if (takerCapPct > this._peakNetPnlPct) this._peakNetPnlPct = takerCapPct;
      const trailArm = tpPct >= 2.5 ? tpPct * 0.75 : 999;
      const hitTrail = this._peakNetPnlPct >= trailArm && takerCapPct <= this._peakNetPnlPct * 0.70 && takerCapPct >= 0.5;
      const hitSl = (dir === 'long' && curPx <= slPrice) || (dir === 'short' && curPx >= slPrice);
      const aiExitReason = this._checkAiReversalExit(activePos, curPx);
      const holdSec = Math.floor((Date.now() - (activePos.openedAt || Date.now())) / 1000);
      const holdTxt = holdSec >= 60 ? `${Math.floor(holdSec / 60)}分${holdSec % 60}秒` : `${holdSec}秒`;
      const tierTxt = this._mimicAddCount > 0 ? '已补2档' : '1档首仓';
      this._lastSignal = `模仿剥头皮持仓(${dir === 'long' ? '多' : '空'} ${activePos.leverage}x · ${tierTxt} · ${holdTxt}) | 净盈亏 ${netPnlMaker >= 0 ? '+' : ''}${netPnlMaker.toFixed(2)}U (${capPct >= 0 ? '+' : ''}${capPct.toFixed(2)}%) | 止盈 ${tpPrice} / 硬止损 ${slPrice}`;

      if (hitSl || aiExitReason || hitTrail) {
        this.engine.cancelOrdersByFilter((o) => o.instId === instId && o.source && o.source.includes('模仿高胜率'), true);
        if (aiExitReason && this.ai && this.ai.lastAnalysis) this._lastAiCloseTs = this.ai.lastAnalysis.ts;
        const closeExec = this.feed.getSlippageExecution(instId, closeSide, qty * curPx);
        const tag = hitTrail ? `模仿剥头皮·移动锁利(+${takerCapPct.toFixed(2)}%)` : (hitSl ? `模仿剥头皮·硬止损(-${slPct}%)` : 'Gemini AI·模仿剥头皮反转撤退');
        const trade = this.engine.closePosition({
          instId,
          direction: dir,
          ratio: 1,
          price: closeExec.fillPrice || curPx,
          slippageCost: closeExec.slippageCostUsdt,
          orderType: 'taker',
          source: tag,
          tickers: this.feed.tickers,
        });
        this._lastCloseMs = Date.now();
        this._hadPosLastTick = false;
        this._peakNetPnlPct = 0;
        this._mimicAddCount = 0;
        this._mimicLastTpPx = 0;
        this._lastSignal = `${tag}平仓 @ ${trade.price.toFixed(dec)}`;
        await this._recordClosedOutcome(trade.pnl);
      }
      return;
    }

    // 2) 检查是否有未成交的首仓限价单
    const pendingOpen = this.engine.state.openOrders.find(
      (o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('模仿高胜率')
    );
    if (pendingOpen) {
      const left = pendingOpen.expireAt ? Math.max(0, Math.ceil((pendingOpen.expireAt - Date.now()) / 1000)) : 0;
      this._lastSignal = `模仿剥头皮限价${pendingOpen.direction === 'long' ? '开多' : '开空'}排队 @ ${pendingOpen.limitPrice.toFixed(dec)} (${left}s)`;
      return;
    }

    // 3) 冷却期
    const elapsed = Date.now() - this._lastCloseMs;
    if (this._lastCloseMs > 0 && elapsed < cooldownMs) {
      this._lastSignal = `剥头皮平仓冷静中(${Math.ceil((cooldownMs - elapsed) / 1000)}s)...`;
      return;
    }

    // 4) 5m EMA9/EMA21 定短线方向 + 1m 布林/RSI6 极值狙击（比15m提速5~10倍，且绝不追高追空）
    const [c5, c1] = await Promise.all([
      this.feed.getCandles(instId, '5m', 35),
      this.feed.getCandles(instId, '1m', 35),
    ]);
    if (!c5 || c5.length < 22 || !c1 || c1.length < 22) {
      this._lastSignal = '5m/1m K 线加载中...';
      return;
    }
    const cl5 = c5.map((x) => x.c);
    const cl1 = c1.map((x) => x.c);
    const e9_5 = calcEMA(cl5, 9)[cl5.length - 1];
    const e21_5 = calcEMA(cl5, 21)[cl5.length - 1];
    const trend5Pct = e21_5 > 0 ? ((e9_5 - e21_5) / e21_5) * 100 : 0;
    const macro5 = trend5Pct >= 0.02 ? 'bull' : (trend5Pct <= -0.02 ? 'bear' : 'range');

    const px = cl1[cl1.length - 1];
    const bb1 = calcBollinger(cl1, 20, 2);
    const rsi6 = calcRSI(cl1, 6);
    const bbRange = bb1.upper - bb1.lower;
    const bbPos1 = bbRange > 1e-9 ? (px - bb1.lower) / bbRange : 0.5;

    const book = this.feed.books[instId];
    let bidVol = 0; let askVol = 0;
    if (book && book.bids && book.asks) {
      for (const r of book.bids.slice(0, 5)) bidVol += Number(r[1]) || 0;
      for (const r of book.asks.slice(0, 5)) askVol += Number(r[1]) || 0;
    }
    const obi = askVol > 0 ? bidVol / askVol : 1;

    const macroCn = macro5 === 'bull' ? '5m偏多' : (macro5 === 'bear' ? '5m偏空' : '5m震荡');
    this._trendSummary = `${macroCn}(${trend5Pct >= 0 ? '+' : ''}${trend5Pct.toFixed(2)}%) | 1m布林=${(bbPos1 * 100).toFixed(0)}%(宽${bb1.widthPct.toFixed(2)}%) | 1m RSI6=${rsi6.toFixed(1)} | 盘口=${obi.toFixed(2)}x`;

    // 死水无波动保护（布林总宽 < 0.08% 不刷手续费）
    if (bb1.widthPct < 0.08) {
      this._lastSignal = `1m 极低波动休眠(布林宽${bb1.widthPct.toFixed(2)}%<0.08%)，等波动放大立刻狙击`;
      return;
    }

    let sigDir = null;
    if (macro5 === 'bull') {
      if ((bbPos1 <= 0.42 && rsi6 <= 44) || (bbPos1 <= 0.25 && rsi6 <= 38) || (bbPos1 <= 0.50 && rsi6 <= 48 && obi >= 1.25)) {
        sigDir = 'long';
      }
    } else if (macro5 === 'bear') {
      if ((bbPos1 >= 0.58 && rsi6 >= 56) || (bbPos1 >= 0.75 && rsi6 >= 62) || (bbPos1 >= 0.50 && rsi6 >= 52 && obi <= 0.80)) {
        sigDir = 'short';
      }
    } else {
      if (bbPos1 <= 0.25 && rsi6 <= 36) sigDir = 'long';
      else if (bbPos1 >= 0.75 && rsi6 >= 64) sigDir = 'short';
    }

    if (!sigDir) {
      if (macro5 === 'bull') {
        const tgtLong = this._roundPx(bb1.lower + bbRange * 0.42, instId);
        this._lastSignal = `蹲守顺势做多(不追高)：现价 ${px.toFixed(dec)}，等回踩至 ≤ ${tgtLong.toFixed(dec)} (1m布林42%位) 且 RSI6 ≤ 44 (当前${rsi6.toFixed(1)}) 立刻挂多单`;
      } else if (macro5 === 'bear') {
        const tgtShort = this._roundPx(bb1.lower + bbRange * 0.58, instId);
        this._lastSignal = `蹲守顺势做空(不追空)：现价 ${px.toFixed(dec)}，等反抽至 ≥ ${tgtShort.toFixed(dec)} (1m布林58%位) 且 RSI6 ≥ 56 (当前${rsi6.toFixed(1)}) 立刻挂空单`;
      } else {
        const tgtL = this._roundPx(bb1.lower + bbRange * 0.25, instId);
        const tgtS = this._roundPx(bb1.lower + bbRange * 0.75, instId);
        this._lastSignal = `蹲守震荡高抛低吸：现价 ${px.toFixed(dec)}，跌至 ≤ ${tgtL.toFixed(dec)}(RSI≤36) 接多 / 涨至 ≥ ${tgtS.toFixed(dec)}(RSI≥64) 接空`;
      }
      return;
    }

    if (this.ai && this.ai.config && this.ai.config.enabled && this.ai.config.gateStrategy) {
      let verdict = this.ai.getFreshVerdict(60);
      if (!verdict && !this.ai.analyzing) {
        try { verdict = await this.ai.analyzeNow(instId, false); } catch (_) {}
      }
      if (verdict && verdict.bias !== 'wait' && verdict.bias !== sigDir && verdict.confidence >= 75) {
        this._lastSignal = `AI 强反向拦截(${verdict.confidence}%)，暂不接${sigDir === 'long' ? '多' : '空'}`;
        return;
      }
    }

    const avail = this.engine.state.usdt;
    if (avail < 1) return;
    const useMargin = this._calcCappedMargin(marginPct, lev, 'maker');
    const tk = this.feed.tickers[instId];
    const bid1 = (book && book.bids && book.bids[0]) ? book.bids[0][0] : (tk ? tk.bidPx : 0);
    const ask1 = (book && book.asks && book.asks[0]) ? book.asks[0][0] : (tk ? tk.askPx : 0);
    const makerPx = sigDir === 'long'
      ? this._roundPx(bid1 - tickSz, instId)
      : this._roundPx(ask1 + tickSz, instId);
    if (!makerPx || makerPx <= 0) return;

    this._mimicAddCount = 0;
    this._mimicLastTpPx = 0;
    this._peakNetPnlPct = 0;
    this.engine.placeLimitOrder({
      instId,
      kind: 'open',
      direction: sigDir,
      limitPrice: makerPx,
      marginUsdt: useMargin,
      leverage: lev,
      ttlSec: entryTtlSec,
      source: '模仿高胜率·1m剥头皮限价开仓',
    });
    this._lastSignal = `1m剥头皮狙击(${sigDir === 'long' ? '回踩多' : '反抽空'})，已挂 Maker 限价单 @ ${makerPx.toFixed(dec)} (${marginPct}% × ${lev}x)`;
  }

  /**
   * ⑤ 14U 迷你合约马丁格尔（顺势轻仓首单 + 最多3次递增限价补仓拉均价 + 动态移动限价止盈 + 总本金硬止损保命）
   */
  async _runMartingale14u() {
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const dec = this._getMeta(instId).decimals;
    const tickSz = this._getMeta(instId).tickSz;
    const lev = Math.min(100, Math.max(1, Number(this.params.leverage) || 20));
    const basePct = Math.min(50, Math.max(5, Number(this.params.marginPct) || 20));
    const slPct = Math.max(0.2, Number(this.params.stopLossPct) || 12.0);
    const tpPct = Math.max(0.1, Number(this.params.takeProfitPct) || 1.0);
    const slMode = this.params.slPctMode || this.params.pctMode || 'capital';
    const tpMode = this.params.tpPctMode || this.params.pctMode || 'capital';
    const maxAdds = Math.min(5, Math.max(1, Math.round(Number(this.params.martingaleMaxAdds) || 2)));
    const stepPct = Math.max(0.1, Number(this.params.martingaleStepPct) || 0.25);
    const mult = Math.min(2.5, Math.max(1.0, Number(this.params.martingaleMult) || 1.5));
    const cooldownMs = Math.max(5, Number(this.params.cooldownSec) || 15) * 1000;
    const entryTtlSec = Math.max(15, Number(this.params.entryTtlSec) || 25);

    const longPos = this.engine.state.positions[`${instId}:long`];
    const shortPos = this.engine.state.positions[`${instId}:short`];
    const activePos = (longPos && longPos.qty > 1e-10)
      ? longPos
      : ((shortPos && shortPos.qty > 1e-10) ? shortPos : null);

    // 刚完成一轮限价止盈出场 -> 复位马丁档位并进入冷静期
    if (this._hadPosLastTick && !activePos && this._lastCloseMs === 0) {
      this._lastCloseMs = Date.now();
      this._martingaleAddCount = 0;
      this._martingaleFirstEntry = 0;
      this._martingaleLastQty = 0;
      this._martingaleLastTpPx = 0;
      this._martingaleLastTpQty = 0;
      this._activeTpPrice = 0;
      this._activeSlPrice = 0;
    }
    this._hadPosLastTick = !!activePos;

    // 1) 持仓管理：动态补仓拉均价 + 自动重挂限价止盈 + 总本金防爆硬止损
    if (activePos) {
      this._lastCloseMs = 0;
      const dir = activePos.direction;
      const entry = activePos.avgEntry;
      const qty = activePos.qty;
      const margin = activePos.margin;
      const openFee = activePos.openFee || 0;
      const fundingPaid = activePos.fundingPaid || 0;
      const totalCapital = this._getEffectiveCapital(margin, openFee);

      if (this._martingaleFirstEntry <= 0) {
        this._martingaleFirstEntry = entry;
        this._martingaleLastQty = qty;
      } else if (this._martingaleLastQty > 0 && qty > this._martingaleLastQty * 1.15) {
        // 检测到补仓实际成交 -> 推进档位
        this._martingaleAddCount = Math.min(maxAdds, this._martingaleAddCount + 1);
        this._martingaleLastQty = qty;
      }

      const feePerUnit = (openFee + qty * entry * 0.0002 + fundingPaid) / Math.max(qty, 1e-9);
      const takerFeePerUnit = (openFee + qty * entry * 0.0005 + fundingPaid) / Math.max(qty, 1e-9);
      let tpDelta = 0;
      if (tpMode === 'price') {
        tpDelta = entry * (tpPct / 100) + feePerUnit;
      } else if (tpMode === 'roe') {
        tpDelta = (margin * (tpPct / 100)) / Math.max(qty, 1e-9) + feePerUnit;
      } else {
        tpDelta = (totalCapital * (tpPct / 100)) / Math.max(qty, 1e-9) + feePerUnit;
      }

      let slDelta = 0;
      if (slMode === 'price') {
        slDelta = Math.max(takerFeePerUnit, entry * (slPct / 100));
      } else if (slMode === 'roe') {
        const allowLoss = Math.min(totalCapital * 0.85, Math.max(qty * entry * 0.0005, margin * (slPct / 100) - openFee - qty * entry * 0.0005 - fundingPaid));
        slDelta = allowLoss / Math.max(qty, 1e-9);
      } else {
        const targetSlUsdt = totalCapital * (slPct / 100);
        const allowLoss = Math.min(
          totalCapital * 0.85,
          Math.max(qty * entry * 0.0005, targetSlUsdt - openFee - qty * entry * 0.0005 - fundingPaid)
        );
        slDelta = allowLoss / Math.max(qty, 1e-9);
      }

      // 防毛刺最小呼吸空间：至少保留 0.25% 价格波动空间（例如 ETH 至少 ~$3.5，防止 20x/30x 被 $0.7 瞬间扫损白交手续费）
      const minBreathDelta = entry * 0.0025;
      slDelta = Math.max(slDelta, minBreathDelta);
      const tpPrice = this._roundPx(dir === 'long' ? entry + tpDelta : entry - tpDelta, instId);
      const slPrice = this._roundPx(dir === 'long' ? entry - slDelta : entry + slDelta, instId);
      this._activeTpPrice = tpPrice;
      this._activeSlPrice = slPrice;

      // 若尚无限价止盈，或补仓后均价/数量发生变化 -> 撤旧止盈并重挂最新全仓限价止盈(0.02% Maker)
      const existingTp = this.engine.state.openOrders.find(
        (o) => o.kind === 'tp' && o.instId === instId && o.direction === dir
      );
      const tpMoved = this._martingaleLastTpPx > 0 && Math.abs(tpPrice - this._martingaleLastTpPx) >= Math.max(tickSz * 2, entry * 0.00012);
      const qtyChanged = this._martingaleLastTpQty > 0 && Math.abs(qty - this._martingaleLastTpQty) / Math.max(qty, 1e-9) >= 0.05;
      if (!existingTp || tpMoved || qtyChanged) {
        if (existingTp) {
          this.engine.cancelOrdersByFilter((o) => o.kind === 'tp' && o.instId === instId && o.direction === dir, true);
        }
        try {
          this.engine.placeLimitOrder({
            instId,
            kind: 'tp',
            direction: dir,
            limitPrice: tpPrice,
            leverage: activePos.leverage,
            ratio: 1,
            ttlSec: 0,
            source: `马丁格尔·第${this._martingaleAddCount + 1}档限价止盈`,
          });
          this._martingaleLastTpPx = tpPrice;
          this._martingaleLastTpQty = qty;
        } catch (_) {}
      }

      const closeSide = dir === 'long' ? 'short' : 'long';
      const curPx = this.feed.getExecutionPrice(instId, closeSide) || (this.feed.tickers[instId]?.last || entry);
      const rawPnl = dir === 'long' ? (curPx - entry) * qty : (entry - curPx) * qty;
      const netPnlMaker = rawPnl - openFee - qty * curPx * 0.0002 - fundingPaid;
      const netPnlTaker = rawPnl - openFee - qty * curPx * 0.0005 - fundingPaid;
      const capPct = totalCapital > 0 ? (netPnlMaker / totalCapital) * 100 : 0;
      const takerCapPct = totalCapital > 0 ? (netPnlTaker / totalCapital) * 100 : 0;

      // 计算距首仓的逆势偏离%（递增阶梯：1x -> 2.2x -> 3.5x -> 5.0x -> 6.5x）
      const stepFactors = [1.0, 2.2, 3.5, 5.0, 6.5];
      const nextStepIdx = this._martingaleAddCount;
      const nextTriggerPct = stepPct * (stepFactors[nextStepIdx] || (nextStepIdx + 1) * 1.3);
      const refEntry = this._martingaleFirstEntry || entry;
      const nextAddPx = this._roundPx(dir === 'long'
        ? refEntry * (1 - nextTriggerPct / 100)
        : refEntry * (1 + nextTriggerPct / 100), instId);
      const adversePct = dir === 'long'
        ? ((refEntry - curPx) / refEntry) * 100
        : ((curPx - refEntry) / refEntry) * 100;

      // 严格按独立的止损口径 slMode 计算当前亏损%
      const slMetricPct = slMode === 'price'
        ? (dir === 'long' ? ((curPx - entry) / entry) * 100 : ((entry - curPx) / entry) * 100)
        : (slMode === 'roe'
          ? (margin > 0 ? (netPnlTaker / margin) * 100 : 0)
          : takerCapPct);

      const pendingAdd = this.engine.state.openOrders.find(
        (o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('马丁格尔·第')
      );

      // 未满档 & 达到下一档逆势偏离 & 未接近硬止损 & 无在途补仓单 -> 自动限价补仓拉低均价
      if (this._martingaleAddCount < maxAdds && !pendingAdd && adversePct >= nextTriggerPct && slMetricPct > -slPct * 0.85) {
        const tierNum = this._martingaleAddCount + 2; // 2, 3, 4...
        const tierPct = basePct * Math.pow(mult, this._martingaleAddCount + 1);
        const desiredMargin = totalCapital * (tierPct / 100);
        const maxAvailSafe = this._calcCappedMargin(100, lev, 'maker');
        const addMargin = Math.min(desiredMargin, maxAvailSafe);

        if (addMargin >= 0.45) {
          const book = this.feed.books[instId];
          const tk = this.feed.tickers[instId];
          const addPx = dir === 'long'
            ? ((book && book.bids && book.bids[0]) ? book.bids[0][0] : (tk ? tk.bidPx : curPx))
            : ((book && book.asks && book.asks[0]) ? book.asks[0][0] : (tk ? tk.askPx : curPx));
          if (addPx > 0) {
            this.engine.placeLimitOrder({
              instId,
              kind: 'open',
              direction: dir,
              limitPrice: addPx,
              marginUsdt: addMargin,
              leverage: lev,
              ttlSec: 30,
              source: `马丁格尔·第${tierNum}档补仓拉均价`,
            });
            this.engine.addLog(
              'INFO',
              `[14U马丁格尔] 逆势偏离 ${adversePct.toFixed(2)}% >= ${nextTriggerPct.toFixed(2)}%，触发第${tierNum}/${maxAdds + 1}档补仓 (${addMargin.toFixed(2)}U × ${lev}x) @ ${addPx.toFixed(1)}`
            );
          }
        }
      }

      // 防爆硬止损（严格按统一口径） + 满档后 AI 高置信度反转撤退
      const hitSl = slMetricPct <= -slPct || (dir === 'long' && curPx <= slPrice) || (dir === 'short' && curPx >= slPrice);
      const aiExitReason = this._martingaleAddCount >= maxAdds ? this._checkAiReversalExit(activePos, curPx) : null;
      const tierStr = `第${this._martingaleAddCount + 1}/${maxAdds + 1}档`;
      const nextHint = this._martingaleAddCount < maxAdds
        ? ` | 下档补仓 ${nextAddPx}(-${nextTriggerPct.toFixed(2)}%)`
        : ' | 已满档';
      this._lastSignal = `马丁持仓(${dir === 'long' ? '多' : '空'} ${activePos.leverage}x · ${tierStr}${nextHint}) | 净盈亏 ${netPnlMaker >= 0 ? '+' : ''}${netPnlMaker.toFixed(2)}U (${capPct >= 0 ? '+' : ''}${capPct.toFixed(2)}%) | 限价止盈 ${tpPrice} / 硬止损 ${slPrice}`;

      if (hitSl || aiExitReason) {
        this.engine.cancelOrdersByFilter((o) => o.instId === instId && o.source && o.source.includes('马丁格尔'), true);
        if (aiExitReason && this.ai && this.ai.lastAnalysis) this._lastAiCloseTs = this.ai.lastAnalysis.ts;
        const closeExec = this.feed.getSlippageExecution(instId, closeSide, qty * curPx);
        const tag = hitSl ? `马丁格尔·防爆硬止损(-${slPct}%)` : 'Gemini AI·马丁满档反转撤退';
        const trade = this.engine.closePosition({
          instId,
          direction: dir,
          ratio: 1,
          price: closeExec.fillPrice || curPx,
          slippageCost: closeExec.slippageCostUsdt,
          orderType: 'taker',
          source: tag,
          tickers: this.feed.tickers,
        });
        this._lastCloseMs = Date.now();
        this._hadPosLastTick = false;
        this._martingaleAddCount = 0;
        this._martingaleFirstEntry = 0;
        this._martingaleLastQty = 0;
        this._martingaleLastTpPx = 0;
        this._martingaleLastTpQty = 0;
        this._lastSignal = `${tag}平仓 @ ${trade.price.toFixed(1)}`;
        await this._recordClosedOutcome(trade.pnl);
      }
      return;
    }

    // 2) 检查是否有在途的第 1 档限价开仓单
    const pendingOpen = this.engine.state.openOrders.find(
      (o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('马丁格尔')
    );
    if (pendingOpen) {
      const left = pendingOpen.expireAt ? Math.max(0, Math.ceil((pendingOpen.expireAt - Date.now()) / 1000)) : 0;
      this._lastSignal = `马丁第1档限价${pendingOpen.direction === 'long' ? '开多' : '开空'}排队 @ ${pendingOpen.limitPrice.toFixed(1)} (${left}s)`;
      return;
    }

    // 3) 平仓冷静期
    const elapsed = Date.now() - this._lastCloseMs;
    if (this._lastCloseMs > 0 && elapsed < cooldownMs) {
      this._lastSignal = `马丁止盈/平仓冷静中 (${Math.ceil((cooldownMs - elapsed) / 1000)}s)...`;
      return;
    }

    // 4) 顺 15m 趋势 + 1m RSI 避免追极端 + Gemini AI 方向把关，开第 1 档轻仓首单
    const [c15, c1] = await Promise.all([
      this.feed.getCandles(instId, '15m', 40),
      this.feed.getCandles(instId, '1m', 30),
    ]);
    if (!c15 || c15.length < 25 || !c1 || c1.length < 20) {
      this._lastSignal = '马丁格尔 15m/1m K 线加载中...';
      return;
    }

    const cl15 = c15.map((x) => x.c);
    const cl1 = c1.map((x) => x.c);
    const ema9 = calcEMA(cl15, 9);
    const ema21 = calcEMA(cl15, 21);
    const e9 = ema9[ema9.length - 1];
    const e21 = ema21[ema21.length - 1];
    const trendDiffPct = e21 > 0 ? ((e9 - e21) / e21) * 100 : 0;
    const rsi1m = calcRSI(cl1, 14);
    const bb1m = calcBollinger(cl1, 20, 2);
    const ema9_1mArr = calcEMA(cl1, 9);
    const ema9_1m = ema9_1mArr[ema9_1mArr.length - 1];
    const curPx = cl1[cl1.length - 1];

    let sigDir = trendDiffPct >= 0 ? 'long' : 'short';
    let aiNote = '';

    if (this.ai && this.ai.config && this.ai.config.enabled && this.ai.config.gateStrategy) {
      let verdict = this.ai.getFreshVerdict(90);
      if (!verdict && !this.ai.analyzing) {
        try { verdict = await this.ai.analyzeNow(instId, false); } catch (_) {}
      }
      if (verdict && verdict.bias !== 'wait') {
        aiNote = ` | AI:${verdict.bias === 'long' ? '多' : '空'}(${verdict.confidence}%)`;
        if (Math.abs(trendDiffPct) < 0.04 && verdict.confidence >= 65) {
          sigDir = verdict.bias;
        } else if (verdict.bias !== sigDir && verdict.confidence >= 75) {
          this._trendSummary = `15m EMA9=${e9.toFixed(1)} vs EMA21=${e21.toFixed(1)} (${trendDiffPct >= 0 ? '+' : ''}${trendDiffPct.toFixed(2)}%) | 1m RSI=${rsi1m.toFixed(1)}${aiNote}`;
          this._lastSignal = `AI 强反向(${verdict.confidence}%)拦截首单，等待趋势与 AI 共振后再开马丁第1档`;
          return;
        }
      }
    }

    this._trendSummary = `15m趋势=${sigDir === 'long' ? '偏多' : '偏空'}(${trendDiffPct >= 0 ? '+' : ''}${trendDiffPct.toFixed(2)}%) | 1m RSI=${rsi1m.toFixed(1)} | 1m EMA9=${ema9_1m.toFixed(1)} | 马丁${maxAdds + 1}档${aiNote}`;

    // 防追高/防追空保护：刚拉完阳线(RSI>62或破布林上轨)绝不追多，刚砸完阴线(RSI<38或破布林下轨)绝不追空
    if (sigDir === 'long' && (rsi1m > 62 || curPx >= bb1m.upper)) {
      this._lastSignal = `方向看多不追高：现价 ${curPx.toFixed(dec)}，等 1m RSI 降至 ≤ 62 (当前${rsi1m.toFixed(1)}) 且回落至上轨 ${bb1m.upper.toFixed(dec)} 下方，再在 ${ema9_1m.toFixed(dec)} 附近挂接针多单`;
      return;
    }
    if (sigDir === 'short' && (rsi1m < 38 || curPx <= bb1m.lower)) {
      this._lastSignal = `方向看空不追空：现价 ${curPx.toFixed(dec)}，等 1m RSI 升至 ≥ 38 (当前${rsi1m.toFixed(1)}) 且站回下轨 ${bb1m.lower.toFixed(dec)} 上方，再在 ${ema9_1m.toFixed(dec)} 附近挂接针空单`;
      return;
    }

    const totalCapital = this._getEffectiveCapital(0, 0);
    const desiredFirst = totalCapital * (basePct / 100);
    const maxAvailSafe = this._calcCappedMargin(100, lev, 'maker');
    const firstMargin = Math.min(desiredFirst, maxAvailSafe);
    if (firstMargin < 0.45) {
      this._lastSignal = `可用资金不足开马丁第1档 (${firstMargin.toFixed(2)}U < 0.45U)`;
      return;
    }

    const book = this.feed.books[instId];
    const tk = this.feed.tickers[instId];
    const bid1 = (book && book.bids && book.bids[0]) ? book.bids[0][0] : (tk ? tk.bidPx : 0);
    const ask1 = (book && book.asks && book.asks[0]) ? book.asks[0][0] : (tk ? tk.askPx : 0);
    if (!bid1 || !ask1) return;

    // 回踩接针限价挂单：不再追着买一/卖一买，而是按百分比贴着 1m EMA9 守株待兔等小回踩再成交（全品种自适应）
    const minOffset = Math.max(tickSz, curPx * 0.00012);
    const maxOffset = Math.max(tickSz * 3, curPx * 0.0006);
    let makerPx = 0;
    if (sigDir === 'long') {
      const ideal = Math.min(bid1 - minOffset, ema9_1m);
      makerPx = this._roundPx(Math.min(bid1 - minOffset, Math.max(bid1 - maxOffset, ideal)), instId);
    } else {
      const ideal = Math.max(ask1 + minOffset, ema9_1m);
      makerPx = this._roundPx(Math.max(ask1 + minOffset, Math.min(ask1 + maxOffset, ideal)), instId);
    }
    if (!makerPx || makerPx <= 0) return;

    this._martingaleAddCount = 0;
    this._martingaleFirstEntry = 0;
    this._martingaleLastQty = 0;
    this._martingaleLastTpPx = 0;
    this._martingaleLastTpQty = 0;

    const pullbackTtl = Math.max(45, entryTtlSec);
    this.engine.placeLimitOrder({
      instId,
      kind: 'open',
      direction: sigDir,
      limitPrice: makerPx,
      marginUsdt: firstMargin,
      leverage: lev,
      ttlSec: pullbackTtl,
      source: '马丁格尔·第1档回踩接针首仓',
    });
    this._lastSignal = `顺15m趋势挂回踩接针限价${sigDir === 'long' ? '开多' : '开空'} @ ${makerPx.toFixed(dec)} (${sigDir === 'long' ? '低于现价等回踩' : '高于现价等反抽'} · ${firstMargin.toFixed(2)}U × ${lev}x)`;
  }

  /**
   * ⑥ 黄金稳健快频剥头皮：15m+5m 双周期同向顺势 + 1m 回踩接针 Maker(0.02%) + 盈利自动抬保本 + 止损后60秒防接飞刀冷静期
   */
  async _runXauSteadyScalp() {
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const dec = this._getMeta(instId).decimals;
    const tickSz = this._getMeta(instId).tickSz;
    const lev = Math.min(50, Math.max(1, Number(this.params.leverage) || 15));
    const marginPct = Math.min(100, Math.max(10, Number(this.params.marginPct) || 50));
    const slPct = Math.max(0.5, Number(this.params.stopLossPct) || 3.5);
    const tpPct = Math.max(0.3, Number(this.params.takeProfitPct) || 1.8);
    const slMode = this.params.slPctMode || this.params.pctMode || 'capital';
    const tpMode = this.params.tpPctMode || this.params.pctMode || 'capital';
    const baseCooldownMs = Math.max(10, Number(this.params.cooldownSec) || 20) * 1000;
    const entryTtlSec = Math.max(20, Number(this.params.entryTtlSec) || 35);

    const longPos = this.engine.state.positions[`${instId}:long`];
    const shortPos = this.engine.state.positions[`${instId}:short`];
    const activePos = (longPos && longPos.qty > 1e-10)
      ? longPos
      : ((shortPos && shortPos.qty > 1e-10) ? shortPos : null);

    if (this._hadPosLastTick && !activePos && this._lastCloseMs === 0) {
      this._lastCloseMs = Date.now();
      this._lastCloseWasLoss = false; // 限价止盈自动成交
      this._breakevenArmed = false;
      this._peakNetPnlPct = 0;
      this._activeTpPrice = 0;
      this._activeSlPrice = 0;
    }
    if (!activePos) {
      this._activeTpPrice = 0;
      this._activeSlPrice = 0;
      this._breakevenArmed = false;
    }
    this._hadPosLastTick = !!activePos;

    // 1) 持仓管理：0.02% Maker 限价止盈 + 盈利超 +1.1% 自动抬升保本止损 + 充足呼吸空间硬止损
    if (activePos) {
      this._lastCloseMs = 0;
      const dir = activePos.direction;
      const entry = activePos.avgEntry;
      const qty = activePos.qty;
      const margin = activePos.margin;
      const openFee = activePos.openFee || 0;
      const fundingPaid = activePos.fundingPaid || 0;
      const totalCapital = this._getEffectiveCapital(margin, openFee);

      const feePerUnit = (openFee + qty * entry * 0.0002 + fundingPaid) / Math.max(qty, 1e-9);
      const takerFeePerUnit = (openFee + qty * entry * 0.0005 + fundingPaid) / Math.max(qty, 1e-9);
      let tpDelta = 0;
      if (tpMode === 'price') tpDelta = entry * (tpPct / 100) + feePerUnit;
      else if (tpMode === 'roe') tpDelta = (margin * (tpPct / 100)) / Math.max(qty, 1e-9) + feePerUnit;
      else tpDelta = (totalCapital * (tpPct / 100)) / Math.max(qty, 1e-9) + feePerUnit;

      let slDelta = 0;
      if (slMode === 'price') {
        slDelta = Math.max(takerFeePerUnit, entry * (slPct / 100));
      } else if (slMode === 'roe') {
        const allowLoss = Math.min(margin * 0.85, Math.max(qty * entry * 0.0005, margin * (slPct / 100) - openFee - qty * entry * 0.0005 - fundingPaid));
        slDelta = allowLoss / Math.max(qty, 1e-9);
      } else {
        const targetSlUsdt = totalCapital * (slPct / 100);
        const allowLoss = Math.min(margin * 0.85, Math.max(qty * entry * 0.0005, targetSlUsdt - openFee - qty * entry * 0.0005 - fundingPaid));
        slDelta = allowLoss / Math.max(qty, 1e-9);
      }
      // 至少保留 0.30% 呼吸空间（黄金约 $11），杜绝被毛刺洗损
      slDelta = Math.max(slDelta, entry * 0.0030);

      const closeSide = dir === 'long' ? 'short' : 'long';
      const curPx = this.feed.getExecutionPrice(instId, closeSide) || (this.feed.tickers[instId]?.last || entry);
      const rawPnl = dir === 'long' ? (curPx - entry) * qty : (entry - curPx) * qty;
      const netPnlMaker = rawPnl - openFee - qty * curPx * 0.0002 - fundingPaid;
      const netPnlTaker = rawPnl - openFee - qty * curPx * 0.0005 - fundingPaid;
      const capPct = totalCapital > 0 ? (netPnlMaker / totalCapital) * 100 : 0;
      const takerCapPct = totalCapital > 0 ? (netPnlTaker / totalCapital) * 100 : 0;

      // 盈利超过止盈目标 60%（且至少 +1.0%）后，自动将硬止损上移/下移至「保本+手续费」位，绝不从赚钱变亏钱！
      const beTrigger = Math.max(1.0, tpPct * 0.60);
      if (takerCapPct >= beTrigger) {
        this._breakevenArmed = true;
      }

      const tpPrice = this._roundPx(dir === 'long' ? entry + tpDelta : entry - tpDelta, instId);
      const rawSlPrice = this._roundPx(dir === 'long' ? entry - slDelta : entry + slDelta, instId);
      const bePx = this._roundPx(dir === 'long' ? entry + takerFeePerUnit * 1.15 : entry - takerFeePerUnit * 1.15, instId);
      const slPrice = this._breakevenArmed ? bePx : rawSlPrice;
      this._activeTpPrice = tpPrice;
      this._activeSlPrice = slPrice;

      const hasTpOrder = this.engine.state.openOrders.some(
        (o) => o.kind === 'tp' && o.instId === instId && o.direction === dir
      );
      if (!hasTpOrder) {
        try {
          this.engine.placeLimitOrder({
            instId,
            kind: 'tp',
            direction: dir,
            limitPrice: tpPrice,
            leverage: activePos.leverage,
            ratio: 1,
            ttlSec: 0,
            source: `黄金稳健剥头皮·限价止盈(+${tpPct}%)`,
          });
        } catch (_) {}
      }

      const hitSl = (dir === 'long' && curPx <= slPrice) || (dir === 'short' && curPx >= slPrice);
      const aiExitReason = this._checkAiReversalExit(activePos, curPx);
      const holdSec = Math.floor((Date.now() - (activePos.openedAt || Date.now())) / 1000);
      const holdTxt = holdSec >= 60 ? `${Math.floor(holdSec / 60)}分${holdSec % 60}秒` : `${holdSec}秒`;
      const beTag = this._breakevenArmed ? ' · 🛡️已锁保本' : '';
      this._lastSignal = `稳健剥头皮持仓(${dir === 'long' ? '多' : '空'} ${activePos.leverage}x · ${holdTxt}${beTag}) | 净盈亏 ${netPnlMaker >= 0 ? '+' : ''}${netPnlMaker.toFixed(2)}U (${capPct >= 0 ? '+' : ''}${capPct.toFixed(2)}%) | 限价止盈 ${tpPrice} / ${this._breakevenArmed ? '保本线' : '硬止损'} ${slPrice}`;

      if (hitSl || aiExitReason) {
        this.engine.cancelOrdersByFilter((o) => o.instId === instId && o.kind === 'tp', true);
        if (aiExitReason && this.ai && this.ai.lastAnalysis) this._lastAiCloseTs = this.ai.lastAnalysis.ts;
        const closeExec = this.feed.getSlippageExecution(instId, closeSide, qty * curPx);
        const tag = hitSl
          ? (this._breakevenArmed ? '黄金稳健剥头皮·保本离场' : `黄金稳健剥头皮·硬止损(-${slPct}%)`)
          : 'Gemini AI·稳健剥头皮反转撤退';
        const trade = this.engine.closePosition({
          instId,
          direction: dir,
          ratio: 1,
          price: closeExec.fillPrice || curPx,
          slippageCost: closeExec.slippageCostUsdt,
          orderType: 'taker',
          source: tag,
          tickers: this.feed.tickers,
        });
        this._lastCloseMs = Date.now();
        this._lastCloseWasLoss = trade.pnl < 0;
        this._hadPosLastTick = false;
        this._breakevenArmed = false;
        this._activeTpPrice = 0;
        this._activeSlPrice = 0;
        this._lastSignal = `${tag}平仓 @ ${trade.price.toFixed(dec)}（${trade.pnl < 0 ? '止损后强制冷静60s防接飞刀' : '已安全离场'}）`;
        await this._recordClosedOutcome(trade.pnl);
      }
      return;
    }

    // 2) 检查在途限价接针单
    const pendingOpen = this.engine.state.openOrders.find(
      (o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('黄金稳健剥头皮')
    );
    if (pendingOpen) {
      const left = pendingOpen.expireAt ? Math.max(0, Math.ceil((pendingOpen.expireAt - Date.now()) / 1000)) : 0;
      this._lastSignal = `黄金稳健剥头皮限价${pendingOpen.direction === 'long' ? '接多' : '接空'}排队 @ ${pendingOpen.limitPrice.toFixed(dec)} (${left}s，0.02%低费)`;
      return;
    }

    // 3) 冷静期（止损后强制 60 秒冷静，防止连续接飞刀；止盈后正常 20 秒继续）
    const needCooldown = this._lastCloseWasLoss ? Math.max(60000, baseCooldownMs) : baseCooldownMs;
    const elapsed = Date.now() - this._lastCloseMs;
    if (this._lastCloseMs > 0 && elapsed < needCooldown) {
      this._lastSignal = `${this._lastCloseWasLoss ? '止损防接飞刀冷静中' : '止盈后冷静中'} (${Math.ceil((needCooldown - elapsed) / 1000)}s)...`;
      return;
    }

    // 4) 15m + 5m 双周期同向顺势 + 1m 回踩接针信号
    const [c15, c5, c1] = await Promise.all([
      this.feed.getCandles(instId, '15m', 35),
      this.feed.getCandles(instId, '5m', 35),
      this.feed.getCandles(instId, '1m', 30),
    ]);
    if (!c15 || c15.length < 22 || !c5 || c5.length < 22 || !c1 || c1.length < 22) {
      this._lastSignal = '15m/5m/1m K 线加载中...';
      return;
    }
    const cl15 = c15.map((x) => x.c);
    const cl5 = c5.map((x) => x.c);
    const cl1 = c1.map((x) => x.c);

    const e9_15 = calcEMA(cl15, 9)[cl15.length - 1];
    const e21_15 = calcEMA(cl15, 21)[cl15.length - 1];
    const d15 = e21_15 > 0 ? ((e9_15 - e21_15) / e21_15) * 100 : 0;

    const e9_5 = calcEMA(cl5, 9)[cl5.length - 1];
    const e21_5 = calcEMA(cl5, 21)[cl5.length - 1];
    const d5 = e21_5 > 0 ? ((e9_5 - e21_5) / e21_5) * 100 : 0;

    const px = cl1[cl1.length - 1];
    const ema9_1 = calcEMA(cl1, 9)[cl1.length - 1];
    const bb1 = calcBollinger(cl1, 20, 2);
    const rsi6 = calcRSI(cl1, 6);
    const bbRange = bb1.upper - bb1.lower;
    const bbPos1 = bbRange > 1e-9 ? (px - bb1.lower) / bbRange : 0.5;

    const dualBull = d15 >= 0.015 && d5 >= 0.01;
    const dualBear = d15 <= -0.015 && d5 <= -0.01;
    const trendTxt = dualBull ? '15m+5m双多共振' : (dualBear ? '15m+5m双空共振' : '15m/5m方向分歧(观望)');
    this._trendSummary = `${trendTxt} | 1m布林=${(bbPos1 * 100).toFixed(0)}%(宽${bb1.widthPct.toFixed(2)}%) | 1m RSI6=${rsi6.toFixed(1)} | EMA9=${ema9_1.toFixed(dec)}`;

    if (bb1.widthPct < 0.08) {
      this._lastSignal = `1m 极低波动休眠(布林宽${bb1.widthPct.toFixed(2)}%<0.08%)，不刷手续费`;
      return;
    }

    if (!dualBull && !dualBear) {
      this._lastSignal = `15m(${d15 >= 0 ? '+' : ''}${d15.toFixed(2)}%)与5m(${d5 >= 0 ? '+' : ''}${d5.toFixed(2)}%)尚未同向共振，空仓等待顺势大概率机会`;
      return;
    }

    let sigDir = null;
    if (dualBull) {
      if ((bbPos1 <= 0.48 && rsi6 <= 46) || (px <= ema9_1 && rsi6 <= 48)) {
        sigDir = 'long';
      } else {
        const tgt = this._roundPx(Math.min(ema9_1, bb1.mid), instId);
        this._lastSignal = `15m+5m双多共振，等 1m 回踩至 ≤ ${tgt.toFixed(dec)} 且 RSI6 ≤ 46 (当前${rsi6.toFixed(1)}) 立刻挂接针多单`;
        return;
      }
    } else if (dualBear) {
      if ((bbPos1 >= 0.52 && rsi6 >= 54) || (px >= ema9_1 && rsi6 >= 52)) {
        sigDir = 'short';
      } else {
        const tgt = this._roundPx(Math.max(ema9_1, bb1.mid), instId);
        this._lastSignal = `15m+5m双空共振，等 1m 反抽至 ≥ ${tgt.toFixed(dec)} 且 RSI6 ≥ 54 (当前${rsi6.toFixed(1)}) 立刻挂接针空单`;
        return;
      }
    }

    if (this.ai && this.ai.config && this.ai.config.enabled && this.ai.config.gateStrategy) {
      let verdict = this.ai.getFreshVerdict(60);
      if (!verdict && !this.ai.analyzing) {
        try { verdict = await this.ai.analyzeNow(instId, false); } catch (_) {}
      }
      if (verdict && verdict.bias !== 'wait' && verdict.bias !== sigDir && verdict.confidence >= 75) {
        this._lastSignal = `AI 强反向拦截(${verdict.confidence}%)，暂不接${sigDir === 'long' ? '多' : '空'}`;
        return;
      }
    }

    const useMargin = this._calcCappedMargin(marginPct, lev, 'maker');
    if (useMargin < 0.5) return;
    const book = this.feed.books[instId];
    const tk = this.feed.tickers[instId];
    const bid1 = (book && book.bids && book.bids[0]) ? book.bids[0][0] : (tk ? tk.bidPx : 0);
    const ask1 = (book && book.asks && book.asks[0]) ? book.asks[0][0] : (tk ? tk.askPx : 0);
    if (!bid1 || !ask1) return;

    const makerPx = sigDir === 'long'
      ? this._roundPx(bid1 - tickSz, instId)
      : this._roundPx(ask1 + tickSz, instId);

    this._breakevenArmed = false;
    this.engine.placeLimitOrder({
      instId,
      kind: 'open',
      direction: sigDir,
      limitPrice: makerPx,
      marginUsdt: useMargin,
      leverage: lev,
      ttlSec: entryTtlSec,
      source: '黄金稳健剥头皮·双周期顺势接针',
    });
    this._lastSignal = `15m+5m双周期共振，已挂 0.02% Maker 限价${sigDir === 'long' ? '开多' : '开空'} @ ${makerPx.toFixed(dec)} (${useMargin.toFixed(2)}U × ${lev}x)`;
  }

  /**
   * ⑦ YouTube 大神战法：ICT 流动性扫损 + 5m FVG 失衡缺口回归 + 机构 VWAP 均价回踩（高盈亏比 1:2.4 + 盈利抬保本）
   */
  async _runIctFvgGold() {
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const dec = this._getMeta(instId).decimals;
    const tickSz = this._getMeta(instId).tickSz;
    const lev = Math.min(50, Math.max(1, Number(this.params.leverage) || 15));
    const marginPct = Math.min(100, Math.max(10, Number(this.params.marginPct) || 50));
    const slPct = Math.max(0.5, Number(this.params.stopLossPct) || 2.5);
    const tpPct = Math.max(0.5, Number(this.params.takeProfitPct) || 6.0);
    const slMode = this.params.slPctMode || this.params.pctMode || 'capital';
    const tpMode = this.params.tpPctMode || this.params.pctMode || 'capital';
    const baseCooldownMs = Math.max(10, Number(this.params.cooldownSec) || 20) * 1000;
    const entryTtlSec = Math.max(30, Number(this.params.entryTtlSec) || 60);

    const longPos = this.engine.state.positions[`${instId}:long`];
    const shortPos = this.engine.state.positions[`${instId}:short`];
    const activePos = (longPos && longPos.qty > 1e-10)
      ? longPos
      : ((shortPos && shortPos.qty > 1e-10) ? shortPos : null);

    if (this._hadPosLastTick && !activePos && this._lastCloseMs === 0) {
      this._lastCloseMs = Date.now();
      this._lastCloseWasLoss = false;
      this._breakevenArmed = false;
      this._activeTpPrice = 0;
      this._activeSlPrice = 0;
    }
    if (!activePos) {
      this._activeTpPrice = 0;
      this._activeSlPrice = 0;
      this._breakevenArmed = false;
    }
    this._hadPosLastTick = !!activePos;

    // 1) 持仓管理：高盈亏比 0.02% Maker 限价止盈 + 盈利超 +2.0% 自动抬保本 + 硬止损
    if (activePos) {
      this._lastCloseMs = 0;
      const dir = activePos.direction;
      const entry = activePos.avgEntry;
      const qty = activePos.qty;
      const margin = activePos.margin;
      const openFee = activePos.openFee || 0;
      const fundingPaid = activePos.fundingPaid || 0;
      const totalCapital = this._getEffectiveCapital(margin, openFee);

      const feePerUnit = (openFee + qty * entry * 0.0002 + fundingPaid) / Math.max(qty, 1e-9);
      const takerFeePerUnit = (openFee + qty * entry * 0.0005 + fundingPaid) / Math.max(qty, 1e-9);
      let tpDelta = 0;
      if (tpMode === 'price') tpDelta = entry * (tpPct / 100) + feePerUnit;
      else if (tpMode === 'roe') tpDelta = (margin * (tpPct / 100)) / Math.max(qty, 1e-9) + feePerUnit;
      else tpDelta = (totalCapital * (tpPct / 100)) / Math.max(qty, 1e-9) + feePerUnit;

      let slDelta = 0;
      if (slMode === 'price') {
        slDelta = Math.max(takerFeePerUnit, entry * (slPct / 100));
      } else if (slMode === 'roe') {
        const allowLoss = Math.min(margin * 0.85, Math.max(qty * entry * 0.0005, margin * (slPct / 100) - openFee - qty * entry * 0.0005 - fundingPaid));
        slDelta = allowLoss / Math.max(qty, 1e-9);
      } else {
        const targetSlUsdt = totalCapital * (slPct / 100);
        const allowLoss = Math.min(margin * 0.85, Math.max(qty * entry * 0.0005, targetSlUsdt - openFee - qty * entry * 0.0005 - fundingPaid));
        slDelta = allowLoss / Math.max(qty, 1e-9);
      }
      slDelta = Math.max(slDelta, entry * 0.0025);

      const closeSide = dir === 'long' ? 'short' : 'long';
      const curPx = this.feed.getExecutionPrice(instId, closeSide) || (this.feed.tickers[instId]?.last || entry);
      const rawPnl = dir === 'long' ? (curPx - entry) * qty : (entry - curPx) * qty;
      const netPnlMaker = rawPnl - openFee - qty * curPx * 0.0002 - fundingPaid;
      const netPnlTaker = rawPnl - openFee - qty * curPx * 0.0005 - fundingPaid;
      const capPct = totalCapital > 0 ? (netPnlMaker / totalCapital) * 100 : 0;
      const takerCapPct = totalCapital > 0 ? (netPnlTaker / totalCapital) * 100 : 0;

      // 盈利超过止盈目标 35%（至少 +1.8%）自动锁保本，让高盈亏比单子无风险博大肉！
      const beTrigger = Math.max(1.8, tpPct * 0.35);
      if (takerCapPct >= beTrigger) this._breakevenArmed = true;

      const tpPrice = this._roundPx(dir === 'long' ? entry + tpDelta : entry - tpDelta, instId);
      const rawSlPrice = this._roundPx(dir === 'long' ? entry - slDelta : entry + slDelta, instId);
      const bePx = this._roundPx(dir === 'long' ? entry + takerFeePerUnit * 1.15 : entry - takerFeePerUnit * 1.15, instId);
      const slPrice = this._breakevenArmed ? bePx : rawSlPrice;
      this._activeTpPrice = tpPrice;
      this._activeSlPrice = slPrice;

      const hasTpOrder = this.engine.state.openOrders.some(
        (o) => o.kind === 'tp' && o.instId === instId && o.direction === dir
      );
      if (!hasTpOrder) {
        try {
          this.engine.placeLimitOrder({
            instId,
            kind: 'tp',
            direction: dir,
            limitPrice: tpPrice,
            leverage: activePos.leverage,
            ratio: 1,
            ttlSec: 0,
            source: `ICT_FVG·限价止盈(+${tpPct}%)`,
          });
        } catch (_) {}
      }

      const hitSl = (dir === 'long' && curPx <= slPrice) || (dir === 'short' && curPx >= slPrice);
      const aiExitReason = this._checkAiReversalExit(activePos, curPx);
      const holdSec = Math.floor((Date.now() - (activePos.openedAt || Date.now())) / 1000);
      const holdTxt = holdSec >= 60 ? `${Math.floor(holdSec / 60)}分${holdSec % 60}秒` : `${holdSec}秒`;
      const beTag = this._breakevenArmed ? ' · 🛡️已锁保本' : '';
      this._lastSignal = `ICT/FVG持仓(${dir === 'long' ? '多' : '空'} ${activePos.leverage}x · ${holdTxt}${beTag}) | 净盈亏 ${netPnlMaker >= 0 ? '+' : ''}${netPnlMaker.toFixed(2)}U (${capPct >= 0 ? '+' : ''}${capPct.toFixed(2)}%) | 止盈 ${tpPrice} / ${this._breakevenArmed ? '保本线' : '硬止损'} ${slPrice}`;

      if (hitSl || aiExitReason) {
        this.engine.cancelOrdersByFilter((o) => o.instId === instId && o.kind === 'tp', true);
        if (aiExitReason && this.ai && this.ai.lastAnalysis) this._lastAiCloseTs = this.ai.lastAnalysis.ts;
        const closeExec = this.feed.getSlippageExecution(instId, closeSide, qty * curPx);
        const tag = hitSl
          ? (this._breakevenArmed ? 'ICT_FVG·保本安全离场' : `ICT_FVG·硬止损(-${slPct}%)`)
          : 'Gemini AI·ICT反转撤退';
        const trade = this.engine.closePosition({
          instId,
          direction: dir,
          ratio: 1,
          price: closeExec.fillPrice || curPx,
          slippageCost: closeExec.slippageCostUsdt,
          orderType: 'taker',
          source: tag,
          tickers: this.feed.tickers,
        });
        this._lastCloseMs = Date.now();
        this._lastCloseWasLoss = trade.pnl < 0;
        this._hadPosLastTick = false;
        this._breakevenArmed = false;
        this._activeTpPrice = 0;
        this._activeSlPrice = 0;
        this._lastSignal = `${tag}平仓 @ ${trade.price.toFixed(dec)}`;
        await this._recordClosedOutcome(trade.pnl);
      }
      return;
    }

    // 2) 在途 FVG/VWAP 限价埋伏单
    const pendingOpen = this.engine.state.openOrders.find(
      (o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('ICT_FVG')
    );
    if (pendingOpen) {
      const left = pendingOpen.expireAt ? Math.max(0, Math.ceil((pendingOpen.expireAt - Date.now()) / 1000)) : 0;
      this._lastSignal = `ICT/FVG 限价${pendingOpen.direction === 'long' ? '接多' : '接空'}埋伏中 @ ${pendingOpen.limitPrice.toFixed(dec)} (${left}s)`;
      return;
    }

    // 3) 冷静期（止损后强制冷静 60 秒）
    const needCooldown = this._lastCloseWasLoss ? Math.max(60000, baseCooldownMs) : baseCooldownMs;
    const elapsed = Date.now() - this._lastCloseMs;
    if (this._lastCloseMs > 0 && elapsed < needCooldown) {
      this._lastSignal = `ICT/FVG 冷静观察中 (${Math.ceil((needCooldown - elapsed) / 1000)}s)...`;
      return;
    }

    // 4) 拉取 5m(60根算VWAP+流动性扫损+FVG缺口) 与 1m(30根算精细回踩RSI)
    const [c5, c1] = await Promise.all([
      this.feed.getCandles(instId, '5m', 60),
      this.feed.getCandles(instId, '1m', 30),
    ]);
    if (!c5 || c5.length < 25 || !c1 || c1.length < 18) {
      this._lastSignal = 'ICT 5m/1m K 线加载中...';
      return;
    }

    // 计算近 5 小时机构成交量加权均价 VWAP
    let pvSum = 0; let vSum = 0;
    for (const k of c5) {
      const tp = (k.h + k.l + k.c) / 3;
      const v = Math.max(0.0001, Number(k.vol) || 1);
      pvSum += tp * v;
      vSum += v;
    }
    const vwap = vSum > 0 ? pvSum / vSum : c5[c5.length - 1].c;
    const cl5 = c5.map((x) => x.c);
    const e9_5 = calcEMA(cl5, 9)[cl5.length - 1];
    const e21_5 = calcEMA(cl5, 21)[cl5.length - 1];
    const cl1 = c1.map((x) => x.c);
    const curPx = cl1[cl1.length - 1];
    const rsi1 = calcRSI(cl1, 6);

    // 扫描最近 12 根已完成 5m K 线，寻找最新的未回补看涨/看跌 FVG 缺口（含流动性扫损判定）
    let bullFvg = null;
    let bearFvg = null;
    const n5 = c5.length;
    const scanStart = Math.max(16, n5 - 14);
    for (let i = n5 - 2; i >= scanStart; i--) {
      const k0 = c5[i - 2];
      const k1 = c5[i - 1];
      const k2 = c5[i];
      if (!k0 || !k1 || !k2) continue;

      // 检查前 12 根局部高低点，判断 k0/k1 是否先做了假突破扫损（Liquidity Sweep）
      let prevLow = Infinity; let prevHigh = -Infinity;
      for (let j = Math.max(0, i - 14); j < i - 2; j++) {
        if (c5[j].l < prevLow) prevLow = c5[j].l;
        if (c5[j].h > prevHigh) prevHigh = c5[j].h;
      }

      if (!bullFvg && k2.l > k0.h && (k2.l - k0.h) / Math.max(1e-9, k1.c) >= 0.00035) {
        const sweptLow = Math.min(k0.l, k1.l) <= prevLow * 1.0002;
        if (curPx >= k0.h * 0.9985) {
          bullFvg = { low: k0.h, high: k2.l, mid: (k0.h + k2.l) / 2, swept: sweptLow };
        }
      }
      if (!bearFvg && k2.h < k0.l && (k0.l - k2.h) / Math.max(1e-9, k1.c) >= 0.00035) {
        const sweptHigh = Math.max(k0.h, k1.h) >= prevHigh * 0.9998;
        if (curPx <= k0.l * 1.0015) {
          bearFvg = { low: k2.h, high: k0.l, mid: (k2.h + k0.l) / 2, swept: sweptHigh };
        }
      }
      if (bullFvg && bearFvg) break;
    }

    const vwapPos = curPx >= vwap ? 'VWAP上方(偏多)' : 'VWAP下方(偏空)';
    const fvgHint = bullFvg
      ? `看涨FVG[${bullFvg.low.toFixed(dec)}~${bullFvg.high.toFixed(dec)}${bullFvg.swept ? '·已扫低' : ''}]`
      : (bearFvg ? `看跌FVG[${bearFvg.low.toFixed(dec)}~${bearFvg.high.toFixed(dec)}${bearFvg.swept ? '·已扫高' : ''}]` : '暂未出现5m FVG缺口');
    this._trendSummary = `机构VWAP=${vwap.toFixed(dec)}(${vwapPos}) | ${fvgHint} | 1m RSI6=${rsi1.toFixed(1)}`;

    let sigDir = null;
    let entryTag = '';
    let targetLimitPx = 0;

    // 优先 1：价格回踩进 5m FVG 失衡缺口区（配扫损或 VWAP 顺势共振）
    if (bullFvg && (bullFvg.swept || curPx >= vwap * 0.9992) && curPx <= bullFvg.high * 1.0005 && curPx >= bullFvg.low * 0.9992) {
      sigDir = 'long';
      entryTag = bullFvg.swept ? 'ICT_FVG·扫低流动性+缺口回踩开多' : 'ICT_FVG·顺VWAP缺口回踩开多';
      targetLimitPx = bullFvg.mid;
    } else if (bearFvg && (bearFvg.swept || curPx <= vwap * 1.0008) && curPx >= bearFvg.low * 0.9995 && curPx <= bearFvg.high * 1.0008) {
      sigDir = 'short';
      entryTag = bearFvg.swept ? 'ICT_FVG·扫高流动性+缺口反抽开空' : 'ICT_FVG·顺VWAP缺口反抽开空';
      targetLimitPx = bearFvg.mid;
    } else if (e9_5 > e21_5 && curPx >= vwap * 0.9995 && curPx <= vwap * 1.0012 && rsi1 <= 44) {
      // 优先 2：无活跃 FVG 时，执行机构 VWAP 均价回踩多单
      sigDir = 'long';
      entryTag = 'ICT_FVG·机构VWAP均价回踩开多';
      targetLimitPx = vwap;
    } else if (e9_5 < e21_5 && curPx <= vwap * 1.0005 && curPx >= vwap * 0.9988 && rsi1 >= 56) {
      // 优先 2：无活跃 FVG 时，执行机构 VWAP 均价反抽空单
      sigDir = 'short';
      entryTag = 'ICT_FVG·机构VWAP均价反抽开空';
      targetLimitPx = vwap;
    }

    if (!sigDir) {
      if (bullFvg && curPx > bullFvg.high) {
        this._lastSignal = `已锁定看涨FVG缺口[${bullFvg.low.toFixed(dec)}~${bullFvg.high.toFixed(dec)}]，现价 ${curPx.toFixed(dec)}，等回踩至 ≤ ${bullFvg.high.toFixed(dec)} 自动埋伏接多`;
      } else if (bearFvg && curPx < bearFvg.low) {
        this._lastSignal = `已锁定看跌FVG缺口[${bearFvg.low.toFixed(dec)}~${bearFvg.high.toFixed(dec)}]，现价 ${curPx.toFixed(dec)}，等反抽至 ≥ ${bearFvg.low.toFixed(dec)} 自动埋伏接空`;
      } else {
        this._lastSignal = `扫描 5m FVG 缺口与机构 VWAP(${vwap.toFixed(dec)})：现价 ${curPx.toFixed(dec)}，等回踩 VWAP 或形成新 FVG 缺口立刻出手`;
      }
      return;
    }

    if (this.ai && this.ai.config && this.ai.config.enabled && this.ai.config.gateStrategy) {
      let verdict = this.ai.getFreshVerdict(60);
      if (!verdict && !this.ai.analyzing) {
        try { verdict = await this.ai.analyzeNow(instId, false); } catch (_) {}
      }
      if (verdict && verdict.bias !== 'wait' && verdict.bias !== sigDir && verdict.confidence >= 75) {
        this._lastSignal = `AI 强反向拦截(${verdict.confidence}%)，暂不接${sigDir === 'long' ? '多' : '空'}`;
        return;
      }
    }

    const useMargin = this._calcCappedMargin(marginPct, lev, 'maker');
    if (useMargin < 0.5) return;
    const book = this.feed.books[instId];
    const tk = this.feed.tickers[instId];
    const bid1 = (book && book.bids && book.bids[0]) ? book.bids[0][0] : (tk ? tk.bidPx : 0);
    const ask1 = (book && book.asks && book.asks[0]) ? book.asks[0][0] : (tk ? tk.askPx : 0);
    if (!bid1 || !ask1) return;

    // 价格已进入 FVG 缺口/VWAP 有效区，直接贴盘口买一/卖一挂 Maker 限价单，避免外挂 $3 踏空撤单
    const makerPx = sigDir === 'long'
      ? this._roundPx(bid1, instId)
      : this._roundPx(ask1, instId);

    this._breakevenArmed = false;
    this.engine.placeLimitOrder({
      instId,
      kind: 'open',
      direction: sigDir,
      limitPrice: makerPx,
      marginUsdt: useMargin,
      leverage: lev,
      ttlSec: entryTtlSec,
      source: entryTag,
    });
    this._lastSignal = `${entryTag}，已挂 0.02% Maker 埋伏单 @ ${makerPx.toFixed(dec)} (${useMargin.toFixed(2)}U × ${lev}x，目标+${tpPct}%/止损-${slPct}%)`;
  }

  async _runXauGrid() {
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const dec = this._getMeta(instId).decimals;
    const tickSz = this._getMeta(instId).tickSz;
    const lev = Math.min(100, Math.max(1, Number(this.params.leverage) || 10));
    const marginPct = Math.min(100, Math.max(5, Number(this.params.marginPct) || 30));
    const slPct = Math.max(0.5, Number(this.params.stopLossPct) || 3.0);
    const rawGridStep = Number(this.params.gridStepUsd) || 4.0;
    const cooldownMs = Math.max(3, Number(this.params.cooldownSec) || 5) * 1000;

    const tk = this.feed.tickers[instId];
    const curLast = tk ? tk.last : 0;
    if (!curLast || curLast <= 0) return;
    // 若切换了低价品种(如 DOGE $0.15)而用户仍留着黄金格距 $4，自动按 0.25% 价格比例适配格距
    const gridStep = (rawGridStep <= 0 || rawGridStep >= curLast * 0.08)
      ? Math.max(tickSz * 2, Number((curLast * 0.0025).toFixed(dec)))
      : Math.max(tickSz * 2, rawGridStep);

    const longPos = this.engine.state.positions[`${instId}:long`];
    const shortPos = this.engine.state.positions[`${instId}:short`];
    const activePos = (longPos && longPos.qty > 1e-10)
      ? longPos
      : ((shortPos && shortPos.qty > 1e-10) ? shortPos : null);

    // 刚完成一格限价止盈成交 -> 记录格数并重置锚点继续铺网
    if (this._hadPosLastTick && !activePos && this._lastCloseMs === 0) {
      this._lastCloseMs = Date.now();
      this._gridCycles += 1;
      this._gridAnchor = this._roundPx(curLast, instId);
    }
    this._hadPosLastTick = !!activePos;

    // 1) 网格已成交持仓 -> 撤掉反向挂单 + 立刻挂出限价网格止盈 + 监控硬止损与 AI 反转
    if (activePos) {
      this._lastCloseMs = 0;
      const dir = activePos.direction;
      const entry = activePos.avgEntry;
      const qty = activePos.qty;
      const margin = activePos.margin;
      const openFee = activePos.openFee || 0;
      const fundingPaid = activePos.fundingPaid || 0;
      const totalCapital = this._getEffectiveCapital(margin, openFee);

      // 撤掉未成交的同策略开仓挂单（防止单边连环加仓超载）
      this.engine.cancelOrdersByFilter(
        (o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('黄金网格'),
        true
      );

      // 每格限价止盈价：覆盖双边 Maker(0.04%) 并至少赚取 1.15 倍网格间距
      const minFeeCover = entry * 0.0005;
      const tpMove = Math.max(gridStep * 1.15, minFeeCover + tickSz * 2);
      const tpPrice = this._roundPx(dir === 'long' ? entry + tpMove : entry - tpMove, instId);

      // 硬止损价（按账户总本金 slPct% 保命，防单边暴走）
      const targetSlUsdt = totalCapital * (slPct / 100);
      const estSlFee = qty * entry * 0.0005;
      const allowPriceLoss = Math.min(margin * 0.85, Math.max(qty * entry * 0.0005, targetSlUsdt - openFee - estSlFee - fundingPaid));
      const slDelta = allowPriceLoss / qty;
      const slPrice = this._roundPx(dir === 'long' ? entry - slDelta : entry + slDelta, instId);

      this._activeTpPrice = tpPrice;
      this._activeSlPrice = slPrice;

      const hasTpOrder = this.engine.state.openOrders.some(
        (o) => o.kind === 'tp' && o.instId === instId && o.direction === dir
      );
      if (!hasTpOrder) {
        try {
          this.engine.placeLimitOrder({
            instId,
            kind: 'tp',
            direction: dir,
            limitPrice: tpPrice,
            leverage: activePos.leverage,
            ratio: 1,
            ttlSec: 0,
            source: `黄金网格·限价止盈(格距$${gridStep})`,
          });
        } catch (_) {}
      }

      const closeSide = dir === 'long' ? 'short' : 'long';
      const curPx = this.feed.getExecutionPrice(instId, closeSide) || curLast;
      const hitSl = (dir === 'long' && curPx <= slPrice) || (dir === 'short' && curPx >= slPrice);
      const aiExitReason = this._checkAiReversalExit(activePos, curPx);
      const rawPnl = dir === 'long' ? (curPx - entry) * qty : (entry - curPx) * qty;
      const netPnl = rawPnl - openFee - qty * curPx * 0.0002 - fundingPaid;
      const capPct = totalCapital > 0 ? (netPnl / totalCapital) * 100 : 0;

      this._lastSignal = `网格持仓(${dir === 'long' ? '低吸多' : '高抛空'} ${activePos.leverage}x · 已成${this._gridCycles}格) | 净盈亏 ${netPnl >= 0 ? '+' : ''}${netPnl.toFixed(2)}U (${capPct >= 0 ? '+' : ''}${capPct.toFixed(2)}%) | 网格止盈 ${tpPrice} / 硬止损 ${slPrice}`;

      if (hitSl || aiExitReason) {
        this.engine.cancelOrdersByFilter((o) => o.kind === 'tp' && o.instId === instId && o.direction === dir, true);
        if (aiExitReason && this.ai && this.ai.lastAnalysis) this._lastAiCloseTs = this.ai.lastAnalysis.ts;
        const closeExec = this.feed.getSlippageExecution(instId, closeSide, qty * curPx);
        const trade = this.engine.closePosition({
          instId,
          direction: dir,
          ratio: 1,
          price: closeExec.fillPrice || curPx,
          slippageCost: closeExec.slippageCostUsdt,
          orderType: 'taker',
          source: hitSl ? `黄金网格·硬止损(${slPct}%)` : 'Gemini AI·网格防单边撤退',
          tickers: this.feed.tickers,
        });
        this._lastCloseMs = Date.now();
        this._hadPosLastTick = false;
        this._gridAnchor = this._roundPx(curLast, instId);
        this._lastSignal = `${hitSl ? '网格硬止损' : 'AI防单边撤退'}平仓 @ ${trade.price.toFixed(1)}，${Math.round(cooldownMs / 1000)}秒后重置网格锚点`;
        await this._recordClosedOutcome(trade.pnl);
      }
      return;
    }

    // 2) 冷却期
    const elapsed = Date.now() - this._lastCloseMs;
    if (this._lastCloseMs > 0 && elapsed < cooldownMs) {
      this._lastSignal = `网格刚完成套利(${this._gridCycles}格)，${Math.ceil((cooldownMs - elapsed) / 1000)}s 后重铺下一格...`;
      return;
    }

    // 3) 判断当前网格方向（15m 趋势 + 欧易头部带单员风向标 + Gemini AI）
    const c15 = await this.feed.getCandles(instId, '15m', 40);
    let gridMode = 'neutral';
    let modeLabel = '中性双向网格(低买+高卖)';
    if (c15 && c15.length >= 25) {
      const closes15 = c15.map((x) => x.c);
      const e9 = calcEMA(closes15, 9).pop();
      const e21 = calcEMA(closes15, 21).pop();
      const spreadPct = curLast > 0 ? ((e9 - e21) / curLast) * 100 : 0;
      if (spreadPct >= 0.06) { gridMode = 'long'; modeLabel = '做多网格(顺15m多·逢低吸多)'; }
      else if (spreadPct <= -0.06) { gridMode = 'short'; modeLabel = '做空网格(顺15m空·逢高抛空)'; }
    }
    const intelBias = this.intel && this.intel.xauConsensus ? this.intel.xauConsensus.bias : 'neutral';
    const aiVerdict = this.ai && this.ai.config && this.ai.config.enabled ? this.ai.getFreshVerdict(300) : null;
    if (aiVerdict && aiVerdict.confidence >= 75 && (aiVerdict.bias === 'long' || aiVerdict.bias === 'short')) {
      gridMode = aiVerdict.bias;
      modeLabel = aiVerdict.bias === 'long' ? 'AI看多网格(只低吸做多)' : 'AI看空网格(只高抛做空)';
    }

    const intelTxt = this.intel && this.intel.xauConsensus ? ` | ${this.intel.xauConsensus.summary}` : '';
    this._trendSummary = `${modeLabel} | 格距=$${gridStep}${intelTxt}`;

    // 4) 初始化或动态跟踪锚点（若价格跑离锚点超过 2.2 格且未成交，自动重锚防止脱网）
    if (!this._gridAnchor || Math.abs(curLast - this._gridAnchor) > gridStep * 2.2) {
      this._gridAnchor = this._roundPx(curLast, instId);
      this.engine.cancelOrdersByFilter((o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('黄金网格'), true);
    }

    const buyPx = this._roundPx(this._gridAnchor - gridStep, instId);
    const sellPx = this._roundPx(this._gridAnchor + gridStep, instId);

    const existingGridOpens = this.engine.state.openOrders.filter(
      (o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('黄金网格')
    );

    const needLong = gridMode === 'long' || gridMode === 'neutral';
    const needShort = gridMode === 'short' || gridMode === 'neutral';
    const hasLongOrd = existingGridOpens.some((o) => o.direction === 'long');
    const hasShortOrd = existingGridOpens.some((o) => o.direction === 'short');

    // 撤掉不符合当前方向的挂单
    if (!needLong && hasLongOrd) {
      this.engine.cancelOrdersByFilter((o) => o.kind === 'open' && o.direction === 'long' && o.source && o.source.includes('黄金网格'), true);
    }
    if (!needShort && hasShortOrd) {
      this.engine.cancelOrdersByFilter((o) => o.kind === 'open' && o.direction === 'short' && o.source && o.source.includes('黄金网格'), true);
    }

    const avail = this.engine.state.usdt;
    if (avail < 1) {
      this._lastSignal = `可用保证金不足 (${avail.toFixed(2)} U < 1 U)，网格暂停挂单`;
      return;
    }
    // 双向网格时单边最多用一半设定比例，避免双边同时占满保证金
    const slicePct = (needLong && needShort) ? Math.min(48, marginPct) : marginPct;
    const useMargin = this._calcCappedMargin(slicePct, lev, 'maker');
    if (useMargin < 0.5) return;

    if (needLong && !hasLongOrd && buyPx < curLast) {
      this.engine.placeLimitOrder({
        instId,
        kind: 'open',
        direction: 'long',
        limitPrice: buyPx,
        marginUsdt: useMargin,
        leverage: lev,
        ttlSec: 0,
        source: `黄金网格·限价低吸多(锚${this._gridAnchor})`,
      });
    }
    if (needShort && !hasShortOrd && sellPx > curLast) {
      this.engine.placeLimitOrder({
        instId,
        kind: 'open',
        direction: 'short',
        limitPrice: sellPx,
        marginUsdt: useMargin,
        leverage: lev,
        ttlSec: 0,
        source: `黄金网格·限价高抛空(锚${this._gridAnchor})`,
      });
    }

    const ordHints = [];
    if (needLong) ordHints.push(`买多@${buyPx}`);
    if (needShort) ordHints.push(`卖空@${sellPx}`);
    this._lastSignal = `网格运行中(锚${this._gridAnchor} · 已成${this._gridCycles}格 · 0.02% Maker) | 挂单: ${ordHints.join(' / ')}`;
  }

  async _analyzeXautScalp(strictTrendOnly = false) {
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const [c15, c1] = await Promise.all([
      this.feed.getCandles(instId, '15m', 50),
      this.feed.getCandles(instId, '1m', 40),
    ]);
    if (!c15 || c15.length < 30 || !c1 || c1.length < 25) {
      return { dir: 'wait', reason: '15m/1m K线数据加载中...' };
    }

    // 1) 15m 大方向过滤：EMA9 vs EMA21
    const close15 = c15.map((x) => x.c);
    const ema9_15 = calcEMA(close15, 9);
    const ema21_15 = calcEMA(close15, 21);
    const n15 = close15.length - 1;
    const p15 = close15[n15];
    const e9 = ema9_15[n15];
    const e21 = ema21_15[n15];
    const spreadPct = p15 > 0 ? ((e9 - e21) / p15) * 100 : 0;

    let macro = 'range';
    let macroLabel = '震荡(高抛低吸)';
    if (spreadPct >= 0.03) {
      macro = 'bull';
      macroLabel = '偏多(只做回踩多)';
    } else if (spreadPct <= -0.03) {
      macro = 'bear';
      macroLabel = '偏空(只做反抽空)';
    }

    // 2) 1m 剥头皮触发指标：布林带(20, 2) + RSI(6)
    const close1 = c1.map((x) => x.c);
    const n1 = close1.length - 1;
    const p1 = close1[n1];
    const bb = calcBollinger(close1, 20, 2);
    const rsi6 = calcRSI(close1, 6);
    const bbRange = bb.upper - bb.lower;
    const bbPos = bbRange > 1e-6 ? (p1 - bb.lower) / bbRange : 0.5;

    // 3) 实盘 5 档买卖盘口失衡度 (OBI = 买盘总量 / 卖盘总量)
    const book = this.feed.books[instId];
    let bidVol = 0;
    let askVol = 0;
    if (book && Array.isArray(book.bids) && Array.isArray(book.asks)) {
      for (const r of book.bids.slice(0, 5)) bidVol += Number(r[1]) || 0;
      for (const r of book.asks.slice(0, 5)) askVol += Number(r[1]) || 0;
    }
    const obi = askVol > 0 ? bidVol / askVol : 1;

    const info = `15m=${macroLabel} | 1m RSI6=${rsi6.toFixed(1)} | 布林宽=${bb.widthPct.toFixed(2)}% 位置=${(bbPos * 100).toFixed(0)}% | 盘口买/卖=${obi.toFixed(2)}x`;

    // 死水横盘过滤：若 1m 布林带上下轨总宽度 < 0.12%（约 $4.4），波动连双边手续费都覆盖不了，坚决不开单刷手续费！
    if (bb.widthPct < 0.12) {
      return { dir: 'wait', reason: `横盘低波动休眠(布林宽${bb.widthPct.toFixed(2)}%<0.12%，防白交手续费) | ${info}` };
    }

    // 1) 极端超跌/超涨盘口共振抢反抽（strictTrendOnly=true 的 14U 剥头皮严格顺15m大势，禁止逆势接飞刀）
    if (!strictTrendOnly) {
      if (rsi6 <= 18 && bbPos <= 0.22 && obi >= 2.5) {
        return { dir: 'long', reason: `极度超卖+买盘强托底抢反抽 | ${info}` };
      }
      if (rsi6 >= 82 && bbPos >= 0.78 && obi <= 0.4) {
        return { dir: 'short', reason: `极度超买+卖盘强压制抢回调 | ${info}` };
      }
    }

    // 2) 顺势波段入场（适配真实单边行情：回踩/反抽到中轨附近即可上车，不死等 65%/35% 踏空）
    if (macro === 'bull') {
      const dipOversold = rsi6 <= 46 && bbPos <= 0.52;
      const pullbackBid = bbPos <= 0.62 && rsi6 <= 54 && obi >= 1.25;
      const strongContinuation = rsi6 <= 48 && bbPos <= 0.85 && obi >= 1.5;
      if (dipOversold || pullbackBid || strongContinuation) {
        return {
          dir: 'long',
          reason: `顺多回踩(${dipOversold ? '回踩低位接多' : (pullbackBid ? '中轨附近+买盘托底' : '强多蓄力+买盘碾压')}) | ${info}`,
        };
      }
    } else if (macro === 'range') {
      if (rsi6 <= 32 && bbPos <= 0.28 && obi >= 1.05) {
        return { dir: 'long', reason: `震荡下轨低吸 | ${info}` };
      }
    }

    if (macro === 'bear') {
      const spikeOverbought = rsi6 >= 54 && bbPos >= 0.48;
      const bounceAsk = bbPos >= 0.38 && rsi6 >= 46 && obi <= 0.8;
      const weakBounceShort = rsi6 >= 52 && bbPos >= 0.15 && obi <= 0.65;
      if (spikeOverbought || bounceAsk || weakBounceShort) {
        return {
          dir: 'short',
          reason: `顺空反抽(${spikeOverbought ? '反抽高位接空' : (bounceAsk ? '中轨附近+卖盘压制' : '下跌中继弱反抽+卖盘碾压')}) | ${info}`,
        };
      }
    } else if (macro === 'range') {
      if (rsi6 >= 68 && bbPos >= 0.72 && obi <= 0.95) {
        return { dir: 'short', reason: `震荡上轨高抛 | ${info}` };
      }
    }

    const dec = this._getMeta(instId).decimals;
    let waitDetail = `空仓蹲守回踩/反抽信号（不盲目追单）`;
    if (macro === 'bull') {
      const tgtL = this._roundPx(bb.lower + bbRange * 0.52, instId);
      waitDetail = `15m偏多蹲守回踩：现价 ${p1.toFixed(dec)}，等回踩至 ≤ ${tgtL.toFixed(dec)} (布林中轨) 且 1m RSI6 ≤ 46 (当前${rsi6.toFixed(1)}) 立刻挂多单`;
    } else if (macro === 'bear') {
      const tgtS = this._roundPx(bb.lower + bbRange * 0.48, instId);
      waitDetail = `15m偏空蹲守反抽：现价 ${p1.toFixed(dec)}，等反抽至 ≥ ${tgtS.toFixed(dec)} (布林中轨) 且 1m RSI6 ≥ 54 (当前${rsi6.toFixed(1)}) 立刻挂空单`;
    } else {
      const tgtL = this._roundPx(bb.lower + bbRange * 0.28, instId);
      const tgtS = this._roundPx(bb.lower + bbRange * 0.72, instId);
      waitDetail = `15m震荡蹲守极值：现价 ${p1.toFixed(dec)}，跌至 ≤ ${tgtL.toFixed(dec)}(RSI≤32) 接多 / 涨至 ≥ ${tgtS.toFixed(dec)}(RSI≥68) 接空`;
    }
    return { dir: 'wait', reason: info, waitDetail };
  }

  async _runXautScalp1m() {
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const dec = this._getMeta(instId).decimals;
    const lev = Math.min(100, Math.max(1, Number(this.params.leverage) || 20));
    const marginPct = Math.min(100, Math.max(1, Number(this.params.marginPct) || 40));
    const slPct = Math.max(0.1, Number(this.params.stopLossPct) || 1.2);
    const tpPct = Math.max(0.1, Number(this.params.takeProfitPct) || 1.5);
    const slMode = this.params.slPctMode || this.params.pctMode || 'capital';
    const tpMode = this.params.tpPctMode || this.params.pctMode || 'capital';
    // maxHoldSec=0 表示关闭时间止损（绝不在横盘原地白交手续费砍仓！）
    const maxHoldSec = Number(this.params.maxHoldSec) > 0 ? Math.max(60, Number(this.params.maxHoldSec)) : 0;
    const cooldownMs = Math.max(5, Number(this.params.cooldownSec) || 20) * 1000;
    const entryTtlSec = Math.max(10, Number(this.params.entryTtlSec) || 25);

    const longPos = this.engine.state.positions[`${instId}:long`];
    const shortPos = this.engine.state.positions[`${instId}:short`];
    const activePos = (longPos && longPos.qty > 1e-10)
      ? longPos
      : ((shortPos && shortPos.qty > 1e-10) ? shortPos : null);

    if (this._hadPosLastTick && !activePos && this._lastCloseMs === 0) {
      this._lastCloseMs = Date.now();
      this._peakNetPnlPct = 0;
    }
    this._hadPosLastTick = !!activePos;

    // 1) 有持仓 -> 限价止盈 + 市价止损 + 超时时间止损
    if (activePos) {
      this._lastCloseMs = 0;
      const dir = activePos.direction;
      const entry = activePos.avgEntry;
      const qty = activePos.qty;
      const margin = activePos.margin;
      const openFee = activePos.openFee || 0;
      const fundingPaid = activePos.fundingPaid || 0;
      const totalCapital = this._getEffectiveCapital(margin, openFee);

      let slPrice = 0;
      let tpPrice = 0;
      let targetTpUsdt = 0;
      let targetSlUsdt = 0;

      if (tpMode === 'price') {
        tpPrice = this._roundPx(dir === 'long' ? entry * (1 + tpPct / 100) : entry * (1 - tpPct / 100), instId);
      } else {
        const tpBasis = tpMode === 'roe' ? margin : totalCapital;
        targetTpUsdt = tpBasis * (tpPct / 100);
        const estTpFee = qty * entry * 0.0002;
        const tpDelta = (targetTpUsdt + openFee + estTpFee + fundingPaid) / Math.max(qty, 1e-9);
        tpPrice = this._roundPx(dir === 'long' ? entry + tpDelta : entry - tpDelta, instId);
      }

      if (slMode === 'price') {
        slPrice = this._roundPx(dir === 'long' ? entry * (1 - slPct / 100) : entry * (1 + slPct / 100), instId);
      } else {
        const slBasis = slMode === 'roe' ? margin : totalCapital;
        targetSlUsdt = slBasis * (slPct / 100);
        const estSlFee = qty * entry * 0.0005;
        const maxSafeGrossLoss = margin * 0.85;
        const allowPriceLoss = Math.min(
          maxSafeGrossLoss,
          Math.max(qty * entry * 0.0003, targetSlUsdt - openFee - estSlFee - fundingPaid)
        );
        const slDelta = allowPriceLoss / Math.max(qty, 1e-9);
        slPrice = this._roundPx(dir === 'long' ? entry - slDelta : entry + slDelta, instId);
      }
      this._activeSlPrice = slPrice;
      this._activeTpPrice = tpPrice;

      // 自动挂出限价止盈单（0 滑点 + 0.02% Maker）
      const hasTpOrder = this.engine.state.openOrders.some(
        (o) => o.kind === 'tp' && o.instId === instId && o.direction === dir
      );
      if (!hasTpOrder) {
        try {
          this.engine.placeLimitOrder({
            instId,
            kind: 'tp',
            direction: dir,
            limitPrice: tpPrice,
            leverage: activePos.leverage,
            ratio: 1,
            ttlSec: 0,
            source: `黄金剥头皮·限价止盈(+${tpPct}%)`,
          });
        } catch (_) {}
      }

      const closeSide = dir === 'long' ? 'short' : 'long';
      const curPx = this.feed.getExecutionPrice(instId, closeSide);
      if (!curPx || curPx <= 0) return;

      const holdSec = Math.max(0, Math.floor((Date.now() - (activePos.openedAt || Date.now())) / 1000));
      const hitSl = (dir === 'long' && curPx <= slPrice) || (dir === 'short' && curPx >= slPrice);
      const hitTimeStop = maxHoldSec > 0 && holdSec >= maxHoldSec;
      const aiExitReason = this._checkAiReversalExit(activePos, curPx);
      const rawPnl = dir === 'long' ? (curPx - entry) * qty : (entry - curPx) * qty;
      const estTakerCloseFee = qty * curPx * 0.0005;
      const netPnlMaker = rawPnl - openFee - qty * curPx * 0.0002 - fundingPaid;
      const netPnlTaker = rawPnl - openFee - estTakerCloseFee - fundingPaid;
      const capPct = totalCapital > 0 ? (netPnlMaker / totalCapital) * 100 : 0;
      const takerCapPct = totalCapital > 0 ? (netPnlTaker / totalCapital) * 100 : 0;

      const trailTrigger = 0.6;
      const trailKeepRatio = 0.6;
      const quickSec = 60;
      const quickMinPct = 0.35;

      // 移动锁利（见好就收，10x/20x/50x/100x 统一规则）
      if (takerCapPct > this._peakNetPnlPct) {
        this._peakNetPnlPct = takerCapPct;
      }
      const hitTrailTakeProfit = this._peakNetPnlPct >= trailTrigger && takerCapPct <= this._peakNetPnlPct * trailKeepRatio && takerCapPct >= 0.2;
      // 小波动快跑：持仓满 60 秒且按市价平仓也能净赚 >= +0.35% 总本金，落袋为安
      const hitQuickProfit = holdSec >= quickSec && takerCapPct >= quickMinPct;

      const targetHint = targetSlUsdt > 0 ? `(-${targetSlUsdt.toFixed(1)}U/+${targetTpUsdt.toFixed(1)}U)` : '';
      const trailHint = this._peakNetPnlPct >= trailTrigger ? ` | 锁利峰值+${this._peakNetPnlPct.toFixed(2)}%` : '';
      const holdTxt = maxHoldSec > 0 ? `${holdSec}s/${maxHoldSec}s` : `${holdSec}s`;
      this._lastSignal = `波段持仓(${dir === 'long' ? '多' : '空'} ${activePos.leverage}x · ${holdTxt}) | 净盈亏 ${netPnlMaker >= 0 ? '+' : ''}${netPnlMaker.toFixed(2)}U (${capPct >= 0 ? '+' : ''}${capPct.toFixed(2)}%)${trailHint} | 止损 ${slPrice} / 止盈 ${tpPrice} ${targetHint}`;

      if (hitSl || hitTimeStop || aiExitReason || hitTrailTakeProfit || hitQuickProfit) {
        // 先撤掉该仓位的限价止盈挂单，再市价平仓
        this.engine.cancelOrdersByFilter(
          (o) => o.kind === 'tp' && o.instId === instId && o.direction === dir,
          true
        );
        if (aiExitReason && this.ai && this.ai.lastAnalysis) {
          this._lastAiCloseTs = this.ai.lastAnalysis.ts;
        }
        const closeExec = this.feed.getSlippageExecution(instId, closeSide, activePos.qty * curPx);
        const reasonTag = hitTrailTakeProfit
          ? `黄金剥头皮·移动锁利落袋(+${takerCapPct.toFixed(2)}%)`
          : (hitQuickProfit
            ? `黄金剥头皮·见好就收快跑(+${takerCapPct.toFixed(2)}%)`
            : (hitSl
              ? `黄金剥头皮·市价止损(${slPct}%)`
              : (aiExitReason ? 'Gemini AI·反转撤退保本金' : `黄金剥头皮·时间止损(${maxHoldSec}s)`)));
        const trade = this.engine.closePosition({
          instId,
          direction: dir,
          ratio: 1,
          price: closeExec.fillPrice || curPx,
          slippageCost: closeExec.slippageCostUsdt,
          orderType: 'taker',
          source: reasonTag,
          tickers: this.feed.tickers,
        });
        this._lastCloseMs = Date.now();
        this._hadPosLastTick = false;
        this._activeSlPrice = 0;
        this._activeTpPrice = 0;
        this._peakNetPnlPct = 0;
        const pnlStr = (trade.pnl >= 0 ? '+' : '') + trade.pnl.toFixed(2);
        const label = hitTrailTakeProfit ? '移动锁利' : (hitQuickProfit ? '见好就收' : (hitSl ? '市价止损' : (aiExitReason ? aiExitReason : '超时时间止损')));
        this._lastSignal = `${label}平仓 @ ${trade.price.toFixed(1)} (净盈亏 ${pnlStr}U)，${Math.round(cooldownMs / 1000)}秒后继续`;
        await this._recordClosedOutcome(trade.pnl);
      }
      return;
    }

    // 2) 空仓且已有剥头皮开仓挂单在排队
    const pendingOpen = this.engine.state.openOrders.find(
      (o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('黄金剥头皮')
    );
    if (pendingOpen) {
      const leftSec = pendingOpen.expireAt ? Math.max(0, Math.ceil((pendingOpen.expireAt - Date.now()) / 1000)) : 0;
      this._lastSignal = `剥头皮限价${pendingOpen.direction === 'long' ? '开多' : '开空'}排队中 @ ${pendingOpen.limitPrice.toFixed(2)} (0滑点/0.02%费，${leftSec}s后未成自动撤)`;
      return;
    }

    // 3) 空仓冷却期
    this._activeSlPrice = 0;
    this._activeTpPrice = 0;
    const elapsed = Date.now() - this._lastCloseMs;
    if (this._lastCloseMs > 0 && elapsed < cooldownMs) {
      const left = Math.ceil((cooldownMs - elapsed) / 1000);
      this._lastSignal = `剥头皮平仓冷静中（${left}s），随后继续扫描 1m 回踩机会...`;
      return;
    }

    // 4) 实时扫描 15m 方向 + 1m 布林/RSI6 + 五档盘口
    const strictTrendOnly = Boolean(this.params.strictTrendOnly) || this.activeStrategyId === 'scalp_14u_10x';
    const sig = await this._analyzeXautScalp(strictTrendOnly);
    this._trendSummary = sig.reason;
    if (sig.dir === 'wait') {
      this._lastSignal = sig.waitDetail || `空仓蹲守回踩/反抽信号（不盲目追单）`;
      if (Date.now() - this._lastTrendLogMs > 60000) {
        this._lastTrendLogMs = Date.now();
        this.engine.addLog('INFO', `[黄金1m剥头皮] 蹲守中: ${sig.reason}`);
      }
      return;
    }

    // 若开启了 Gemini AI 开关与策略过滤：只在规则刚触发准备开单时按需调 1 次 AI 把关（若30秒内刚分析过则直接复用）
    if (this.ai && this.ai.config && this.ai.config.enabled && this.ai.config.gateStrategy) {
      let verdict = this.ai.getFreshVerdict(30);
      if (!verdict && !this.ai.analyzing) {
        this._lastSignal = `规则触发(${sig.dir === 'long' ? '多' : '空'})，正在按需请 Gemini AI 做开单把关...`;
        try {
          verdict = await this.ai.analyzeNow(instId, false);
        } catch (_) {}
      }
      if (verdict) {
        // 只拦截 AI 高置信度反向看空/看多（>=70%），不再因中性观望错失高频剥头皮机会
        if (verdict.bias !== 'wait' && verdict.bias !== sig.dir && verdict.confidence >= 70) {
          this._lastSignal = `Gemini AI 强反向拦截(AI看${verdict.bias === 'long' ? '多' : '空'} ${verdict.confidence}%，拦截逆向${sig.dir === 'long' ? '开多' : '开空'})：${verdict.reason}`;
          return;
        }
      }
    }

    const avail = this.engine.state.usdt;
    if (avail < 1) {
      this._lastSignal = `可用保证金不足 (${avail.toFixed(2)} U < 1 U)，已暂停开单`;
      return;
    }
    const useMargin = this._calcCappedMargin(marginPct, lev, 'maker');
    if (useMargin < 0.5) return;
    const book = this.feed.books[instId];
    const tk = this.feed.tickers[instId];
    // 改回限价挂单开仓（买一开多 / 卖一开空，0.02% Maker 比市价省 60% 手续费！）
    const makerPx = sig.dir === 'long'
      ? ((book && book.bids && book.bids[0]) ? book.bids[0][0] : (tk ? tk.bidPx : 0))
      : ((book && book.asks && book.asks[0]) ? book.asks[0][0] : (tk ? tk.askPx : 0));
    if (!makerPx || makerPx <= 0) return;

    this.engine.placeLimitOrder({
      instId,
      kind: 'open',
      direction: sig.dir,
      limitPrice: makerPx,
      marginUsdt: useMargin,
      leverage: lev,
      ttlSec: entryTtlSec,
      source: '黄金剥头皮·限价开仓',
    });
    this._lastSignal = `高质量信号(${sig.dir === 'long' ? '多' : '空'})，已挂限价开仓 @ ${makerPx.toFixed(1)} (${useMargin.toFixed(1)}U × ${lev}x，0.02%费)`;
  }

  async _analyzeXautTrend() {
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const [c15, c5] = await Promise.all([
      this.feed.getCandles(instId, '15m', 80),
      this.feed.getCandles(instId, '5m', 60),
    ]);
    if (!c15 || c15.length < 60 || !c5 || c5.length < 30) {
      return { dir: 'flat', reason: 'K线数据加载中...' };
    }

    const close15 = c15.map((x) => x.c);
    const ema9_15 = calcEMA(close15, 9);
    const ema21_15 = calcEMA(close15, 21);
    const ema55_15 = calcEMA(close15, 55);
    const rsi15 = calcRSI(close15, 14);

    const n15 = close15.length - 1;
    const p15 = close15[n15];
    const e9 = ema9_15[n15];
    const e21 = ema21_15[n15];
    const e55 = ema55_15[n15];
    const e21Slope = e21 - ema21_15[n15 - 3];
    const spreadPct = Math.abs(e9 - e21) / p15 * 100;

    const close5 = c5.map((x) => x.c);
    const ema9_5 = calcEMA(close5, 9);
    const ema21_5 = calcEMA(close5, 21);
    const n5 = close5.length - 1;
    const p5 = close5[n5];
    const s9 = ema9_5[n5];
    const s21 = ema21_5[n5];

    const bull15 = (e9 > e21 && e21 >= e55 && e21Slope >= 0) || (p15 > e9 && e9 > e21 && e21Slope > 0);
    const bear15 = (e9 < e21 && e21 <= e55 && e21Slope <= 0) || (p15 < e9 && e9 < e21 && e21Slope < 0);
    const bull5 = s9 > s21 && p5 >= s9 * 0.9995;
    const bear5 = s9 < s21 && p5 <= s9 * 1.0005;

    if (bull15 && bull5 && rsi15 <= 76) {
      return { dir: 'long', reason: `强多头共振(EMA9=${e9.toFixed(2)}>EMA21=${e21.toFixed(2)}, 5m顺势, RSI=${rsi15.toFixed(1)})` };
    }
    if (bear15 && bear5 && rsi15 >= 24) {
      return { dir: 'short', reason: `强空头共振(EMA9=${e9.toFixed(2)}<EMA21=${e21.toFixed(2)}, 5m顺势, RSI=${rsi15.toFixed(1)})` };
    }

    // 非强共振时，按多因子趋势打分直接给出明确偏向（确保点“启动策略”和平仓后能自动接续做多或做空）
    let score = 0;
    if (e9 > e21) score += 2; else score -= 2;
    if (e21 >= e55) score += 1; else score -= 1;
    if (e21Slope >= 0) score += 1; else score -= 1;
    if (s9 > s21) score += 2; else score -= 2;
    if (p5 >= s9) score += 1; else score -= 1;
    if (rsi15 >= 50) score += 1; else score -= 1;
    // 极端超买/超卖反向修正，防止顶底硬追
    if (rsi15 > 78) score -= 4;
    if (rsi15 < 22) score += 4;

    if (score >= 0) {
      return { dir: 'long', reason: `趋势偏多(评分+${score} | 15m EMA9=${e9.toFixed(2)}/EMA21=${e21.toFixed(2)} | RSI=${rsi15.toFixed(1)})` };
    }
    return { dir: 'short', reason: `趋势偏空(评分${score} | 15m EMA9=${e9.toFixed(2)}/EMA21=${e21.toFixed(2)} | RSI=${rsi15.toFixed(1)})` };
  }

  async _runXautTrend20x() {
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const lev = Math.min(100, Math.max(1, Number(this.params.leverage) || 20));
    const marginPct = Math.min(100, Math.max(1, Number(this.params.marginPct) || 25));
    const slPct = Math.max(0.1, Number(this.params.stopLossPct) || 2.0);
    const tpPct = Math.max(0.1, Number(this.params.takeProfitPct) || 5.0);
    const pctMode = this.params.pctMode || 'capital';
    const cooldownMs = Math.max(5, Number(this.params.cooldownSec) || 15) * 1000;
    const entryTtlSec = Math.max(8, Number(this.params.entryTtlSec) || 20);

    const longPos = this.engine.state.positions[`${instId}:long`];
    const shortPos = this.engine.state.positions[`${instId}:short`];
    const activePos = (longPos && longPos.qty > 1e-10)
      ? longPos
      : ((shortPos && shortPos.qty > 1e-10) ? shortPos : null);

    // 若上一跳有仓、本跳空仓（例如限价止盈单刚成交或手动平仓），启动冷却
    if (this._hadPosLastTick && !activePos && this._lastCloseMs === 0) {
      this._lastCloseMs = Date.now();
      this._peakNetPnlPct = 0;
    }
    this._hadPosLastTick = !!activePos;

    // 1) 有持仓 -> 按账户总本金%(如100U的2%=2U/5%=5U，扣全费) 或 保证金ROE% 或 价格% 计算止盈止损价
    if (activePos) {
      this._lastCloseMs = 0;
      const dir = activePos.direction;
      const entry = activePos.avgEntry;
      const qty = activePos.qty;
      const margin = activePos.margin;
      const openFee = activePos.openFee || 0;
      const fundingPaid = activePos.fundingPaid || 0;
      // 账户总本金基数 = 可用余额 + 当前仓位保证金 + 开仓手续费（100U开20U仓时精确等于 100U）
      const totalCapital = this._getEffectiveCapital(margin, openFee);

      let slPrice = 0;
      let tpPrice = 0;
      let targetTpUsdt = 0;
      let targetSlUsdt = 0;

      if (pctMode === 'price') {
        tpPrice = Number((dir === 'long' ? entry * (1 + tpPct / 100) : entry * (1 - tpPct / 100)).toFixed(2));
        slPrice = Number((dir === 'long' ? entry * (1 - slPct / 100) : entry * (1 + slPct / 100)).toFixed(2));
      } else {
        // 'capital' = 按账户总本金%（100U -> 止损2U / 止盈5U）；'roe' = 按单笔保证金%
        const basis = pctMode === 'roe' ? margin : totalCapital;
        targetTpUsdt = basis * (tpPct / 100);
        targetSlUsdt = basis * (slPct / 100);

        const estTpFee = qty * entry * 0.0002;
        const needGrossTp = targetTpUsdt + openFee + estTpFee + fundingPaid;
        const tpDelta = needGrossTp / qty;

        const estSlFee = qty * entry * 0.0005;
        // 止损毛亏额 = 目标净亏 - 开仓费 - 预估市价平仓费 - 资金费（同时不超过保证金的 85% 以防先爆仓）
        const maxSafeGrossLoss = margin * 0.85;
        const allowPriceLoss = Math.min(
          maxSafeGrossLoss,
          Math.max(qty * entry * 0.0003, targetSlUsdt - openFee - estSlFee - fundingPaid)
        );
        const slDelta = allowPriceLoss / qty;

        tpPrice = Number((dir === 'long' ? entry + tpDelta : entry - tpDelta).toFixed(2));
        slPrice = Number((dir === 'long' ? entry - slDelta : entry + slDelta).toFixed(2));
      }
      this._activeSlPrice = slPrice;
      this._activeTpPrice = tpPrice;

      // 自动挂出限价止盈单（若尚未挂出）
      const hasTpOrder = this.engine.state.openOrders.some(
        (o) => o.kind === 'tp' && o.instId === instId && o.direction === dir
      );
      if (!hasTpOrder) {
        try {
          this.engine.placeLimitOrder({
            instId,
            kind: 'tp',
            direction: dir,
            limitPrice: tpPrice,
            leverage: activePos.leverage,
            ratio: 1,
            ttlSec: 0,
            source: `黄金趋势20x·限价止盈(+${tpPct}%)`,
          });
        } catch (_) {}
      }

      // 市价止损实时监控（保命优先）
      const closeSide = dir === 'long' ? 'short' : 'long';
      const curPx = this.feed.getExecutionPrice(instId, closeSide);
      if (!curPx || curPx <= 0) return;

      const hitSl = (dir === 'long' && curPx <= slPrice) || (dir === 'short' && curPx >= slPrice);
      const rawPnl = dir === 'long' ? (curPx - entry) * qty : (entry - curPx) * qty;
      const netPnl = rawPnl - openFee - qty * curPx * 0.0002 - fundingPaid;
      const capPct = totalCapital > 0 ? (netPnl / totalCapital) * 100 : 0;
      const targetHint = targetSlUsdt > 0 ? `(-${targetSlUsdt.toFixed(2)}U / +${targetTpUsdt.toFixed(2)}U)` : '';
      this._lastSignal = `持仓(${dir === 'long' ? '多' : '空'} ${activePos.leverage}x) | 净盈亏 ${netPnl >= 0 ? '+' : ''}${netPnl.toFixed(2)}U (${capPct >= 0 ? '+' : ''}${capPct.toFixed(2)}%总本金) | 止损 ${slPrice} / 止盈 ${tpPrice} ${targetHint}`;

      if (hitSl) {
        const closeExec = this.feed.getSlippageExecution(instId, closeSide, activePos.qty * curPx);
        const trade = this.engine.closePosition({
          instId,
          direction: dir,
          ratio: 1,
          price: closeExec.fillPrice || curPx,
          slippageCost: closeExec.slippageCostUsdt,
          orderType: 'taker',
          source: `黄金趋势20x·市价止损(${slPct}%)`,
          tickers: this.feed.tickers,
        });
        this._lastCloseMs = Date.now();
        this._hadPosLastTick = false;
        this._activeSlPrice = 0;
        this._activeTpPrice = 0;
        const pnlStr = (trade.pnl >= 0 ? '+' : '') + trade.pnl.toFixed(2);
        this._lastSignal = `市价止损平仓 @ ${trade.price.toFixed(2)} (净盈亏 ${pnlStr}U)，${Math.round(cooldownMs / 1000)}秒后自动继续`;
      }
      return;
    }

    // 2) 空仓且已有开仓限价挂单在排队 -> 等待成交或 20 秒超时自动撤单
    const pendingOpen = this.engine.state.openOrders.find(
      (o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('黄金趋势20x')
    );
    if (pendingOpen) {
      const leftSec = pendingOpen.expireAt ? Math.max(0, Math.ceil((pendingOpen.expireAt - Date.now()) / 1000)) : 0;
      this._lastSignal = `限价${pendingOpen.direction === 'long' ? '开多' : '开空'}挂单排队中 @ ${pendingOpen.limitPrice.toFixed(2)} (0滑点/0.02%费，${leftSec}s后未成自动撤)`;
      return;
    }

    // 3) 空仓冷却期
    this._activeSlPrice = 0;
    this._activeTpPrice = 0;
    const elapsed = Date.now() - this._lastCloseMs;
    if (this._lastCloseMs > 0 && elapsed < cooldownMs) {
      const left = Math.ceil((cooldownMs - elapsed) / 1000);
      this._lastSignal = `平仓后冷静中（${left}s），随后自动继续判断趋势挂单...`;
      return;
    }

    // 4) 判断趋势并挂出限价开仓单（挂当前买一开多 / 卖一开空，实现 0 滑点 + 0.02% Maker）
    const trend = await this._analyzeXautTrend();
    this._trendSummary = trend.reason;
    if (trend.dir === 'flat') {
      this._lastSignal = `空仓等待趋势: ${trend.reason}`;
      if (Date.now() - this._lastTrendLogMs > 60000) {
        this._lastTrendLogMs = Date.now();
        this.engine.addLog('INFO', `[黄金20x] ${trend.reason}`);
      }
      return;
    }

    const avail = this.engine.state.usdt;
    if (avail < 1) {
      this._lastSignal = `可用保证金不足 (${avail.toFixed(2)} U < 1 U)，已暂停开单`;
      return;
    }
    const useMargin = this._calcCappedMargin(marginPct, lev, 'maker');
    if (useMargin < 0.5) return;
    const book = this.feed.books[instId];
    const tk = this.feed.tickers[instId];
    // 挂 Maker 限价：开多挂买一 Bid1，开空挂卖一 Ask1
    const makerPx = trend.dir === 'long'
      ? ((book && book.bids && book.bids[0]) ? book.bids[0][0] : (tk ? tk.bidPx : 0))
      : ((book && book.asks && book.asks[0]) ? book.asks[0][0] : (tk ? tk.askPx : 0));
    if (!makerPx || makerPx <= 0) return;

    this.engine.placeLimitOrder({
      instId,
      kind: 'open',
      direction: trend.dir,
      limitPrice: makerPx,
      marginUsdt: useMargin,
      leverage: lev,
      ttlSec: entryTtlSec,
      source: '黄金趋势20x·限价开仓',
    });
    this._lastSignal = `趋势确认(${trend.dir === 'long' ? '多' : '空'})，已按${marginPct}%动态挂限价开仓 @ ${makerPx.toFixed(2)} (${useMargin.toFixed(2)}U × ${lev}x)`;
  }

  async _runDemoMaCross() {
    const instId = this.targetInstId;
    const bar = this.params.bar || '1m';
    const marginPct = Math.min(100, Math.max(1, Number(this.params.marginPct) || 25));
    const leverage = Number(this.params.leverage) || 5;
    const candles = await this.feed.getCandles(instId, bar, 40);
    if (!candles || candles.length < 22) return;
    const closes = candles.map((c) => c.c);
    const avg = (arr, start, len) => { let s = 0; for (let i = start; i < start + len; i++) s += arr[i]; return s / len; };
    const n = closes.length;
    const prevMa5 = avg(closes, n - 6, 5), prevMa20 = avg(closes, n - 21, 20);
    const curMa5 = avg(closes, n - 5, 5), curMa20 = avg(closes, n - 20, 20);
    const longPos = this.engine.state.positions[`${instId}:long`];
    const shortPos = this.engine.state.positions[`${instId}:short`];

    if (prevMa5 <= prevMa20 && curMa5 > curMa20) {
      if (shortPos && shortPos.qty > 1e-8) {
        const ex = this.feed.getSlippageExecution(instId, 'long', shortPos.qty * (this.feed.tickers[instId]?.last || shortPos.avgEntry));
        this.engine.closePosition({ instId, direction: 'short', ratio: 1, price: ex.fillPrice, slippageCost: ex.slippageCostUsdt, source: '策略:MA5/20' });
      }
      if (!longPos || longPos.qty <= 1e-8) {
        const dynMargin = this.engine.calcDynamicMargin(marginPct, leverage, 'taker');
        const ex = this.feed.getSlippageExecution(instId, 'long', dynMargin * leverage);
        this.engine.openPosition({ instId, direction: 'long', marginUsdt: dynMargin, leverage, price: ex.fillPrice, slippageCost: ex.slippageCostUsdt, source: '策略:MA5/20' });
      }
    } else if (prevMa5 >= prevMa20 && curMa5 < curMa20) {
      if (longPos && longPos.qty > 1e-8) {
        const ex = this.feed.getSlippageExecution(instId, 'short', longPos.qty * (this.feed.tickers[instId]?.last || longPos.avgEntry));
        this.engine.closePosition({ instId, direction: 'long', ratio: 1, price: ex.fillPrice, slippageCost: ex.slippageCostUsdt, source: '策略:MA5/20' });
      }
      if (!shortPos || shortPos.qty <= 1e-8) {
        const dynMargin = this.engine.calcDynamicMargin(marginPct, leverage, 'taker');
        const ex = this.feed.getSlippageExecution(instId, 'short', dynMargin * leverage);
        this.engine.openPosition({ instId, direction: 'short', marginUsdt: dynMargin, leverage, price: ex.fillPrice, slippageCost: ex.slippageCostUsdt, source: '策略:MA5/20' });
      }
    }
  }
}

module.exports = { StrategyRunner };
