import { chromium } from "playwright";

const COINPERPS_URL = "https://www.coinperps.com/gold-liquidation-heatmap";
const TARGET_API = process.env.XAU_LEVELS_POST_URL || "http://localhost:5178/api/xau-levels";

function parseDollarNumber(text) {
  if (!text) return null;
  const cleaned = text.replace(/[,$\s]/g, "").trim();
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

async function scrapeCoinperpsGold() {
  const browser = await chromium.launch({ headless: true });

  try {
    const page = await browser.newPage();
    await page.goto(COINPERPS_URL, { waitUntil: "networkidle", timeout: 45000 });

    // Wait for Key liquidation levels rows to render
    await page.waitForSelector("text=Key liquidation levels", { timeout: 20000 });
    await page.waitForTimeout(2500);

    const extracted = await page.evaluate(() => {
      const bodyText = document.body.innerText || "";
      const lines = bodyText
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);

      // Extract displayed reference price near "Price" or "$3,xxx"
      let markPrice = null;
      for (let i = 0; i < lines.length; i++) {
        if (/^\$?\d{1,2},\d{3}(?:\.\d+)?$/.test(lines[i])) {
          const val = Number(lines[i].replace(/[$,]/g, ""));
          if (val >= 1500 && val <= 10000) {
            markPrice = val;
            break;
          }
        }
      }

      // Collect rows/elements that contain a price ($3,xxx), percentage (+1.2% / -0.4%), and size ($6.9M)
      const rows = [];
      const candidates = Array.from(
        document.querySelectorAll("tr, [role='row'], div, li")
      );

      for (const el of candidates) {
        if (el.children.length > 8) continue;
        const txt = (el.innerText || "").replace(/\s+/g, " ").trim();
        if (!txt || txt.length > 140) continue;

        const priceMatch = txt.match(/\$?(\d{1,2},\d{3}(?:\.\d+)?)/);
        const pctMatch = txt.match(/([+-]\d+(?:\.\d+)?%)/);
        const sizeMatch = txt.match(/\$?(\d+(?:\.\d+)?[KMB])/i);

        if (priceMatch && pctMatch && sizeMatch) {
          rows.push({
            raw: txt,
            priceText: priceMatch[1],
            pctFromPrice: pctMatch[1],
            amount: sizeMatch[1].toUpperCase()
          });
        }
      }

      // Deduplicate by raw text
      const seen = new Set();
      const uniqueRows = rows.filter((r) => {
        if (seen.has(r.raw)) return false;
        seen.add(r.raw);
        return true;
      });

      const above = [];
      const below = [];

      for (const r of uniqueRows) {
        const price = Number(r.priceText.replace(/,/g, ""));
        const item = {
          price,
          priceFormatted: price.toLocaleString("en-US", {
            maximumFractionDigits: 0
          }),
          amount: r.amount,
          pctFromPrice: r.pctFromPrice
        };

        if (r.pctFromPrice.startsWith("+") || (markPrice && price > markPrice)) {
          above.push(item);
        } else if (r.pctFromPrice.startsWith("-") || (markPrice && price < markPrice)) {
          below.push(item);
        }
      }

      return { markPrice, above, below };
    });

    const payload = {
      symbol: "XAU",
      sourceSymbol: "XAU/USDT",
      sourceExchange: "coinperps",
      sourceName: "Coinperps Gold Heatmap (coinperps.com)",
      sourceUrl: COINPERPS_URL,
      markPrice: extracted.markPrice,
      above: extracted.above,
      below: extracted.below,
      updatedAt: new Date().toISOString()
    };

    const res = await fetch(TARGET_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    const resultText = await res.text();
    console.log("POST status:", res.status);
    console.log("Extracted counts -> above:", payload.above.length, "below:", payload.below.length);
    console.log("Server response:", resultText);
  } finally {
    await browser.close();
  }
}

scrapeCoinperpsGold().catch((err) => {
  console.error("Scrape failed:", err);
  process.exit(1);
});