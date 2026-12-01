<script>
  import { onMount } from "svelte";

  export let sourceUrl = "/api/xau-levels";
  export let title = "Key liquidation levels";
  export let symbol = "XAU";

  let sourceSymbol = "";
  let dataSourceName = "";
  let dataSourceLink = "";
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
      dataSourceName = data?.sourceName || data?.sourceExchange || "";
      dataSourceLink = data?.sourceUrl || "";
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
    return date.toLocaleTimeString("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true
    });
  }

  onMount(() => {
    loadLevels();
  });
</script>

<section class="rounded-xl border border-zinc-700 bg-[#27272a] p-4 text-zinc-100 shadow-lg sm:p-6">
  <!-- Header -->
  <header class="flex flex-wrap items-center justify-between gap-3">
    <div>
      <div class="flex flex-wrap items-center gap-2.5">
        <h2 class="text-base font-semibold text-white sm:text-lg">
          {title}
        </h2>
        <span class="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-300 ring-1 ring-amber-400/35">
          {sourceSymbol || symbol}
        </span>
        {#if markPrice !== null}
          <span class="rounded-full border border-indigo-400/40 bg-indigo-500/20 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-indigo-200">
            Mark: ${markPrice.toLocaleString("en-US", {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2
            })}
          </span>
        {/if}
        {#if updatedAt}
          <span class="rounded-full border border-zinc-600 bg-zinc-900/70 px-2.5 py-0.5 text-xs font-medium text-zinc-300">
            Synced {formatTimestamp(updatedAt)} IST
          </span>
        {/if}
      </div>

      <div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
        <span>Estimated short and long liquidation clusters relative to live mark price.</span>
        {#if dataSourceName}
          <span>•</span>
          {#if dataSourceLink}
            <a
              href={dataSourceLink}
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900/80 px-2 py-0.5 font-medium text-zinc-200 transition hover:border-indigo-400 hover:text-indigo-300"
            >
              <span class="h-1.5 w-1.5 rounded-full bg-emerald-400"></span>
              <span>Source: {dataSourceName}</span>
            </a>
          {:else}
            <span class="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900/80 px-2 py-0.5 font-medium text-zinc-200">
              <span class="h-1.5 w-1.5 rounded-full bg-emerald-400"></span>
              <span>Source: {dataSourceName}</span>
            </span>
          {/if}
        {/if}
      </div>
    </div>

    <button
      type="button"
      on:click={loadLevels}
      disabled={loading}
      title="Refresh Liquidation Levels"
      aria-label="Refresh Liquidation Levels"
      class="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200 shadow-sm transition hover:border-indigo-400 hover:bg-indigo-500/20 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 disabled:cursor-not-allowed disabled:opacity-60"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="h-4 w-4 {loading ? 'animate-spin text-indigo-300' : ''}"
        aria-hidden="true"
      >
        <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
        <path d="M3 3v5h5" />
        <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
        <path d="M16 16h5v5" />
      </svg>
      <span>{loading ? "Syncing..." : "Sync"}</span>
    </button>
  </header>

  <!-- Error Alert -->
  {#if errorMessage}
    <div
      role="alert"
      class="mt-4 rounded-md border border-red-500/40 bg-red-950/50 px-4 py-3 text-xs text-red-200 sm:text-sm"
    >
      <strong class="font-semibold text-red-300">Sync error:</strong> {errorMessage}
    </div>
  {/if}

  <!-- Two-Column Clusters -->
  <div class="mt-5 grid grid-cols-1 gap-4 border-t border-zinc-700 pt-5 md:grid-cols-2">
    <!-- Above · short liquidations -->
    <div class="rounded-lg border border-zinc-700 bg-zinc-900/65 p-3.5">
      <div class="mb-3 flex items-center justify-between">
        <div class="flex items-center gap-2 text-xs font-semibold tracking-wider text-zinc-200 uppercase">
          <span class="h-2 w-2 rounded-full bg-red-400"></span>
          <span>Above · short liquidations</span>
        </div>
        <span class="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-semibold text-red-300 ring-1 ring-red-400/35">
          Resistance
        </span>
      </div>

      {#if above.length === 0}
        <p class="py-6 text-center text-xs text-zinc-400">
          {loading ? "Loading short levels..." : "No short liquidation levels available."}
        </p>
      {:else}
        <ul class="space-y-1.5">
          {#each above as row}
            <li class="relative overflow-hidden rounded-md border border-zinc-700/80 bg-[#27272a]">
              <div
                class="pointer-events-none absolute inset-y-0 right-0 bg-red-500/15 transition-all"
                style="width: {row.barWidth}%;"
              ></div>
              <div class="relative z-10 grid grid-cols-3 items-center gap-2 px-3 py-2 text-xs sm:text-sm">
                <span class="font-semibold tabular-nums text-white">
                  {row.priceFormatted}
                </span>
                <span class="text-center font-medium tabular-nums text-zinc-200">
                  {row.amount}
                </span>
                <span class="text-right text-xs font-semibold tabular-nums text-red-300">
                  {row.pctFromPrice}
                </span>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>

    <!-- Below · long liquidations -->
    <div class="rounded-lg border border-zinc-700 bg-zinc-900/65 p-3.5">
      <div class="mb-3 flex items-center justify-between">
        <div class="flex items-center gap-2 text-xs font-semibold tracking-wider text-zinc-200 uppercase">
          <span class="h-2 w-2 rounded-full bg-emerald-400"></span>
          <span>Below · long liquidations</span>
        </div>
        <span class="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-400/35">
          Support
        </span>
      </div>

      {#if below.length === 0}
        <p class="py-6 text-center text-xs text-zinc-400">
          {loading ? "Loading long levels..." : "No long liquidation levels available."}
        </p>
      {:else}
        <ul class="space-y-1.5">
          {#each below as row}
            <li class="relative overflow-hidden rounded-md border border-zinc-700/80 bg-[#27272a]">
              <div
                class="pointer-events-none absolute inset-y-0 right-0 bg-emerald-500/15 transition-all"
                style="width: {row.barWidth}%;"
              ></div>
              <div class="relative z-10 grid grid-cols-3 items-center gap-2 px-3 py-2 text-xs sm:text-sm">
                <span class="font-semibold tabular-nums text-white">
                  {row.priceFormatted}
                </span>
                <span class="text-center font-medium tabular-nums text-zinc-200">
                  {row.amount}
                </span>
                <span class="text-right text-xs font-semibold tabular-nums text-emerald-300">
                  {row.pctFromPrice}
                </span>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </div>
</section>