import { chromium } from "playwright";

const GIST_ID = process.env.GIST_ID;
const GH_TOKEN = process.env.GH_TOKEN;

async function scrapeLevels() {
  if (!GIST_ID || !GH_TOKEN) {
    throw new Error("Missing GIST_ID or GH_TOKEN environment variables");
  }

  const browser = await chromium.launch({
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-blink-features=AutomationControlled"
    ]
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "en-US",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
  });

  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  });

  const page = await context.newPage();

  try {
    await page.goto("https://www.coinglass.com/LiquidationHeatMap/XAU", {
      waitUntil: "networkidle",
      timeout: 60000
    });

    await page.waitForTimeout(5000);

    const debugInfo = await page.evaluate(() => {
      const title = document.title;
      const bodyText = (document.body?.innerText || "").trim();
      const lines = bodyText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      const keyIdx = lines.findIndex((l) => /key liquidation levels/i.test(l));
      const aroundKey = keyIdx >= 0 ? lines.slice(keyIdx, keyIdx + 50) : [];

      const above = [];
      const below = [];
      let side = null;

      for (const line of lines) {
        if (/above.*short/i.test(line)) {
          side = "above";
          continue;
        }
        if (/below.*long/i.test(line)) {
          side = "below";
          continue;
        }
        if (!side) continue;

        const match = line.match(
          /^([\d,]+(?:\.\d+)?)\s+([\d.]+[KMBT]?)\s+([+-]?\d+(?:\.\d+)?%)$/i
        );
        if (match) {
          const row = {
            price: Number(match[1].replace(/,/g, "")),
            priceFormatted: match[1],
            amount: match[2],
            pctFromPrice: match[3]
          };
          if (side === "above") above.push(row);
          if (side === "below") below.push(row);
        }
      }

      return {
        title,
        hasKeyHeading: /key liquidation levels/i.test(bodyText),
        hasAbove: /above.*short/i.test(bodyText),
        hasBelow: /below.*long/i.test(bodyText),
        aroundKey,
        above,
        below
      };
    });

    if (!debugInfo.above.length && !debugInfo.below.length) {
      console.error("Debug info:", JSON.stringify(debugInfo, null, 2));
      throw new Error("Scraped empty levels from CoinGlass");
    }

    const payload = {
      symbol: "XAU",
      above: debugInfo.above,
      below: debugInfo.below,
      updatedAt: new Date().toISOString()
    };

    const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${GH_TOKEN}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        files: {
          "xau-levels.json": {
            content: JSON.stringify(payload, null, 2)
          }
        }
      })
    });

    if (!res.ok) {
      throw new Error(`Failed to update Gist: HTTP ${res.status}`);
    }

    console.log("Live XAU liquidation levels saved:", payload.updatedAt);
  } finally {
    await browser.close();
  }
}

scrapeLevels().catch((err) => {
  console.error(err);
  process.exit(1);
});