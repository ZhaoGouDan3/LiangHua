// 欧易官方模拟盘 V5 API 交易客户端（x-simulated-trading: 1，与实盘接口 100% 一致）
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const DEMO_CFG_FILE = path.join(DATA_DIR, 'okx_demo.json');
const OKX_HOST = 'https://www.okx.com';
const XAU_CT_VAL = 0.001; // XAU-USDT-SWAP 官方合约面值: 0.001 XAU / 张

class OkxDemoClient {
  constructor() {
    this.config = this._loadConfig();
    this.marginMode = 'cross';
    this.acctLv = '1';
    this.posMode = 'net_mode';
    this.connected = false;
    this.lastSyncMs = 0;
    this.lastError = '';
    this.balance = {
      usdt: 0,
      totalEquity: 0,
      totalMarginUsed: 0,
      unrealizedPnl: 0,
    };
    this.positions = [];
    this.openOrders = [];
    this.trades = [];
    this.logs = [];
    this.state = { usdt: 0, positions: {}, openOrders: [] };
    this._orderMeta = {}; // ordId -> { expireAt, source, kind, direction }
    this._orderBusy = false;
    this._clearedBeforeTs = 0;
    this._syncTimer = null;
    this._syncing = false;
  }

  clearTrades() {
    this._clearedBeforeTs = Date.now();
    this.trades = [];
    this.addLog('INFO', '[欧易模拟盘] 已清空当前视图的历史交易详单（仅保留此后新成交记录）');
  }

  _loadConfig() {
    const defaults = {
      apiKey: process.env.OKX_API_KEY || '',
      secretKey: process.env.OKX_SECRET_KEY || '',
      passphrase: process.env.OKX_PASSPHRASE || '',
      simulated: true,
    };
    try {
      if (fs.existsSync(DEMO_CFG_FILE)) {
        const raw = JSON.parse(fs.readFileSync(DEMO_CFG_FILE, 'utf8'));
        return { ...defaults, ...raw };
      }
    } catch (_) {}
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(DEMO_CFG_FILE, JSON.stringify(defaults, null, 2), 'utf8');
    } catch (_) {}
    return defaults;
  }

  addLog(level, message) {
    this.logs.unshift({ ts: Date.now(), level, message });
    if (this.logs.length > 200) this.logs.length = 200;
  }

  async _req(method, reqPath, bodyObj = null) {
    const { apiKey, secretKey, passphrase, simulated } = this.config;
    const ts = new Date().toISOString();
    const body = bodyObj ? JSON.stringify(bodyObj) : '';
    const sign = crypto.createHmac('sha256', secretKey).update(ts + method + reqPath + body).digest('base64');
    const headers = {
      'OK-ACCESS-KEY': apiKey,
      'OK-ACCESS-SIGN': sign,
      'OK-ACCESS-TIMESTAMP': ts,
      'OK-ACCESS-PASSPHRASE': passphrase,
      'Content-Type': 'application/json',
    };
    if (simulated !== false) headers['x-simulated-trading'] = '1';

    const res = await fetch(OKX_HOST + reqPath, {
      method,
      headers,
      body: body || undefined,
      signal: AbortSignal.timeout(10000),
    });
    const json = await res.json();
    if (!json || json.code !== '0') {
      const firstErr = json && json.data && json.data[0] && json.data[0].sMsg;
      throw new Error(firstErr || (json && json.msg) || `OKX HTTP ${res.status}`);
    }
    return json.data || [];
  }

  startSync() {
    this.stopSync();
    this.syncNow().catch(() => {});
    this._syncTimer = setInterval(() => {
      this.syncNow().catch(() => {});
    }, 2500);
  }

  stopSync() {
    if (this._syncTimer) {
      clearInterval(this._syncTimer);
      this._syncTimer = null;
    }
  }

  async syncNow() {
    if (this._syncing) return;
    this._syncing = true;
    try {
      const [balArr, cfgArr, posArr, ordArr, fillArr] = await Promise.all([
        this._req('GET', '/api/v5/account/balance?ccy=USDT'),
        this._req('GET', '/api/v5/account/config'),
        this._req('GET', '/api/v5/account/positions?instId=XAU-USDT-SWAP'),
        this._req('GET', '/api/v5/trade/orders-pending?instId=XAU-USDT-SWAP'),
        this._req('GET', '/api/v5/trade/fills?instId=XAU-USDT-SWAP&limit=50'),
      ]);

      if (cfgArr && cfgArr[0]) {
        this.acctLv = String(cfgArr[0].acctLv || '1');
        this.posMode = String(cfgArr[0].posMode || 'net_mode');
      }

      const detail = balArr && balArr[0] && balArr[0].details && balArr[0].details[0];
      if (detail) {
        this.balance = {
          usdt: Number(detail.availBal) || 0,
          totalEquity: Number(detail.eq) || Number(detail.cashBal) || 0,
          totalMarginUsed: Number(detail.imr) || Number(detail.frozenBal) || 0,
          unrealizedPnl: Number(detail.upl) || 0,
        };
      }

      this.positions = (posArr || [])
        .filter((p) => Math.abs(Number(p.pos)) > 0)
        .map((p) => {
          const rawPos = Number(p.pos) || 0;
          const dir = p.posSide === 'short' || (p.posSide === 'net' && rawPos < 0) ? 'short' : 'long';
          const qty = Math.abs(rawPos) * XAU_CT_VAL;
          const margin = Number(p.margin) || Number(p.imr) || 0;
          const upl = Number(p.upl) || 0;
          const markPrice = Number(p.markPx) || Number(p.last) || Number(p.avgPx) || 0;
          const notional = Number(p.notionalUsd) || qty * markPrice;
          // 欧易 V5 持仓接口返回累计 fee(通常为负数表示已扣) 与 fundingFee(负为支出、正为收取)
          const openFee = Math.abs(Number(p.fee) || 0);
          const fundingPaid = -(Number(p.fundingFee) || 0);
          const estCloseFee = notional * 0.0002; // 预估限价平仓 Maker 0.02% 费
          const netPnl = upl - openFee - estCloseFee - fundingPaid;
          const eqBasis = Math.max(1, this.balance.totalEquity || margin);
          return {
            instId: p.instId,
            direction: dir,
            posSide: p.posSide,
            leverage: Number(p.lever) || 1,
            marginMode: p.mgnMode === 'isolated' ? 'isolated' : 'cross',
            qty,
            contracts: Math.abs(rawPos),
            avgEntry: Number(p.avgPx) || 0,
            markPrice,
            margin,
            effectiveMargin: p.mgnMode === 'isolated' ? margin : (margin + this.balance.usdt),
            marginRatioPct: (Number(p.mgnRatio) || 0) * 100,
            notional,
            liqPrice: Number(p.liqPx) || 0,
            openFee,
            estCloseFee,
            fundingPaid,
            unrealizedPnl: netPnl,
            roePct: (netPnl / eqBasis) * 100,
            openedAt: Number(p.cTime) || Date.now(),
          };
        });

      this.openOrders = (ordArr || []).map((o) => {
        const meta = this._orderMeta[o.ordId] || {};
        const isReduce = o.reduceOnly === 'true' || meta.kind === 'tp';
        const dir = meta.direction || (o.posSide === 'short' || (o.posSide === 'net' && (isReduce ? o.side === 'buy' : o.side === 'sell')) ? 'short' : 'long');
        return {
          id: o.ordId,
          instId: o.instId,
          kind: isReduce ? 'tp' : 'open',
          direction: dir,
          limitPrice: Number(o.px) || 0,
          marginUsdt: (Number(o.sz) * XAU_CT_VAL * (Number(o.px) || 0)) / Math.max(1, Number(o.lever) || 1),
          leverage: Number(o.lever) || 1,
          createdAt: Number(o.cTime) || Date.now(),
          expireAt: meta.expireAt || 0,
          source: meta.source || '欧易官方模拟盘',
        };
      });

      // 自动撤销已超时的策略限价开仓单
      const now = Date.now();
      for (const o of this.openOrders) {
        if (o.kind === 'open' && o.expireAt > 0 && now >= o.expireAt) {
          this.cancelOrder(o.id, o.instId).catch(() => {});
        }
      }

      // 同步 StrategyRunner / AiAdvisor 兼容的 state 视图
      const posMap = {};
      for (const p of this.positions) {
        posMap[`${p.instId}:${p.direction}`] = p;
      }
      this.state = {
        usdt: this.balance.usdt,
        positions: posMap,
        openOrders: this.openOrders,
      };

      const filteredFills = (fillArr || []).filter((f) => (Number(f.ts) || 0) > this._clearedBeforeTs);
      this.trades = filteredFills.map((f, idx) => {
        const fee = Math.abs(Number(f.fee) || 0);
        const fillPx = Number(f.fillPx) || 0;
        const fillSz = Number(f.fillSz) || 0;
        const qty = fillSz * XAU_CT_VAL;
        const notional = qty * fillPx;
        const pnl = Number(f.fillPnl) || 0;
        const isBuy = f.side === 'buy';
        const isClose = Math.abs(pnl) > 1e-8;
        return {
          seq: filteredFills.length - idx,
          id: f.tradeId || f.ordId,
          ts: Number(f.ts) || Date.now(),
          instId: f.instId,
          action: isBuy ? (isClose ? '平空' : '开多') : (isClose ? '平多' : '开空'),
          direction: isBuy ? 'long' : 'short',
          orderType: f.execType === 'M' ? '限价Maker' : '市价Taker',
          feeRatePct: f.execType === 'M' ? '0.02%' : '0.05%',
          leverage: 0,
          entryPrice: fillPx,
          price: fillPx,
          priceChangePct: 0,
          qty,
          margin: 0,
          notional,
          fee,
          totalFee: fee,
          slippage: 0,
          funding: 0,
          grossPnl: pnl,
          pnl: pnl - fee,
          roePct: 0,
          holdSec: 0,
          equityAfter: this.balance.totalEquity,
          source: '欧易官方模拟盘',
        };
      });

      this.connected = true;
      this.lastSyncMs = Date.now();
      this.lastError = '';
    } catch (err) {
      this.lastError = err.message || String(err);
    } finally {
      this._syncing = false;
    }
  }

  async setMarginMode(mode) {
    this.marginMode = mode === 'isolated' ? 'isolated' : 'cross';
    this.addLog('INFO', `[欧易模拟盘] 下单保证金模式已设为: ${this.marginMode === 'cross' ? '全仓(Cross)' : '逐仓(Isolated)'}`);
    return this.marginMode;
  }

  async placeOrder({ instId = 'XAU-USDT-SWAP', direction, orderType = 'limit', limitPrice, marginUsdt, leverage = 20, ticker }) {
    if (this.acctLv === '1') {
      throw new Error('请先在欧易网页/App 模拟盘里将「账户模式」从简单模式切换为「单币种保证金模式」，即可开启合约下单');
    }
    const maxLev = this.config.simulated !== false ? 50 : 100;
    const lev = Math.min(maxLev, Math.max(1, Math.round(Number(leverage) || 20)));
    if (Number(leverage) > maxLev) {
      this.addLog('WARN', `[欧易模拟盘] 官方模拟盘最高支持 ${maxLev}x，已自动降为 ${lev}x 下单`);
    }
    const mgnMode = this.marginMode;
    const posSide = this.posMode === 'long_short_mode' ? direction : undefined;

    await this._req('POST', '/api/v5/account/set-leverage', {
      instId,
      lever: String(lev),
      mgnMode,
      ...(posSide && mgnMode === 'isolated' ? { posSide } : {}),
    });

    const refPx = Number(limitPrice) || (ticker && ticker.last) || 3700;
    const notional = (Number(marginUsdt) || 10) * lev;
    let sz = Math.max(1, Math.floor((notional / (refPx * XAU_CT_VAL)) * 0.96));
    try {
      const ms = await this._req('GET', `/api/v5/account/max-size?instId=${encodeURIComponent(instId)}&tdMode=${mgnMode}`);
      const maxAllow = Number(direction === 'long' ? ms?.[0]?.maxBuy : ms?.[0]?.maxSell) || 0;
      if (maxAllow > 0 && sz > maxAllow) sz = Math.max(1, Math.floor(maxAllow * 0.98));
    } catch (_) {}
    // 欧易 XAU-USDT-SWAP 官方单笔市价单硬上限 maxMktSz = 20,000 张，超出会被拒单
    if (orderType !== 'limit' && sz > 20000) {
      sz = 20000;
    }
    const body = {
      instId,
      tdMode: mgnMode,
      side: direction === 'long' ? 'buy' : 'sell',
      ordType: orderType === 'limit' ? 'limit' : 'market',
      sz: String(sz),
    };
    if (posSide) body.posSide = posSide;
    if (orderType === 'limit') body.px = Number(refPx).toFixed(1);

    const data = await this._req('POST', '/api/v5/trade/order', body);
    const ordId = data && data[0] ? data[0].ordId : '';
    this.addLog('TRADE', `[欧易模拟盘] 已提交${orderType === 'limit' ? '限价' : '市价'}${direction === 'long' ? '开多' : '开空'} ${instId} ${sz}张 (${lev}x) ordId=${ordId}`);
    await this.syncNow();
    return { ordId, sz, price: refPx, action: direction === 'long' ? '开多' : '开空' };
  }

  calcDynamicMargin(marginPct, leverage = 20, orderType = 'maker') {
    const pct = Math.min(100, Math.max(1, Number(marginPct) || 100)) / 100;
    const lev = Math.min(100, Math.max(1, Number(leverage) || 1));
    const feeRate = orderType === 'maker' ? 0.0002 : 0.0005;
    const avail = Math.max(0, this.balance.usdt);
    const maxSafeMargin = avail / (1 + lev * feeRate + 1e-6);
    return Math.min(maxSafeMargin, avail * pct);
  }

  // 兼容 StrategyRunner 市价秒成开仓（内部异步提交到欧易 V5 模拟盘并带防重锁）
  openPosition({ instId = 'XAU-USDT-SWAP', direction, marginUsdt = 0, leverage = 20, price = 0, source = '策略市价开仓' }) {
    if (this._orderBusy) return null;
    this._orderBusy = true;
    (async () => {
      try {
        await this.placeOrder({
          instId,
          direction,
          orderType: 'market',
          limitPrice: price,
          marginUsdt,
          leverage,
        });
        this.addLog('TRADE', `[欧易模拟盘·${source}] 市价秒成${direction === 'long' ? '开多' : '开空'} ${instId} (${leverage}x)`);
        await this.syncNow();
      } catch (err) {
        this.addLog('WARN', `[欧易模拟盘市价开仓失败] ${err.message}`);
      } finally {
        this._orderBusy = false;
      }
    })();
    return { action: direction === 'long' ? '开多' : '开空', price };
  }

  // 兼容 StrategyRunner 同步调用接口（内部异步提交到欧易 V5 模拟盘并带防重锁）
  placeLimitOrder({ instId = 'XAU-USDT-SWAP', kind = 'open', direction, limitPrice, marginUsdt = 0, leverage = 20, ttlSec = 0, source = '策略限价' }) {
    if (this._orderBusy) return null;
    this._orderBusy = true;
    (async () => {
      try {
        if (kind === 'tp') {
          const pos = this.positions.find((p) => p.instId === instId && p.direction === direction);
          if (!pos || !pos.contracts) return;
          const body = {
            instId,
            tdMode: pos.marginMode || this.marginMode,
            side: direction === 'long' ? 'sell' : 'buy',
            ordType: 'limit',
            px: Number(limitPrice).toFixed(1),
            sz: String(pos.contracts),
            reduceOnly: true,
          };
          if (this.posMode === 'long_short_mode') body.posSide = direction;
          const data = await this._req('POST', '/api/v5/trade/order', body);
          const ordId = data && data[0] ? data[0].ordId : '';
          if (ordId) this._orderMeta[ordId] = { kind: 'tp', direction, expireAt: 0, source };
          this.addLog('INFO', `[欧易模拟盘·${source}] 已挂限价止盈 @ ${Number(limitPrice).toFixed(1)} (${pos.contracts}张)`);
        } else {
          const res = await this.placeOrder({
            instId,
            direction,
            orderType: 'limit',
            limitPrice,
            marginUsdt,
            leverage,
          });
          if (res && res.ordId) {
            this._orderMeta[res.ordId] = {
              kind: 'open',
              direction,
              expireAt: ttlSec > 0 ? Date.now() + ttlSec * 1000 : 0,
              source,
            };
          }
        }
        await this.syncNow();
      } catch (err) {
        this.addLog('WARN', `[欧易模拟盘下单失败] ${err.message}`);
      } finally {
        this._orderBusy = false;
      }
    })();
    return { id: 'pending', limitPrice };
  }

  cancelOrdersByFilter(predicate) {
    const targets = this.openOrders.filter((o) => {
      try { return predicate(o); } catch (_) { return false; }
    });
    for (const o of targets) {
      this.cancelOrder(o.id, o.instId).catch(() => {});
    }
  }

  async cancelOrder(orderId, instId = 'XAU-USDT-SWAP') {
    await this._req('POST', '/api/v5/trade/cancel-order', { instId, ordId: String(orderId) });
    delete this._orderMeta[orderId];
    this.addLog('INFO', `[欧易模拟盘] 已撤单 ordId=${orderId}`);
    await this.syncNow();
    return true;
  }

  closePosition({ instId = 'XAU-USDT-SWAP', direction, price = 0, source = '策略平仓' }) {
    const pos = this.positions.find((p) => p.instId === instId && p.direction === direction);
    const estPx = price || (pos ? pos.markPrice : 0);
    const estPnl = pos ? pos.unrealizedPnl : 0;
    if (!this._orderBusy) {
      this._orderBusy = true;
      (async () => {
        try {
          await this._closePositionRemote({ instId, direction, source });
        } catch (err) {
          this.addLog('WARN', `[欧易模拟盘平仓失败] ${err.message}`);
        } finally {
          this._orderBusy = false;
        }
      })();
    }
    return { action: direction === 'long' ? '平多' : '平空', price: estPx, pnl: estPnl };
  }

  async _closePositionRemote({ instId = 'XAU-USDT-SWAP', direction, source = '手动平仓' }) {
    if (this.acctLv === '1') {
      throw new Error('请先在欧易模拟盘升级为「合约模式」');
    }
    const pos = this.positions.find((p) => p.instId === instId && p.direction === direction);
    const mgnMode = pos ? pos.marginMode : this.marginMode;
    const body = { instId, mgnMode, autoCxl: true };
    if (this.posMode === 'long_short_mode') body.posSide = direction;
    await this._req('POST', '/api/v5/trade/close-position', body);
    this.addLog('TRADE', `[欧易模拟盘·${source}] 已市价全平 ${instId} ${direction === 'long' ? '多单' : '空单'}`);
    await this.syncNow();
    return { action: direction === 'long' ? '平多' : '平空', price: pos ? pos.markPrice : 0, pnl: pos ? pos.unrealizedPnl : 0 };
  }

  getSummary() {
    const totalFeePaid = this.trades.reduce((s, t) => s + (t.fee || 0), 0);
    const realizedPnl = this.trades.reduce((s, t) => s + (t.pnl || 0), 0);
    return {
      initialUsdt: 5000,
      usdt: this.balance.usdt,
      marginMode: this.marginMode,
      acctLv: this.acctLv,
      posMode: this.posMode,
      demoConnected: this.connected,
      demoError: this.lastError,
      totalMarginUsed: this.balance.totalMarginUsed,
      totalNotional: this.positions.reduce((s, p) => s + (p.notional || 0), 0),
      totalEquity: this.balance.totalEquity,
      unrealizedPnl: this.balance.unrealizedPnl,
      realizedPnl,
      totalReturn: this.balance.totalEquity - 5000,
      totalReturnPct: ((this.balance.totalEquity - 5000) / 5000) * 100,
      totalFeePaid,
      totalFundingPaid: 0,
      totalSlippageCost: 0,
      totalAllCosts: totalFeePaid,
      closedCount: this.trades.filter((t) => t.action === '平多' || t.action === '平空').length,
      winCount: this.trades.filter((t) => (t.action === '平多' || t.action === '平空') && t.pnl > 0).length,
      winRatePct: 0,
      positions: this.positions,
      openOrders: this.openOrders,
      trades: this.trades,
      logs: this.logs,
    };
  }
}

module.exports = { OkxDemoClient };
