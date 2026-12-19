// 欧易实盘模拟量化客户端本地服务（支持 F5 自动热重载策略/撮合引擎/行情模块 + 限价挂单撮合 + 5档滑点 + 资金费率）
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3888;
const PUBLIC_DIR = path.join(__dirname, 'public');
const FEED_PATH = require.resolve('./okxFeed');
const ENGINE_PATH = require.resolve('./paperEngine');
const STRATEGY_PATH = require.resolve('./strategies');
const AI_PATH = require.resolve('./aiAdvisor');
const DEMO_PATH = require.resolve('./okxDemoClient');
const INTEL_PATH = require.resolve('./okxIntel');

let { OkxFeed, SYMBOLS } = require(FEED_PATH);
let { PaperEngine } = require(ENGINE_PATH);
let { StrategyRunner } = require(STRATEGY_PATH);
let { AiAdvisor } = require(AI_PATH);
let { OkxDemoClient } = require(DEMO_PATH);
let { OkxIntel } = require(INTEL_PATH);

let feed = new OkxFeed();
let engine = new PaperEngine();
let okxIntel = new OkxIntel();
let ai = new AiAdvisor(feed, engine, okxIntel);
let runner = new StrategyRunner(feed, engine, ai, okxIntel);
let demoClient = new OkxDemoClient(feed);
let tradeMode = 'local'; // 'local' 本地100U模拟盘 | 'okx_demo' 欧易官方模拟盘(5000U)

function activeEngine() {
  return tradeMode === 'okx_demo' ? demoClient : engine;
}

const loadedMtime = {
  feed: fs.statSync(FEED_PATH).mtimeMs,
  engine: fs.statSync(ENGINE_PATH).mtimeMs,
  strategy: fs.statSync(STRATEGY_PATH).mtimeMs,
  ai: fs.statSync(AI_PATH).mtimeMs,
  demo: fs.statSync(DEMO_PATH).mtimeMs,
  intel: fs.statSync(INTEL_PATH).mtimeMs,
};

function bindFeedHandlers(f) {
  // 每次实盘跳动自动撮合限价挂单 + 8小时资金费率结算 + 全仓/逐仓动态强平检查
  f.onTick((instId, ticker) => {
    engine.processLimitOrders(instId, ticker, f.books[instId]);
    engine.settleFunding(instId, ticker, f.fundingRates[instId]);
    engine.checkLiquidations(instId, ticker);
  });
}
bindFeedHandlers(feed);

/**
 * 按 F5 刷新页面时自动检测后端模块是否有改动，若有改动则毫秒级热重载（不掉线、不丢持仓、运行中策略自动续跑）
 */
function hotReloadIfChanged() {
  const reloaded = [];
  try {
    const curFeedMtime = fs.statSync(FEED_PATH).mtimeMs;
    if (curFeedMtime !== loadedMtime.feed) {
      feed.stop();
      delete require.cache[FEED_PATH];
      const mod = require(FEED_PATH);
      OkxFeed = mod.OkxFeed;
      SYMBOLS = mod.SYMBOLS;
      feed = new OkxFeed();
      bindFeedHandlers(feed);
      feed.start().catch(() => {});
      runner.feed = feed;
      ai.feed = feed;
      demoClient.feed = feed;
      loadedMtime.feed = curFeedMtime;
      reloaded.push('行情模块');
    }
  } catch (e) {
    console.error('热重载 okxFeed 失败:', e.message);
  }

  try {
    const curEngineMtime = fs.statSync(ENGINE_PATH).mtimeMs;
    if (curEngineMtime !== loadedMtime.engine) {
      engine._save();
      delete require.cache[ENGINE_PATH];
      const mod = require(ENGINE_PATH);
      PaperEngine = mod.PaperEngine;
      engine = new PaperEngine();
      if (tradeMode === 'local') {
        runner.engine = engine;
        ai.engine = engine;
      }
      loadedMtime.engine = curEngineMtime;
      reloaded.push('撮合引擎');
    }
  } catch (e) {
    console.error('热重载 paperEngine 失败:', e.message);
  }

  try {
    const curDemoMtime = fs.statSync(DEMO_PATH).mtimeMs;
    if (curDemoMtime !== loadedMtime.demo) {
      demoClient.stopSync();
      delete require.cache[DEMO_PATH];
      const mod = require(DEMO_PATH);
      OkxDemoClient = mod.OkxDemoClient;
      demoClient = new OkxDemoClient(feed);
      if (tradeMode === 'okx_demo') {
        demoClient.startSync();
        runner.engine = demoClient;
        ai.engine = demoClient;
      }
      loadedMtime.demo = curDemoMtime;
      reloaded.push('欧易模拟盘模块');
    }
  } catch (e) {
    console.error('热重载 okxDemoClient 失败:', e.message);
  }

  try {
    const curIntelMtime = fs.statSync(INTEL_PATH).mtimeMs;
    if (curIntelMtime !== loadedMtime.intel) {
      okxIntel.stop();
      delete require.cache[INTEL_PATH];
      const mod = require(INTEL_PATH);
      OkxIntel = mod.OkxIntel;
      okxIntel = new OkxIntel();
      okxIntel.start();
      ai.intel = okxIntel;
      runner.intel = okxIntel;
      loadedMtime.intel = curIntelMtime;
      reloaded.push('欧易策略情报');
    }
  } catch (e) {
    console.error('热重载 okxIntel 失败:', e.message);
  }

  try {
    const curAiMtime = fs.statSync(AI_PATH).mtimeMs;
    if (curAiMtime !== loadedMtime.ai) {
      ai.stop();
      delete require.cache[AI_PATH];
      const mod = require(AI_PATH);
      AiAdvisor = mod.AiAdvisor;
      ai = new AiAdvisor(feed, activeEngine(), okxIntel);
      runner.ai = ai;
      loadedMtime.ai = curAiMtime;
      reloaded.push('AI分析模块');
    }
  } catch (e) {
    console.error('热重载 aiAdvisor 失败:', e.message);
  }

  try {
    const curStratMtime = fs.statSync(STRATEGY_PATH).mtimeMs;
    if (curStratMtime !== loadedMtime.strategy) {
      const wasRunning = runner.running;
      const prevId = runner.activeStrategyId;
      const prevSym = runner.targetInstId;
      const prevParams = { ...runner.params };
      runner.stop(true);
      delete require.cache[STRATEGY_PATH];
      const mod = require(STRATEGY_PATH);
      StrategyRunner = mod.StrategyRunner;
      runner = new StrategyRunner(feed, activeEngine(), ai, okxIntel);
      if (wasRunning) {
        try { runner.start(prevId, prevSym, prevParams); } catch (_) {}
      }
      loadedMtime.strategy = curStratMtime;
      reloaded.push('策略引擎');
    }
  } catch (e) {
    console.error('热重载 strategies 失败:', e.message);
  }

  if (reloaded.length > 0) {
    activeEngine().addLog('INFO', `[F5 热更新] 已自动重载最新后端模块：${reloaded.join('、')}`);
  }
  return reloaded;
}

function sendJson(res, statusCode, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (_) { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const pathname = parsedUrl.pathname;

    if (req.method === 'GET' && pathname === '/api/state') {
      const market = feed.getSnapshot();
      const account = tradeMode === 'okx_demo'
        ? demoClient.getSummary()
        : engine.getSummary(market.tickers, market.books);
      return sendJson(res, 200, {
        ok: true,
        serverTime: Date.now(),
        tradeMode,
        market,
        account,
        strategy: runner.getStatus(),
        ai: ai.getStatus(),
        okxIntel: okxIntel.getSnapshot(),
      });
    }

    // 刷新欧易官方策略广场与带单榜单
    if (req.method === 'POST' && pathname === '/api/okx-intel/refresh') {
      const snap = await okxIntel.refreshNow(feed.activeInstId);
      return sendJson(res, 200, { ok: true, okxIntel: snap });
    }

    // 获取全量可搜索 OKX USDT 永续合约列表（含 1张门槛与 14U 适配标签）
    if (req.method === 'GET' && pathname === '/api/instruments') {
      const q = parsedUrl.searchParams.get('q') || '';
      const list = feed.listInstruments(q).slice(0, 80);
      return sendJson(res, 200, { ok: true, activeInstId: feed.activeInstId, instruments: list });
    }

    // 切换当前交易品种（行情、盘口、逐笔、资金费率、欧易情报全量联动切换）
    if (req.method === 'POST' && pathname === '/api/symbol') {
      const body = await readBody(req);
      const nextInst = String(body.instId || 'XAU-USDT-SWAP').trim().toUpperCase();
      const meta = await feed.setActiveSymbol(nextInst);
      okxIntel.setTargetSymbol(nextInst);
      if (typeof demoClient.clearLastError === 'function') demoClient.clearLastError();
      return sendJson(res, 200, {
        ok: true,
        instId: nextInst,
        meta,
        ticker: feed.tickers[nextInst] || null,
        book: feed.books[nextInst] || null,
        trades: feed.trades[nextInst] || [],
      });
    }

    // 切换交易引擎：本地模拟盘 vs 欧易官方模拟盘 V5 API
    if (req.method === 'POST' && pathname === '/api/trade-mode') {
      const body = await readBody(req);
      const next = body.tradeMode === 'okx_demo' ? 'okx_demo' : 'local';
      tradeMode = next;
      runner.stop(true);
      if (tradeMode === 'okx_demo') {
        demoClient.startSync();
        await demoClient.syncNow();
        runner.engine = demoClient;
        ai.engine = demoClient;
      } else {
        demoClient.stopSync();
        runner.engine = engine;
        ai.engine = engine;
      }
      return sendJson(res, 200, {
        ok: true,
        tradeMode,
        account: tradeMode === 'okx_demo' ? demoClient.getSummary() : engine.getSummary(feed.tickers, feed.books),
      });
    }

    if (req.method === 'GET' && pathname === '/api/candles') {
      const instId = (parsedUrl.searchParams.get('instId') || feed.activeInstId || 'XAU-USDT-SWAP').toUpperCase();
      const bar = parsedUrl.searchParams.get('bar') || '15m';
      const limit = Math.min(300, Math.max(20, Number(parsedUrl.searchParams.get('limit')) || 150));
      const after = parsedUrl.searchParams.get('after') || '';
      if (!instId.endsWith('-USDT-SWAP')) {
        return sendJson(res, 400, { ok: false, error: '仅支持 OKX USDT 永续合约 (*-USDT-SWAP)' });
      }
      const list = after
        ? await feed.getHistoryCandles(instId, bar, after, limit)
        : await feed.getCandles(instId, bar, limit);
      return sendJson(res, 200, { ok: true, instId, bar, candles: list });
    }

    // 下单（支持市价单 market / 限价单 limit）
    if (req.method === 'POST' && pathname === '/api/order') {
      const body = await readBody(req);
      const instId = body.instId;
      const direction = body.direction === 'short' ? 'short' : 'long';
      const lev = Math.min(100, Math.max(1, Math.round(Number(body.leverage) || 1)));

      if (tradeMode === 'okx_demo') {
        const result = await demoClient.placeOrder({
          instId,
          direction,
          orderType: body.orderType || 'limit',
          limitPrice: body.limitPrice,
          marginUsdt: body.marginUsdt,
          leverage: lev,
          ticker: feed.tickers[instId],
        });
        return sendJson(res, 200, {
          ok: true,
          order: body.orderType === 'limit' ? { limitPrice: result.price, id: result.ordId } : null,
          trade: body.orderType !== 'limit' ? result : null,
          account: demoClient.getSummary(),
        });
      }

      if (body.orderType === 'limit') {
        const order = engine.placeLimitOrder({
          instId,
          kind: 'open',
          direction,
          limitPrice: body.limitPrice,
          marginUsdt: body.marginUsdt,
          leverage: lev,
          source: '手动限价',
        });
        return sendJson(res, 200, { ok: true, order, account: engine.getSummary(feed.tickers, feed.books) });
      }

      const estNotional = (Number(body.marginUsdt) || 0) * lev;
      const exec = feed.getSlippageExecution(instId, direction, estNotional);
      if (!exec.fillPrice || exec.fillPrice <= 0) {
        return sendJson(res, 400, { ok: false, error: '实盘买卖盘口尚未就绪，请稍候重试' });
      }
      const trade = engine.openPosition({
        instId,
        direction,
        marginUsdt: body.marginUsdt,
        leverage: lev,
        price: exec.fillPrice,
        slippageCost: exec.slippageCostUsdt,
        orderType: 'taker',
        source: '手动市价',
        tickers: feed.tickers,
      });
      return sendJson(res, 200, { ok: true, trade, account: engine.getSummary(feed.tickers, feed.books) });
    }

    // 撤单
    if (req.method === 'POST' && pathname === '/api/cancel-order') {
      const body = await readBody(req);
      if (tradeMode === 'okx_demo') {
        const ok = await demoClient.cancelOrder(body.orderId, body.instId || 'XAU-USDT-SWAP');
        return sendJson(res, 200, { ok, account: demoClient.getSummary() });
      }
      const ok = engine.cancelLimitOrder(body.orderId, '手动撤单');
      return sendJson(res, 200, { ok, account: engine.getSummary(feed.tickers, feed.books) });
    }

    // 平仓（用户手动平仓时，立刻自动停止一切策略并关闭 Gemini AI 开关！）
    if (req.method === 'POST' && pathname === '/api/close') {
      const body = await readBody(req);
      const instId = body.instId;
      const direction = body.direction === 'short' ? 'short' : 'long';
      runner.stop();
      ai.updateConfig({ enabled: false });
      activeEngine().addLog('INFO', '[手动平仓] 已自动停止全部自动策略并关闭 Gemini AI');
      if (tradeMode === 'okx_demo') {
        const trade = await demoClient._closePositionRemote({ instId, direction, source: '手动平仓' });
        return sendJson(res, 200, { ok: true, trade, account: demoClient.getSummary(), strategy: runner.getStatus(), ai: ai.getStatus() });
      }
      const execSide = direction === 'long' ? 'short' : 'long';
      const pos = engine.state.positions[`${instId}:${direction}`];
      const estNotional = pos ? pos.qty * (feed.tickers[instId]?.last || pos.avgEntry) * (Number(body.ratio) || 1) : 0;
      const exec = feed.getSlippageExecution(instId, execSide, estNotional);
      if (!exec.fillPrice || exec.fillPrice <= 0) {
        return sendJson(res, 400, { ok: false, error: '实盘买卖盘口尚未就绪' });
      }
      const trade = engine.closePosition({
        instId,
        direction,
        ratio: body.ratio || 1,
        price: exec.fillPrice,
        slippageCost: exec.slippageCostUsdt,
        orderType: 'taker',
        source: '手动平仓',
        tickers: feed.tickers,
      });
      return sendJson(res, 200, { ok: true, trade, account: engine.getSummary(feed.tickers, feed.books), strategy: runner.getStatus(), ai: ai.getStatus() });
    }

    // 切换全仓/逐仓保证金模式（对齐欧易官方）
    if (req.method === 'POST' && pathname === '/api/margin-mode') {
      const body = await readBody(req);
      if (tradeMode === 'okx_demo') {
        const mode = await demoClient.setMarginMode(body.marginMode);
        return sendJson(res, 200, { ok: true, marginMode: mode, account: demoClient.getSummary() });
      }
      const mode = engine.setMarginMode(body.marginMode);
      return sendJson(res, 200, { ok: true, marginMode: mode, account: engine.getSummary(feed.tickers, feed.books) });
    }

    // 更新欧易模拟盘 API 密钥配置（保存在本地 data/okx_demo.json，不入库）
    if (req.method === 'POST' && pathname === '/api/okx-demo/config') {
      const body = await readBody(req);
      const account = await demoClient.updateConfig({
        apiKey: body.apiKey,
        secretKey: body.secretKey,
        passphrase: body.passphrase,
        simulated: body.simulated !== false,
      });
      return sendJson(res, 200, { ok: true, account });
    }

    // 手动关闭/清空最近一条报错提示
    if (req.method === 'POST' && pathname === '/api/clear-error') {
      if (typeof demoClient.clearLastError === 'function') demoClient.clearLastError();
      ai.lastError = '';
      return sendJson(res, 200, { ok: true });
    }

    // 重置 14U（或自定义小资金）模拟基准与盈亏统计（欧易模拟盘模式专用）
    if (req.method === 'POST' && pathname === '/api/okx-demo/reset-virtual') {
      const body = await readBody(req);
      const cap = Math.max(1, Number(body.capUsdt) || 14);
      await demoClient.syncNow();
      demoClient.resetVirtualLedger(cap);
      return sendJson(res, 200, { ok: true, account: demoClient.getSummary() });
    }

    // 清空交易详单（本地模式清记录，欧易模拟盘模式按时间戳清空当前视图）
    if (req.method === 'POST' && pathname === '/api/clear-trades') {
      if (tradeMode === 'okx_demo') {
        demoClient.clearTrades();
        return sendJson(res, 200, { ok: true, account: demoClient.getSummary() });
      }
      engine.clearTrades();
      return sendJson(res, 200, { ok: true, account: engine.getSummary(feed.tickers, feed.books) });
    }

    // 重置模拟资金（默认 100 U）
    if (req.method === 'POST' && pathname === '/api/reset') {
      const body = await readBody(req);
      runner.stop(true);
      engine.reset(body.initialUsdt ?? 100);
      return sendJson(res, 200, { ok: true, account: engine.getSummary(feed.tickers, feed.books) });
    }

    // Gemini AI 开关与参数配置
    if (req.method === 'POST' && pathname === '/api/ai/config') {
      const body = await readBody(req);
      const status = ai.updateConfig(body || {});
      return sendJson(res, 200, { ok: true, ai: status });
    }

    // 立即触发一次 Gemini AI 实盘行情分析
    if (req.method === 'POST' && pathname === '/api/ai/analyze') {
      const body = await readBody(req);
      const result = await ai.analyzeNow(body.instId || feed.activeInstId || 'XAU-USDT-SWAP', true);
      return sendJson(res, 200, { ok: true, analysis: result, ai: ai.getStatus() });
    }

    // 一键刷新并让 AI 抄欧易策略广场+带单员最新最优策略参数
    if (req.method === 'POST' && pathname === '/api/ai/refresh-strategy') {
      const body = await readBody(req);
      const picked = await ai.suggestBestStrategy(body.instId || feed.activeInstId || 'XAU-USDT-SWAP');
      return sendJson(res, 200, { ok: true, picked, ai: ai.getStatus(), okxIntel: okxIntel.getSnapshot() });
    }

    // 策略启停控制
    if (req.method === 'POST' && pathname === '/api/strategy') {
      const body = await readBody(req);
      if (body.action === 'stop') {
        if (typeof demoClient.clearLastError === 'function') demoClient.clearLastError();
        return sendJson(res, 200, { ok: true, strategy: runner.stop() });
      }
      if (typeof demoClient.clearLastError === 'function') demoClient.clearLastError();
      runner.engine = activeEngine();
      ai.engine = activeEngine();
      const targetSym = body.instId || feed.activeInstId || 'XAU-USDT-SWAP';
      const status = runner.start(body.strategyId || 'martingale_14u', targetSym, body.params || {});
      return sendJson(res, 200, { ok: true, strategy: status });
    }

    // 导出完整交易详单 CSV（带 UTF-8 BOM，Excel 直接打开不乱码）
    if (req.method === 'GET' && pathname === '/api/trades.csv') {
      const headers = ['序号', '时间', '标的', '操作', '杠杆', '方式', '费率', '开仓价', '成交价', '涨跌幅%', '数量', '保证金(U)', '名义仓位(U)', '本笔手续费(U)', '双边总手续费(U)', '滑点磨损(U)', '资金费(U)', '毛盈亏(U)', '扣全费净盈亏(U)', '净ROE%', '持仓秒数', '成交后总权益(U)', '来源'];
      const rows = [headers.join(',')];
      for (const t of engine.state.trades) {
        const line = [
          t.seq || '',
          `"${new Date(t.ts).toLocaleString()}"`,
          t.instId,
          t.action,
          `${t.leverage || 1}x`,
          t.orderType || '',
          t.feeRatePct || '',
          Number(t.entryPrice || t.price).toFixed(2),
          Number(t.price).toFixed(2),
          Number(t.priceChangePct || 0).toFixed(3),
          Number(t.qty).toFixed(6),
          Number(t.margin || 0).toFixed(2),
          Number(t.notional || 0).toFixed(2),
          Number(t.fee || 0).toFixed(4),
          Number(t.totalFee || t.fee || 0).toFixed(4),
          Number(t.slippage || 0).toFixed(4),
          Number(t.funding || 0).toFixed(4),
          Number(t.grossPnl || 0).toFixed(4),
          Number(t.pnl || 0).toFixed(4),
          Number(t.roePct || 0).toFixed(2),
          t.holdSec || 0,
          Number(t.equityAfter || 0).toFixed(2),
          `"${(t.source || '').replace(/"/g, '""')}"`,
        ];
        rows.push(line.join(','));
      }
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="okx_quant_trades.csv"',
      });
      return res.end('\uFEFF' + rows.join('\r\n'));
    }

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      hotReloadIfChanged();
      const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      return res.end(html);
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message || String(err) });
  }
});

async function bootstrap() {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`OKX 实盘模拟量化服务已启动: http://127.0.0.1:${PORT}`);
  });
  feed.start().catch((err) => {
    console.error('行情启动异常:', err.message);
  });
  okxIntel.start();
}

process.on('SIGINT', () => {
  runner.stop(true);
  ai.stop();
  okxIntel.stop();
  demoClient.stopSync();
  feed.stop();
  server.close(() => process.exit(0));
});

bootstrap().catch((err) => {
  console.error('启动失败:', err);
  process.exit(1);
});
