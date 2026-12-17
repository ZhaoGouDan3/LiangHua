// 欧易官方情报模块：实时拉取「欧易官方 AI 黄金网格策略参数」+「欧易顶级带单员黄金实盘持仓风向标」
const OKX_REST = 'https://www.okx.com';

class OkxIntel {
  constructor() {
    this.targetInstId = 'XAU-USDT-SWAP';
    this.aiGrid = {
      long: null,
      short: null,
      neutral: null,
    };
    this.topTraders = [];
    this.xauConsensus = {
      instId: 'XAU-USDT-SWAP',
      longCount: 0,
      shortCount: 0,
      totalPositions: 0,
      bias: 'neutral', // 'long' | 'short' | 'neutral'
      summary: '等待拉取欧易带单员数据...',
    };
    this.mimicProfile = {
      sourceTrader: 'Disti',
      sampleCount: 0,
      winRatePct: 80.0,
      recLeverage: 20,
      recMarginPct: 30,
      recStopLossPct: 3.0,
      recTakeProfitPct: 1.0,
      summary: '1m极速剥头皮标杆：5m顺势+1m极值接针，止损3% / 快跑止盈1.0% + 移动锁利',
    };
    this.lastUpdatedMs = 0;
    this.lastError = '';
    this._loading = false;
    this._reqSeq = 0;
    this._poolCache = [];
    this._poolFetchedAt = 0;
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

  setTargetSymbol(instId) {
    const clean = String(instId || 'XAU-USDT-SWAP').trim().toUpperCase();
    if (clean && clean !== this.targetInstId) {
      this.targetInstId = clean;
      const baseSym = clean.split('-')[0];
      // 切换品种时立刻清空旧品种榜单，避免残留显示上一品种数据
      this.aiGrid = { long: null, short: null, neutral: null };
      this.topTraders = [];
      this.xauConsensus = {
        instId: clean,
        longCount: 0,
        shortCount: 0,
        totalPositions: 0,
        bias: 'neutral',
        summary: `正在切换拉取 ${baseSym} 策略与带单榜单...`,
      };
      this.refreshNow(clean, false).catch(() => {});
    }
  }

  async _getLeaderboardPool(forceRefresh = false) {
    if (!forceRefresh && this._poolCache.length > 0 && Date.now() - this._poolFetchedAt < 3 * 60 * 1000) {
      return this._poolCache;
    }
    const [topOverview, topPnl, topWin] = await Promise.all([
      this._getJson('/api/v5/copytrading/public-lead-traders?instType=SWAP&limit=20').catch(() => []),
      this._getJson('/api/v5/copytrading/public-lead-traders?instType=SWAP&sortType=pnl&limit=20').catch(() => []),
      this._getJson('/api/v5/copytrading/public-lead-traders?instType=SWAP&sortType=win_ratio&limit=20').catch(() => []),
    ]);
    const map = new Map();
    for (const list of [topOverview?.[0]?.ranks || [], topPnl?.[0]?.ranks || [], topWin?.[0]?.ranks || []]) {
      for (const r of list) {
        if (r && r.uniqueCode && !map.has(r.uniqueCode)) map.set(r.uniqueCode, r);
      }
    }
    const all = Array.from(map.values());
    if (all.length > 0) {
      this._poolCache = all;
      this._poolFetchedAt = Date.now();
    }
    return this._poolCache;
  }

  async refreshNow(overrideInstId = null, forcePool = true) {
    if (overrideInstId) this.targetInstId = String(overrideInstId).trim().toUpperCase();
    const instId = this.targetInstId || 'XAU-USDT-SWAP';
    const baseSym = instId.split('-')[0];
    const mySeq = ++this._reqSeq;
    this._loading = true;
    this.lastError = '';
    try {
      // 1) 并行拉取当前品种 7日 AI 合约网格参数 + 全量综合/收益/胜率带单员池
      const [gLong, gShort, gNeut, pool] = await Promise.all([
        this._getJson(`/api/v5/tradingBot/grid/ai-param?algoOrdType=contract_grid&instId=${encodeURIComponent(instId)}&direction=long&duration=7D`).catch(() => []),
        this._getJson(`/api/v5/tradingBot/grid/ai-param?algoOrdType=contract_grid&instId=${encodeURIComponent(instId)}&direction=short&duration=7D`).catch(() => []),
        this._getJson(`/api/v5/tradingBot/grid/ai-param?algoOrdType=contract_grid&instId=${encodeURIComponent(instId)}&direction=neutral&duration=7D`).catch(() => []),
        this._getLeaderboardPool(forcePool),
      ]);
      if (mySeq !== this._reqSeq) return this.getSnapshot();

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

      // 2) 从 60+ 带单员池中精准筛选出专门交易当前品种（如 XAU / BTC / SOL / DOGE）的头部带单员
      const allRanked = [...pool];
      if (baseSym === 'XAU' && !allRanked.some((r) => r.uniqueCode === '9F25A5FBE6CFF912')) {
        allRanked.push({
          nickName: 'Disti',
          uniqueCode: '9F25A5FBE6CFF912',
          leadDays: 101,
          pnl: 150000,
          pnlRatio: 2.9,
          winRatio: 0.575,
          traderInsts: ['XAU-USDT-SWAP'],
        });
      }
      const symRanked = allRanked.filter((r) => Array.isArray(r.traderInsts) && r.traderInsts.some((i) => String(i).toUpperCase().startsWith(baseSym + '-')));
      const inspectList = (symRanked.length ? symRanked : allRanked).slice(0, 10);

      let longCount = 0;
      let shortCount = 0;
      let totalPositions = 0;

      const enriched = await Promise.all(inspectList.map(async (r) => {
        let xauDir = 'flat';
        let xauLever = 0;
        let xauUplPct = 0;
        try {
          const subs = await this._getJson(`/api/v5/copytrading/public-current-subpositions?instType=SWAP&uniqueCode=${encodeURIComponent(r.uniqueCode)}`);
          const symSubs = (subs || []).filter((s) => String(s.instId || '').toUpperCase() === instId);
          if (symSubs.length) {
            let lCnt = 0;
            let sCnt = 0;
            for (const s of symSubs) {
              const side = s.posSide === 'short' || Number(s.subPos) < 0 ? 'short' : 'long';
              if (side === 'long') lCnt += 1; else sCnt += 1;
              xauLever = Math.max(xauLever, Number(s.lever) || 0);
              xauUplPct += (Number(s.uplRatio) || 0) * 100;
            }
            xauUplPct /= symSubs.length;
            if (lCnt > sCnt) { xauDir = 'long'; longCount += 1; }
            else if (sCnt > lCnt) { xauDir = 'short'; shortCount += 1; }
            totalPositions += symSubs.length;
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
      if (mySeq !== this._reqSeq) return this.getSnapshot();

      // 把当前正在持有该品种仓位的带单员排在最前面
      enriched.sort((a, b) => {
        const ha = a.xauDir !== 'flat' ? 1 : 0;
        const hb = b.xauDir !== 'flat' ? 1 : 0;
        if (ha !== hb) return hb - ha;
        return (b.pnlRatioPct || 0) - (a.pnlRatioPct || 0);
      });

      this.topTraders = enriched;
      let bias = 'neutral';
      if (longCount > shortCount) bias = 'long';
      else if (shortCount > longCount) bias = 'short';

      const biasCn = bias === 'long' ? '偏多' : (bias === 'short' ? '偏空' : '多空均衡/空仓观望');
      this.xauConsensus = {
        instId,
        longCount,
        shortCount,
        totalPositions,
        bias,
        summary: `头部带单员 ${baseSym} 实盘：看多 ${longCount} 人 / 看空 ${shortCount} 人（${biasCn}）`,
      };

      // 3) 同步抓取头部 XAU 带单员最近历史战绩，刷新「模仿策略」推荐基准参数
      try {
        const bestTrader = enriched.find((t) => t.xauDir !== 'flat') || enriched[0];
        if (bestTrader && bestTrader.uniqueCode) {
          const hist = await this._getJson(`/api/v5/copytrading/public-subpositions-history?instType=SWAP&uniqueCode=${encodeURIComponent(bestTrader.uniqueCode)}&limit=20`).catch(() => []);
          const symHist = (hist || []).filter((h) => String(h.instId || '').toUpperCase() === instId);
          const targetHist = symHist.length ? symHist : (hist || []).slice(0, 10);
          if (mySeq !== this._reqSeq) return this.getSnapshot();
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
              recTakeProfitPct: 1.0,
              summary: `已同步最新标杆「${bestTrader.nickName}」近${targetHist.length}笔(胜率${wr.toFixed(0)}%)并魔改为1m极速剥头皮：推荐 ${recMargin}%×${safeLev}x，止损3% / 快跑止盈1.0% + 移动锁利`,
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
   * 免费 0 Token 实时查询指定欧易真人带单员在指定品种上的当前实盘持仓
   */
  async getTraderXauPosition(uniqueCode, instId = null) {
    const target = String(instId || this.targetInstId || 'XAU-USDT-SWAP').toUpperCase();
    if (!uniqueCode) return { dir: 'flat', count: 0, avgPx: 0, lever: 0, uplRatioPct: 0 };
    const subs = await this._getJson(`/api/v5/copytrading/public-current-subpositions?instType=SWAP&uniqueCode=${encodeURIComponent(uniqueCode)}`);
    const symSubs = (subs || []).filter((s) => String(s.instId || '').toUpperCase() === target);
    if (!symSubs.length) {
      return { dir: 'flat', count: 0, avgPx: 0, lever: 0, uplRatioPct: 0 };
    }
    let longSz = 0;
    let shortSz = 0;
    let pxSum = 0;
    let lever = 0;
    let uplSum = 0;
    for (const s of symSubs) {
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
      count: symSubs.length,
      avgPx: Number((pxSum / symSubs.length).toFixed(4)),
      lever,
      uplRatioPct: Number((uplSum / symSubs.length).toFixed(1)),
    };
  }

  /**
   * 免费 0 Token 扫描榜单前 10 位顶级带单员，返回最先在指定品种持仓的那一位
   */
  async findActiveXauLeader(instId = null) {
    const target = String(instId || this.targetInstId || 'XAU-USDT-SWAP').toUpperCase();
    if (!this.topTraders.length) {
      await this.refreshNow(target).catch(() => {});
    }
    const list = this.topTraders.slice(0, 10);
    const checks = await Promise.all(list.map(async (t) => {
      try {
        const pos = await this.getTraderXauPosition(t.uniqueCode, target);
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
      instId: this.targetInstId,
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
