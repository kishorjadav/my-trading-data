import { chromium } from "playwright";

const GIST_ID = process.env.GIST_ID;
const GH_TOKEN = process.env.GH_TOKEN;

async function scrapeLevels() {
  if (!GIST_ID || !GH_TOKEN) {
    throw new Error("Missing GIST_ID or GH_TOKEN environment variables");
  }

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
  });

  try {
    await page.goto("https://www.coinglass.com/LiquidationHeatMap/XAU", {
      waitUntil: "domcontentloaded",
      timeout: 45000
    });

    await page
      .getByText("Key liquidation levels", { exact: false })
      .first()
      .waitFor({ timeout: 30000 });
    await page.waitForTimeout(2500);

    const extracted = await page.evaluate(() => {
      const heading = Array.from(
        document.querySelectorAll("div, span, h1, h2, h3, h4")
      ).find((el) => el.textContent?.trim() === "Key liquidation levels");

      let card = heading?.parentElement;
      for (let i = 0; i < 6 && card; i++) {
        const txt = card.innerText || "";
        if (txt.includes("Above") && txt.includes("Below")) break;
        card = card.parentElement;
      }

      if (!card) return { above: [], below: [] };

      const lines = (card.innerText || "")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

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

      return { above, below };
    });

    if (!extracted.above.length && !extracted.below.length) {
      throw new Error("Scraped empty levels from CoinGlass");
    }

    const payload = {
      symbol: "XAU",
      above: extracted.above,
      below: extracted.below,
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