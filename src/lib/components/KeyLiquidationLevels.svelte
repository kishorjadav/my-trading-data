<script>
  import { onMount, onDestroy } from "svelte";

  export let defaultSymbol = "XAU";
  export let autoRefreshMs = 60000;

  const ASSETS = {
    XAU: {
      symbol: "XAU",
      name: "GOLD",
      pair: "XAU / USD",
      accent: "amber",
      sourceName: "Coinperps Gold",
      sourceUrl: "https://www.coinperps.com/gold-liquidation-heatmap",
      minPrice: 1500,
      maxPrice: 15000
    },
    BTC: {
      symbol: "BTC",
      name: "BITCOIN",
      pair: "BTC / USDT",
      accent: "orange",
      sourceName: "Coinperps BTC",
      sourceUrl: "https://www.coinperps.com/bitcoin-liquidation-heatmap",
      minPrice: 15000,
      maxPrice: 500000
    }
  };

  let activeSymbol = ASSETS[String(defaultSymbol || "XAU").toUpperCase()]
    ? String(defaultSymbol || "XAU").toUpperCase()
    : "XAU";

  let books = {
    XAU: { loading: true, error: null, markPrice: null, above: [], below: [], updatedAt: null },
    BTC: { loading: false, error: null, markPrice: null, above: [], below: [], updatedAt: null }
  };

  let refreshing = false;
  let autoRefresh = false;
  let compactMode = false;
  let timerId = null;

  $: visibleAssets = [ASSETS[activeSymbol] || ASSETS.XAU];

  function clean(val) {
    return String(val ?? "")
      .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000]/g, " ")
      .replace(/[\u2010-\u2015\u2212\ufe58\ufe63\uff0d\u207b]/g, "-")
      .replace(/\s+/g, " ")
      .trim();
  }

  function readPrice(val, minPrice, maxPrice) {
    const s = clean(val).replace(/^\$\s*/, "");
    if (!/^\d{1,3}(?:,\d{3})*(?:\.\d+)?$/.test(s)) return null;
    const num = Number(s.replace(/,/g, ""));
    if (!Number.isFinite(num) || num < minPrice || num > maxPrice) return null;
    return { price: num, priceFormatted: s };
  }

  function readPct(val) {
    const s = clean(val);
    const m = s.match(/^([+-])?\s*(\d+(?:\.\d+)?)\s*%$/);
    if (!m) return null;
    const sign = m[1] || "";
    const num = Number(m[2]);
    if (!Number.isFinite(num)) return null;
    return { formatted: `${sign}${m[2]}%`, sign, num };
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

  function parseLines(rawLines, minPrice, maxPrice) {
    const lines = (Array.isArray(rawLines) ? rawLines : []).map(clean).filter(Boolean);
    const nextAbove = [];
    const nextBelow = [];
    const seen = new Set();
    let detectedMark = null;

    for (let i = 1; i < lines.length; i++) {
      if (/^price$/i.test(lines[i - 1])) {
        const maybeMark = readPrice(lines[i], minPrice, maxPrice);
        if (maybeMark && !readPct(lines[i + 1] || "")) {
          detectedMark = maybeMark.price;
          break;
        }
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const p = readPrice(lines[i], minPrice, maxPrice);
      if (!p) continue;

      let pct = null;
      const sizes = [];

      for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
        if (readPrice(lines[j], minPrice, maxPrice) && /^price$/i.test(lines[j - 1] || "")) {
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

    // Sort highest-to-lowest price so the vertical ladder reads like a real price chart
    nextAbove.sort((a, b) => b.price - a.price);
    filteredBelow.sort((a, b) => b.price - a.price);

    return {
      markPrice: detectedMark,
      above: nextAbove,
      below: filteredBelow
    };
  }

  async function fetchAsset(asset, { silent = false } = {}) {
    if (!silent && !books[asset.symbol].markPrice) {
      books = {
        ...books,
        [asset.symbol]: { ...books[asset.symbol], loading: true, error: null }
      };
    }

    try {
      const res = await fetch(`/api/xau-levels?symbol=${encodeURIComponent(asset.symbol)}`);
      const payload = await res.json();

      if (!res.ok || !payload.ok) {
        throw new Error(payload.error || `Failed to load ${asset.symbol}`);
      }

      const parsed = parseLines(
        payload.sectionLines || [],
        payload.minPrice ?? asset.minPrice,
        payload.maxPrice ?? asset.maxPrice
      );

      books = {
        ...books,
        [asset.symbol]: {
          loading: false,
          error:
            parsed.above.length === 0 && parsed.below.length === 0
              ? `No ${asset.symbol} liquidation levels parsed.`
              : null,
          markPrice: parsed.markPrice,
          above: parsed.above,
          below: parsed.below,
          updatedAt: payload.fetchedAt || new Date().toISOString()
        }
      };
    } catch (err) {
      books = {
        ...books,
        [asset.symbol]: {
          ...books[asset.symbol],
          loading: false,
          error: err instanceof Error ? err.message : `Failed to load ${asset.symbol}`
        }
      };
    }
  }

  async function fetchActive({ silent = false } = {}) {
    refreshing = true;
    await fetchAsset(ASSETS[activeSymbol] || ASSETS.XAU, { silent });
    refreshing = false;
  }

  function toggleSymbol() {
    const nextSymbol = activeSymbol === "XAU" ? "BTC" : "XAU";
    activeSymbol = nextSymbol;
    if (!books[nextSymbol].markPrice) {
      fetchAsset(ASSETS[nextSymbol]);
    }
  }

  function syncTimer() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
    if (autoRefresh && autoRefreshMs > 0) {
      timerId = setInterval(() => {
        fetchActive({ silent: true });
      }, autoRefreshMs);
    }
  }

  $: autoRefresh, syncTimer();

  onMount(() => {
    fetchActive();
  });

  onDestroy(() => {
    if (timerId) clearInterval(timerId);
  });

  function getStats(book) {
    const aboveSum = book.above.reduce((a, r) => a + (r.numericAmount || 0), 0);
    const belowSum = book.below.reduce((a, r) => a + (r.numericAmount || 0), 0);
    const total = aboveSum + belowSum;
    const shortRatio = total > 0 ? Math.round((aboveSum / total) * 100) : 50;
    const longRatio = 100 - shortRatio;

    const maxVol = Math.max(
      1,
      ...book.above.map((r) => r.numericAmount || 0),
      ...book.below.map((r) => r.numericAmount || 0)
    );

    const peakAbove = book.above.reduce(
      (best, r) => (!best || (r.numericAmount || 0) > (best.numericAmount || 0) ? r : best),
      null
    );
    const peakBelow = book.below.reduce(
      (best, r) => (!best || (r.numericAmount || 0) > (best.numericAmount || 0) ? r : best),
      null
    );

    return {
      aboveM: (aboveSum / 1e6).toFixed(1),
      belowM: (belowSum / 1e6).toFixed(1),
      shortRatio,
      longRatio,
      maxVol,
      peakAbovePrice: peakAbove?.price ?? null,
      peakBelowPrice: peakBelow?.price ?? null,
      nearestAbove: book.above[book.above.length - 1] ?? null,
      nearestBelow: book.below[0] ?? null
    };
  }

  function formatPrice(val, symbol) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "$—";
    return `$${Number(val).toLocaleString("en-US", {
      maximumFractionDigits: symbol === "BTC" ? 0 : 2
    })}`;
  }

  function formatTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }
</script>

<section class="relative overflow-hidden  border border-zinc-800 bg-[#27272a] p-4 text-zinc-100  sm:p-6">
  <!-- Subtle top mesh glow -->
  <div
    class="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-amber-400/50 to-transparent"
    aria-hidden="true"
  />

  <!-- Command Header -->
  <div class="flex flex-col gap-3 border-b border-zinc-800/90 pb-4 sm:flex-row sm:items-center sm:justify-between">
    <div class="flex items-center gap-3">
      <div class="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-400/30 bg-amber-400/10 font-mono text-xs font-bold text-amber-300">
        {activeSymbol}
      </div>
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-sm font-bold tracking-wide text-zinc-100 uppercase">
            {ASSETS[activeSymbol].name} Liquidity Ladder
          </h2>
          <span class="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
            <span class="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
            LIVE
          </span>
        </div>
        
        <span class="text-xs text-zinc-400">
          Vertical price-ordered short &amp; long liquidation magnets · {ASSETS[activeSymbol].pair}
        </span>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <!-- Toggle Button: XAU <-> BTC -->
      <button
        type="button"
        on:click={toggleSymbol}
        class="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs font-semibold transition {activeSymbol === 'XAU'
          ? 'border-orange-400/40 bg-orange-500/15 text-orange-300 hover:bg-orange-500/25'
          : 'border-amber-400/40 bg-amber-400/15 text-amber-300 hover:bg-amber-400/25'}"
        title="Switch between XAU and BTC"
      >
        <span>⇄</span>
        <span>{activeSymbol === "XAU" ? "Switch BTC" : "Switch XAU"}</span>
      </button>

      <button
        type="button"
        on:click={() => (compactMode = !compactMode)}
        class="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-white"
      >
        {compactMode ? "Expanded View" : "Compact View"}
      </button>

      <button
        type="button"
        on:click={() => (autoRefresh = !autoRefresh)}
        class="rounded-lg border px-2.5 py-1.5 text-xs font-medium transition {autoRefresh
          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
          : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'}"
      >
        {autoRefresh ? "Auto: 60s" : "Auto: Off"}
      </button>

      <button
        type="button"
        on:click={() => fetchActive()}
        disabled={refreshing}
        class="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/15 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-400/25 disabled:opacity-50"
      >
        <span class:animate-spin={refreshing} class="inline-block">↻</span>
        <span>{refreshing ? "Syncing..." : "Sync"}</span>
      </button>
    </div>
  </div>

  <!-- Vertical Price Ladder -->
  <div class="mt-5 grid grid-cols-1 gap-5">
    {#each visibleAssets as asset (asset.symbol)}
      {@const book = books[asset.symbol]}
      {@const stats = getStats(book)}
      <article class="flex flex-col rounded-2xl border border-zinc-800/90 bg-zinc-900/55 p-4 backdrop-blur-sm">
        <!-- Asset Header -->
        <div class="flex flex-wrap items-center justify-between gap-2 pb-3">
          <div class="flex items-center gap-2.5">
            <span
              class="rounded-lg border px-2.5 py-1 font-mono text-xs font-bold tracking-wider {asset.symbol === 'XAU'
                ? 'border-amber-400/35 bg-amber-400/15 text-amber-300'
                : 'border-orange-400/35 bg-orange-400/15 text-orange-300'}"
            >
              {asset.symbol}
            </span>
            <div>
              <div class="flex items-center gap-2">
                <span class="text-sm font-bold text-zinc-100">{asset.pair}</span>
                <p
                  href={asset.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-[11px] text-zinc-400 transition hover:text-amber-300"
                >
                  {asset.sourceName} ↗
              </p>
              </div>
              {#if book.updatedAt}
                <span class="font-mono text-[10px] text-zinc-500">Updated {formatTime(book.updatedAt)}</span>
              {/if}
            </div>
          </div>

          <!-- Spot / Mark Pill -->
          <div class="text-right">
            <div class="text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">Spot Pivot</div>
            <div class="font-mono text-lg font-extrabold tracking-tight text-zinc-50">
              {formatPrice(book.markPrice, asset.symbol)}
            </div>
          </div>
        </div>

        {#if book.loading}
          <div class="space-y-2 py-2">
            {#each [0, 1, 2, 3, 4, 5] as _}
              <div class="h-9 rounded-lg bg-zinc-800/70 animate-pulse" />
            {/each}
          </div>
        {:else if book.error}
          <div class="my-2 flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-950/25 p-3.5 text-xs text-amber-200">
            <span>{book.error}</span>
            <button
              type="button"
              on:click={() => fetchAsset(asset)}
              class="shrink-0 rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 font-semibold hover:bg-amber-500/25"
            >
              Retry
            </button>
          </div>
        {:else}
          <!-- Liquidity Imbalance Tug-of-War Bar -->
          <div class="mb-3.5 rounded-xl border border-zinc-800 bg-zinc-950/80 p-2.5">
            <div class="mb-1.5 flex items-center justify-between font-mono text-[11px]">
              <span class="text-rose-300">
                Shorts Above <strong>${stats.aboveM}M</strong> ({stats.shortRatio}%)
              </span>
              <span class="text-emerald-300">
                ({stats.longRatio}%) <strong>${stats.belowM}M</strong> Longs Below
              </span>
            </div>
            <div class="flex h-2 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                style="width: {stats.shortRatio}%"
                class="bg-gradient-to-r from-rose-500 to-rose-400 transition-all duration-500"
              />
              <div
                style="width: {stats.longRatio}%"
                class="bg-gradient-to-r from-emerald-400 to-emerald-500 transition-all duration-500"
              />
            </div>
          </div>

          <!-- Ladder Column Labels -->
          <div class="grid grid-cols-12 px-2.5 pb-1.5 font-mono text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
            <span class="col-span-4">Price Level</span>
            <span class="col-span-2 text-right">Dist</span>
            <span class="col-span-6 text-right">Liq Cluster · Cum</span>
          </div>

          <!-- UPPER HALF: Short Liquidations (Top = Highest Price -> Bottom = Closest to Mark) -->
          <div class="space-y-1">
            {#each book.above as row, idx (asset.symbol + "-up-" + row.price + "-" + idx)}
              {@const barPct = Math.max(10, Math.min(100, Math.round(((row.numericAmount || 0) / stats.maxVol) * 100)))}
              {@const isPeak = row.price === stats.peakAbovePrice}
              <div
                style="--delay: {idx * 30}ms"
                class="ladder-row relative grid grid-cols-12 items-center overflow-hidden rounded-lg border px-2.5 {compactMode
                  ? 'py-1.5'
                  : 'py-2'} transition duration-150 hover:border-rose-400/40 {isPeak
                  ? 'border-rose-400/35 bg-rose-950/20'
                  : 'border-zinc-800/80 bg-zinc-950/60'}"
              >
                <div
                  style="width: {barPct}%"
                  class="pointer-events-none absolute inset-y-0 right-0 bg-gradient-to-l from-rose-500/20 via-rose-500/10 to-transparent"
                  aria-hidden="true"
                />

                <div class="relative col-span-4 flex items-center gap-1.5 font-mono text-xs font-bold text-zinc-100">
                  <span class="h-1.5 w-1.5 rounded-full bg-rose-400" />
                  <span>${row.priceFormatted ?? row.price}</span>
                  {#if isPeak}
                    <span class="rounded bg-rose-500/20 px-1 py-0.2 text-[9px] font-bold text-rose-300 uppercase">
                      Max
                    </span>
                  {/if}
                </div>

                <div class="relative col-span-2 text-right font-mono text-xs text-rose-300">
                  {row.pctFromPrice}
                </div>

                <div class="relative col-span-6 flex items-center justify-end gap-2 font-mono text-xs">
                  <span class="font-bold text-zinc-100">${row.amount}</span>
                  {#if row.cumulative}
                    <span class="rounded bg-zinc-900/90 px-1.5 py-0.5 text-[11px] text-zinc-400">
                      Σ ${row.cumulative}
                    </span>
                  {/if}
                </div>
              </div>
            {/each}
          </div>

          <!-- CENTER DIVIDER: LIVE MARK / SPOT PRICE -->
          <div class="my-2 flex items-center gap-2">
            <div class="h-px flex-1 bg-gradient-to-r from-transparent via-amber-400/60 to-amber-400" />
            <div class="flex items-center gap-2 rounded-full border border-amber-400/45 bg-amber-400/15 px-3.5 py-1 shadow-sm shadow-amber-950/40">
              <span class="h-2 w-2 rounded-full bg-amber-400 animate-ping" />
              <span class="font-mono text-[11px] font-semibold tracking-wider text-amber-200 uppercase">
                {asset.symbol} Mark
              </span>
              <span class="font-mono text-xs font-extrabold text-amber-300">
                {formatPrice(book.markPrice, asset.symbol)}
              </span>
            </div>
            <div class="h-px flex-1 bg-gradient-to-l from-transparent via-amber-400/60 to-amber-400" />
          </div>

          <!-- LOWER HALF: Long Liquidations (Top = Closest to Mark -> Bottom = Lowest Price) -->
          <div class="space-y-1">
            {#each book.below as row, idx (asset.symbol + "-dn-" + row.price + "-" + idx)}
              {@const barPct = Math.max(10, Math.min(100, Math.round(((row.numericAmount || 0) / stats.maxVol) * 100)))}
              {@const isPeak = row.price === stats.peakBelowPrice}
              <div
                style="--delay: {idx * 30}ms"
                class="ladder-row relative grid grid-cols-12 items-center overflow-hidden rounded-lg border px-2.5 {compactMode
                  ? 'py-1.5'
                  : 'py-2'} transition duration-150 hover:border-emerald-400/40 {isPeak
                  ? 'border-emerald-400/35 bg-emerald-950/20'
                  : 'border-zinc-800/80 bg-zinc-950/60'}"
              >
                <div
                  style="width: {barPct}%"
                  class="pointer-events-none absolute inset-y-0 right-0 bg-gradient-to-l from-emerald-500/20 via-emerald-500/10 to-transparent"
                  aria-hidden="true"
                />

                <div class="relative col-span-4 flex items-center gap-1.5 font-mono text-xs font-bold text-zinc-100">
                  <span class="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  <span>${row.priceFormatted ?? row.price}</span>
                  {#if isPeak}
                    <span class="rounded bg-emerald-500/20 px-1 py-0.2 text-[9px] font-bold text-emerald-300 uppercase">
                      Max
                    </span>
                  {/if}
                </div>

                <div class="relative col-span-2 text-right font-mono text-xs text-emerald-300">
                  {row.pctFromPrice}
                </div>

                <div class="relative col-span-6 flex items-center justify-end gap-2 font-mono text-xs">
                  <span class="font-bold text-zinc-100">${row.amount}</span>
                  {#if row.cumulative}
                    <span class="rounded bg-zinc-900/90 px-1.5 py-0.5 text-[11px] text-zinc-400">
                      Σ ${row.cumulative}
                    </span>
                  {/if}
                </div>
              </div>
            {/each}
          </div>

          <!-- Footer Quick-Scan Strip -->
          {#if stats.nearestAbove || stats.nearestBelow}
            <div class="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800/80 bg-zinc-950/70 px-3 py-2 font-mono text-[11px] text-zinc-400">
              {#if stats.nearestAbove}
                <span>
                  Next Short Trigger:
                  <strong class="text-rose-300">${stats.nearestAbove.priceFormatted}</strong>
                  ({stats.nearestAbove.pctFromPrice} · ${stats.nearestAbove.amount})
                </span>
              {/if}
              {#if stats.nearestBelow}
                <span>
                  Next Long Trigger:
                  <strong class="text-emerald-300">${stats.nearestBelow.priceFormatted}</strong>
                  ({stats.nearestBelow.pctFromPrice} · ${stats.nearestBelow.amount})
                </span>
              {/if}
            </div>
          {/if}
        {/if}
      </article>
    {/each}
  </div>
</section>

<style>
  @keyframes ladderReveal {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  .ladder-row {
    animation: ladderReveal 0.28s cubic-bezier(0.22, 1, 0.36, 1) var(--delay, 0ms) both;
  }

  @media (prefers-reduced-motion: reduce) {
    .ladder-row {
      animation: none;
    }
  }
</style>