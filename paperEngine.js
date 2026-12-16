// 本地模拟盘引擎（对齐欧易官方：全仓动态保证金/逐仓模式 + 100%满仓动态算费 + 0.4%维持保证金率MMR + 限价0.02%/市价0.05%/5档滑点/8h资金费率）
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'account.json');
const DEFAULT_INITIAL_USDT = 100;
const TAKER_FEE_RATE = 0.0005;   // 欧易 Lv1 市价吃单 0.05%
const MAKER_FEE_RATE = 0.0002;   // 欧易 Lv1 限价挂单 0.02%
const MAINT_MARGIN_RATE = 0.004; // 欧易官方第1档维持保证金率 MMR = 0.4%
const EIGHT_HOURS_MS = 8 * 60 * 60 * 1000;

class PaperEngine {
  constructor() {
    this.state = this._load();
  }

  _createInitial(initialUsdt = DEFAULT_INITIAL_USDT) {
    return {
      version: 4,
      initialUsdt,
      usdt: initialUsdt,
      marginMode: 'cross', // 'cross' 欧易默认全仓动态保证金 | 'isolated' 逐仓
      takerFeeRate: TAKER_FEE_RATE,
      makerFeeRate: MAKER_FEE_RATE,
      totalFeePaid: 0,
      totalFundingPaid: 0,
      totalSlippageCost: 0,
      realizedPnl: 0,
      tradeSeq: 0,
      positions: {},    // key: `${instId}:${direction}`
      openOrders: [],   // 限价挂单队列（开仓限价 / 止盈限价）
      trades: [],       // 完整每笔交易详单（最新在前，保留 1000 条）
      logs: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }

  _load() {
    try {
      if (fs.existsSync(DATA_FILE)) {
        const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        if (raw && raw.version === 4 && typeof raw.usdt === 'number') {
          raw.marginMode = raw.marginMode === 'isolated' ? 'isolated' : 'cross';
          raw.positions = raw.positions || {};
          raw.openOrders = Array.isArray(raw.openOrders) ? raw.openOrders : [];
          raw.trades = Array.isArray(raw.trades) ? raw.trades : [];
          raw.logs = Array.isArray(raw.logs) ? raw.logs : [];
          return raw;
        }
      }
    } catch (_) {}
    const init = this._createInitial(DEFAULT_INITIAL_USDT);
    this._save(init);
    return init;
  }

  _save(state = this.state) {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      state.updatedAt = Date.now();
      fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2), 'utf8');
    } catch (_) {}
  }

  addLog(level, message) {
    this.state.logs.unshift({ ts: Date.now(), level, message });
    if (this.state.logs.length > 300) this.state.logs.length = 300;
    this._save();
  }

  reset(initialUsdt = DEFAULT_INITIAL_USDT) {
    const val = Number(initialUsdt);
    const clean = Number.isFinite(val) && val >= 10 ? val : DEFAULT_INITIAL_USDT;
    this.state = this._createInitial(clean);
    this.addLog('INFO', `模拟账户已重置，初始资金 ${clean.toFixed(2)} USDT`);
    return this.state;
  }

  clearTrades() {
    this.state.trades = [];
    this.state.tradeSeq = 0;
    this.state.realizedPnl = 0;
    this.state.totalFeePaid = 0;
    this.state.totalFundingPaid = 0;
    this.state.totalSlippageCost = 0;
    this.addLog('INFO', '已清空模拟盘历史交易详单与累计统计（不影响当前持仓与余额）');
    this._save();
    return this.state;
  }

  setMarginMode(mode) {
    const clean = mode === 'isolated' ? 'isolated' : 'cross';
    this.state.marginMode = clean;
    this.addLog('INFO', `保证金模式已切换为：${clean === 'cross' ? '全仓动态保证金 (Cross · 欧易默认)' : '逐仓保证金 (Isolated)'}`);
    this._save();
    return clean;
  }

  /**
   * 对齐欧易官方「按比例动态计算保证金」（支持 1%~100% 满仓，自动扣留刚好够开仓手续费的零头）
   */
  calcDynamicMargin(marginPct, leverage = 20, orderType = 'maker') {
    const pct = Math.min(100, Math.max(1, Number(marginPct) || 100)) / 100;
    const lev = Math.min(100, Math.max(1, Number(leverage) || 1));
    const feeRate = orderType === 'maker' ? MAKER_FEE_RATE : TAKER_FEE_RATE;
    const avail = Math.max(0, this.state.usdt);
    // 欧易官方最大可用保证金公式：保证金 + (保证金 * 杠杆 * 费率) <= 可用余额
    const maxSafeMargin = avail / (1 + lev * feeRate + 1e-6);
    const desired = avail * pct;
    return Math.min(maxSafeMargin, desired);
  }

  _calcLiqPrice(direction, avgEntry, leverage) {
    const lev = Math.max(1, Number(leverage) || 1);
    if (lev <= 1 && direction === 'long') return 0;
    const mmrPlusFee = MAINT_MARGIN_RATE + TAKER_FEE_RATE;
    return direction === 'long'
      ? Math.max(0, avgEntry * (1 - 1 / lev + mmrPlusFee))
      : avgEntry * (1 + 1 / lev - mmrPlusFee);
  }

  /**
   * 实时计算单仓位的欧易官方动态保证金、维持保证金率、动态强平价（支持全仓 Cross / 逐仓 Isolated）
   */
  _calcDynamicPositionMetrics(pos, markPrice) {
    const isCross = (this.state.marginMode || 'cross') === 'cross';
    const mmrPlusFee = MAINT_MARGIN_RATE + TAKER_FEE_RATE;
    const notional = pos.qty * markPrice;
    const maintMargin = Math.max(1e-6, notional * mmrPlusFee);
    const rawPnl = pos.direction === 'long'
      ? (markPrice - pos.avgEntry) * pos.qty
      : (pos.avgEntry - markPrice) * pos.qty;
    const fundingPaid = pos.fundingPaid || 0;

    // 全仓模式下，账户可用余额动态充当保证金池；逐仓模式下仅用本仓位保证金
    let extraCrossPool = 0;
    if (isCross) {
      const activePositions = Object.values(this.state.positions).filter((p) => p && p.qty > 1e-10);
      const totalNotional = activePositions.reduce((s, p) => s + p.qty * p.avgEntry, 0);
      const share = totalNotional > 0 ? (pos.qty * pos.avgEntry) / totalNotional : 1;
      extraCrossPool = Math.max(0, this.state.usdt * share);
    }

    const effectiveMargin = pos.margin + extraCrossPool;
    const dynamicEquity = effectiveMargin + rawPnl - fundingPaid;
    const marginRatioPct = (dynamicEquity / maintMargin) * 100; // 欧易官方：<= 100% 触发强平

    let liqPrice = 0;
    if (pos.direction === 'long') {
      const denom = pos.qty * (1 - mmrPlusFee);
      liqPrice = denom > 0 ? Math.max(0, (pos.avgEntry * pos.qty - effectiveMargin + fundingPaid) / denom) : 0;
    } else {
      const denom = pos.qty * (1 + mmrPlusFee);
      liqPrice = denom > 0 ? Math.max(0, (pos.avgEntry * pos.qty + effectiveMargin - fundingPaid) / denom) : 0;
    }

    return {
      isCross,
      effectiveMargin,
      maintMargin,
      marginRatioPct,
      liqPrice,
      rawPnl,
      notional,
    };
  }

  _estimateEquityNow(tickers = {}) {
    const isCross = (this.state.marginMode || 'cross') === 'cross';
    let eq = this.state.usdt;
    for (const pos of Object.values(this.state.positions)) {
      if (!pos || pos.qty <= 1e-10) continue;
      const px = (tickers[pos.instId] && tickers[pos.instId].last) || pos.avgEntry;
      const raw = pos.direction === 'long' ? (px - pos.avgEntry) * pos.qty : (pos.avgEntry - px) * pos.qty;
      eq += pos.margin + (isCross ? raw : Math.max(-pos.margin, raw));
    }
    return Math.max(0, eq);
  }

  /**
   * 挂限价单（Maker 0.02% 费率、0 滑点）
   * kind: 'open' | 'tp'
   */
  placeLimitOrder({ instId, kind = 'open', direction, limitPrice, marginUsdt = 0, leverage = 20, ratio = 1, ttlSec = 0, source = '手动限价' }) {
    if (!instId) throw new Error('缺少标的 instId');
    if (direction !== 'long' && direction !== 'short') throw new Error('方向必须为 long 或 short');
    const lpx = Number(limitPrice);
    if (!Number.isFinite(lpx) || lpx <= 0) throw new Error('请输入有效的限价价格');

    if (kind === 'open') {
      const m = Number(marginUsdt);
      if (!Number.isFinite(m) || m < 1) throw new Error('限价开仓保证金需 >= 1 USDT');
      if (m > this.state.usdt + 1e-6) {
        throw new Error(`可用保证金不足（当前可用 ${this.state.usdt.toFixed(2)} USDT）`);
      }
    }

    const now = Date.now();
    const levClean = Math.min(100, Math.max(1, Math.round(Number(leverage) || 1)));
    let safeMargin = Number(marginUsdt) || 0;
    if (kind === 'open') {
      const maxMakerMargin = this.state.usdt / (1 + levClean * MAKER_FEE_RATE + 1e-6);
      if (safeMargin > maxMakerMargin && safeMargin <= this.state.usdt + 1e-6) {
        safeMargin = maxMakerMargin;
      }
    }
    const order = {
      id: `L${now}${Math.floor(Math.random() * 1000)}`,
      instId,
      kind, // 'open' 开仓限价 | 'tp' 止盈限价
      direction,
      limitPrice: lpx,
      marginUsdt: safeMargin,
      leverage: levClean,
      ratio: Math.min(1, Math.max(0.01, Number(ratio) || 1)),
      createdAt: now,
      expireAt: ttlSec > 0 ? now + ttlSec * 1000 : 0,
      source,
    };
    this.state.openOrders.unshift(order);
    const label = kind === 'tp'
      ? `限价止盈(${direction === 'long' ? '平多' : '平空'})`
      : `限价${direction === 'long' ? '开多' : '开空'} ${order.leverage}x`;
    this.addLog('INFO', `[${source}] 已挂${label} ${instId} @ ${lpx.toFixed(2)} (0滑点 / 0.02% Maker)`);
    this._save();
    return order;
  }

  cancelLimitOrder(orderId, reason = '手动撤单') {
    const idx = this.state.openOrders.findIndex((o) => o.id === orderId);
    if (idx < 0) return false;
    const [removed] = this.state.openOrders.splice(idx, 1);
    this.addLog('INFO', `[${reason}] 撤销挂单 ${removed.instId} @ ${removed.limitPrice.toFixed(2)}`);
    this._save();
    return true;
  }

  cancelOrdersByFilter(predicate, silent = false) {
    const before = this.state.openOrders.length;
    this.state.openOrders = this.state.openOrders.filter((o) => !predicate(o));
    if (this.state.openOrders.length !== before && !silent) {
      this._save();
    }
  }

  /**
   * 实盘每跳自动撮合限价挂单（触价即按限价 0 滑点 + 0.02% Maker 费率成交）
   */
  processLimitOrders(instId, ticker, book) {
    if (!ticker || !ticker.last || !this.state.openOrders.length) return [];
    const now = Date.now();
    const ask1 = (book && book.asks && book.asks[0]) ? book.asks[0][0] : (ticker.askPx || ticker.last);
    const bid1 = (book && book.bids && book.bids[0]) ? book.bids[0][0] : (ticker.bidPx || ticker.last);
    const filled = [];

    for (let i = this.state.openOrders.length - 1; i >= 0; i--) {
      const o = this.state.openOrders[i];
      if (o.instId !== instId) continue;

      // 超时自动撤单
      if (o.expireAt > 0 && now >= o.expireAt) {
        this.state.openOrders.splice(i, 1);
        this.addLog('INFO', `[超时撤单] ${o.instId} 限价单 @ ${o.limitPrice.toFixed(2)} 未成交已撤`);
        this._save();
        continue;
      }

      if (o.kind === 'open') {
        const hit = (o.direction === 'long' && (ticker.last <= o.limitPrice || ask1 <= o.limitPrice)) ||
                    (o.direction === 'short' && (ticker.last >= o.limitPrice || bid1 >= o.limitPrice));
        if (hit) {
          this.state.openOrders.splice(i, 1);
          try {
            const tr = this.openPosition({
              instId: o.instId,
              direction: o.direction,
              marginUsdt: Math.min(o.marginUsdt, this.state.usdt),
              leverage: o.leverage,
              price: o.limitPrice,
              slippageCost: 0,
              orderType: 'maker',
              source: o.source,
            });
            filled.push(tr);
          } catch (err) {
            this.addLog('WARN', `限价开仓触发但失败: ${err.message}`);
          }
        }
      } else if (o.kind === 'tp') {
        const pos = this.state.positions[`${o.instId}:${o.direction}`];
        if (!pos || pos.qty <= 1e-10) {
          this.state.openOrders.splice(i, 1);
          this._save();
          continue;
        }
        const hit = (o.direction === 'long' && (ticker.last >= o.limitPrice || bid1 >= o.limitPrice)) ||
                    (o.direction === 'short' && (ticker.last <= o.limitPrice || ask1 <= o.limitPrice));
        if (hit) {
          this.state.openOrders.splice(i, 1);
          try {
            const tr = this.closePosition({
              instId: o.instId,
              direction: o.direction,
              ratio: o.ratio,
              price: o.limitPrice,
              slippageCost: 0,
              orderType: 'maker',
              source: o.source,
            });
            filled.push(tr);
          } catch (err) {
            this.addLog('WARN', `限价止盈触发但失败: ${err.message}`);
          }
        }
      }
    }
    return filled;
  }

  openPosition({ instId, direction, marginUsdt, leverage = 1, price, slippageCost = 0, orderType = 'taker', source = '手动', tickers = {} }) {
    if (!instId) throw new Error('缺少标的 instId');
    if (direction !== 'long' && direction !== 'short') throw new Error('方向必须为 long 或 short');
    const px = Number(price);
    if (!Number.isFinite(px) || px <= 0) throw new Error('实盘买卖盘口尚未就绪');

    const isMaker = orderType === 'maker';
    const feeRate = isMaker ? MAKER_FEE_RATE : TAKER_FEE_RATE;
    const lev = Math.min(100, Math.max(1, Math.round(Number(leverage) || 1)));
    let margin = Number(marginUsdt);
    if (!Number.isFinite(margin) || margin <= 0) throw new Error('请输入有效的投入保证金 (USDT)');

    const notional = margin * lev;
    const fee = notional * feeRate;
    const totalNeed = margin + fee;
    if (totalNeed > this.state.usdt + 1e-6) {
      if (margin <= this.state.usdt + 1e-6) {
        margin = this.state.usdt / (1 + lev * feeRate);
      } else {
        throw new Error(`可用保证金不足（需要 ${totalNeed.toFixed(2)} U，可用 ${this.state.usdt.toFixed(2)} U）`);
      }
    }

    const finalNotional = margin * lev;
    const finalFee = finalNotional * feeRate;
    const slip = isMaker ? 0 : Math.max(0, Number(slippageCost) || 0);
    const qty = finalNotional / px;
    const key = `${instId}:${direction}`;
    const existing = this.state.positions[key];
    const now = Date.now();

    if (existing && existing.qty > 1e-10) {
      const totalQty = existing.qty + qty;
      const newAvg = (existing.qty * existing.avgEntry + qty * px) / totalQty;
      const newMargin = existing.margin + margin;
      const effectiveLev = (totalQty * newAvg) / newMargin;
      this.state.positions[key] = {
        instId,
        direction,
        qty: totalQty,
        avgEntry: newAvg,
        margin: newMargin,
        leverage: Number(effectiveLev.toFixed(1)),
        liqPrice: this._calcLiqPrice(direction, newAvg, effectiveLev),
        openFee: (existing.openFee || 0) + finalFee,
        fundingPaid: existing.fundingPaid || 0,
        slippageCost: (existing.slippageCost || 0) + slip,
        openedAt: existing.openedAt || now,
        lastFundingSlot: existing.lastFundingSlot || Math.floor(now / EIGHT_HOURS_MS),
      };
    } else {
      this.state.positions[key] = {
        instId,
        direction,
        qty,
        avgEntry: px,
        margin,
        leverage: lev,
        liqPrice: this._calcLiqPrice(direction, px, lev),
        openFee: finalFee,
        fundingPaid: 0,
        slippageCost: slip,
        openedAt: now,
        lastFundingSlot: Math.floor(now / EIGHT_HOURS_MS),
      };
    }

    this.state.usdt = Math.max(0, this.state.usdt - margin - finalFee);
    this.state.totalFeePaid += finalFee;
    this.state.totalSlippageCost += slip;
    this.state.tradeSeq = (this.state.tradeSeq || 0) + 1;

    const trade = {
      seq: this.state.tradeSeq,
      id: `T${now}${Math.floor(Math.random() * 1000)}`,
      ts: now,
      instId,
      action: direction === 'long' ? '开多' : '开空',
      direction,
      orderType: isMaker ? '限价Maker' : '市价Taker',
      feeRatePct: isMaker ? '0.02%' : '0.05%',
      leverage: lev,
      entryPrice: px,
      price: px,
      priceChangePct: 0,
      qty,
      margin,
      notional: finalNotional,
      fee: finalFee,
      totalFee: finalFee,
      slippage: slip,
      funding: 0,
      grossPnl: 0,
      pnl: -finalFee,
      roePct: 0,
      holdSec: 0,
      balanceAfter: this.state.usdt,
      equityAfter: this._estimateEquityNow(tickers),
      source,
    };
    this.state.trades.unshift(trade);
    if (this.state.trades.length > 1000) this.state.trades.length = 1000;
    this.addLog(
      'TRADE',
      `[#${trade.seq} ${source}] ${trade.action} ${instId} ${lev}x (${trade.orderType}) | 保证金 ${margin.toFixed(2)}U @ ${px.toFixed(2)} | 费 ${finalFee.toFixed(3)}U | 滑点 ${slip.toFixed(3)}U`
    );
    this._save();
    return trade;
  }

  closePosition({ instId, direction, ratio = 1, price, slippageCost = 0, orderType = 'taker', source = '手动平仓', tickers = {} }) {
    const key = `${instId}:${direction}`;
    const pos = this.state.positions[key];
    if (!pos || pos.qty <= 1e-10) {
      throw new Error(`当前无 ${instId} ${direction === 'long' ? '多单' : '空单'}持仓`);
    }
    const px = Number(price);
    if (!Number.isFinite(px) || px <= 0) throw new Error('实盘买卖盘口尚未就绪');

    const isMaker = orderType === 'maker';
    const feeRate = isMaker ? MAKER_FEE_RATE : TAKER_FEE_RATE;
    const closeRatio = Math.min(1, Math.max(0.01, Number(ratio) || 1));
    const closeQty = pos.qty * closeRatio;
    const releaseMargin = pos.margin * closeRatio;
    const shareOpenFee = (pos.openFee || 0) * closeRatio;
    const shareFunding = (pos.fundingPaid || 0) * closeRatio;
    const shareOpenSlip = (pos.slippageCost || 0) * closeRatio;
    const closeNotional = closeQty * px;
    const closeFee = closeNotional * feeRate;
    const closeSlip = isMaker ? 0 : Math.max(0, Number(slippageCost) || 0);

    const rawPnl = pos.direction === 'long'
      ? (px - pos.avgEntry) * closeQty
      : (pos.avgEntry - px) * closeQty;
    const priceChangePct = pos.direction === 'long'
      ? ((px - pos.avgEntry) / pos.avgEntry) * 100
      : ((pos.avgEntry - px) / pos.avgEntry) * 100;

    const isCross = (this.state.marginMode || 'cross') === 'cross';
    const rawReturn = releaseMargin + rawPnl - closeFee;
    const totalCapitalBefore = Math.max(releaseMargin, this.state.usdt + releaseMargin + shareOpenFee);
    let actualReturn = 0;
    if (isCross) {
      // 全仓模式下，亏损超出本笔保证金时从账户可用余额中动态扣减（最低至 0）
      const nextUsdt = Math.max(0, this.state.usdt + rawReturn);
      actualReturn = nextUsdt - this.state.usdt;
      this.state.usdt = nextUsdt;
    } else {
      actualReturn = Math.max(0, rawReturn);
      this.state.usdt += actualReturn;
    }
    const netPnl = (actualReturn - releaseMargin) - shareOpenFee - shareFunding;
    const capitalPct = totalCapitalBefore > 0 ? (netPnl / totalCapitalBefore) * 100 : 0;
    const now = Date.now();
    const holdSec = Math.max(0, Math.round((now - (pos.openedAt || now)) / 1000));

    if (closeRatio >= 0.999) {
      delete this.state.positions[key];
      // 平仓后清理该标的同方向止盈挂单
      this.cancelOrdersByFilter((o) => o.kind === 'tp' && o.instId === instId && o.direction === direction, true);
    } else {
      pos.qty -= closeQty;
      pos.margin -= releaseMargin;
      pos.openFee = Math.max(0, (pos.openFee || 0) - shareOpenFee);
      pos.fundingPaid = (pos.fundingPaid || 0) - shareFunding;
      pos.slippageCost = Math.max(0, (pos.slippageCost || 0) - shareOpenSlip);
    }

    this.state.totalFeePaid += closeFee;
    this.state.totalSlippageCost += closeSlip;
    this.state.realizedPnl += netPnl;
    this.state.tradeSeq = (this.state.tradeSeq || 0) + 1;

    const trade = {
      seq: this.state.tradeSeq,
      id: `T${now}${Math.floor(Math.random() * 1000)}`,
      ts: now,
      instId,
      action: pos.direction === 'long' ? '平多' : '平空',
      direction: pos.direction,
      orderType: isMaker ? '限价Maker' : '市价Taker',
      feeRatePct: isMaker ? '0.02%' : '0.05%',
      leverage: pos.leverage,
      entryPrice: pos.avgEntry,
      price: px,
      priceChangePct,
      qty: closeQty,
      margin: releaseMargin,
      notional: closeNotional,
      fee: closeFee,
      totalFee: shareOpenFee + closeFee,
      slippage: shareOpenSlip + closeSlip,
      funding: shareFunding,
      grossPnl: rawPnl,
      pnl: netPnl,
      roePct: capitalPct,
      holdSec,
      balanceAfter: this.state.usdt,
      equityAfter: this._estimateEquityNow(tickers),
      source,
    };
    this.state.trades.unshift(trade);
    if (this.state.trades.length > 1000) this.state.trades.length = 1000;
    const pnlStr = (netPnl >= 0 ? '+' : '') + netPnl.toFixed(3);
    this.addLog(
      source.includes('强平') ? 'WARN' : 'TRADE',
      `[#${trade.seq} ${source}] ${trade.action} ${instId} ${pos.leverage}x (${trade.orderType}) ${pos.avgEntry.toFixed(2)}->${px.toFixed(2)} | 净盈亏 ${pnlStr}U (总本金 ${capitalPct >= 0 ? '+' : ''}${capitalPct.toFixed(2)}%)`
    );
    this._save();
    return trade;
  }

  settleFunding(instId, ticker, fundingInfo) {
    if (!ticker || !ticker.last || !fundingInfo) return;
    const curSlot = Math.floor(Date.now() / EIGHT_HOURS_MS);
    const rate = Number(fundingInfo.rate);
    if (!Number.isFinite(rate)) return;

    for (const dir of ['long', 'short']) {
      const pos = this.state.positions[`${instId}:${dir}`];
      if (!pos || pos.qty <= 1e-10) continue;
      const lastSlot = pos.lastFundingSlot || Math.floor((pos.openedAt || Date.now()) / EIGHT_HOURS_MS);
      if (curSlot <= lastSlot) continue;

      const slots = Math.min(3, curSlot - lastSlot);
      const notional = pos.qty * ticker.last;
      const sign = dir === 'long' ? 1 : -1;
      const fundingCost = notional * rate * sign * slots;

      pos.lastFundingSlot = curSlot;
      pos.fundingPaid = (pos.fundingPaid || 0) + fundingCost;
      this.state.usdt = Math.max(0, this.state.usdt - fundingCost);
      this.state.totalFundingPaid += fundingCost;

      const act = fundingCost >= 0 ? `扣除 ${fundingCost.toFixed(3)}U` : `收取 ${Math.abs(fundingCost).toFixed(3)}U`;
      this.addLog('INFO', `[资金费率] ${instId} ${dir === 'long' ? '多单' : '空单'} (${(rate * 100).toFixed(4)}%) ${act}`);
      this._save();
    }
  }

  checkLiquidations(instId, ticker) {
    if (!ticker || !ticker.last) return;
    for (const dir of ['long', 'short']) {
      const pos = this.state.positions[`${instId}:${dir}`];
      if (!pos || pos.qty <= 1e-10) continue;
      const m = this._calcDynamicPositionMetrics(pos, ticker.last);
      pos.liqPrice = m.liqPrice;
      const hitLiq = m.marginRatioPct <= 100 ||
        (m.liqPrice > 0 && ((dir === 'long' && ticker.last <= m.liqPrice) || (dir === 'short' && ticker.last >= m.liqPrice)));
      if (hitLiq) {
        try {
          this.closePosition({
            instId,
            direction: dir,
            ratio: 1,
            price: ticker.last,
            slippageCost: 0,
            orderType: 'taker',
            source: m.isCross ? '系统强平(全仓MMR)' : '系统强平(逐仓MMR)',
          });
        } catch (_) {}
      }
    }
  }

  getSummary(tickers, books = {}) {
    const isCross = (this.state.marginMode || 'cross') === 'cross';
    let totalMarginUsed = 0;
    let totalNotional = 0;
    let grossUnrealizedPnl = 0;
    let netUnrealizedPnl = 0;
    let totalEstCloseFee = 0;
    const positionList = [];

    for (const pos of Object.values(this.state.positions)) {
      if (!pos || pos.qty <= 1e-10) continue;
      const book = books[pos.instId];
      const tk = tickers[pos.instId];
      let markPrice = tk ? tk.last : pos.avgEntry;
      if (pos.direction === 'long' && book && book.bids && book.bids[0]) markPrice = book.bids[0][0];
      if (pos.direction === 'short' && book && book.asks && book.asks[0]) markPrice = book.asks[0][0];

      const dyn = this._calcDynamicPositionMetrics(pos, markPrice);
      const notional = dyn.notional;
      const rawPnl = dyn.rawPnl;
      const estCloseFee = notional * MAKER_FEE_RATE; // 止盈按限价 Maker 0.02% 预估
      const openFee = pos.openFee || 0;
      const fundingPaid = pos.fundingPaid || 0;
      const minFloor = isCross ? -(dyn.effectiveMargin + openFee + fundingPaid) : -(pos.margin + openFee + fundingPaid);
      const netPnl = Math.max(minFloor, rawPnl - openFee - estCloseFee - fundingPaid);
      const totalCapitalBasis = Math.max(pos.margin, this.state.usdt + pos.margin + openFee);
      const capitalPct = totalCapitalBasis > 0 ? (netPnl / totalCapitalBasis) * 100 : 0;

      totalMarginUsed += pos.margin;
      totalNotional += notional;
      grossUnrealizedPnl += isCross ? rawPnl : Math.max(-pos.margin, rawPnl);
      netUnrealizedPnl += netPnl;
      totalEstCloseFee += estCloseFee;

      positionList.push({
        instId: pos.instId,
        direction: pos.direction,
        leverage: pos.leverage,
        marginMode: isCross ? 'cross' : 'isolated',
        qty: pos.qty,
        avgEntry: pos.avgEntry,
        markPrice,
        margin: pos.margin,
        effectiveMargin: dyn.effectiveMargin,
        marginRatioPct: dyn.marginRatioPct,
        notional,
        liqPrice: dyn.liqPrice,
        openFee,
        estCloseFee,
        fundingPaid,
        unrealizedPnl: netPnl,
        roePct: capitalPct,
        openedAt: pos.openedAt,
      });
    }

    const totalEquity = Math.max(0, this.state.usdt + totalMarginUsed + grossUnrealizedPnl - totalEstCloseFee);
    const totalReturn = totalEquity - this.state.initialUsdt;
    const totalReturnPct = this.state.initialUsdt > 0 ? (totalReturn / this.state.initialUsdt) * 100 : 0;
    const totalAllCosts = this.state.totalFeePaid + this.state.totalFundingPaid + this.state.totalSlippageCost;

    // 统计胜率（按已平仓单）
    const closedTrades = this.state.trades.filter((t) => t.action === '平多' || t.action === '平空');
    const winTrades = closedTrades.filter((t) => t.pnl > 0).length;

    return {
      initialUsdt: this.state.initialUsdt,
      usdt: this.state.usdt,
      marginMode: isCross ? 'cross' : 'isolated',
      totalMarginUsed,
      totalNotional,
      totalEquity,
      unrealizedPnl: netUnrealizedPnl,
      realizedPnl: this.state.realizedPnl,
      totalReturn,
      totalReturnPct,
      totalFeePaid: this.state.totalFeePaid,
      totalFundingPaid: this.state.totalFundingPaid,
      totalSlippageCost: this.state.totalSlippageCost,
      totalAllCosts,
      closedCount: closedTrades.length,
      winCount: winTrades,
      winRatePct: closedTrades.length > 0 ? (winTrades / closedTrades.length) * 100 : 0,
      positions: positionList,
      openOrders: this.state.openOrders,
      trades: this.state.trades.slice(0, 200),
      logs: this.state.logs.slice(0, 100),
    };
  }
}

module.exports = { PaperEngine, MAKER_FEE_RATE, TAKER_FEE_RATE };
