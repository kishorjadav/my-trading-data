<script>
  import { onMount } from "svelte";

  export let sourceUrl = "/api/xau-levels";
  export let title = "Key liquidation levels";
  export let symbol = "XAU";

  let sourceSymbol = "";
  let markPrice = null;
  let above = [];
  let below = [];
  let updatedAt = "";
  let loading = false;
  let errorMessage = "";

  function parseAmountToNumber(amount) {
    if (typeof amount === "number") return Number.isFinite(amount) ? amount : 0;
    if (!amount) return 0;

    const cleaned = String(amount).trim().replace(/,/g, "");
    const match = cleaned.match(/^(-?\d+(?:\.\d+)?)\s*([KMBT])?$/i);
    if (!match) {
      const num = Number(cleaned);
      return Number.isFinite(num) ? num : 0;
    }

    const base = Number(match[1]);
    const suffix = (match[2] || "").toUpperCase();
    const multipliers = {
      K: 1e3,
      M: 1e6,
      B: 1e9,
      T: 1e12
    };

    return base * (multipliers[suffix] || 1);
  }

  function normalizeLevel(item, side) {
    const rawPrice = item?.price ?? item?.level ?? 0;
    const priceNum =
      typeof rawPrice === "number"
        ? rawPrice
        : Number(String(rawPrice).replace(/,/g, ""));

    const priceFormatted =
      item?.priceFormatted ||
      (Number.isFinite(priceNum)
        ? priceNum.toLocaleString("en-US", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
          })
        : String(rawPrice));

    const amountText = item?.amount ?? "0";
    const numericAmount = parseAmountToNumber(amountText);

    const pctRaw = item?.pctFromPrice ?? item?.pct ?? item?.percent ?? "";
    const pctText =
      pctRaw === "" || pctRaw === null || pctRaw === undefined
        ? ""
        : String(pctRaw).includes("%")
          ? String(pctRaw)
          : `${pctRaw}%`;

    return {
      side,
      price: Number.isFinite(priceNum) ? priceNum : 0,
      priceFormatted,
      amount: String(amountText),
      numericAmount,
      pctFromPrice: pctText
    };
  }

  function withBarWidths(rows) {
    const maxVal = rows.reduce((acc, row) => Math.max(acc, row.numericAmount), 0);
    return rows.map((row) => ({
      ...row,
      barWidth: maxVal > 0 ? Math.max(8, Math.round((row.numericAmount / maxVal) * 100)) : 8
    }));
  }

  export async function loadLevels() {
    loading = true;
    errorMessage = "";

    try {
      const separator = sourceUrl.includes("?") ? "&" : "?";
      const urlWithBust = `${sourceUrl}${separator}t=${Date.now()}`;

      const res = await fetch(urlWithBust, { cache: "no-store" });
      const data = await res.json();

      if (!res.ok || data?.error) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }

      if (data?.symbol) symbol = data.symbol;
      sourceSymbol = data?.sourceSymbol || "";
      markPrice = Number.isFinite(Number(data?.markPrice)) ? Number(data.markPrice) : null;

      const rawAbove = Array.isArray(data?.above) ? data.above : [];
      const rawBelow = Array.isArray(data?.below) ? data.below : [];

      above = withBarWidths(rawAbove.map((item) => normalizeLevel(item, "above")));
      below = withBarWidths(rawBelow.map((item) => normalizeLevel(item, "below")));
      updatedAt = data?.updatedAt || new Date().toISOString();
    } catch (err) {
      errorMessage =
        err instanceof Error ? err.message : "Failed to load liquidation levels";
    } finally {
      loading = false;
    }
  }

  function formatTimestamp(isoString) {
    if (!isoString) return "Not synced yet";
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return isoString;
    return date.toLocaleString();
  }

  onMount(() => {
    loadLevels();
  });
</script>

<section class="liq-card">
  <header class="liq-header">
    <div>
      <div class="liq-title-row">
        <h3>{title}</h3>
        <span class="liq-symbol">{sourceSymbol || symbol}</span>
        {#if markPrice !== null}
          <span class="liq-mark">
            Mark: ${markPrice.toLocaleString("en-US", {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2
            })}
          </span>
        {/if}
      </div>
      <p class="liq-updated">Updated: {formatTimestamp(updatedAt)}</p>
    </div>

    <button
      type="button"
      class="liq-sync-btn"
      on:click={loadLevels}
      disabled={loading}
    >
      {loading ? "Syncing..." : "Sync"}
    </button>
  </header>

  {#if errorMessage}
    <div class="liq-error" role="alert">
      <strong>Sync error:</strong> {errorMessage}
    </div>
  {/if}

  <div class="liq-grid">
    <!-- Above · short liquidations -->
    <div class="liq-side">
      <div class="liq-side-head">
        <span class="dot short-dot"></span>
        <span>Above · short liquidations</span>
      </div>

      {#if above.length === 0}
        <p class="liq-empty">{loading ? "Loading short levels..." : "No short liquidation levels available."}</p>
      {:else}
        <ul class="liq-list">
          {#each above as row}
            <li class="liq-row">
              <div class="liq-bar short-bar" style="width: {row.barWidth}%;"></div>
              <div class="liq-row-content">
                <span class="liq-price">{row.priceFormatted}</span>
                <span class="liq-amount">{row.amount}</span>
                <span class="liq-pct short-pct">{row.pctFromPrice}</span>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>

    <!-- Below · long liquidations -->
    <div class="liq-side">
      <div class="liq-side-head">
        <span class="dot long-dot"></span>
        <span>Below · long liquidations</span>
      </div>

      {#if below.length === 0}
        <p class="liq-empty">{loading ? "Loading long levels..." : "No long liquidation levels available."}</p>
      {:else}
        <ul class="liq-list">
          {#each below as row}
            <li class="liq-row">
              <div class="liq-bar long-bar" style="width: {row.barWidth}%;"></div>
              <div class="liq-row-content">
                <span class="liq-price">{row.priceFormatted}</span>
                <span class="liq-amount">{row.amount}</span>
                <span class="liq-pct long-pct">{row.pctFromPrice}</span>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </div>
</section>

<style>
  .liq-card {
    background: #11151c;
    border: 1px solid #222938;
    border-radius: 12px;
    padding: 16px;
    color: #e6edf7;
    font-family: inherit;
  }

  .liq-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
  }

  .liq-title-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }

  .liq-title-row h3 {
    margin: 0;
    font-size: 1rem;
    font-weight: 600;
  }

  .liq-symbol {
    font-size: 0.75rem;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(250, 204, 21, 0.14);
    color: #facc15;
    border: 1px solid rgba(250, 204, 21, 0.3);
  }

  .liq-mark {
    font-size: 0.78rem;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 6px;
    background: #18202f;
    color: #cbd5e1;
    font-variant-numeric: tabular-nums;
  }

  .liq-updated {
    margin: 4px 0 0;
    font-size: 0.75rem;
    color: #8b9bb4;
  }

  .liq-sync-btn {
    background: #1d2636;
    color: #f8fafc;
    border: 1px solid #334155;
    border-radius: 8px;
    padding: 6px 12px;
    font-size: 0.82rem;
    font-weight: 500;
    cursor: pointer;
  }

  .liq-sync-btn:hover:not(:disabled) {
    background: #273449;
  }

  .liq-sync-btn:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .liq-error {
    margin-bottom: 14px;
    padding: 10px 12px;
    border-radius: 8px;
    background: rgba(239, 68, 68, 0.12);
    border: 1px solid rgba(239, 68, 68, 0.35);
    color: #fca5a5;
    font-size: 0.84rem;
  }

  .liq-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
    gap: 16px;
  }

  .liq-side {
    background: #0b0e14;
    border: 1px solid #1b2230;
    border-radius: 10px;
    padding: 12px;
  }

  .liq-side-head {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.84rem;
    font-weight: 600;
    margin-bottom: 10px;
    color: #cbd5e1;
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    display: inline-block;
  }

  .short-dot {
    background: #f87171;
  }

  .long-dot {
    background: #34d399;
  }

  .liq-empty {
    margin: 8px 0;
    font-size: 0.82rem;
    color: #64748b;
  }

  .liq-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .liq-row {
    position: relative;
    overflow: hidden;
    border-radius: 6px;
    border: 1px solid #18202c;
    background: #10151f;
  }

  .liq-bar {
    position: absolute;
    top: 0;
    bottom: 0;
    right: 0;
    opacity: 0.16;
    pointer-events: none;
  }

  .short-bar {
    background: #ef4444;
  }

  .long-bar {
    background: #10b981;
  }

  .liq-row-content {
    position: relative;
    z-index: 1;
    display: grid;
    grid-template-columns: 1fr auto auto;
    align-items: center;
    gap: 12px;
    padding: 7px 10px;
    font-size: 0.84rem;
  }

  .liq-price {
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .liq-amount {
    color: #e2e8f0;
    font-variant-numeric: tabular-nums;
  }

  .liq-pct {
    font-size: 0.78rem;
    font-variant-numeric: tabular-nums;
    min-width: 52px;
    text-align: right;
  }

  .short-pct {
    color: #fca5a5;
  }

  .long-pct {
    color: #6ee7b7;
  }
</style>