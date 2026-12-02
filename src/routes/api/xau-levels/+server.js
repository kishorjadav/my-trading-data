import { json } from "@sveltejs/kit";
import { chromium as playwrightCore } from "playwright-core";
import chromiumPkg from "@sparticuz/chromium";

const SOURCES = {
  XAU: {
    symbol: "XAU",
    label: "Gold (XAU)",
    sourceName: "Coinperps Gold Heatmap",
    sourceUrl: "https://www.coinperps.com/gold-liquidation-heatmap",
    minPrice: 1500,
    maxPrice: 15000
  },
  BTC: {
    symbol: "BTC",
    label: "Bitcoin (BTC)",
    sourceName: "Coinperps BTC Heatmap",
    sourceUrl: "https://www.coinperps.com/bitcoin-liquidation-heatmap",
    minPrice: 15000,
    maxPrice: 500000
  }
};

function normalizeLine(raw) {
  return String(raw || "")
    .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000]/g, " ")
    .replace(/[\u2010-\u2015\u2212\ufe58\ufe63\uff0d\u207b]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export async function GET({ url }) {
  const rawSymbol = String(url.searchParams.get("symbol") || "XAU").toUpperCase();
  const cfg = SOURCES[rawSymbol] || SOURCES.XAU;

  let browser;

  try {
    if (process.platform === "linux") {
      browser = await playwrightCore.launch({
        args: chromiumPkg.args,
        defaultViewport: chromiumPkg.defaultViewport,
        executablePath: await chromiumPkg.executablePath(),
        headless: true
      });
    } else {
      const { chromium } = await import("playwright");
      browser = await chromium.launch({
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox"]
      });
    }

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    });

    const page = await context.newPage();
    await page.goto(cfg.sourceUrl, {
      waitUntil: "domcontentloaded",
      timeout: 45000
    });

    await page.waitForSelector("text=/Key liquidation levels/i", {
      timeout: 25000
    });
    await page.waitForTimeout(2500);

    const bodyText = await page.evaluate(() => document.body.innerText || "");
    const lines = bodyText
      .split(/\r?\n/)
      .map(normalizeLine)
      .filter(Boolean);

    const keyIdx = lines.findIndex((l) => /key liquidation levels/i.test(l));
    const sectionLines = lines.slice(Math.max(0, keyIdx), (keyIdx >= 0 ? keyIdx : 0) + 220);

    return json({
      ok: true,
      symbol: cfg.symbol,
      label: cfg.label,
      sourceName: cfg.sourceName,
      sourceUrl: cfg.sourceUrl,
      minPrice: cfg.minPrice,
      maxPrice: cfg.maxPrice,
      fetchedAt: new Date().toISOString(),
      sectionLines
    });
  } catch (err) {
    return json(
      {
        ok: false,
        symbol: cfg.symbol,
        sourceUrl: cfg.sourceUrl,
        error: err instanceof Error ? err.message : `Failed to fetch ${cfg.symbol} Coinperps page`
      },
      { status: 500 }
    );
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}