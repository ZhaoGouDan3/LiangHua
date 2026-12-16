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
    name: '② 模仿策略：高胜率 2 档极值回归 (15m极值企稳 · 最多补1笔 · 限价止盈)',
    desc: '模仿欧易胜率榜 75%+ 带单员核心打法：只在 15m 布林上下轨极值 + RSI14 超买/超卖 + 5m 企稳时限价进场(0.02%)；首仓轻仓25%×10x，若被插针反向偏离0.3%最多补1笔(35%)拉近均价，小幅回抽即全仓限价止盈(+1.8%)，总本金-3.5%硬止损绝不扛爆。',
    defaultParams: {
      capitalCapUsdt: 14,
      marginPct: 25,
      leverage: 10,
      stopLossPct: 3.5,
      takeProfitPct: 1.8,
      pctMode: 'capital',
      autoSwitchOnLoss: true,
      maxHoldSec: 0,
      cooldownSec: 20,
      entryTtlSec: 30,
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
    this._consecutiveLosses = 0;
    this._totalConsecutiveLosses = 0;
    this._circuitPauseUntil = 0;
    this._lastCopyCheckMs = 0;
    this._lastLeaderDir = 'flat';
    this._lockedLeaderCode = '';
    this._lockedLeaderName = '';
    this._mimicAddCount = 0;
    this._mimicLastTpPx = 0;
    this._consecutiveLosses = 0;
    this._totalConsecutiveLosses = 0;
    this._circuitPauseUntil = 0;
  }

  _getEffectiveCapital(posMargin = 0, posOpenFee = 0) {
    const cap = Number(this.params.capitalCapUsdt) || 0;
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
    const usableBase = cap > 0 ? Math.min(realAvail, cap) : realAvail;
    const maxSafe = usableBase / (1 + lev * feeRate + 1e-6);
    return Math.min(maxSafe, usableBase * pct);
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
          const picked = await this.ai.suggestBestStrategy('XAU-USDT-SWAP');
          if (picked && picked.strategyId && picked.strategyId !== prevId) {
            nextId = picked.strategyId;
            reason = picked.reason || reason;
          }
        } catch (_) {}
      }

      const nextMeta = STRATEGIES.find((s) => s.id === nextId) || STRATEGIES[1];
      this.activeStrategyId = nextMeta.id;
      this.params = {
        ...nextMeta.defaultParams,
        capitalCapUsdt: this.params.capitalCapUsdt,
        autoSwitchOnLoss: true,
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

  start(strategyId, instId = 'XAU-USDT-SWAP', params = {}) {
    const meta = STRATEGIES.find((s) => s.id === strategyId) || STRATEGIES[0];
    this.stop(true);
    this.activeStrategyId = meta.id;
    this.targetInstId = 'XAU-USDT-SWAP';
    this.params = { ...meta.defaultParams, ...params };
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
    this._consecutiveLosses = 0;
    this._totalConsecutiveLosses = 0;
    this._circuitPauseUntil = 0;

    this.running = true;
    if (this.ai && typeof this.ai.setStrategyRunning === 'function') {
      this.ai.setStrategyRunning(true);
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
        (o) => o.source && (o.source.includes('黄金趋势20x') || o.source.includes('黄金剥头皮') || o.source.includes('黄金网格') || o.source.includes('模仿波段') || o.source.includes('模仿高胜率') || o.source.includes('真人跟单'))
      );
      this._lastSignal = '策略已手动停止（已撤销策略挂单）';
      this.engine.addLog('INFO', '自动策略已停止');
    }
    return this.getStatus();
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
      if (this.activeStrategyId === 'copy_trader') {
        await this._runCopyTrader();
      } else if (this.activeStrategyId === 'mimic_pro_swing') {
        await this._runMimicProSwing();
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
    const instId = 'XAU-USDT-SWAP';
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
        const hit = await this.intel.findActiveXauLeader();
        if (!hit) {
          this._lockedLeaderCode = '';
          this._lockedLeaderName = '';
          this._trendSummary = '自动盯盘欧易前10名顶级带单员（0 Token 每5秒扫描）';
          this._lastSignal = '前10名带单员此刻均空仓黄金，任意一人开单立刻自动锁定跟进...';
          return;
        }
        this._lockedLeaderCode = hit.trader.uniqueCode;
        this._lockedLeaderName = hit.trader.nickName;
        traderCode = hit.trader.uniqueCode;
        traderName = hit.trader.nickName;
        leader = hit.pos;
      } else {
        leader = await this.intel.getTraderXauPosition(traderCode);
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
    const instId = 'XAU-USDT-SWAP';
    const lev = Math.min(100, Math.max(1, Number(this.params.leverage) || 10));
    const marginPct = Math.min(100, Math.max(5, Number(this.params.marginPct) || 20));
    const slPct = Math.max(0.5, Number(this.params.stopLossPct) || 3.5);
    const tpPct = Math.max(0.4, Number(this.params.takeProfitPct) || 1.5);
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

      const targetTpUsdt = totalCapital * (tpPct / 100);
      const targetSlUsdt = totalCapital * (slPct / 100);
      const tpDelta = (targetTpUsdt + openFee + qty * entry * 0.0002 + fundingPaid) / qty;
      const allowLoss = Math.min(margin * 0.85, Math.max(qty * entry * 0.0005, targetSlUsdt - openFee - qty * entry * 0.0005 - fundingPaid));
      const slDelta = allowLoss / qty;
      const tpPrice = Number((dir === 'long' ? entry + tpDelta : entry - tpDelta).toFixed(1));
      const slPrice = Number((dir === 'long' ? entry - slDelta : entry + slDelta).toFixed(1));
      this._activeTpPrice = tpPrice;
      this._activeSlPrice = slPrice;

      // 若尚未挂止盈，或补仓拉近均价后止盈价变化 >= 0.8U，自动更新限价止盈单
      const existingTp = this.engine.state.openOrders.find((o) => o.kind === 'tp' && o.instId === instId && o.direction === dir);
      if (!existingTp || (this._mimicLastTpPx > 0 && Math.abs(tpPrice - this._mimicLastTpPx) >= 0.8)) {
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

      // 最多补 1 笔拉均价（反向偏离 >= 0.30% ≈ $11 且未到硬止损，且无未成交补仓挂单）
      const pendingAdd = this.engine.state.openOrders.some(
        (o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('第2档补仓')
      );
      const adversePct = dir === 'long' ? ((entry - curPx) / entry) * 100 : ((curPx - entry) / entry) * 100;
      if (this._mimicAddCount === 0 && !pendingAdd && adversePct >= 0.30 && takerCapPct > -slPct * 0.75) {
        const addPct = Math.min(40, Math.round(marginPct * 1.4));
        const addMargin = this._calcCappedMargin(addPct, lev, 'maker');
        if (addMargin >= 0.8) {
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
              source: '模仿高胜率·第2档补仓拉均价',
            });
            this._mimicAddCount = 1;
            this.engine.addLog('INFO', `[模仿高胜率] 反向偏离${adversePct.toFixed(2)}%，触发第2档限价补仓(${addPct}% × ${lev}x) @ ${addPx.toFixed(1)} 拉近均价`);
          }
        }
      }

      const hitSl = (dir === 'long' && curPx <= slPrice) || (dir === 'short' && curPx >= slPrice);
      const aiExitReason = this._checkAiReversalExit(activePos, curPx);
      const holdMin = Math.floor((Date.now() - (activePos.openedAt || Date.now())) / 60000);
      const tierTxt = this._mimicAddCount > 0 ? '已补2档' : '1档首仓';
      this._lastSignal = `高胜率回归持仓(${dir === 'long' ? '多' : '空'} ${activePos.leverage}x · ${tierTxt} · ${holdMin}分) | 净盈亏 ${netPnlMaker >= 0 ? '+' : ''}${netPnlMaker.toFixed(2)}U (${capPct >= 0 ? '+' : ''}${capPct.toFixed(2)}%) | 止盈 ${tpPrice} / 硬止损 ${slPrice}`;

      if (hitSl || aiExitReason) {
        this.engine.cancelOrdersByFilter((o) => o.instId === instId && o.source && o.source.includes('模仿高胜率'), true);
        if (aiExitReason && this.ai && this.ai.lastAnalysis) this._lastAiCloseTs = this.ai.lastAnalysis.ts;
        const closeExec = this.feed.getSlippageExecution(instId, closeSide, qty * curPx);
        const tag = hitSl ? `模仿高胜率·硬止损(-${slPct}%)` : 'Gemini AI·高胜率反转撤退';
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
        this._mimicAddCount = 0;
        this._mimicLastTpPx = 0;
        this._lastSignal = `${tag}平仓 @ ${trade.price.toFixed(1)}`;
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
      this._lastSignal = `高胜率首仓限价${pendingOpen.direction === 'long' ? '开多' : '开空'}排队 @ ${pendingOpen.limitPrice.toFixed(1)} (${left}s)`;
      return;
    }

    // 3) 冷却期
    const elapsed = Date.now() - this._lastCloseMs;
    if (this._lastCloseMs > 0 && elapsed < cooldownMs) {
      this._lastSignal = `平仓冷静中(${Math.ceil((cooldownMs - elapsed) / 1000)}s)...`;
      return;
    }

    // 4) 15m 布林极值 + RSI14 + 5m 企稳反转确认
    const [c15, c5] = await Promise.all([
      this.feed.getCandles(instId, '15m', 40),
      this.feed.getCandles(instId, '5m', 20),
    ]);
    if (!c15 || c15.length < 25 || !c5 || c5.length < 5) {
      this._lastSignal = '15m/5m K 线加载中...';
      return;
    }
    const cl15 = c15.map((x) => x.c);
    const px = cl15[cl15.length - 1];
    const bb15 = calcBollinger(cl15, 20, 2);
    const rsi15 = calcRSI(cl15, 14);
    const bbRange = bb15.upper - bb15.lower;
    const bbPos15 = bbRange > 1e-6 ? (px - bb15.lower) / bbRange : 0.5;

    const k5 = c5[c5.length - 1];
    const k5Prev = c5[c5.length - 2];
    const body5 = Math.abs(k5.c - k5.o);
    const lowerWick5 = Math.min(k5.o, k5.c) - k5.l;
    const upperWick5 = k5.h - Math.max(k5.o, k5.c);

    const book = this.feed.books[instId];
    let bidVol = 0; let askVol = 0;
    if (book && book.bids && book.asks) {
      for (const r of book.bids.slice(0, 5)) bidVol += Number(r[1]) || 0;
      for (const r of book.asks.slice(0, 5)) askVol += Number(r[1]) || 0;
    }
    const obi = askVol > 0 ? bidVol / askVol : 1;

    const bullStabilize = k5.c >= k5.o || lowerWick5 >= body5 * 0.9 || (k5.c >= k5Prev.l && obi >= 1.1);
    const bearStabilize = k5.c <= k5.o || upperWick5 >= body5 * 0.9 || (k5.c <= k5Prev.h && obi <= 0.9);

    this._trendSummary = `15m布林=${(bbPos15 * 100).toFixed(0)}%(下${bb15.lower.toFixed(1)}/中${bb15.mid.toFixed(1)}/上${bb15.upper.toFixed(1)}) | 15m RSI14=${rsi15.toFixed(1)} | 盘口=${obi.toFixed(2)}x`;

    let sigDir = null;
    if ((bbPos15 <= 0.22 && rsi15 <= 35 && bullStabilize) || (bbPos15 <= 0.12 && rsi15 <= 28)) {
      sigDir = 'long';
    } else if ((bbPos15 >= 0.78 && rsi15 >= 65 && bearStabilize) || (bbPos15 >= 0.88 && rsi15 >= 72)) {
      sigDir = 'short';
    }

    if (!sigDir) {
      this._lastSignal = '空仓等待 15m 布林上下轨极值 + 5m 企稳信号（只在胜率最高的位置出手）';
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
    const makerPx = sigDir === 'long'
      ? ((book && book.bids && book.bids[0]) ? book.bids[0][0] : (tk ? tk.bidPx : 0))
      : ((book && book.asks && book.asks[0]) ? book.asks[0][0] : (tk ? tk.askPx : 0));
    if (!makerPx || makerPx <= 0) return;

    this._mimicAddCount = 0;
    this._mimicLastTpPx = 0;
    this.engine.placeLimitOrder({
      instId,
      kind: 'open',
      direction: sigDir,
      limitPrice: makerPx,
      marginUsdt: useMargin,
      leverage: lev,
      ttlSec: entryTtlSec,
      source: '模仿高胜率·1档极值限价开仓',
    });
    this._lastSignal = `15m极值企稳(${sigDir === 'long' ? '低吸多' : '高抛空'})，已挂1档限价单 @ ${makerPx.toFixed(1)} (${marginPct}% × ${lev}x)`;
  }

  async _runXauGrid() {
    const instId = 'XAU-USDT-SWAP';
    const lev = Math.min(100, Math.max(1, Number(this.params.leverage) || 10));
    const marginPct = Math.min(100, Math.max(5, Number(this.params.marginPct) || 30));
    const slPct = Math.max(0.5, Number(this.params.stopLossPct) || 3.0);
    const gridStep = Math.max(1.5, Number(this.params.gridStepUsd) || 4.0);
    const cooldownMs = Math.max(3, Number(this.params.cooldownSec) || 5) * 1000;

    const tk = this.feed.tickers[instId];
    const curLast = tk ? tk.last : 0;
    if (!curLast || curLast <= 0) return;

    const longPos = this.engine.state.positions[`${instId}:long`];
    const shortPos = this.engine.state.positions[`${instId}:short`];
    const activePos = (longPos && longPos.qty > 1e-10)
      ? longPos
      : ((shortPos && shortPos.qty > 1e-10) ? shortPos : null);

    // 刚完成一格限价止盈成交 -> 记录格数并重置锚点继续铺网
    if (this._hadPosLastTick && !activePos && this._lastCloseMs === 0) {
      this._lastCloseMs = Date.now();
      this._gridCycles += 1;
      this._gridAnchor = Number(curLast.toFixed(1));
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
      const tpMove = Math.max(gridStep * 1.15, minFeeCover + 1.5);
      const tpPrice = Number((dir === 'long' ? entry + tpMove : entry - tpMove).toFixed(1));

      // 硬止损价（按账户总本金 slPct% 保命，防单边暴走）
      const targetSlUsdt = totalCapital * (slPct / 100);
      const estSlFee = qty * entry * 0.0005;
      const allowPriceLoss = Math.min(margin * 0.85, Math.max(qty * entry * 0.0005, targetSlUsdt - openFee - estSlFee - fundingPaid));
      const slDelta = allowPriceLoss / qty;
      const slPrice = Number((dir === 'long' ? entry - slDelta : entry + slDelta).toFixed(1));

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
        this._gridAnchor = Number(curLast.toFixed(1));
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
      this._gridAnchor = Number(curLast.toFixed(1));
      this.engine.cancelOrdersByFilter((o) => o.kind === 'open' && o.instId === instId && o.source && o.source.includes('黄金网格'), true);
    }

    const buyPx = Number((this._gridAnchor - gridStep).toFixed(1));
    const sellPx = Number((this._gridAnchor + gridStep).toFixed(1));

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

  async _analyzeXautScalp(fastMode = false) {
    const instId = 'XAU-USDT-SWAP';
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

    // 1) 极端超跌/超涨盘口共振抢反抽（如强跌后 RSI6<=18 且买盘>=2.5x 托底，允许吃一口短反抽）
    if (rsi6 <= 18 && bbPos <= 0.22 && obi >= 2.5) {
      return { dir: 'long', reason: `极度超卖+买盘强托底抢反抽 | ${info}` };
    }
    if (rsi6 >= 82 && bbPos >= 0.78 && obi <= 0.4) {
      return { dir: 'short', reason: `极度超买+卖盘强压制抢回调 | ${info}` };
    }

    // 2) 顺势波段入场（适配真实单边行情：回踩/反抽到中轨附近即可上车，不死等 65%/35% 踏空）
    if (macro === 'bull') {
      const dipOversold = rsi6 <= 46 && bbPos <= 0.52;
      const pullbackBid = bbPos <= 0.62 && rsi6 <= 54 && obi >= 1.25;
      if (dipOversold || pullbackBid) {
        return {
          dir: 'long',
          reason: `顺多回踩(${dipOversold ? '回踩低位接多' : '中轨附近+买盘托底'}) | ${info}`,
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
      if (spikeOverbought || bounceAsk) {
        return {
          dir: 'short',
          reason: `顺空反抽(${spikeOverbought ? '反抽高位接空' : '中轨附近+卖盘压制'}) | ${info}`,
        };
      }
    } else if (macro === 'range') {
      if (rsi6 >= 68 && bbPos >= 0.72 && obi <= 0.95) {
        return { dir: 'short', reason: `震荡上轨高抛 | ${info}` };
      }
    }

    return { dir: 'wait', reason: info };
  }

  async _runXautScalp1m() {
    const instId = 'XAU-USDT-SWAP';
    const lev = Math.min(100, Math.max(1, Number(this.params.leverage) || 20));
    const marginPct = Math.min(100, Math.max(1, Number(this.params.marginPct) || 40));
    const slPct = Math.max(0.1, Number(this.params.stopLossPct) || 1.2);
    const tpPct = Math.max(0.1, Number(this.params.takeProfitPct) || 1.5);
    const pctMode = this.params.pctMode || 'capital';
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

      if (pctMode === 'price') {
        tpPrice = Number((dir === 'long' ? entry * (1 + tpPct / 100) : entry * (1 - tpPct / 100)).toFixed(2));
        slPrice = Number((dir === 'long' ? entry * (1 - slPct / 100) : entry * (1 + slPct / 100)).toFixed(2));
      } else {
        const basis = pctMode === 'roe' ? margin : totalCapital;
        targetTpUsdt = basis * (tpPct / 100);
        targetSlUsdt = basis * (slPct / 100);

        const estTpFee = qty * entry * 0.0002;
        const needGrossTp = targetTpUsdt + openFee + estTpFee + fundingPaid;
        const tpDelta = needGrossTp / qty;

        const estSlFee = qty * entry * 0.0005;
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
    const isFast = Boolean(this.params.fastMode) || this.activeStrategyId === 'xau_scalp_10x';
    const sig = await this._analyzeXautScalp(isFast);
    this._trendSummary = sig.reason;
    if (sig.dir === 'wait') {
      this._lastSignal = `空仓蹲守回踩/反抽信号（不盲目追单）`;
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
    const instId = 'XAU-USDT-SWAP';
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
    const instId = 'XAU-USDT-SWAP';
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
