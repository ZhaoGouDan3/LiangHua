// OKX 实盘全品种 USDT 永续合约行情服务（支持全量 200+ 合约元数据、实时切换、5档盘口、逐笔成交、K线、资金费率）
const OKX_REST = 'https://www.okx.com';
const OKX_WS = 'wss://ws.okx.com:8443/ws/v5/public';

const CN_NAMES = {
  XAU: '现货黄金', XAG: '现货白银', PAXG: '黄金代币',
  BTC: '比特币', ETH: '以太坊', SOL: '索拉纳', BNB: '币安币',
  XRP: '瑞波币', DOGE: '狗狗币', ADA: '艾达币', LTC: '莱特币',
  SUI: 'SUI', PEPE: 'PEPE', TRUMP: 'TRUMP', LINK: 'Chainlink',
  AVAX: '雪崩', TON: 'TON', DOT: '波卡', UNI: 'Uniswap',
  AAVE: 'AAVE', OKB: 'OKB', BCH: '比特现金', TRX: '波场',
  OP: 'Optimism', ARB: 'Arbitrum', WIF: 'WIF', APT: 'Aptos',
  NEAR: 'NEAR', ORDI: 'ORDI', FIL: 'Filecoin', ATOM: 'Cosmos',
  SHIB: '柴犬币', ETC: '以太经典', HYPE: 'Hyperliquid',
};

const PINNED_ORDER = [
  'XAU-USDT-SWAP', 'XAG-USDT-SWAP', 'BTC-USDT-SWAP', 'ETH-USDT-SWAP',
  'SOL-USDT-SWAP', 'BNB-USDT-SWAP', 'DOGE-USDT-SWAP', 'SUI-USDT-SWAP',
  'XRP-USDT-SWAP', 'PEPE-USDT-SWAP', 'LINK-USDT-SWAP', 'ADA-USDT-SWAP',
];

function calcDecimals(tickSz) {
  const s = String(tickSz || '0.1').trim();
  if (s.includes('e-')) {
    const exp = Number(s.split('e-')[1]);
    return Number.isFinite(exp) ? Math.min(8, Math.max(0, exp)) : 2;
  }
  const dot = s.indexOf('.');
  if (dot < 0) return 0;
  return Math.min(8, s.length - dot - 1);
}

const SYMBOLS = [
  { instId: 'XAU-USDT-SWAP', name: '现货黄金永续', shortName: 'XAU 永续', priceDecimals: 1, qtyDecimals: 3 },
];

class OkxFeed {
  constructor() {
    this.activeInstId = 'XAU-USDT-SWAP';
    this.watchedInstIds = new Set(['XAU-USDT-SWAP']);
    this.instruments = {
      'XAU-USDT-SWAP': {
        instId: 'XAU-USDT-SWAP',
        base: 'XAU',
        name: '现货黄金永续',
        ctVal: 0.001,
        tickSz: 0.1,
        decimals: 1,
        lotSz: 1,
        minSz: 1,
        maxLever: 100,
        maxMktSz: 20000,
      },
    };
    this.allTickers = {}; // instId -> { last, changePct, volCcy24h } (for search dropdown)
    this.tickers = {};
    this.books = {};   // instId -> { asks: [[px,sz],...], bids: [[px,sz],...], ts }
    this.trades = {};  // instId -> Array<{ px, sz, side, ts }>
    this.candles = {}; // `${instId}:${bar}` -> { fetchedAt, list }
    this.fundingRates = {
      'XAU-USDT-SWAP': { rate: 0.0001, nextFundingTime: 0 },
    };
    this.ws = null;
    this.wsConnected = false;
    this.lastUpdateMs = 0;
    this.lastError = '';
    this.listeners = new Set();
    this._pingTimer = null;
    this._restTimer = null;
    this._bookTimer = null;
    this._fundingTimer = null;
    this._instTimer = null;
    this._reconnectTimer = null;
    this._stopped = false;
    this._pollingBook = false;
  }

  onTick(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emitTick(instId, ticker) {
    for (const fn of this.listeners) {
      try { fn(instId, ticker); } catch (_) {}
    }
  }

  getInstrumentMeta(instId) {
    const id = instId || this.activeInstId || 'XAU-USDT-SWAP';
    if (this.instruments[id]) return this.instruments[id];
    const base = id.split('-')[0] || id;
    const cn = CN_NAMES[base] ? `${CN_NAMES[base]}永续` : `${base} 永续`;
    return {
      instId: id,
      base,
      name: cn,
      ctVal: id === 'XAU-USDT-SWAP' ? 0.001 : 1,
      tickSz: id === 'XAU-USDT-SWAP' ? 0.1 : 0.01,
      decimals: id === 'XAU-USDT-SWAP' ? 1 : 2,
      lotSz: 1,
      minSz: 1,
      maxLever: 50,
      maxMktSz: 20000,
    };
  }

  async loadInstruments() {
    try {
      const [instRes, tkRes] = await Promise.all([
        fetch(`${OKX_REST}/api/v5/public/instruments?instType=SWAP`, { signal: AbortSignal.timeout(10000) }),
        fetch(`${OKX_REST}/api/v5/market/tickers?instType=SWAP`, { signal: AbortSignal.timeout(10000) }),
      ]);
      if (instRes.ok) {
        const j = await instRes.json();
        if (j && j.code === '0' && Array.isArray(j.data)) {
          for (const d of j.data) {
            if (!d.instId || !d.instId.endsWith('-USDT-SWAP') || d.state !== 'live') continue;
            const base = d.instId.split('-')[0];
            const cn = CN_NAMES[base] ? `${CN_NAMES[base]}永续` : `${base} 永续`;
            const tickSz = Number(d.tickSz) || 0.01;
            this.instruments[d.instId] = {
              instId: d.instId,
              base,
              name: cn,
              ctVal: Number(d.ctVal) || 1,
              tickSz,
              decimals: calcDecimals(d.tickSz),
              lotSz: Number(d.lotSz) || 1,
              minSz: Number(d.minSz) || 1,
              maxLever: Number(d.lever) || 50,
              maxMktSz: Number(d.maxMktSz) || 20000,
            };
          }
        }
      }
      if (tkRes.ok) {
        const tj = await tkRes.json();
        if (tj && tj.code === '0' && Array.isArray(tj.data)) {
          for (const d of tj.data) {
            if (!d.instId || !d.instId.endsWith('-USDT-SWAP')) continue;
            const last = Number(d.last) || 0;
            const open24h = Number(d.open24h) || last;
            const changePct = open24h > 0 ? ((last - open24h) / open24h) * 100 : 0;
            const meta = this.instruments[d.instId];
            const volUsd = (Number(d.vol24h) || 0) * (meta ? meta.ctVal : 1) * last;
            this.allTickers[d.instId] = { last, changePct, volUsd };
          }
        }
      }
    } catch (_) {}
  }

  listInstruments(query = '') {
    const q = String(query || '').trim().toUpperCase();
    const list = Object.values(this.instruments).map((m) => {
      const tk = this.tickers[m.instId] || this.allTickers[m.instId] || {};
      const last = Number(tk.last) || 0;
      const oneContractUsdt = last > 0 ? Number((m.ctVal * last).toFixed(4)) : 0;
      return {
        ...m,
        last,
        changePct: Number(tk.changePct) || 0,
        volUsd: Number(tk.volUsd) || 0,
        oneContractUsdt,
        fit14u20x: oneContractUsdt > 0 ? oneContractUsdt <= 260 : true,
      };
    });

    const filtered = q
      ? list.filter((x) => x.instId.toUpperCase().includes(q) || x.base.toUpperCase().includes(q) || x.name.toUpperCase().includes(q))
      : list;

    filtered.sort((a, b) => {
      const pa = PINNED_ORDER.indexOf(a.instId);
      const pb = PINNED_ORDER.indexOf(b.instId);
      if (pa !== -1 || pb !== -1) {
        if (pa === -1) return 1;
        if (pb === -1) return -1;
        return pa - pb;
      }
      return (b.volUsd || 0) - (a.volUsd || 0);
    });
    return filtered;
  }

  async setActiveSymbol(instId) {
    const clean = String(instId || 'XAU-USDT-SWAP').trim().toUpperCase();
    if (!clean.endsWith('-USDT-SWAP')) throw new Error('仅支持 OKX USDT 永续合约 (*-USDT-SWAP)');
    this.activeInstId = clean;
    this.watchedInstIds.add(clean);
    if (!this.fundingRates[clean]) {
      this.fundingRates[clean] = { rate: 0.0001, nextFundingTime: 0 };
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({
          op: 'subscribe',
          args: [
            { channel: 'tickers', instId: clean },
            { channel: 'books5', instId: clean },
            { channel: 'trades', instId: clean },
          ],
        }));
      } catch (_) {}
    }
    await Promise.all([
      this.pollRestTickers([clean]),
      this.pollBooksAndTrades([clean]),
      this.pollFundingRates([clean]),
    ]);
    return this.getInstrumentMeta(clean);
  }

  async start() {
    this._stopped = false;
    await this.loadInstruments();
    await Promise.all([
      this.pollRestTickers(),
      this.pollBooksAndTrades(),
      this.pollFundingRates(),
    ]);
    this.connectWs();

    // 每 1.5 秒保底刷新行情
    this._restTimer = setInterval(() => {
      if (!this.wsConnected || Date.now() - this.lastUpdateMs > 3500) {
        this.pollRestTickers().catch(() => {});
      }
    }, 1500);

    // 每 1.2 秒刷新 5 档买卖盘口和逐笔成交（REST 兜底）
    this._bookTimer = setInterval(() => {
      if (!this.wsConnected) {
        this.pollBooksAndTrades().catch(() => {});
      }
    }, 1200);

    // 每 5 分钟拉一次 OKX 永续实时资金费率
    this._fundingTimer = setInterval(() => {
      this.pollFundingRates().catch(() => {});
    }, 5 * 60 * 1000);

    // 每 10 分钟刷新全量合约列表与行情概览
    this._instTimer = setInterval(() => {
      this.loadInstruments().catch(() => {});
    }, 10 * 60 * 1000);
  }

  stop() {
    this._stopped = true;
    clearInterval(this._pingTimer);
    clearInterval(this._restTimer);
    clearInterval(this._bookTimer);
    clearInterval(this._fundingTimer);
    clearInterval(this._instTimer);
    clearTimeout(this._reconnectTimer);
    if (this.ws) {
      try { this.ws.close(); } catch (_) {}
      this.ws = null;
    }
  }

  _getTargetList(overrideList) {
    if (Array.isArray(overrideList) && overrideList.length) return overrideList;
    return Array.from(this.watchedInstIds);
  }

  async pollRestTickers(targetList) {
    const list = this._getTargetList(targetList);
    await Promise.all(list.map(async (instId) => {
      try {
        const res = await fetch(`${OKX_REST}/api/v5/market/ticker?instId=${encodeURIComponent(instId)}`, {
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) return;
        const json = await res.json();
        if (json && json.code === '0' && json.data && json.data[0]) {
          this._updateTicker(json.data[0]);
        }
      } catch (err) {
        this.lastError = `REST行情异常: ${err.message}`;
      }
    }));
  }

  async pollBooksAndTrades(targetList) {
    if (this._pollingBook && !targetList) return;
    if (!targetList) this._pollingBook = true;
    try {
      const list = this._getTargetList(targetList);
      await Promise.all(list.map(async (instId) => {
        try {
          const [bRes, tRes] = await Promise.all([
            fetch(`${OKX_REST}/api/v5/market/books?instId=${encodeURIComponent(instId)}&sz=5`, {
              signal: AbortSignal.timeout(6000),
            }),
            fetch(`${OKX_REST}/api/v5/market/trades?instId=${encodeURIComponent(instId)}&limit=24`, {
              signal: AbortSignal.timeout(6000),
            }),
          ]);
          if (bRes.ok) {
            const bj = await bRes.json();
            if (bj && bj.code === '0' && bj.data && bj.data[0]) {
              const d = bj.data[0];
              this.books[instId] = {
                asks: (d.asks || []).slice(0, 5).map((r) => [Number(r[0]), Number(r[1])]),
                bids: (d.bids || []).slice(0, 5).map((r) => [Number(r[0]), Number(r[1])]),
                ts: Number(d.ts) || Date.now(),
              };
              const tk = this.tickers[instId];
              if (tk && this.books[instId].asks[0] && this.books[instId].bids[0]) {
                tk.askPx = this.books[instId].asks[0][0];
                tk.bidPx = this.books[instId].bids[0][0];
              }
            }
          }
          if (tRes.ok) {
            const tj = await tRes.json();
            if (tj && tj.code === '0' && Array.isArray(tj.data)) {
              this.trades[instId] = tj.data.slice(0, 24).map((x) => ({
                px: Number(x.px),
                sz: Number(x.sz),
                side: x.side,
                ts: Number(x.ts) || Date.now(),
              }));
            }
          }
        } catch (_) {}
      }));
    } finally {
      if (!targetList) this._pollingBook = false;
    }
  }

  async getCandles(instId, bar = '15m', limit = 150) {
    const id = instId || this.activeInstId || 'XAU-USDT-SWAP';
    const lim = Math.min(300, Math.max(20, Number(limit) || 150));
    const key = `${id}:${bar}`;
    const cached = this.candles[key];
    if (cached && cached.list.length >= lim && Date.now() - cached.fetchedAt < 4000) {
      return cached.list;
    }
    try {
      const url = `${OKX_REST}/api/v5/market/candles?instId=${encodeURIComponent(id)}&bar=${encodeURIComponent(bar)}&limit=${lim}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json && json.code === '0' && Array.isArray(json.data)) {
        const list = json.data
          .map((row) => ({
            ts: Number(row[0]),
            o: Number(row[1]),
            h: Number(row[2]),
            l: Number(row[3]),
            c: Number(row[4]),
            vol: Number(row[5]),
          }))
          .reverse();
        this.candles[key] = { fetchedAt: Date.now(), list };
        return list;
      }
    } catch (err) {
      this.lastError = `K线异常(${id} ${bar}): ${err.message}`;
    }
    return cached ? cached.list : [];
  }

  async getHistoryCandles(instId, bar = '15m', afterTs, limit = 300) {
    const id = instId || this.activeInstId || 'XAU-USDT-SWAP';
    const lim = Math.min(300, Math.max(20, Number(limit) || 300));
    const after = String(afterTs || '').trim();
    if (!after) return [];
    const parseRows = (rows) =>
      rows
        .map((row) => ({
          ts: Number(row[0]),
          o: Number(row[1]),
          h: Number(row[2]),
          l: Number(row[3]),
          c: Number(row[4]),
          vol: Number(row[5]),
        }))
        .reverse();
    for (const ep of ['/api/v5/market/history-candles', '/api/v5/market/candles']) {
      try {
        const url = `${OKX_REST}${ep}?instId=${encodeURIComponent(id)}&bar=${encodeURIComponent(bar)}&after=${encodeURIComponent(after)}&limit=${lim}`;
        const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
        if (!res.ok) continue;
        const json = await res.json();
        if (json && json.code === '0' && Array.isArray(json.data) && json.data.length > 0) {
          return parseRows(json.data);
        }
      } catch (err) {
        this.lastError = `历史K线异常(${id} ${bar}): ${err.message}`;
      }
    }
    return [];
  }

  connectWs() {
    if (this._stopped || typeof WebSocket === 'undefined') return;
    try {
      const ws = new WebSocket(OKX_WS);
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.wsConnected = true;
        this.lastError = '';
        const args = [];
        for (const instId of this.watchedInstIds) {
          args.push({ channel: 'tickers', instId });
          args.push({ channel: 'books5', instId });
          args.push({ channel: 'trades', instId });
        }
        ws.send(JSON.stringify({ op: 'subscribe', args }));
        clearInterval(this._pingTimer);
        this._pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try { ws.send('ping'); } catch (_) {}
          }
        }, 20000);
      });

      ws.addEventListener('message', (event) => {
        const raw = typeof event.data === 'string' ? event.data : '';
        if (!raw || raw === 'pong') return;
        try {
          const msg = JSON.parse(raw);
          if (!msg || !msg.arg || !Array.isArray(msg.data)) return;
          const ch = msg.arg.channel;
          const instId = msg.arg.instId;
          if (ch === 'tickers') {
            for (const d of msg.data) this._updateTicker(d);
          } else if (ch === 'books5' && msg.data[0]) {
            const d = msg.data[0];
            this.books[instId] = {
              asks: (d.asks || []).slice(0, 5).map((r) => [Number(r[0]), Number(r[1])]),
              bids: (d.bids || []).slice(0, 5).map((r) => [Number(r[0]), Number(r[1])]),
              ts: Number(d.ts) || Date.now(),
            };
          } else if (ch === 'trades') {
            const list = this.trades[instId] || [];
            for (const x of msg.data) {
              list.unshift({
                px: Number(x.px),
                sz: Number(x.sz),
                side: x.side,
                ts: Number(x.ts) || Date.now(),
              });
            }
            if (list.length > 30) list.length = 30;
            this.trades[instId] = list;
          }
        } catch (_) {}
      });

      ws.addEventListener('close', () => {
        this.wsConnected = false;
        clearInterval(this._pingTimer);
        if (!this._stopped) {
          this._reconnectTimer = setTimeout(() => this.connectWs(), 5000);
        }
      });

      ws.addEventListener('error', () => {
        this.wsConnected = false;
      });
    } catch (_) {
      this.wsConnected = false;
    }
  }

  _updateTicker(d) {
    const instId = d.instId;
    const last = Number(d.last);
    if (!instId || !Number.isFinite(last) || last <= 0) return;
    const open24h = Number(d.open24h) || last;
    const changePct = open24h > 0 ? ((last - open24h) / open24h) * 100 : 0;
    const ticker = {
      instId,
      last,
      bidPx: Number(d.bidPx) || last,
      askPx: Number(d.askPx) || last,
      high24h: Number(d.high24h) || last,
      low24h: Number(d.low24h) || last,
      open24h,
      vol24h: Number(d.vol24h) || 0,
      volCcy24h: Number(d.volCcy24h) || 0,
      changePct,
      ts: Number(d.ts) || Date.now(),
    };
    this.tickers[instId] = ticker;
    this.allTickers[instId] = {
      last,
      changePct,
      volUsd: this.allTickers[instId]?.volUsd || 0,
    };
    this.lastUpdateMs = Date.now();
    this._emitTick(instId, ticker);
  }

  async pollFundingRates(targetList) {
    const list = this._getTargetList(targetList);
    await Promise.all(list.map(async (instId) => {
      try {
        const res = await fetch(`${OKX_REST}/api/v5/public/funding-rate?instId=${encodeURIComponent(instId)}`, {
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) return;
        const json = await res.json();
        if (json && json.code === '0' && json.data && json.data[0]) {
          const d = json.data[0];
          const rate = Number(d.fundingRate);
          if (Number.isFinite(rate)) {
            this.fundingRates[instId] = {
              rate,
              nextFundingTime: Number(d.nextFundingTime) || 0,
            };
          }
        }
      } catch (_) {}
    }));
  }

  getSlippageExecution(instId, side, notionalUsdt) {
    const isBuy = side === 'long' || side === 'buy';
    const bestPrice = this.getExecutionPrice(instId, side);
    if (!bestPrice || bestPrice <= 0) {
      return { fillPrice: 0, bestPrice: 0, slippageCostUsdt: 0 };
    }
    const book = this.books[instId];
    const levels = book ? (isBuy ? book.asks : book.bids) : null;
    const needUsdt = Number(notionalUsdt) || 0;
    if (!levels || !levels.length || needUsdt <= 0) {
      const fillPrice = isBuy ? bestPrice * 1.0001 : bestPrice * 0.9999;
      return { fillPrice, bestPrice, slippageCostUsdt: needUsdt * 0.0001 };
    }

    let remainUsdt = needUsdt;
    let totalQty = 0;
    let lastLevelPx = bestPrice;

    for (const [px, sz] of levels) {
      if (!px || !sz || px <= 0 || sz <= 0) continue;
      lastLevelPx = px;
      const levelUsdt = px * sz;
      if (remainUsdt <= levelUsdt) {
        totalQty += remainUsdt / px;
        remainUsdt = 0;
        break;
      } else {
        totalQty += sz;
        remainUsdt -= levelUsdt;
      }
    }

    if (remainUsdt > 0) {
      const impactPx = isBuy ? lastLevelPx * 1.0002 : lastLevelPx * 0.9998;
      totalQty += remainUsdt / impactPx;
    }

    const fillPrice = totalQty > 0 ? needUsdt / totalQty : bestPrice;
    const slipRatio = isBuy
      ? Math.max(0, (fillPrice - bestPrice) / bestPrice)
      : Math.max(0, (bestPrice - fillPrice) / bestPrice);
    return {
      fillPrice,
      bestPrice,
      slippageCostUsdt: needUsdt * slipRatio,
    };
  }

  getExecutionPrice(instId, side) {
    const book = this.books[instId];
    const tk = this.tickers[instId];
    if (side === 'long' || side === 'buy') {
      if (book && book.asks && book.asks[0] && book.asks[0][0] > 0) return book.asks[0][0];
      if (tk && tk.askPx > 0) return tk.askPx;
      return tk ? tk.last : 0;
    } else {
      if (book && book.bids && book.bids[0] && book.bids[0][0] > 0) return book.bids[0][0];
      if (tk && tk.bidPx > 0) return tk.bidPx;
      return tk ? tk.last : 0;
    }
  }

  getSnapshot() {
    const activeMeta = this.getInstrumentMeta(this.activeInstId);
    return {
      wsConnected: this.wsConnected,
      lastUpdateMs: this.lastUpdateMs,
      lastError: this.lastError,
      activeInstId: this.activeInstId,
      activeMeta,
      instrumentsCount: Object.keys(this.instruments).length,
      symbols: SYMBOLS,
      tickers: this.tickers,
      books: this.books,
      trades: this.trades,
      fundingRates: this.fundingRates,
    };
  }
}

module.exports = { OkxFeed, SYMBOLS };
