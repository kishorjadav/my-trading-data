import { json } from "@sveltejs/kit";

const BINANCE_FAPI = "https://fapi.binance.com";
const BYBIT_API = "https://api.bybit.com";
const CANDIDATE_SYMBOLS = ["XAUUSDT", "PAXGUSDT"];

function formatAmount(usdValue) {
  if (usdValue >= 1e9) return `${(usdValue / 1e9).toFixed(1)}B`;
  if (usdValue >= 1e6) return `${(usdValue / 1e6).toFixed(1)}M`;
  if (usdValue >= 1e3) return `${(usdValue / 1e3).toFixed(1)}K`;
  return usdValue.toFixed(0);
}

async function fetchBinanceSnapshot(symbol) {
  const headers = {
    Accept: "application/json",
    "User-Agent": "Mozilla/5.0"
  };

  const [tickerRes, premiumRes, oiRes, depthRes] = await Promise.all([
    fetch(`${BINANCE_FAPI}/fapi/v1/ticker/24hr?symbol=${symbol}`, { cache: "no-store", headers }),
    fetch(`${BINANCE_FAPI}/fapi/v1/premiumIndex?symbol=${symbol}`, { cache: "no-store", headers }),
    fetch(`${BINANCE_FAPI}/fapi/v1/openInterest?symbol=${symbol}`, { cache: "no-store", headers }),
    fetch(`${BINANCE_FAPI}/fapi/v1/depth?symbol=${symbol}&limit=50`, { cache: "no-store", headers })
  ]);

  if (!tickerRes.ok || !premiumRes.ok) {
    return null;
  }

  const ticker = await tickerRes.json();
  const premium = await premiumRes.json();
  const oiData = oiRes.ok ? await oiRes.json() : null;
  const depth = depthRes.ok ? await depthRes.json() : { asks: [], bids: [] };

  const markPrice = Number(premium.markPrice || ticker.lastPrice);
  if (!Number.isFinite(markPrice) || markPrice <= 0) {
    return null;
  }

  const oiContracts = Number(oiData?.openInterest || 0);
  const quoteVol = Number(ticker.quoteVolume || 0);
  const notionalBase = oiContracts > 0 ? oiContracts * markPrice : quoteVol * 0.25;

  return {
    symbol,
    source: "binance",
    markPrice,
    notionalBase: notionalBase > 0 ? notionalBase : 50_000_000,
    asks: Array.isArray(depth.asks) ? depth.asks : [],
    bids: Array.isArray(depth.bids) ? depth.bids : []
  };
}

async function fetchBybitSnapshot(symbol) {
  const res = await fetch(
    `${BYBIT_API}/v5/market/tickers?category=linear&symbol=${symbol}`,
    {
      cache: "no-store",
      headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0" }
    }
  );

  if (!res.ok) return null;
  const data = await res.json();
  const item = data?.result?.list?.[0];
  if (!item) return null;

  const markPrice = Number(item.markPrice || item.lastPrice);
  if (!Number.isFinite(markPrice) || markPrice <= 0) return null;

  const oiValue = Number(item.openInterestValue || 0);
  const turnover24h = Number(item.turnover24h || 0);
  const notionalBase = oiValue > 0 ? oiValue : turnover24h > 0 ? turnover24h * 0.25 : 50_000_000;

  return {
    symbol,
    source: "bybit",
    markPrice,
    notionalBase,
    asks: [],
    bids: []
  };
}

function buildLiquidationClusters(snapshot) {
  const { markPrice, notionalBase, asks, bids } = snapshot;

  const tiers = [
    { offsetPct: 0.0085, weight: 0.055 },
    { offsetPct: 0.0145, weight: 0.145 },
    { offsetPct: 0.0215, weight: 0.095 },
    { offsetPct: 0.0295, weight: 0.075 },
    { offsetPct: 0.0385, weight: 0.045 },
    { offsetPct: 0.049, weight: 0.032 },
    { offsetPct: 0.062, weight: 0.048 }
  ];

  const askLiquidity = asks.reduce((sum, [p, q]) => sum + Number(p) * Number(q), 0);
  const bidLiquidity = bids.reduce((sum, [p, q]) => sum + Number(p) * Number(q), 0);
  const totalBook = askLiquidity + bidLiquidity;
  const shortTilt = totalBook > 0 ? 0.85 + (askLiquidity / totalBook) * 0.3 : 1;
  const longTilt = totalBook > 0 ? 0.85 + (bidLiquidity / totalBook) * 0.3 : 1;

  const above = [...tiers].reverse().map((tier) => {
    const price = Number((markPrice * (1 + tier.offsetPct)).toFixed(2));
    const estUsd = notionalBase * tier.weight * shortTilt;
    return {
      price,
      priceFormatted: price.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }),
      amount: formatAmount(estUsd),
      pctFromPrice: `+${(tier.offsetPct * 100).toFixed(2)}%`
    };
  });

  const below = tiers.map((tier) => {
    const price = Number((markPrice * (1 - tier.offsetPct)).toFixed(2));
    const estUsd = notionalBase * tier.weight * longTilt;
    return {
      price,
      priceFormatted: price.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }),
      amount: formatAmount(estUsd),
      pctFromPrice: `-${(tier.offsetPct * 100).toFixed(2)}%`
    };
  });

  return { above, below };
}

export async function GET() {
  try {
    let snapshot = null;

    for (const sym of CANDIDATE_SYMBOLS) {
      snapshot = await fetchBinanceSnapshot(sym);
      if (snapshot) break;
    }

    if (!snapshot) {
      for (const sym of CANDIDATE_SYMBOLS) {
        snapshot = await fetchBybitSnapshot(sym);
        if (snapshot) break;
      }
    }

    if (!snapshot) {
      return json(
        {
          symbol: "XAU",
          above: [],
          below: [],
          error: "Unable to fetch live XAUUSDT / PAXGUSDT data from Binance or Bybit"
        },
        { status: 502 }
      );
    }

    const { above, below } = buildLiquidationClusters(snapshot);

    return json({
      symbol: "XAU",
      sourceSymbol: snapshot.symbol,
      sourceExchange: snapshot.source,
      markPrice: snapshot.markPrice,
      above,
      below,
      updatedAt: new Date().toISOString()
    });
  } catch (err) {
    return json(
      {
        symbol: "XAU",
        above: [],
        below: [],
        error: err instanceof Error ? err.message : "Failed to compute live XAU levels"
      },
      { status: 500 }
    );
  }
}