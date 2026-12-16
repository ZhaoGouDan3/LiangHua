// OKX 实盘公共行情服务（XAU-USDT-SWAP 现货黄金永续合约：行情 + 5档盘口 + 逐笔成交 + K线 + 资金费率）
const OKX_REST = 'https://www.okx.com';
const OKX_WS = 'wss://ws.okx.com:8443/ws/v5/public';

const SYMBOLS = [
  { instId: 'XAU-USDT-SWAP', name: '现货黄金永续', shortName: 'XAU 永续', priceDecimals: 1, qtyDecimals: 3 },
];

class OkxFeed {
  constructor() {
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

  async start() {
    this._stopped = false;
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
  }

  stop() {
    this._stopped = true;
    clearInterval(this._pingTimer);
    clearInterval(this._restTimer);
    clearInterval(this._bookTimer);
    clearInterval(this._fundingTimer);
    clearTimeout(this._reconnectTimer);
    if (this.ws) {
      try { this.ws.close(); } catch (_) {}
      this.ws = null;
    }
  }

  async pollRestTickers() {
    await Promise.all(SYMBOLS.map(async (sym) => {
      try {
        const res = await fetch(`${OKX_REST}/api/v5/market/ticker?instId=${encodeURIComponent(sym.instId)}`, {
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

  async pollBooksAndTrades() {
    if (this._pollingBook) return;
    this._pollingBook = true;
    try {
      await Promise.all(SYMBOLS.map(async (sym) => {
        try {
          const [bRes, tRes] = await Promise.all([
            fetch(`${OKX_REST}/api/v5/market/books?instId=${encodeURIComponent(sym.instId)}&sz=5`, {
              signal: AbortSignal.timeout(6000),
            }),
            fetch(`${OKX_REST}/api/v5/market/trades?instId=${encodeURIComponent(sym.instId)}&limit=24`, {
              signal: AbortSignal.timeout(6000),
            }),
          ]);
          if (bRes.ok) {
            const bj = await bRes.json();
            if (bj && bj.code === '0' && bj.data && bj.data[0]) {
              const d = bj.data[0];
              this.books[sym.instId] = {
                asks: (d.asks || []).slice(0, 5).map((r) => [Number(r[0]), Number(r[1])]),
                bids: (d.bids || []).slice(0, 5).map((r) => [Number(r[0]), Number(r[1])]),
                ts: Number(d.ts) || Date.now(),
              };
              // 用最新买一/卖一同步更新 ticker
              const tk = this.tickers[sym.instId];
              if (tk && this.books[sym.instId].asks[0] && this.books[sym.instId].bids[0]) {
                tk.askPx = this.books[sym.instId].asks[0][0];
                tk.bidPx = this.books[sym.instId].bids[0][0];
              }
            }
          }
          if (tRes.ok) {
            const tj = await tRes.json();
            if (tj && tj.code === '0' && Array.isArray(tj.data)) {
              this.trades[sym.instId] = tj.data.slice(0, 24).map((x) => ({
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
      this._pollingBook = false;
    }
  }

  async getCandles(instId, bar = '15m', limit = 150) {
    const key = `${instId}:${bar}`;
    const cached = this.candles[key];
    if (cached && Date.now() - cached.fetchedAt < 4000) {
      return cached.list;
    }
    try {
      const url = `${OKX_REST}/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${encodeURIComponent(bar)}&limit=${limit}`;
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
      this.lastError = `K线异常(${instId} ${bar}): ${err.message}`;
    }
    return cached ? cached.list : [];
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
        for (const s of SYMBOLS) {
          args.push({ channel: 'tickers', instId: s.instId });
          args.push({ channel: 'books5', instId: s.instId });
          args.push({ channel: 'trades', instId: s.instId });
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
    this.lastUpdateMs = Date.now();
    this._emitTick(instId, ticker);
  }

  async pollFundingRates() {
    await Promise.all(SYMBOLS.map(async (sym) => {
      try {
        const res = await fetch(`${OKX_REST}/api/v5/public/funding-rate?instId=${encodeURIComponent(sym.instId)}`, {
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) return;
        const json = await res.json();
        if (json && json.code === '0' && json.data && json.data[0]) {
          const d = json.data[0];
          const rate = Number(d.fundingRate);
          if (Number.isFinite(rate)) {
            this.fundingRates[sym.instId] = {
              rate,
              nextFundingTime: Number(d.nextFundingTime) || 0,
            };
          }
        }
      } catch (_) {}
    }));
  }

  /**
   * 按实时 5 档盘口逐档吃单模拟真实市价滑点均价（VWAP）
   * 若下单金额吃穿 5 档，超出部分按第 5 档叠加 0.02% 保守冲击滑点
   */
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
      // 无盘口深度时按 0.01% 保守滑点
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

    // 吃穿 5 档后，剩余按第 5 档再叠加 0.02% 冲击滑点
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
    return {
      wsConnected: this.wsConnected,
      lastUpdateMs: this.lastUpdateMs,
      lastError: this.lastError,
      symbols: SYMBOLS,
      tickers: this.tickers,
      books: this.books,
      trades: this.trades,
      fundingRates: this.fundingRates,
    };
  }
}

module.exports = { OkxFeed, SYMBOLS };
