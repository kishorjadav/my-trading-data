import { json } from "@sveltejs/kit";
import { chromium as playwrightCore } from "playwright-core";
import chromiumPkg from "@sparticuz/chromium";

const COINPERPS_URL = "https://www.coinperps.com/gold-liquidation-heatmap";

function normalizeLine(raw) {
  return String(raw || "")
    .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000]/g, " ")
    .replace(/[\u2010-\u2015\u2212\ufe58\ufe63\uff0d\u207b]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export async function GET() {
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
    await page.goto(COINPERPS_URL, {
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
      sourceUrl: COINPERPS_URL,
      fetchedAt: new Date().toISOString(),
      sectionLines
    });
  } catch (err) {
    return json(
      {
        ok: false,
        sourceUrl: COINPERPS_URL,
        error: err instanceof Error ? err.message : "Failed to fetch Coinperps page"
      },
      { status: 500 }
    );
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}