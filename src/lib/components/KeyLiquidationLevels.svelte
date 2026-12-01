<script>
  import { onMount, onDestroy } from "svelte";

  export let sourceName = "Coinperps Gold Heatmap (coinperps.com)";
  export let sourceUrl = "https://www.coinperps.com/gold-liquidation-heatmap";
  export let autoRefreshMs = 60000;

  let loading = true;
  let refreshing = false;
  let error = null;
  let markPrice = null;
  let above = [];
  let below = [];
  let updatedAt = null;
  let autoRefresh = false;
  let timerId = null;

  function clean(val) {
    return String(val ?? "")
      .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000]/g, " ")
      .replace(/[\u2010-\u2015\u2212\ufe58\ufe63\uff0d\u207b]/g, "-")
      .replace(/\s+/g, " ")
      .trim();
  }

  function readPrice(val) {
    const s = clean(val).replace(/^\$\s*/, "");
    if (!/^\d{1,2},\d{3}(?:\.\d+)?$/.test(s)) return null;
    const num = Number(s.replace(/,/g, ""));
    if (!Number.isFinite(num) || num < 1500 || num > 15000) return null;
    return { price: num, priceFormatted: s };
  }

  function readPct(val) {
    const s = clean(val);
    const m = s.match(/^([+-])?\s*(\d+(?:\.\d+)?)\s*%$/);
    if (!m) return null;
    const sign = m[1] || "";
    const num = Number(m[2]);
    if (!Number.isFinite(num)) return null;
    return {
      formatted: `${sign}${m[2]}%`,
      sign,
      num
    };
  }

  function readSize(val) {
    const s = clean(val).replace(/^\$\s*/, "");
    const m = s.match(/^(\d+(?:\.\d+)?)\s*([KMB])$/i);
    if (!m) return null;
    return `${m[1]}${m[2].toUpperCase()}`;
  }

  function sizeToNumeric(sizeStr) {
    const m = String(sizeStr || "").match(/^(\d+(?:\.\d+)?)([KMB])$/i);
    if (!m) return 0;
    const base = parseFloat(m[1]);
    const mult = { K: 1e3, M: 1e6, B: 1e9 }[m[2].toUpperCase()] || 1;
    return Number.isFinite(base) ? base * mult : 0;
  }

  function parseLines(rawLines) {
    const lines = (Array.isArray(rawLines) ? rawLines : []).map(clean).filter(Boolean);
    const nextAbove = [];
    const nextBelow = [];
    const seen = new Set();
    let detectedMark = null;

    for (let i = 1; i < lines.length; i++) {
      if (/^price$/i.test(lines[i - 1])) {
        const maybeMark = readPrice(lines[i]);
        if (maybeMark && !readPct(lines[i + 1] || "")) {
          detectedMark = maybeMark.price;
          break;
        }
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const p = readPrice(lines[i]);
      if (!p) continue;

      let pct = null;
      const sizes = [];

      for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
        if (readPrice(lines[j]) && /^price$/i.test(lines[j - 1] || "")) {
          break;
        }
        if (!pct) {
          const maybePct = readPct(lines[j]);
          if (maybePct) {
            pct = maybePct;
            continue;
          }
        }
        const maybeSize = readSize(lines[j]);
        if (maybeSize) {
          sizes.push(maybeSize);
        }
      }

      if (!pct || sizes.length === 0) {
        if (detectedMark === null && !pct) {
          detectedMark = p.price;
        }
        continue;
      }

      const amount = sizes[0];
      const cumulative = sizes[1] || null;
      const dedupeKey = `${p.price}|${pct.formatted}|${amount}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const row = {
        price: p.price,
        priceFormatted: p.priceFormatted,
        pctFromPrice: pct.formatted,
        amount,
        numericAmount: sizeToNumeric(amount),
        ...(cumulative ? { cumulative } : {})
      };

      if (pct.sign === "+") {
        nextAbove.push(row);
      } else if (pct.sign === "-") {
        nextBelow.push(row);
      } else if (detectedMark !== null) {
        if (p.price >= detectedMark) nextAbove.push(row);
        else nextBelow.push(row);
      }
    }

    if (detectedMark === null) {
      const sample = nextAbove[0] || nextBelow[0];
      if (sample) {
        const pctNum = parseFloat(sample.pctFromPrice);
        if (Number.isFinite(pctNum) && 1 + pctNum / 100 !== 0) {
          detectedMark = Math.round(sample.price / (1 + pctNum / 100));
        }
      }
    }

    const filteredBelow =
      detectedMark !== null
        ? nextBelow.filter((r, idx) => !(idx === 0 && r.price === detectedMark && nextBelow.length > 1))
        : nextBelow;

    return {
      markPrice: detectedMark,
      above: nextAbove,
      below: filteredBelow
    };
  }

  async function fetchLevels({ silent = false } = {}) {
    if (!silent) {
      loading = above.length === 0 && below.length === 0;
    }
    refreshing = true;
    error = null;

    try {
      const res = await fetch("/api/xau-levels");
      const payload = await res.json();

      if (!res.ok || !payload.ok) {
        throw new Error(payload.error || "Failed to load Coinperps data");
      }

      const lines = Array.isArray(payload.sectionLines) ? payload.sectionLines : [];
      const parsed = parseLines(lines);

      markPrice = parsed.markPrice;
      above = parsed.above;
      below = parsed.below;
      updatedAt = payload.fetchedAt || new Date().toISOString();

      if (above.length === 0 && below.length === 0) {
        error = "Connected to Coinperps, but no liquidation level rows matched.";
      }
    } catch (err) {
      error = err instanceof Error ? err.message : "Failed to load XAU levels";
    } finally {
      loading = false;
      refreshing = false;
    }
  }

  function syncTimer() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
    if (autoRefresh && autoRefreshMs > 0) {
      timerId = setInterval(() => {
        fetchLevels({ silent: true });
      }, autoRefreshMs);
    }
  }

  $: autoRefresh, syncTimer();

  onMount(() => {
    fetchLevels();
  });

  onDestroy(() => {
    if (timerId) clearInterval(timerId);
  });

  $: maxAboveAmount = Math.max(1, ...above.map((r) => r.numericAmount || 0));
  $: maxBelowAmount = Math.max(1, ...below.map((r) => r.numericAmount || 0));
  $: topAbovePrice = above.reduce(
    (best, r) => (!best || (r.numericAmount || 0) > (best.numericAmount || 0) ? r : best),
    null
  )?.price;
  $: topBelowPrice = below.reduce(
    (best, r) => (!best || (r.numericAmount || 0) > (best.numericAmount || 0) ? r : best),
    null
  )?.price;

  $: totalAboveM = (
    above.reduce((acc, r) => acc + (r.numericAmount || 0), 0) / 1e6
  ).toFixed(1);
  $: totalBelowM = (
    below.reduce((acc, r) => acc + (r.numericAmount || 0), 0) / 1e6
  ).toFixed(1);

  function formatPrice(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "$—";
    return `$${Number(val).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  }

  function formatTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
  }
</script>

<section
  class="xau-card relative overflow-hidden bg-[#27272a] p-4 text-zinc-100 shadow-2xl sm:p-6"
>
  <!-- Subtle ambient glow -->
  <div
    class="pointer-events-none -top-24 right-0 h-56 w-56 rounded-full bg-amber-500/10 blur-3xl absolute"
    aria-hidden="true"
  />
  <div
    class="pointer-events-none -bottom-24 left-0 h-56 w-56 rounded-full bg-indigo-500/10 blur-3xl absolute"
    aria-hidden="true"
  />

  <!-- Top Header -->
  <div class="relative flex flex-col gap-4 border-b border-zinc-800/80 pb-4 md:flex-row md:items-center md:justify-between">
    <div class="space-y-1.5">
      <div class="flex flex-wrap items-center gap-2">
        <span
          class="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1 text-xs font-semibold tracking-wider text-amber-300 uppercase"
        >
          <span class="h-1.5 w-1.5 rounded-full bg-amber-400 animate-pulse" />
          XAU · Key Liquidation Levels
        </span>

        <a
          href={sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-1 rounded-lg border border-zinc-700/80 bg-zinc-800/70 px-2.5 py-1 text-xs font-medium text-zinc-300 transition duration-200 hover:border-amber-400/40 hover:text-amber-200"
        >
          <span>{sourceName}</span>
          <span aria-hidden="true">↗</span>
        </a>
      </div>

      {#if !loading && !error && (above.length > 0 || below.length > 0)}
        <div class="flex flex-wrap items-center gap-3 text-xs text-zinc-400">
          <span>
            Shorts Above: <strong class="font-mono text-rose-300">${totalAboveM}M</strong>
          </span>
          <span class="text-zinc-700">•</span>
          <span>
            Longs Below: <strong class="font-mono text-emerald-300">${totalBelowM}M</strong>
          </span>
        </div>
      {/if}
    </div>

    <!-- Mark Price & Controls -->
    <div class="flex flex-wrap items-center justify-between gap-2.5 sm:justify-end">
      <div
        class="flex items-center gap-2 rounded-xl border border-amber-500/25 bg-zinc-950/90 px-3.5 py-2 shadow-inner"
      >
        <span class="text-[11px] font-medium tracking-wider text-zinc-400 uppercase">Mark</span>
        <span class="font-mono text-base font-bold text-amber-400 transition-all duration-300">
          {formatPrice(markPrice)}
        </span>
      </div>

      <button
        type="button"
        on:click={() => (autoRefresh = !autoRefresh)}
        class="rounded-xl border px-3 py-2 text-xs font-medium transition duration-200 {autoRefresh
          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
          : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'}"
        title="Toggle 60s auto-refresh"
      >
        {autoRefresh ? "Auto: 60s" : "Auto: Off"}
      </button>

      <button
        type="button"
        on:click={() => fetchLevels()}
        disabled={refreshing}
        class="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800/90 px-3.5 py-2 text-xs font-semibold text-zinc-100 transition duration-200 hover:border-zinc-500 hover:bg-zinc-700 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span class:animate-spin={refreshing} class="inline-block">↻</span>
        <span>{refreshing ? "Syncing..." : "Refresh"}</span>
      </button>

      {#if updatedAt}
        <span class="hidden font-mono text-[11px] text-zinc-500 sm:inline">
          {formatTime(updatedAt)}
        </span>
      {/if}
    </div>
  </div>

  <!-- States -->
  {#if loading}
    <div class="relative mt-5 grid grid-cols-1 gap-4 lg:grid-cols-2">
      {#each [0, 1] as col}
        <div class="space-y-2.5 rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-4">
          <div class="h-4 w-36 rounded bg-zinc-800 animate-pulse" />
          {#each [0, 1, 2, 3, 4] as _}
            <div class="h-11 w-full rounded-lg bg-zinc-900/90 animate-pulse" />
          {/each}
        </div>
      {/each}
    </div>
  {:else if error}
    <div
      class="relative mt-5 flex flex-col items-start justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-950/25 p-4 text-sm text-amber-200 sm:flex-row sm:items-center"
    >
      <span>{error}</span>
      <button
        type="button"
        on:click={() => fetchLevels()}
        class="rounded-lg border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-500/25"
      >
        Try Again
      </button>
    </div>
  {:else}
    <!-- Pivot Bar -->
    <div
      class="relative mt-4 flex items-center justify-between rounded-xl border border-amber-500/20 bg-gradient-to-r from-rose-500/10 via-amber-500/10 to-emerald-500/10 px-4 py-2 text-xs"
    >
      <span class="font-medium text-zinc-300">Current Gold Pivot</span>
      <span class="font-mono text-sm font-bold text-amber-300">{formatPrice(markPrice)}</span>
    </div>

    <!-- Two-Column Liquidation Grid -->
    <div class="relative mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
      <!-- Above Price (Short Clusters) -->
      <div class="rounded-xl border border-rose-500/20 bg-zinc-950/75 p-3.5 sm:p-4">
        <div class="mb-3 flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="h-2 w-2 rounded-full bg-rose-400" />
            <h3 class="text-xs font-semibold tracking-wider text-rose-300 uppercase">
              Above Price · Short Clusters
            </h3>
          </div>
          <span
            class="rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-0.5 font-mono text-xs font-semibold text-rose-300"
          >
            {above.length}
          </span>
        </div>

        {#if above.length === 0}
          <p class="py-6 text-center text-xs text-zinc-500">No liquidation clusters above price</p>
        {:else}
          <div class="space-y-2">
            {#each above as row, idx (row.price + "-" + row.pctFromPrice + "-" + idx)}
              {@const widthPct = Math.max(12, Math.min(100, Math.round(((row.numericAmount || 0) / maxAboveAmount) * 100)))}
              {@const isMagnet = row.price === topAbovePrice}
              <div
                style="--delay: {idx * 35}ms"
                class="row-enter group relative overflow-hidden rounded-xl border transition duration-200 hover:-translate-y-0.5 {isMagnet
                  ? 'border-rose-400/40 bg-zinc-900/95 shadow-md shadow-rose-950/30'
                  : 'border-zinc-800/80 bg-zinc-900/75 hover:border-zinc-700'}"
              >
                <!-- Depth bar -->
                <div
                  style="width: {widthPct}%"
                  class="pointer-events-none absolute inset-y-0 left-0 bg-gradient-to-r from-rose-500/20 to-rose-500/5 transition-all duration-500"
                  aria-hidden="true"
                />

                <div class="relative flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
                  <div class="flex items-center gap-2">
                    <span class="font-mono text-sm font-bold text-zinc-100">
                      ${row.priceFormatted ?? row.price}
                    </span>
                    <span
                      class="rounded-md bg-rose-500/15 px-1.5 py-0.5 font-mono text-xs font-medium text-rose-300"
                    >
                      {row.pctFromPrice}
                    </span>
                    {#if isMagnet}
                      <span
                        class="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-amber-300 uppercase"
                      >
                        Peak
                      </span>
                    {/if}
                  </div>

                  <div class="flex items-center gap-3 font-mono text-xs">
                    <span class="font-semibold text-amber-300">${row.amount}</span>
                    {#if row.cumulative}
                      <span class="rounded bg-zinc-800/90 px-1.5 py-0.5 text-zinc-400">
                        Cum ${row.cumulative}
                      </span>
                    {/if}
                  </div>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </div>

      <!-- Below Price (Long Clusters) -->
      <div class="rounded-xl border border-emerald-500/20 bg-zinc-950/75 p-3.5 sm:p-4">
        <div class="mb-3 flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="h-2 w-2 rounded-full bg-emerald-400" />
            <h3 class="text-xs font-semibold tracking-wider text-emerald-300 uppercase">
              Below Price · Long Clusters
            </h3>
          </div>
          <span
            class="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-xs font-semibold text-emerald-300"
          >
            {below.length}
          </span>
        </div>

        {#if below.length === 0}
          <p class="py-6 text-center text-xs text-zinc-500">No liquidation clusters below price</p>
        {:else}
          <div class="space-y-2">
            {#each below as row, idx (row.price + "-" + row.pctFromPrice + "-" + idx)}
              {@const widthPct = Math.max(12, Math.min(100, Math.round(((row.numericAmount || 0) / maxBelowAmount) * 100)))}
              {@const isMagnet = row.price === topBelowPrice}
              <div
                style="--delay: {idx * 35}ms"
                class="row-enter group relative overflow-hidden rounded-xl border transition duration-200 hover:-translate-y-0.5 {isMagnet
                  ? 'border-emerald-400/40 bg-zinc-900/95 shadow-md shadow-emerald-950/30'
                  : 'border-zinc-800/80 bg-zinc-900/75 hover:border-zinc-700'}"
              >
                <!-- Depth bar -->
                <div
                  style="width: {widthPct}%"
                  class="pointer-events-none absolute inset-y-0 left-0 bg-gradient-to-r from-emerald-500/20 to-emerald-500/5 transition-all duration-500"
                  aria-hidden="true"
                />

                <div class="relative flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
                  <div class="flex items-center gap-2">
                    <span class="font-mono text-sm font-bold text-zinc-100">
                      ${row.priceFormatted ?? row.price}
                    </span>
                    <span
                      class="rounded-md bg-emerald-500/15 px-1.5 py-0.5 font-mono text-xs font-medium text-emerald-300"
                    >
                      {row.pctFromPrice}
                    </span>
                    {#if isMagnet}
                      <span
                        class="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-amber-300 uppercase"
                      >
                        Peak
                      </span>
                    {/if}
                  </div>

                  <div class="flex items-center gap-3 font-mono text-xs">
                    <span class="font-semibold text-amber-300">${row.amount}</span>
                    {#if row.cumulative}
                      <span class="rounded bg-zinc-800/90 px-1.5 py-0.5 text-zinc-400">
                        Cum ${row.cumulative}
                      </span>
                    {/if}
                  </div>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  {/if}
</section>

<style>
  @keyframes rowSlideIn {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  .row-enter {
    animation: rowSlideIn 0.32s cubic-bezier(0.22, 1, 0.36, 1) var(--delay, 0ms) both;
  }

  @media (prefers-reduced-motion: reduce) {
    .row-enter {
      animation: none;
    }
  }
</style>