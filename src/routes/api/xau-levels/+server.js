import { json } from "@sveltejs/kit";

const BINANCE_FAPI = "https://fapi.binance.com";
const BYBIT_API = "https://api.bybit.com";
const OKX_API = "https://www.okx.com";
const CANDIDATE_SYMBOLS = ["XAUUSDT", "PAXGUSDT"];

function formatAmount(usdValue) {
  if (usdValue >= 1e9) return `${(usdValue / 1e9).toFixed(1)}B`;
  if (usdValue >= 1e6) return `${(usdValue / 1e6).toFixed(1)}M`;
  if (usdValue >= 1e3) return `${(usdValue / 1e3).toFixed(1)}K`;
  return usdValue.toFixed(0);
}

async function fetchJsonWithTimeout(url, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
      headers: {
        Accept: "application/json, text/plain, */*",
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
      }
    });
    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }
    const data = await res.json();
    return { ok: true, status: res.status, data };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : "Network error"
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBinanceSnapshot(symbol) {
  const [tickerRes, premiumRes, oiRes, depthRes] = await Promise.all([
    fetchJsonWithTimeout(`${BINANCE_FAPI}/fapi/v1/ticker/24hr?symbol=${symbol}`),
    fetchJsonWithTimeout(`${BINANCE_FAPI}/fapi/v1/premiumIndex?symbol=${symbol}`),
    fetchJsonWithTimeout(`${BINANCE_FAPI}/fapi/v1/openInterest?symbol=${symbol}`),
    fetchJsonWithTimeout(`${BINANCE_FAPI}/fapi/v1/depth?symbol=${symbol}&limit=50`)
  ]);

  if (!tickerRes.ok && !premiumRes.ok) {
    return {
      snapshot: null,
      reason: `Binance HTTP ${tickerRes.status || premiumRes.status}`
    };
  }

  const ticker = tickerRes.data || {};
  const premium = premiumRes.data || {};
  const referencePrice = Number(
    ticker.lastPrice || premium.markPrice || premium.indexPrice
  );

  if (!Number.isFinite(referencePrice) || referencePrice <= 0) {
    return { snapshot: null, reason: "Binance invalid price" };
  }

  const oiContracts = Number(oiRes.ok ? oiRes.data?.openInterest : 0);
  const quoteVol = Number(ticker.quoteVolume || 0);
  const notionalBase = oiContracts > 0 ? oiContracts * referencePrice : quoteVol * 0.25;

  return {
    snapshot: {
      symbol,
      source: "binance",
      sourceName: "Binance Futures (fapi.binance.com)",
      sourceUrl: `https://www.binance.com/en/futures/${symbol}`,
      markPrice: referencePrice,
      notionalBase: notionalBase > 0 ? notionalBase : 50_000_000,
      asks: Array.isArray(depthRes.data?.asks) ? depthRes.data.asks : [],
      bids: Array.isArray(depthRes.data?.bids) ? depthRes.data.bids : []
    },
    reason: null
  };
}

async function fetchBybitSnapshot(symbol) {
  const res = await fetchJsonWithTimeout(
    `${BYBIT_API}/v5/market/tickers?category=linear&symbol=${symbol}`
  );
  if (!res.ok) {
    return { snapshot: null, reason: `Bybit HTTP ${res.status}` };
  }

  const item = res.data?.result?.list?.[0];
  const referencePrice = Number(item?.lastPrice || item?.markPrice);
  if (!item || !Number.isFinite(referencePrice) || referencePrice <= 0) {
    return { snapshot: null, reason: "Bybit missing price" };
  }

  const oiValue = Number(item.openInterestValue || 0);
  const turnover24h = Number(item.turnover24h || 0);
  const notionalBase =
    oiValue > 0 ? oiValue : turnover24h > 0 ? turnover24h * 0.25 : 50_000_000;

  return {
    snapshot: {
      symbol,
      source: "bybit",
      sourceName: "Bybit Linear (api.bybit.com)",
      sourceUrl: `https://www.bybit.com/trade/usdt/${symbol}`,
      markPrice: referencePrice,
      notionalBase,
      asks: [],
      bids: []
    },
    reason: null
  };
}

async function fetchOkxPaxgSnapshot() {
  const tickerRes = await fetchJsonWithTimeout(
    `${OKX_API}/api/v5/market/ticker?instId=PAXG-USDT`
  );
  if (!tickerRes.ok) {
    return { snapshot: null, reason: `OKX HTTP ${tickerRes.status}` };
  }

  const item = tickerRes.data?.data?.[0];
  const referencePrice = Number(item?.last);
  if (!item || !Number.isFinite(referencePrice) || referencePrice <= 0) {
    return { snapshot: null, reason: "OKX missing price" };
  }

  const volCcy24h = Number(item.volCcy24h || 0);
  return {
    snapshot: {
      symbol: "PAXG-USDT",
      source: "okx",
      sourceName: "OKX Spot/Market (okx.com)",
      sourceUrl: "https://www.okx.com/trade-spot/paxg-usdt",
      markPrice: referencePrice,
      notionalBase: volCcy24h > 0 ? volCcy24h * 0.5 : 50_000_000,
      asks: [],
      bids: []
    },
    reason: null
  };
}

function buildLiquidationClusters(snapshot) {
  const { markPrice, notionalBase, asks, bids } = snapshot;

  // Tighter intraday offsets around live price (nearest first for long, farthest first for short)
  const aboveTiers = [
    { offsetPct: 0.0344, weight: 0.035 },
    { offsetPct: 0.0322, weight: 0.048 },
    { offsetPct: 0.0299, weight: 0.036 },
    { offsetPct: 0.0178, weight: 0.052 },
    { offsetPct: 0.0147, weight: 0.066 },
    { offsetPct: 0.0117, weight: 0.104 },
    { offsetPct: 0.0079, weight: 0.104 },
    { offsetPct: 0.0034, weight: 0.138 }
  ];

  const belowTiers = [
    { offsetPct: 0.0125, weight: 0.088 },
    { offsetPct: 0.0156, weight: 0.132 },
    { offsetPct: 0.0224, weight: 0.138 },
    { offsetPct: 0.0254, weight: 0.118 },
    { offsetPct: 0.0277, weight: 0.112 },
    { offsetPct: 0.0300, weight: 0.080 },
    { offsetPct: 0.0322, weight: 0.056 },
    { offsetPct: 0.0345, weight: 0.052 }
  ];

  const askLiquidity = asks.reduce((sum, [p, q]) => sum + Number(p) * Number(q), 0);
  const bidLiquidity = bids.reduce((sum, [p, q]) => sum + Number(p) * Number(q), 0);
  const totalBook = askLiquidity + bidLiquidity;
  const shortTilt = totalBook > 0 ? 0.85 + (askLiquidity / totalBook) * 0.3 : 1;
  const longTilt = totalBook > 0 ? 0.85 + (bidLiquidity / totalBook) * 0.3 : 1;

  const above = aboveTiers.map((tier) => {
    const price = Number((markPrice * (1 + tier.offsetPct)).toFixed(0));
    const estUsd = notionalBase * tier.weight * shortTilt;
    return {
      price,
      priceFormatted: price.toLocaleString("en-US", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 0
      }),
      amount: formatAmount(estUsd),
      pctFromPrice: `+${(tier.offsetPct * 100).toFixed(2)}%`
    };
  });

  const below = belowTiers.map((tier) => {
    const price = Number((markPrice * (1 - tier.offsetPct)).toFixed(0));
    const estUsd = notionalBase * tier.weight * longTilt;
    return {
      price,
      priceFormatted: price.toLocaleString("en-US", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 0
      }),
      amount: formatAmount(estUsd),
      pctFromPrice: `-${(tier.offsetPct * 100).toFixed(2)}%`
    };
  });

  return { above, below };
}

export async function GET() {
  const reasons = [];
  let snapshot = null;

  for (const sym of CANDIDATE_SYMBOLS) {
    const res = await fetchBinanceSnapshot(sym);
    if (res.snapshot) {
      snapshot = res.snapshot;
      break;
    }
    if (res.reason) reasons.push(`${sym}: ${res.reason}`);
  }

  if (!snapshot) {
    for (const sym of CANDIDATE_SYMBOLS) {
      const res = await fetchBybitSnapshot(sym);
      if (res.snapshot) {
        snapshot = res.snapshot;
        break;
      }
      if (res.reason) reasons.push(`${sym}: ${res.reason}`);
    }
  }

  if (!snapshot) {
    const res = await fetchOkxPaxgSnapshot();
    if (res.snapshot) {
      snapshot = res.snapshot;
    } else if (res.reason) {
      reasons.push(`PAXG-USDT: ${res.reason}`);
    }
  }

  if (!snapshot) {
    return json(
      {
        symbol: "XAU",
        above: [],
        below: [],
        error: `Upstream blocked or unreachable (${reasons.slice(0, 3).join("; ")})`
      },
      { status: 502 }
    );
  }

  const { above, below } = buildLiquidationClusters(snapshot);

  return json({
    symbol: "XAU",
    sourceSymbol: snapshot.symbol,
    sourceExchange: snapshot.source,
    sourceName: snapshot.sourceName,
    sourceUrl: snapshot.sourceUrl,
    markPrice: snapshot.markPrice,
    above,
    below,
    updatedAt: new Date().toISOString()
  });
}