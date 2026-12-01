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
      waitUntil: "domcontentloaded",
      timeout: 60000
    });

    const heading = page.getByText("Key liquidation levels", { exact: false }).first();
    await heading.waitFor({ timeout: 30000 });
    await heading.scrollIntoViewIfNeeded();

    // Poll up to 20s for "From price" to populate instead of "—"
    let populated = false;
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(2000);
      const hasData = await page.evaluate(() => {
        const lines = (document.body?.innerText || "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const idx = lines.findIndex((l) => /^key liquidation levels$/i.test(l));
        if (idx === -1) return false;
        const slice = lines.slice(idx, idx + 35);
        const fromIdx = slice.findIndex((l) => /^from price$/i.test(l));
        const fromVal = fromIdx >= 0 ? slice[fromIdx + 1] : "—";
        return fromVal && fromVal !== "—" && /\d/.test(fromVal);
      });
      if (hasData) {
        populated = true;
        break;
      }
    }

    const result = await page.evaluate((didPopulate) => {
      const title = document.title;
      const bodyText = (document.body?.innerText || "").trim();
      const lines = bodyText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      const above = [];
      const below = [];
      let side = null;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/above.*short/i.test(line)) {
          side = "above";
          continue;
        }
        if (/below.*long/i.test(line)) {
          side = "below";
          continue;
        }
        if (/market overview|related tools|liquidation heatmaps of other coins/i.test(line)) {
          side = null;
          continue;
        }
        if (!side) continue;

        // Match single-line format: "4,250.5 12.4M +1.2%"
        const singleMatch = line.match(
          /^([\d,]+(?:\.\d+)?)\s+([\d.]+[KMBT]?)\s+([+-]?\d+(?:\.\d+)?%)$/i
        );
        if (singleMatch) {
          const row = {
            price: Number(singleMatch[1].replace(/,/g, "")),
            priceFormatted: singleMatch[1],
            amount: singleMatch[2],
            pctFromPrice: singleMatch[3]
          };
          if (side === "above") above.push(row);
          if (side === "below") below.push(row);
          continue;
        }

        // Match 3-line format: price, amount, pct on consecutive lines
        const priceMatch = line.match(/^[\d,]+(?:\.\d+)?$/);
        const amtMatch = (lines[i + 1] || "").match(/^[\d.]+[KMBT]?$/i);
        const pctMatch = (lines[i + 2] || "").match(/^[+-]?\d+(?:\.\d+)?%$/);
        if (priceMatch && amtMatch && pctMatch) {
          const row = {
            price: Number(priceMatch[0].replace(/,/g, "")),
            priceFormatted: priceMatch[0],
            amount: amtMatch[0],
            pctFromPrice: pctMatch[0]
          };
          if (side === "above") above.push(row);
          if (side === "below") below.push(row);
          i += 2;
        }
      }

      const keyIdx = lines.findIndex((l) => /^key liquidation levels$/i.test(l));
      const aroundKey = keyIdx >= 0 ? lines.slice(keyIdx, keyIdx + 45) : [];

      return {
        title,
        didPopulate,
        aroundKey,
        above,
        below
      };
    }, populated);

    if (!result.above.length && !result.below.length) {
      console.error("Debug info:", JSON.stringify(result, null, 2));
      throw new Error("Scraped empty levels from CoinGlass");
    }

    const payload = {
      symbol: "XAU",
      above: result.above,
      below: result.below,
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

    console.log(
      `Live XAU liquidation levels saved (above: ${result.above.length}, below: ${result.below.length}):`,
      payload.updatedAt
    );
  } finally {
    await browser.close();
  }
}

scrapeLevels().catch((err) => {
  console.error(err);
  process.exit(1);
});