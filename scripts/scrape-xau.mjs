import { chromium } from "playwright";

const GIST_ID = process.env.GIST_ID;
const GH_TOKEN = process.env.GH_TOKEN;

async function scrapeLevels() {
  if (!GIST_ID || !GH_TOKEN) {
    throw new Error("Missing GIST_ID or GH_TOKEN environment variables");
  }

  const browser = await chromium.launch({
    headless: false,
    args: ["--disable-blink-features=AutomationControlled"]
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "en-US"
  });

  const page = await context.newPage();

  try {
    await page.goto("https://www.coinglass.com/LiquidationHeatMap/XAU", {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });

    await page.waitForSelector("text=Key liquidation levels", { timeout: 30000 });
    await page.waitForTimeout(5000);

    const parsed = await page.evaluate(() => {
      const lines = (document.body?.innerText || "")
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
        if (/market overview/i.test(line)) {
          side = null;
          continue;
        }
        if (!side) continue;

        // Pattern A: price on one line, then amount (e.g. 2.4M) and pct (e.g. +3.78% or -0.79%) nearby
        const priceMatch = line.match(/^([\d,]+(?:\.\d+)?)$/);
        if (priceMatch) {
          const priceFormatted = priceMatch[1];
          const price = Number(priceFormatted.replace(/,/g, ""));
          const next1 = lines[i + 1] || "";
          const next2 = lines[i + 2] || "";

          // Check if next1 is amount and next2 is pct
          if (/^[\d.]+[KMBT]?$/i.test(next1) && /^[+-]?\d+(?:\.\d+)?%$/.test(next2)) {
            const row = { price, priceFormatted, amount: next1, pctFromPrice: next2 };
            if (side === "above") above.push(row);
            if (side === "below") below.push(row);
            i += 2;
            continue;
          }

          // Check if next1 is "amount pct%" together
          const combined = next1.match(/^([\d.]+[KMBT]?)\s+([+-]?\d+(?:\.\d+)?%)$/i);
          if (combined) {
            const row = {
              price,
              priceFormatted,
              amount: combined[1],
              pctFromPrice: combined[2]
            };
            if (side === "above") above.push(row);
            if (side === "below") below.push(row);
            i += 1;
            continue;
          }
        }
      }

      return { above, below };
    });

    if (!parsed.above.length && !parsed.below.length) {
      throw new Error("Could not parse any Above/Below liquidation rows on page");
    }

    const payload = {
      symbol: "XAU",
      above: parsed.above,
      below: parsed.below,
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
      `Updated Gist! Above: ${parsed.above.length}, Below: ${parsed.below.length}, updatedAt: ${payload.updatedAt}`
    );
  } finally {
    await browser.close();
  }
}

scrapeLevels().catch((err) => {
  console.error(err);
  process.exit(1);
});