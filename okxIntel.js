// 欧易官方情报模块：实时拉取「欧易官方 AI 黄金网格策略参数」+「欧易顶级带单员黄金实盘持仓风向标」
const OKX_REST = 'https://www.okx.com';

class OkxIntel {
  constructor() {
    this.aiGrid = {
      long: null,
      short: null,
      neutral: null,
    };
    this.topTraders = [];
    this.xauConsensus = {
      longCount: 0,
      shortCount: 0,
      totalPositions: 0,
      bias: 'neutral', // 'long' | 'short' | 'neutral'
      summary: '等待拉取欧易带单员数据...',
    };
    this.mimicProfile = {
      sourceTrader: 'Disti',
      sampleCount: 0,
      winRatePct: 57.5,
      recLeverage: 20,
      recMarginPct: 30,
      recStopLossPct: 3.0,
      recTakeProfitPct: 9.0,
      summary: '复刻欧易黄金高手大波段：1H+15m顺势回踩 + 3:1高盈亏比追踪止盈',
    };
    this.lastUpdatedMs = 0;
    this.lastError = '';
    this._loading = false;
    this._timer = null;
  }

  start() {
    this.stop();
    this.refreshNow().catch(() => {});
    // 每 3 分钟自动刷新一次欧易策略广场与带单榜单
    this._timer = setInterval(() => {
      this.refreshNow().catch(() => {});
    }, 3 * 60 * 1000);
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  async _getJson(reqPath) {
    const res = await fetch(OKX_REST + reqPath, { signal: AbortSignal.timeout(9000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!json || json.code !== '0') throw new Error((json && json.msg) || 'OKX API error');
    return json.data || [];
  }

  async refreshNow() {
    if (this._loading) return this.getSnapshot();
    this._loading = true;
    this.lastError = '';
    try {
      // 1) 并行拉取欧易官方 XAU-USDT-SWAP 7日 AI 合约网格参数（多/空/中性）
      const [gLong, gShort, gNeut, topPnl, topWin] = await Promise.all([
        this._getJson('/api/v5/tradingBot/grid/ai-param?algoOrdType=contract_grid&instId=XAU-USDT-SWAP&direction=long&duration=7D').catch(() => []),
        this._getJson('/api/v5/tradingBot/grid/ai-param?algoOrdType=contract_grid&instId=XAU-USDT-SWAP&direction=short&duration=7D').catch(() => []),
        this._getJson('/api/v5/tradingBot/grid/ai-param?algoOrdType=contract_grid&instId=XAU-USDT-SWAP&direction=neutral&duration=7D').catch(() => []),
        this._getJson('/api/v5/copytrading/public-lead-traders?instType=SWAP&sortType=pnl&limit=12').catch(() => []),
        this._getJson('/api/v5/copytrading/public-lead-traders?instType=SWAP&sortType=win_ratio&limit=8').catch(() => []),
      ]);

      const fmtGrid = (d) => {
        if (!d) return null;
        return {
          direction: d.direction,
          lever: Number(d.lever) || 10,
          minPx: Number(d.minPx) || 0,
          maxPx: Number(d.maxPx) || 0,
          gridNum: Number(d.gridNum) || 0,
          annualizedPct: Number(((Number(d.annualizedRate) || 0) * 100).toFixed(1)),
          minInvestment: Number(Number(d.minInvestment || 0).toFixed(1)),
          perMinProfitPct: Number(((Number(d.perMinProfitRate) || 0) * 100).toFixed(2)),
          perMaxProfitPct: Number(((Number(d.perMaxProfitRate) || 0) * 100).toFixed(2)),
        };
      };
      this.aiGrid = {
        long: fmtGrid(gLong[0]),
        short: fmtGrid(gShort[0]),
        neutral: fmtGrid(gNeut[0]),
      };

      // 2) 合并收益榜与胜率榜，筛选出交易过 XAU-USDT-SWAP 的头部带单员（并保留实测黄金高胜率带单员 Disti）
      const map = new Map();
      for (const list of [topPnl?.[0]?.ranks || [], topWin?.[0]?.ranks || []]) {
        for (const r of list) {
          if (r && r.uniqueCode && !map.has(r.uniqueCode)) map.set(r.uniqueCode, r);
        }
      }
      if (!map.has('9F25A5FBE6CFF912')) {
        map.set('9F25A5FBE6CFF912', {
          nickName: 'Disti',
          uniqueCode: '9F25A5FBE6CFF912',
          leadDays: 101,
          pnl: 150000,
          pnlRatio: 2.9,
          winRatio: 0.575,
          traderInsts: ['XAU-USDT-SWAP'],
        });
      }
      const allRanked = Array.from(map.values());
      const xauRanked = allRanked.filter((r) => Array.isArray(r.traderInsts) && r.traderInsts.some((i) => /XAU/i.test(i)));
      const inspectList = (xauRanked.length ? xauRanked : allRanked).slice(0, 10);

      let longCount = 0;
      let shortCount = 0;
      let totalPositions = 0;

      const enriched = await Promise.all(inspectList.map(async (r) => {
        let xauDir = 'flat';
        let xauLever = 0;
        let xauUplPct = 0;
        try {
          const subs = await this._getJson(`/api/v5/copytrading/public-current-subpositions?instType=SWAP&uniqueCode=${encodeURIComponent(r.uniqueCode)}`);
          const xauSubs = (subs || []).filter((s) => /XAU/i.test(s.instId || ''));
          if (xauSubs.length) {
            let lCnt = 0;
            let sCnt = 0;
            for (const s of xauSubs) {
              const side = s.posSide === 'short' || Number(s.subPos) < 0 ? 'short' : 'long';
              if (side === 'long') lCnt += 1; else sCnt += 1;
              xauLever = Math.max(xauLever, Number(s.lever) || 0);
              xauUplPct += (Number(s.uplRatio) || 0) * 100;
            }
            xauUplPct /= xauSubs.length;
            if (lCnt > sCnt) { xauDir = 'long'; longCount += 1; }
            else if (sCnt > lCnt) { xauDir = 'short'; shortCount += 1; }
            totalPositions += xauSubs.length;
          }
        } catch (_) {}

        return {
          nickName: r.nickName,
          uniqueCode: r.uniqueCode,
          leadDays: Number(r.leadDays) || 0,
          pnl: Math.round(Number(r.pnl) || 0),
          pnlRatioPct: Number(((Number(r.pnlRatio) || 0) * 100).toFixed(1)),
          winRatioPct: Number(((Number(r.winRatio) || 0) * 100).toFixed(1)),
          xauDir,
          xauLever,
          xauUplPct: Number(xauUplPct.toFixed(1)),
        };
      }));

      this.topTraders = enriched;
      let bias = 'neutral';
      if (longCount > shortCount) bias = 'long';
      else if (shortCount > longCount) bias = 'short';

      const biasCn = bias === 'long' ? '偏多' : (bias === 'short' ? '偏空' : '多空均衡/空仓观望');
      this.xauConsensus = {
        longCount,
        shortCount,
        totalPositions,
        bias,
        summary: `头部带单员 XAU 实盘：看多 ${longCount} 人 / 看空 ${shortCount} 人（${biasCn}）`,
      };

      // 3) 同步抓取头部 XAU 带单员最近历史战绩，刷新「模仿策略」推荐基准参数
      try {
        const bestTrader = enriched.find((t) => t.xauDir !== 'flat') || enriched[0];
        if (bestTrader && bestTrader.uniqueCode) {
          const hist = await this._getJson(`/api/v5/copytrading/public-subpositions-history?instType=SWAP&uniqueCode=${encodeURIComponent(bestTrader.uniqueCode)}&limit=20`).catch(() => []);
          const xauHist = (hist || []).filter((h) => /XAU/i.test(h.instId || ''));
          const targetHist = xauHist.length ? xauHist : (hist || []).slice(0, 10);
          if (targetHist.length) {
            const wins = targetHist.filter((h) => Number(h.pnl) > 0);
            const wr = (wins.length / targetHist.length) * 100;
            const avgLev = Math.round(targetHist.reduce((s, h) => s + Math.min(50, Number(h.lever) || 20), 0) / targetHist.length);
            const safeLev = Math.min(30, Math.max(10, avgLev));
            const recMargin = safeLev >= 25 ? 20 : 30;
            this.mimicProfile = {
              sourceTrader: bestTrader.nickName,
              sampleCount: targetHist.length,
              winRatePct: Number(wr.toFixed(1)),
              recLeverage: safeLev,
              recMarginPct: recMargin,
              recStopLossPct: 3.0,
              recTakeProfitPct: 9.0,
              summary: `已同步最新标杆带单员「${bestTrader.nickName}」近${targetHist.length}笔战绩(胜率${wr.toFixed(0)}%)：推荐 ${recMargin}%×${safeLev}x，止损3% / 目标9% + 移动追踪止盈`,
            };
          }
        }
      } catch (_) {}

      this.lastUpdatedMs = Date.now();
    } catch (err) {
      this.lastError = err.message || String(err);
    } finally {
      this._loading = false;
    }
    return this.getSnapshot();
  }

  /**
   * 免费 0 Token 实时查询指定欧易真人带单员在 XAU-USDT-SWAP 上的当前实盘持仓
   */
  async getTraderXauPosition(uniqueCode) {
    if (!uniqueCode) return { dir: 'flat', count: 0, avgPx: 0, lever: 0, uplRatioPct: 0 };
    const subs = await this._getJson(`/api/v5/copytrading/public-current-subpositions?instType=SWAP&uniqueCode=${encodeURIComponent(uniqueCode)}`);
    const xauSubs = (subs || []).filter((s) => /XAU/i.test(s.instId || ''));
    if (!xauSubs.length) {
      return { dir: 'flat', count: 0, avgPx: 0, lever: 0, uplRatioPct: 0 };
    }
    let longSz = 0;
    let shortSz = 0;
    let pxSum = 0;
    let lever = 0;
    let uplSum = 0;
    for (const s of xauSubs) {
      const sz = Math.abs(Number(s.subPos) || 0);
      const side = s.posSide === 'short' || Number(s.subPos) < 0 ? 'short' : 'long';
      if (side === 'long') longSz += sz; else shortSz += sz;
      pxSum += Number(s.openAvgPx) || 0;
      lever = Math.max(lever, Number(s.lever) || 0);
      uplSum += (Number(s.uplRatio) || 0) * 100;
    }
    const dir = longSz > shortSz ? 'long' : (shortSz > longSz ? 'short' : 'flat');
    return {
      dir,
      count: xauSubs.length,
      avgPx: Number((pxSum / xauSubs.length).toFixed(2)),
      lever,
      uplRatioPct: Number((uplSum / xauSubs.length).toFixed(1)),
    };
  }

  /**
   * 免费 0 Token 扫描榜单前 10 位顶级带单员，返回最先在 XAU-USDT-SWAP 持仓的那一位
   */
  async findActiveXauLeader() {
    if (!this.topTraders.length) {
      await this.refreshNow().catch(() => {});
    }
    const list = this.topTraders.slice(0, 10);
    const checks = await Promise.all(list.map(async (t) => {
      try {
        const pos = await this.getTraderXauPosition(t.uniqueCode);
        if (pos && (pos.dir === 'long' || pos.dir === 'short')) {
          return { trader: t, pos };
        }
      } catch (_) {}
      return null;
    }));
    const hit = checks.find((x) => x !== null);
    return hit || null;
  }

  getSnapshot() {
    return {
      aiGrid: this.aiGrid,
      topTraders: this.topTraders.slice(0, 10),
      xauConsensus: this.xauConsensus,
      mimicProfile: this.mimicProfile,
      lastUpdatedMs: this.lastUpdatedMs,
      lastError: this.lastError,
      loading: this._loading,
    };
  }
}

module.exports = { OkxIntel };
