import { json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";

const RAW_GIST_URL = (env.XAU_GIST_RAW_URL || "").trim();

export async function GET({ fetch }) {
  if (!RAW_GIST_URL) {
    return json({
      symbol: "XAU",
      above: [],
      below: [],
      error: "Set XAU_GIST_RAW_URL in .env and Vercel environment variables"
    });
  }

  try {
    const separator = RAW_GIST_URL.includes("?") ? "&" : "?";
    const res = await fetch(`${RAW_GIST_URL}${separator}t=${Date.now()}`, {
      cache: "no-store"
    });

    if (!res.ok) {
      return json({
        symbol: "XAU",
        above: [],
        below: [],
        error: `Live Gist feed returned HTTP ${res.status}`
      });
    }

    const data = await res.json();
    return json({
      symbol: data.symbol || "XAU",
      above: Array.isArray(data.above) ? data.above : [],
      below: Array.isArray(data.below) ? data.below : [],
      updatedAt: data.updatedAt || new Date().toISOString()
    });
  } catch (err) {
    return json({
      symbol: "XAU",
      above: [],
      below: [],
      error: err instanceof Error ? err.message : "Failed to load live XAU levels"
    });
  }
}