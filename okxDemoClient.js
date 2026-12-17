// 欧易官方模拟盘 V5 API 交易客户端（x-simulated-trading: 1，与实盘接口 100% 一致）
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const DEMO_CFG_FILE = path.join(DATA_DIR, 'okx_demo.json');
const OKX_HOST = 'https://www.okx.com';

class OkxDemoClient {
  constructor(feed = null) {
    this.feed = feed;
    this.config = this._loadConfig();
    this.marginMode = 'cross';
    this.acctLv = '1';
    this.posMode = 'net_mode';
    this.connected = false;
    this.lastSyncMs = 0;
    this.lastError = '';
    this.lastOrderError = '';
    this.lastOrderErrorTs = 0;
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
    this._clearedBeforeTs = Number(this.config.clearedBeforeTs) || 0;
    this._virtualCapInit = this.config.virtualCapInit !== undefined ? Number(this.config.virtualCapInit) : 14;
    this._virtualBaseEq = Number(this.config.virtualBaseEq) || 0;
    this._syncTimer = null;
    this._syncing = false;
  }

  _friendlyError(raw) {
    const msg = String(raw || '').trim();
    if (!msg) return '';
    if (/trading permission for the Crypto/i.test(msg)) {
      return `欧易拒单：当前 API Key 未开启「Crypto 加密货币」交易权限（仅支持黄金/白银 TradFi），请更换含 Crypto 权限的 API 或切回 XAU/XAG。（原报错：${msg}）`;
    }
    if (/trading permission/i.test(msg)) {
      return `欧易拒单：当前 API Key 缺少对应品种交易权限，请在欧易网页「API管理」中检查权限。（原报错：${msg}）`;
    }
    if (/APIKey does not exist|Invalid OK-ACCESS/i.test(msg)) {
      return `欧易 API 认证失败：请检查 API Key / Secret Key / Passphrase 是否填写正确。（原报错：${msg}）`;
    }
    return msg;
  }

  clearLastError() {
    this.lastOrderError = '';
    this.lastOrderErrorTs = 0;
  }

  async updateConfig({ apiKey, secretKey, passphrase, simulated } = {}) {
    if (typeof apiKey === 'string' && apiKey.trim()) this.config.apiKey = apiKey.trim();
    if (typeof secretKey === 'string' && secretKey.trim()) this.config.secretKey = secretKey.trim();
    if (typeof passphrase === 'string' && passphrase.trim()) this.config.passphrase = passphrase.trim();
    if (typeof simulated === 'boolean') this.config.simulated = simulated;
    this._saveConfig();
    this.lastError = '';
    this.lastOrderError = '';
    this.lastOrderErrorTs = 0;
    this.addLog('INFO', '[欧易API] 已更新 API 配置，正在测试连接...');
    await this.syncNow();
    if (this.lastError) {
      throw new Error(this._friendlyError(this.lastError));
    }
    return this.getSummary();
  }

  _saveConfig() {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      const toSave = {
        ...this.config,
        virtualCapInit: this._virtualCapInit,
        virtualBaseEq: this._virtualBaseEq,
        clearedBeforeTs: this._clearedBeforeTs,
      };
      fs.writeFileSync(DEMO_CFG_FILE, JSON.stringify(toSave, null, 2), 'utf8');
    } catch (_) {}
  }

  setVirtualCap(capUsdt = 14, resetBase = false) {
    const clean = Math.max(0, Number(capUsdt) || 0);
    const changed = clean !== this._virtualCapInit;
    this._virtualCapInit = clean;
    if (clean > 0 && (resetBase || changed || this._virtualBaseEq <= 0) && this.balance.totalEquity > 0) {
      this._virtualBaseEq = this.balance.totalEquity;
    }
    this._saveConfig();
    return this.getVirtualCapitalState();
  }

  resetVirtualLedger(capUsdt = 14) {
    const clean = Math.max(1, Number(capUsdt) || 14);
    this._virtualCapInit = clean;
    if (this.balance.totalEquity > 0) {
      this._virtualBaseEq = this.balance.totalEquity;
    }
    this._clearedBeforeTs = Date.now();
    this.trades = [];
    this._saveConfig();
    this.addLog('INFO', `[14U重置] 已重置为 ${clean.toFixed(2)} USDT 起始本金，并清空历史盈亏重新开始计算`);
    return this.getVirtualCapitalState();
  }

  getVirtualCapitalState() {
    const initCap = this._virtualCapInit;
    if (!initCap || initCap <= 0) {
      return { enabled: false, initCap: 0, virtualEquity: this.balance.totalEquity, virtualAvail: this.balance.usdt, delta: 0 };
    }
    const curEq = this.balance.totalEquity || 0;
    if (this._virtualBaseEq <= 0 && curEq > 0) this._virtualBaseEq = curEq;
    const delta = curEq > 0 && this._virtualBaseEq > 0 ? (curEq - this._virtualBaseEq) : 0;
    // 严格动态复利：初始 14U，赚 1U 变 15U，亏 1U 变 13U（绝不超过你自己的真实本金+盈亏）
    const virtualEquity = Math.max(0, initCap + delta);
    const usedMargin = this.positions.reduce((s, p) => s + (p.margin || 0), 0);
    const virtualAvail = Math.max(0, virtualEquity - usedMargin);
    return {
      enabled: true,
      initCap,
      baseEq: this._virtualBaseEq,
      delta,
      virtualEquity,
      virtualAvail,
    };
  }

  clearTrades() {
    this._clearedBeforeTs = Date.now();
    this.trades = [];
    this._saveConfig();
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

  _metaOf(instId) {
    if (this.feed && typeof this.feed.getInstrumentMeta === 'function') {
      return this.feed.getInstrumentMeta(instId);
    }
    return { instId: instId || 'XAU-USDT-SWAP', ctVal: instId === 'XAU-USDT-SWAP' ? 0.001 : 1, decimals: instId === 'XAU-USDT-SWAP' ? 1 : 2, maxMktSz: 20000 };
  }

  async syncNow() {
    if (this._syncing) return;
    this._syncing = true;
    try {
      const [balArr, cfgArr, posArr, ordArr, fillArr] = await Promise.all([
        this._req('GET', '/api/v5/account/balance?ccy=USDT'),
        this._req('GET', '/api/v5/account/config'),
        this._req('GET', '/api/v5/account/positions?instType=SWAP'),
        this._req('GET', '/api/v5/trade/orders-pending?instType=SWAP'),
        this._req('GET', '/api/v5/trade/fills?instType=SWAP&limit=50'),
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
          const meta = this._metaOf(p.instId);
          const dir = p.posSide === 'short' || (p.posSide === 'net' && rawPos < 0) ? 'short' : 'long';
          const qty = Math.abs(rawPos) * meta.ctVal;
          const margin = Number(p.margin) || Number(p.imr) || 0;
          const upl = Number(p.upl) || 0;
          const markPrice = Number(p.markPx) || Number(p.last) || Number(p.avgPx) || 0;
          const notional = Number(p.notionalUsd) || qty * markPrice;
          const openFee = Math.abs(Number(p.fee) || 0);
          const fundingPaid = -(Number(p.fundingFee) || 0);
          const estCloseFee = notional * 0.0002; // 预估限价平仓 Maker 0.02% 费
          const netPnl = upl - openFee - estCloseFee - fundingPaid;

          // 若启用了小资金模式（如 14U），严格按虚拟实时权益（赚到15U就是15U，亏到13U就是13U）重算动态保证金、强平价与保证金率！
          const vc = this.getVirtualCapitalState();
          const eqBasis = vc.enabled ? Math.max(0.1, vc.virtualEquity) : Math.max(1, this.balance.totalEquity || margin);
          let effectiveMargin = p.mgnMode === 'isolated' ? margin : (margin + this.balance.usdt);
          let marginRatioPct = (Number(p.mgnRatio) || 0) * 100;
          let liqPrice = Number(p.liqPx) || 0;
          if (vc.enabled) {
            const mmrPlusFee = 0.004 + 0.0005; // 欧易官方第1档 MMR 0.4% + 强平吃单 0.05%
            const maintMargin = Math.max(1e-6, notional * mmrPlusFee);
            effectiveMargin = p.mgnMode === 'isolated' ? Math.min(margin, vc.virtualEquity) : vc.virtualEquity;
            marginRatioPct = ((effectiveMargin + upl - fundingPaid) / maintMargin) * 100;
            const entryPx = Number(p.avgPx) || markPrice;
            if (qty > 0) {
              if (dir === 'long') {
                liqPrice = Math.max(0, (entryPx * qty - effectiveMargin + fundingPaid) / (qty * (1 - mmrPlusFee)));
              } else {
                liqPrice = Math.max(0, (entryPx * qty + effectiveMargin - fundingPaid) / (qty * (1 + mmrPlusFee)));
              }
            }
          }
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
            effectiveMargin,
            marginRatioPct,
            notional,
            liqPrice,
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
        const instMeta = this._metaOf(o.instId);
        const isReduce = o.reduceOnly === 'true' || meta.kind === 'tp';
        const dir = meta.direction || (o.posSide === 'short' || (o.posSide === 'net' && (isReduce ? o.side === 'buy' : o.side === 'sell')) ? 'short' : 'long');
        return {
          id: o.ordId,
          instId: o.instId,
          kind: isReduce ? 'tp' : 'open',
          direction: dir,
          limitPrice: Number(o.px) || 0,
          marginUsdt: (Number(o.sz) * instMeta.ctVal * (Number(o.px) || 0)) / Math.max(1, Number(o.lever) || 1),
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

      // 按 ordId 合并欧易同一笔订单被拆分的零碎撮合成交回执（防止 1 笔平仓显示成 20 条记录）
      const filteredFills = (fillArr || []).filter((f) => (Number(f.ts) || 0) > this._clearedBeforeTs);
      const groupedMap = new Map();
      for (const f of filteredFills) {
        const key = f.ordId || `${f.ts}_${f.side}`;
        const fee = Math.abs(Number(f.fee) || 0);
        const fillPx = Number(f.fillPx) || 0;
        const fillSz = Number(f.fillSz) || 0;
        const instMeta = this._metaOf(f.instId);
        const qty = fillSz * instMeta.ctVal;
        const pnl = Number(f.fillPnl) || 0;
        if (!groupedMap.has(key)) {
          groupedMap.set(key, {
            id: key,
            ts: Number(f.ts) || Date.now(),
            instId: f.instId,
            side: f.side,
            execType: f.execType,
            qty: 0,
            notional: 0,
            fee: 0,
            grossPnl: 0,
          });
        }
        const g = groupedMap.get(key);
        g.qty += qty;
        g.notional += qty * fillPx;
        g.fee += fee;
        g.grossPnl += pnl;
        if ((Number(f.ts) || 0) > g.ts) g.ts = Number(f.ts);
      }
      const mergedList = Array.from(groupedMap.values());
      const vcForTrades = this.getVirtualCapitalState();
      const tradeEqBasis = vcForTrades.enabled
        ? Math.max(0.1, vcForTrades.virtualEquity)
        : Math.max(1, this.balance.totalEquity);
      this.trades = mergedList.map((g, idx) => {
        const avgPx = g.qty > 0 ? g.notional / g.qty : 0;
        const isBuy = g.side === 'buy';
        const isClose = Math.abs(g.grossPnl) > 1e-8;
        const netPnl = g.grossPnl - g.fee;
        const roePct = isClose ? (netPnl / tradeEqBasis) * 100 : 0;
        return {
          seq: mergedList.length - idx,
          id: g.id,
          ts: g.ts,
          instId: g.instId,
          action: isBuy ? (isClose ? '平空' : '开多') : (isClose ? '平多' : '开空'),
          direction: isBuy ? 'long' : 'short',
          orderType: g.execType === 'M' ? '限价Maker' : '市价Taker',
          feeRatePct: g.execType === 'M' ? '0.02%' : '0.05%',
          leverage: 0,
          entryPrice: avgPx,
          price: avgPx,
          priceChangePct: 0,
          qty: g.qty,
          margin: 0,
          notional: g.notional,
          fee: g.fee,
          totalFee: g.fee,
          slippage: 0,
          funding: 0,
          grossPnl: g.grossPnl,
          pnl: netPnl,
          roePct,
          holdSec: 0,
          equityAfter: vcForTrades.enabled ? vcForTrades.virtualEquity : this.balance.totalEquity,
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
    const instMeta = this._metaOf(instId);
    const maxLev = Math.min(this.config.simulated !== false ? 50 : 100, instMeta.maxLever || 50);
    const lev = Math.min(maxLev, Math.max(1, Math.round(Number(leverage) || 20)));
    if (Number(leverage) > maxLev) {
      this.addLog('WARN', `[欧易模拟盘] ${instId} 当前最高支持 ${maxLev}x，已自动降为 ${lev}x 下单`);
    }
    const mgnMode = this.marginMode;
    const posSide = this.posMode === 'long_short_mode' ? direction : undefined;

    await this._req('POST', '/api/v5/account/set-leverage', {
      instId,
      lever: String(lev),
      mgnMode,
      ...(posSide && mgnMode === 'isolated' ? { posSide } : {}),
    });

    const refPx = Number(limitPrice) || (ticker && ticker.last) || (this.feed && this.feed.tickers[instId]?.last) || 0;
    if (!refPx || refPx <= 0) throw new Error(`尚未获取到 ${instId} 最新行情价格`);
    const notional = (Number(marginUsdt) || 10) * lev;
    const oneContractUsd = refPx * instMeta.ctVal;
    const rawSz = (notional / oneContractUsd) * 0.96;
    if (rawSz < 1) {
      throw new Error(`保证金不足开 1 张 ${instId}（1张名义价值约 ${oneContractUsd.toFixed(2)}U，当前仓位仅 ${notional.toFixed(2)}U）`);
    }
    let sz = Math.max(1, Math.floor(rawSz));
    try {
      const ms = await this._req('GET', `/api/v5/account/max-size?instId=${encodeURIComponent(instId)}&tdMode=${mgnMode}`);
      const maxAllow = Number(direction === 'long' ? ms?.[0]?.maxBuy : ms?.[0]?.maxSell) || 0;
      if (maxAllow > 0 && sz > maxAllow) sz = Math.max(1, Math.floor(maxAllow * 0.98));
    } catch (_) {}
    const maxMkt = instMeta.maxMktSz || 20000;
    if (orderType !== 'limit' && sz > maxMkt) {
      sz = maxMkt;
    }
    const body = {
      instId,
      tdMode: mgnMode,
      side: direction === 'long' ? 'buy' : 'sell',
      ordType: orderType === 'limit' ? 'limit' : 'market',
      sz: String(sz),
    };
    if (posSide) body.posSide = posSide;
    if (orderType === 'limit') body.px = Number(refPx).toFixed(instMeta.decimals);

    const data = await this._req('POST', '/api/v5/trade/order', body);
    const ordId = data && data[0] ? data[0].ordId : '';
    this.lastOrderError = '';
    this.lastOrderErrorTs = 0;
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
        this.lastOrderError = this._friendlyError(err.message);
        this.lastOrderErrorTs = Date.now();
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
          const instMeta = this._metaOf(instId);
          const body = {
            instId,
            tdMode: pos.marginMode || this.marginMode,
            side: direction === 'long' ? 'sell' : 'buy',
            ordType: 'limit',
            px: Number(limitPrice).toFixed(instMeta.decimals),
            sz: String(pos.contracts),
            reduceOnly: true,
          };
          if (this.posMode === 'long_short_mode') body.posSide = direction;
          const data = await this._req('POST', '/api/v5/trade/order', body);
          const ordId = data && data[0] ? data[0].ordId : '';
          if (ordId) this._orderMeta[ordId] = { kind: 'tp', direction, expireAt: 0, source };
          this.addLog('INFO', `[欧易模拟盘·${source}] 已挂限价止盈 @ ${Number(limitPrice).toFixed(instMeta.decimals)} (${pos.contracts}张)`);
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
        this.lastOrderError = this._friendlyError(err.message);
        this.lastOrderErrorTs = Date.now();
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
          this.lastOrderError = this._friendlyError(err.message);
          this.lastOrderErrorTs = Date.now();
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
    const closedTrades = this.trades.filter((t) => t.action === '平多' || t.action === '平空');
    const winTrades = closedTrades.filter((t) => t.pnl > 0).length;
    const rawKey = this.config.apiKey || '';
    const maskedApiKey = rawKey.length >= 8 ? `${rawKey.slice(0, 4)}****${rawKey.slice(-4)}` : (rawKey ? '****' : '');
    return {
      initialUsdt: 5000,
      usdt: this.balance.usdt,
      virtualCap: this.getVirtualCapitalState(),
      marginMode: this.marginMode,
      acctLv: this.acctLv,
      posMode: this.posMode,
      demoConnected: this.connected,
      hasApiKey: Boolean(this.config.apiKey && this.config.secretKey && this.config.passphrase),
      maskedApiKey,
      demoError: this.lastError ? this._friendlyError(this.lastError) : '',
      lastOrderError: this.lastOrderError || '',
      lastOrderErrorTs: this.lastOrderErrorTs || 0,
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
      closedCount: closedTrades.length,
      winCount: winTrades,
      winRatePct: closedTrades.length > 0 ? (winTrades / closedTrades.length) * 100 : 0,
      positions: this.positions,
      openOrders: this.openOrders,
      trades: this.trades,
      logs: this.logs,
    };
  }
}

module.exports = { OkxDemoClient };
