<script>
  import { onMount } from "svelte";

  const SHEET_ID = "1-skhz6NItP1A4oVfJxnym6g_oDWdjDuf2LoMz_Ox2Tk";
  const TAB_NAME = "Trend_detection";
  const APPS_SCRIPT_URL =
    "https://script.google.com/macros/s/AKfycbz8ZAglkwj2XLIJn3H_kx_HeKuEHDU9TRh5_SsiQeWQGepFpxaVrB57-9ZTxIE-RX3C/exec";

  const PAGE_SIZE = 10;
  const INSTRUMENT_OPTIONS = ["XAUT", "BTC"];
  const TREND_OPTIONS = ["Buy", "Sell", "Neutral"];

  // Table & filter state (defaults to today's date in IST)
  let allRecords = [];
  let filteredRecords = [];
  let rows = [];
  let currentPage = 1;
  let filterInstrument = "ALL";
  let filterRange = "TODAY"; // "TODAY" | "1W" | "2W" | "1M" | "2M" | "ALL" | "CUSTOM"
  let filterDate = getTodayIST();
  let loading = true;
  let saving = false;
  let error = "";
  let statusBanner = "";
  let lastSyncedAt = "";

  // Form state (defaults to XAUT)
  let editingId = null;
  let editingRowIndex = null;
  let formDate = getTodayIST();
  let formInstrument = "XAUT";
  let formTrend930 = "Buy";
  let formCurrentTrend = "Buy";
  let formResult = "Buy";
  let formReasons = "";

  function hasValidScriptUrl() {
    return (
      typeof APPS_SCRIPT_URL === "string" &&
      APPS_SCRIPT_URL.startsWith("https://script.google.com/macros/s/") &&
      !APPS_SCRIPT_URL.includes("PASTE_YOUR_")
    );
  }

  function getTodayIST() {
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(now);

    const year = parts.find((p) => p.type === "year")?.value;
    const month = parts.find((p) => p.type === "month")?.value;
    const day = parts.find((p) => p.type === "day")?.value;
    return `${year}-${month}-${day}`;
  }

  function shiftISTDate(baseIsoDate, { days = 0, months = 0 } = {}) {
    const [y, m, d] = baseIsoDate.split("-").map(Number);
    const utcDate = new Date(Date.UTC(y, m - 1 + months, d + days));
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(utcDate);

    const year = parts.find((p) => p.type === "year")?.value;
    const month = parts.find((p) => p.type === "month")?.value;
    const day = parts.find((p) => p.type === "day")?.value;
    return `${year}-${month}-${day}`;
  }

  function getRangeStartIST(range) {
    const today = getTodayIST();
    if (range === "1W") return shiftISTDate(today, { days: -6 });
    if (range === "2W") return shiftISTDate(today, { days: -13 });
    if (range === "1M") return shiftISTDate(today, { months: -1 });
    if (range === "2M") return shiftISTDate(today, { months: -2 });
    return today;
  }

  function setDateRange(range) {
    filterRange = range;
    if (range === "TODAY") {
      filterDate = getTodayIST();
    } else {
      filterDate = "";
    }
    applyFiltersAndPagination(1);
  }

  function formatRangeSummary() {
    if (filterDate) return `Date: ${formatDisplayDate(filterDate)}`;
    if (filterRange === "1W") {
      return `Last 1 Week (${formatDisplayDate(getRangeStartIST("1W"))} – ${formatDisplayDate(getTodayIST())})`;
    }
    if (filterRange === "2W") {
      return `Last 2 Weeks (${formatDisplayDate(getRangeStartIST("2W"))} – ${formatDisplayDate(getTodayIST())})`;
    }
    if (filterRange === "1M") {
      return `Last 1 Month (${formatDisplayDate(getRangeStartIST("1M"))} – ${formatDisplayDate(getTodayIST())})`;
    }
    if (filterRange === "2M") {
      return `Last 2 Months (${formatDisplayDate(getRangeStartIST("2M"))} – ${formatDisplayDate(getTodayIST())})`;
    }
    return "All Dates";
  }

  function formatSyncTime12Hr(dateObj = new Date()) {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true
    }).format(dateObj);
  }

  function formatDisplayDate(isoDate) {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || "-";
    const [yyyy, mm, dd] = isoDate.split("-");
    return `${dd}-${mm}-${yyyy}`;
  }

  function normalizeSheetDate(rawDate) {
    if (!rawDate) return "";
    const cleaned = String(rawDate).replace(/^"|"$/g, "").trim();

    if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
      return cleaned;
    }

    const dmy = cleaned.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmy) {
      return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
    }

    const parsedDate = new Date(cleaned);
    if (!Number.isNaN(parsedDate.getTime())) {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).formatToParts(parsedDate);

      const year = parts.find((p) => p.type === "year")?.value;
      const month = parts.find((p) => p.type === "month")?.value;
      const day = parts.find((p) => p.type === "day")?.value;
      if (year && month && day) {
        return `${year}-${month}-${day}`;
      }
    }

    return cleaned;
  }

  function getTrendBadgeClass(val) {
    if (val === "Buy") {
      return "inline-flex items-center rounded-md border border-purple-400/35 bg-purple-500/15 px-2.5 py-1 text-xs font-medium text-purple-300";
    }
    if (val === "Sell") {
      return "inline-flex items-center rounded-md border border-pink-400/35 bg-pink-500/15 px-2.5 py-1 text-xs font-medium text-pink-300";
    }
    if (val === "Neutral") {
      return "inline-flex items-center rounded-md border border-amber-400/35 bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-300";
    }
    return "inline-flex items-center rounded-md border border-zinc-600/50 bg-zinc-900/80 px-2.5 py-1 text-xs font-medium text-zinc-300";
  }

  function getInstrumentBadgeClass(inst) {
    if (inst === "BTC") {
      return "inline-flex items-center rounded-md border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-300";
    }
    return "inline-flex items-center rounded-md border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-300";
  }

  function showStatus(msg) {
    statusBanner = msg;
    setTimeout(() => {
      if (statusBanner === msg) statusBanner = "";
    }, 3500);
  }

  function resetForm() {
    editingId = null;
    editingRowIndex = null;
    formDate = getTodayIST();
    formInstrument = "XAUT";
    formTrend930 = "Buy";
    formCurrentTrend = "Buy";
    formResult = "Buy";
    formReasons = "";
  }

  function applyFiltersAndPagination(page = currentPage) {
    const today = getTodayIST();
    const startCutoff = getRangeStartIST(filterRange);

    filteredRecords = allRecords.filter((item) => {
      const matchInst =
        filterInstrument === "ALL" ||
        item.instrument.toUpperCase() === filterInstrument.toUpperCase();

      let matchDate = true;
      if (filterDate) {
        matchDate = item.date === filterDate;
      } else if (
        filterRange === "1W" ||
        filterRange === "2W" ||
        filterRange === "1M" ||
        filterRange === "2M"
      ) {
        matchDate =
          Boolean(item.date) && item.date >= startCutoff && item.date <= today;
      }

      return matchInst && matchDate;
    });

    const total = Math.max(1, Math.ceil(filteredRecords.length / PAGE_SIZE));
    const safePage = Math.min(Math.max(1, page), total);
    currentPage = safePage;

    const start = (safePage - 1) * PAGE_SIZE;
    rows = filteredRecords.slice(start, start + PAGE_SIZE);
  }

  // READ from Google Sheet ("Trend_detection") via Apps Script doGet
  async function loadSheetRecords(page = 1) {
    loading = true;
    error = "";

    try {
      if (!hasValidScriptUrl()) {
        throw new Error(
          "Please set a valid deployed Google Apps Script Web App URL in APPS_SCRIPT_URL."
        );
      }

      const scriptRes = await fetch(`${APPS_SCRIPT_URL}?_t=${Date.now()}`, {
        cache: "no-store"
      });
      if (!scriptRes.ok) {
        throw new Error(`Apps Script read failed (HTTP ${scriptRes.status})`);
      }

      const data = await scriptRes.json();
      if (!data.ok) {
        throw new Error(data.error || "Apps Script returned ok: false");
      }

      const parsed = (data.rows || []).map((r) => ({
        id: String(r.id || "").trim(),
        rowIndex: Number(r.rowIndex) || 1,
        date: normalizeSheetDate(r.date || ""),
        instrument: String(r.instrument || "XAUT").trim().toUpperCase(),
        trendAt930Pm: String(r.trendAt930Pm || "-").trim(),
        currentTrend: String(r.currentTrend || "-").trim(),
        result: String(r.result || "-").trim(),
        reasons: String(r.reasons || "").trim()
      }));

      // Show newest rows first
      allRecords = parsed.reverse();
      applyFiltersAndPagination(page);
      lastSyncedAt = formatSyncTime12Hr(new Date());
    } catch (err) {
      error = err?.message || "Could not load Trend_detection sheet.";
    } finally {
      loading = false;
    }
  }

  async function postToAppsScript(payload) {
    if (!hasValidScriptUrl()) {
      throw new Error(
        "Please set a valid deployed Google Apps Script Web App URL in APPS_SCRIPT_URL."
      );
    }

    // text/plain avoids CORS preflight OPTIONS requests on Google Apps Script
    const res = await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      throw new Error(`Sheet write failed (HTTP ${res.status})`);
    }

    const data = await res.json();
    if (!data.ok) {
      throw new Error(data.error || "Google Sheet rejected the update.");
    }
    return data;
  }

  // CREATE / UPDATE
  async function handleFormSubmit() {
    if (!formDate) {
      error = "Please select a Date.";
      return;
    }

    saving = true;
    error = "";

    try {
      if (editingId) {
        await postToAppsScript({
          action: "update",
          id: editingId,
          rowIndex: editingRowIndex,
          date: formDate,
          instrument: formInstrument,
          trendAt930Pm: formTrend930,
          currentTrend: formCurrentTrend,
          result: formResult,
          reasons: formReasons.trim()
        });
        showStatus(
          `Updated ${formInstrument} record (${formatDisplayDate(formDate)})`
        );
      } else {
        const newId = `ID_${Date.now()}`;
        await postToAppsScript({
          action: "add",
          id: newId,
          date: formDate,
          instrument: formInstrument,
          trendAt930Pm: formTrend930,
          currentTrend: formCurrentTrend,
          result: formResult,
          reasons: formReasons.trim()
        });
        showStatus(
          `Added ${formInstrument} record (${formatDisplayDate(formDate)})`
        );
      }

      filterDate = formDate;
      filterRange = formDate === getTodayIST() ? "TODAY" : "CUSTOM";
      resetForm();
      await loadSheetRecords(1);
    } catch (err) {
      error = err?.message || "Failed to save record to Google Sheet.";
    } finally {
      saving = false;
    }
  }

  // Populate form for editing
  function handleEditClick(record) {
    editingId = record.id;
    editingRowIndex = record.rowIndex;
    formDate = record.date || getTodayIST();
    formInstrument = INSTRUMENT_OPTIONS.includes(record.instrument)
      ? record.instrument
      : "XAUT";
    formTrend930 = TREND_OPTIONS.includes(record.trendAt930Pm)
      ? record.trendAt930Pm
      : "Buy";
    formCurrentTrend = TREND_OPTIONS.includes(record.currentTrend)
      ? record.currentTrend
      : "Buy";
    formResult = TREND_OPTIONS.includes(record.result) ? record.result : "Buy";
    formReasons = record.reasons || "";
    error = "";
  }

  // DELETE
  async function handleDeleteClick(record) {
    const confirmed =
      typeof window === "undefined"
        ? true
        : window.confirm(
            `Delete ${record.instrument} entry for ${formatDisplayDate(record.date)}?`
          );
    if (!confirmed) return;

    saving = true;
    error = "";

    try {
      await postToAppsScript({
        action: "delete",
        id: record.id,
        rowIndex: record.rowIndex
      });

      if (editingId === record.id) {
        resetForm();
      }
      showStatus(
        `Deleted ${record.instrument} record (${formatDisplayDate(record.date)})`
      );
      await loadSheetRecords(currentPage);
    } catch (err) {
      error = err?.message || "Failed to delete record from Google Sheet.";
    } finally {
      saving = false;
    }
  }

  function goToPage(pageNum) {
    if (loading || pageNum < 1 || pageNum > totalPages) return;
    applyFiltersAndPagination(pageNum);
  }

  onMount(() => {
    loadSheetRecords(1);
  });

  $: totalPages = Math.max(1, Math.ceil(filteredRecords.length / PAGE_SIZE));
  $: pageNumbers = Array.from({ length: totalPages }, (_, idx) => idx + 1);
</script>

<main class="min-h-screen bg-[#27272a] py-4 text-zinc-100 sm:py-6">
  <div class="mx-auto max-w-7xl px-3 sm:px-6 lg:px-8">
    <!-- Status Toast Banner -->
    {#if statusBanner}
      <div
        role="status"
        class="mb-4 flex items-center justify-between rounded-lg border border-emerald-400/40 bg-emerald-950/50 px-4 py-2.5 text-xs font-medium text-emerald-200 shadow-sm sm:text-sm"
      >
        <span>{statusBanner}</span>
        <button
          type="button"
          on:click={() => (statusBanner = "")}
          class="ml-3 rounded border border-white/15 bg-black/25 px-2 py-0.5 text-xs text-zinc-200 hover:bg-black/45"
        >
          Dismiss
        </button>
      </div>
    {/if}

    <!-- Top Header -->
    <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-base font-semibold text-white sm:text-lg">
          Trend Detection Log ({TAB_NAME})
        </h1>
        <p class="mt-1 text-xs text-zinc-300 sm:text-sm">
          {filterInstrument === "ALL" ? "All Instruments" : filterInstrument} ·
          {formatRangeSummary()} ·
          Page {currentPage} of {totalPages} ({filteredRecords.length} rows)
          {#if lastSyncedAt}
            <span class="block sm:inline">
              <span class="hidden sm:inline">·</span> Synced {lastSyncedAt}
            </span>
          {/if}
        </p>
      </div>

      <div class="flex items-center gap-2 sm:flex-none">
        <button
          type="button"
          on:click={() => {
            filterInstrument = "ALL";
            applyFiltersAndPagination(1);
          }}
          class="cursor-pointer rounded-md border px-3 py-2 text-xs font-semibold shadow-sm transition sm:text-sm {filterInstrument === 'ALL'
            ? 'border-emerald-300 bg-emerald-950/40 text-emerald-300'
            : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white'}"
        >
          All
        </button>

        <button
          type="button"
          on:click={() => {
            filterInstrument = "XAUT";
            applyFiltersAndPagination(1);
          }}
          class="cursor-pointer rounded-md border px-3 py-2 text-xs font-semibold shadow-sm transition sm:text-sm {filterInstrument === 'XAUT'
            ? 'border-emerald-300 bg-emerald-950/40 text-emerald-300'
            : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white'}"
        >
          XAUT
        </button>

        <button
          type="button"
          on:click={() => {
            filterInstrument = "BTC";
            applyFiltersAndPagination(1);
          }}
          class="cursor-pointer rounded-md border px-3 py-2 text-xs font-semibold shadow-sm transition sm:text-sm {filterInstrument === 'BTC'
            ? 'border-emerald-300 bg-emerald-950/40 text-emerald-300'
            : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white'}"
        >
          BTC
        </button>

        <button
          type="button"
          on:click={() => loadSheetRecords(currentPage)}
          disabled={loading || saving}
          title="Refresh Sheet"
          aria-label="Refresh Sheet"
          class="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-zinc-700 bg-zinc-900 p-2 text-zinc-200 shadow-sm transition hover:border-emerald-300 hover:bg-emerald-500/20 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="h-5 w-5 {loading ? 'animate-spin text-indigo-300' : ''}"
            aria-hidden="true"
          >
            <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
            <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
            <path d="M16 16h5v5" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Add / Update Form Card -->
    <form
      on:submit|preventDefault={handleFormSubmit}
      class="mt-4 rounded-lg border border-zinc-700/90 bg-zinc-900/50 p-4 shadow-sm sm:mt-6 sm:p-5"
    >
      <div class="mb-3 flex items-center justify-between">
        <h2 class="text-sm font-semibold text-white sm:text-base">
          {editingId ? "Update Trend Entry" : "Add New Trend Entry"}
        </h2>
        {#if editingId}
          <span class="rounded border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-300">
            Editing Record
          </span>
        {/if}
      </div>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <!-- Date -->
        <div>
          <label for="entry-date" class="block text-xs font-medium text-zinc-300">
            Date
          </label>
          <input
            id="entry-date"
            type="date"
            required
            bind:value={formDate}
            class="mt-1 w-full cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 shadow-sm transition [color-scheme:dark] focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 focus:outline-none"
          />
        </div>

        <!-- Instrument (XAUT / BTC) -->
        <div>
          <label for="entry-instrument" class="block text-xs font-medium text-zinc-300">
            Instrument
          </label>
          <select
            id="entry-instrument"
            bind:value={formInstrument}
            class="mt-1 w-full cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 shadow-sm transition [color-scheme:dark] focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 focus:outline-none"
          >
            {#each INSTRUMENT_OPTIONS as inst}
              <option value={inst}>{inst}</option>
            {/each}
          </select>
        </div>

        <!-- Trend at 9:30 PM -->
        <div>
          <label for="entry-trend-930" class="block text-xs font-medium text-zinc-300">
            Yest.Trend
          </label>
          <select
            id="entry-trend-930"
            bind:value={formTrend930}
            class="mt-1 w-full cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 shadow-sm transition [color-scheme:dark] focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 focus:outline-none"
          >
            {#each TREND_OPTIONS as opt}
              <option value={opt}>{opt}</option>
            {/each}
          </select>
        </div>

        <!-- Current Trend -->
        <div>
          <label for="entry-current-trend" class="block text-xs font-medium text-zinc-300">
            Current Trend
          </label>
          <select
            id="entry-current-trend"
            bind:value={formCurrentTrend}
            class="mt-1 w-full cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 shadow-sm transition [color-scheme:dark] focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 focus:outline-none"
          >
            {#each TREND_OPTIONS as opt}
              <option value={opt}>{opt}</option>
            {/each}
          </select>
        </div>

        <!-- Result -->
        <div>
          <label for="entry-result" class="block text-xs font-medium text-zinc-300">
            Result
          </label>
          <select
            id="entry-result"
            bind:value={formResult}
            class="mt-1 w-full cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 shadow-sm transition [color-scheme:dark] focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 focus:outline-none"
          >
            {#each TREND_OPTIONS as opt}
              <option value={opt}>{opt}</option>
            {/each}
          </select>
        </div>
      </div>

      <!-- Reasons Field + Submit/Cancel Buttons -->
      <div class="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
        <div class="flex-1">
          <label for="entry-reasons" class="block text-xs font-medium text-zinc-300">
            Reasons
          </label>
          <input
            id="entry-reasons"
            type="text"
            placeholder="Enter PCR shift, max pain, or session notes..."
            bind:value={formReasons}
            class="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 shadow-sm transition focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 focus:outline-none"
          />
        </div>

        <div class="flex items-center gap-2">
          <button
            type="submit"
            disabled={saving}
            class="cursor-pointer rounded-md border border-emerald-400/60 bg-emerald-500/20 px-4 py-2 text-sm font-semibold text-emerald-200 shadow-sm transition hover:bg-emerald-500/30 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            {#if saving}
              Saving...
            {:else if editingId}
              Update Entry
            {:else}
              Add Entry
            {/if}
          </button>

          {#if editingId}
            <button
              type="button"
              on:click={resetForm}
              disabled={saving}
              class="cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm font-semibold text-zinc-300 shadow-sm transition hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white"
            >
              Cancel
            </button>
          {/if}
        </div>
      </div>
    </form>

    <!-- Date Filter Bar -->
    <div class="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-700/90 bg-zinc-900/40 px-4 py-2.5 shadow-sm">
      <div class="flex flex-wrap items-center gap-2">
        <label for="filter-date" class="text-xs font-medium text-zinc-300 sm:text-sm">
          Filter by Date:
        </label>
        <input
          id="filter-date"
          type="date"
          bind:value={filterDate}
          on:change={() => {
            filterRange = filterDate ? "CUSTOM" : "ALL";
            applyFiltersAndPagination(1);
          }}
          class="cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100 shadow-sm transition [color-scheme:dark] focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 focus:outline-none sm:text-sm"
        />

        {#if filterRange !== "TODAY"}
          <button
            type="button"
            on:click={() => setDateRange("TODAY")}
            class="cursor-pointer rounded-md border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
          >
            Today
          </button>
        {/if}

        <button
          type="button"
          on:click={() => setDateRange("1W")}
          class="cursor-pointer rounded-md border px-2.5 py-1.5 text-xs font-medium transition {filterRange === '1W'
            ? 'border-emerald-300 bg-emerald-950/40 text-emerald-300'
            : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white'}"
        >
          1 Week
        </button>

        <button
          type="button"
          on:click={() => setDateRange("2W")}
          class="cursor-pointer rounded-md border px-2.5 py-1.5 text-xs font-medium transition {filterRange === '2W'
            ? 'border-emerald-300 bg-emerald-950/40 text-emerald-300'
            : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white'}"
        >
          2 Week
        </button>

        <button
          type="button"
          on:click={() => setDateRange("1M")}
          class="cursor-pointer rounded-md border px-2.5 py-1.5 text-xs font-medium transition {filterRange === '1M'
            ? 'border-emerald-300 bg-emerald-950/40 text-emerald-300'
            : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white'}"
        >
          1 Month
        </button>

        <button
          type="button"
          on:click={() => setDateRange("2M")}
          class="cursor-pointer rounded-md border px-2.5 py-1.5 text-xs font-medium transition {filterRange === '2M'
            ? 'border-emerald-300 bg-emerald-950/40 text-emerald-300'
            : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white'}"
        >
          2 Months
        </button>

        <button
          type="button"
          on:click={() => setDateRange("ALL")}
          class="cursor-pointer rounded-md border px-2.5 py-1.5 text-xs font-medium transition {filterRange === 'ALL'
            ? 'border-emerald-300 bg-emerald-950/40 text-emerald-300'
            : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white'}"
        >
          Show All Dates
        </button>
      </div>

      <span class="text-xs text-zinc-400">
        Sheet Tab: <span class="font-mono text-zinc-200">{TAB_NAME}</span>
      </span>
    </div>

    <!-- Data Table -->
    <div class="mt-4 flow-root">
      <div class="overflow-hidden rounded-lg border border-zinc-700 bg-[#27272a] shadow-md">
        {#if loading}
          <div class="px-4 py-10 text-center text-sm text-zinc-300">
            Loading {TAB_NAME} records...
          </div>
        {:else if error}
          <div class="px-4 py-10 text-center text-sm font-medium text-red-300">
            {error}
          </div>
        {:else if rows.length === 0}
          <div class="px-4 py-10 text-center text-sm text-zinc-300">
            No records found{filterDate ? ` for ${formatDisplayDate(filterDate)}` : ""} in {TAB_NAME}.
          </div>
        {:else}
          <div class="custom-scrollbar max-h-[44rem] overflow-auto [color-scheme:dark]">
            <table class="min-w-full divide-y divide-zinc-700 bg-[#27272a]">
              <thead class="sticky top-0 z-10 bg-zinc-900/95 backdrop-blur-xs">
                <tr class="divide-x divide-zinc-700/80">
                  <th
                    scope="col"
                    class="py-3.5 pr-3 pl-4 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:pl-6 sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    Date
                  </th>
                  <th
                    scope="col"
                    class="px-3 py-3.5 text-center text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    Instrument
                  </th>
                  <th
                    scope="col"
                    class="px-3 py-3.5 text-center text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    Yest.Trend
                  </th>
                  <th
                    scope="col"
                    class="px-3 py-3.5 text-center text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    Current Trend
                  </th>
                  <th
                    scope="col"
                    class="px-3 py-3.5 text-center text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    Result
                  </th>
                  <th
                    scope="col"
                    class="px-3 py-3.5 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    Reasons
                  </th>
                  <th
                    scope="col"
                    class="py-3.5 pr-4 pl-3 text-right text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:pr-6 sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    Actions
                  </th>
                </tr>
              </thead>

              <tbody class="divide-y divide-zinc-700/80 bg-[#27272a]">
                {#each rows as r (r.id)}
                  <tr
                    class="divide-x divide-zinc-700/60 transition hover:bg-zinc-900/50 {editingId === r.id
                      ? 'bg-amber-950/25'
                      : ''}"
                  >
                    <td class="py-3.5 pr-3 pl-4 text-xs font-medium whitespace-nowrap text-zinc-200 tabular-nums sm:pl-6 sm:text-sm">
                      {formatDisplayDate(r.date)}
                    </td>
                    <td class="px-3 py-3.5 text-center whitespace-nowrap">
                      <span class={getInstrumentBadgeClass(r.instrument)}>
                        {r.instrument}
                      </span>
                    </td>
                    <td class="px-3 py-3.5 text-center whitespace-nowrap">
                      <span class={getTrendBadgeClass(r.trendAt930Pm)}>
                        {r.trendAt930Pm}
                      </span>
                    </td>
                    <td class="px-3 py-3.5 text-center whitespace-nowrap">
                      <span class={getTrendBadgeClass(r.currentTrend)}>
                        {r.currentTrend}
                      </span>
                    </td>
                    <td class="px-3 py-3.5 text-center whitespace-nowrap">
                      <span class={getTrendBadgeClass(r.result)}>
                        {r.result}
                      </span>
                    </td>
                    <td class="max-w-xs px-3 py-3.5 text-xs text-zinc-300 sm:text-sm">
                      {r.reasons || "-"}
                    </td>
                    <td class="py-3.5 pr-4 pl-3 text-right text-xs whitespace-nowrap sm:pr-6">
                      <div class="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          on:click={() => handleEditClick(r)}
                          disabled={saving}
                          class="cursor-pointer rounded border border-indigo-400/40 bg-indigo-500/15 px-2.5 py-1 font-semibold text-indigo-200 transition hover:bg-indigo-500/30 disabled:opacity-50"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          on:click={() => handleDeleteClick(r)}
                          disabled={saving}
                          class="cursor-pointer rounded border border-red-400/40 bg-red-500/15 px-2.5 py-1 font-semibold text-red-200 transition hover:bg-red-500/30 disabled:opacity-50"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}

        <!-- Pagination Footer -->
        <div class="flex flex-col gap-3 border-t border-zinc-700 bg-zinc-900/40 px-3 py-3 text-zinc-100 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div class="text-center text-xs text-zinc-400 tabular-nums sm:text-left sm:text-sm">
            Showing <span class="font-semibold text-zinc-200">{rows.length}</span> of
            <span class="font-semibold text-zinc-200">{filteredRecords.length}</span> rows
          </div>

          <div class="flex flex-wrap items-center justify-center gap-1.5 sm:justify-end">
            <button
              type="button"
              on:click={() => goToPage(currentPage - 1)}
              disabled={currentPage <= 1 || loading}
              class="cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-semibold text-zinc-300 shadow-sm transition hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white disabled:cursor-not-allowed disabled:border-zinc-800 disabled:bg-zinc-900/40 disabled:text-zinc-500 disabled:opacity-60 sm:px-3 sm:text-sm"
            >
              Previous
            </button>

            {#each pageNumbers as num}
              <button
                type="button"
                on:click={() => goToPage(num)}
                disabled={loading}
                aria-current={num === currentPage ? "page" : undefined}
                class="cursor-pointer rounded-md border px-2.5 py-1.5 text-xs font-semibold tabular-nums shadow-sm transition disabled:cursor-not-allowed disabled:opacity-60 sm:px-3 sm:text-sm {num === currentPage
                  ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30 hover:text-white'
                  : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white'}"
              >
                {num}
              </button>
            {/each}

            <button
              type="button"
              on:click={() => goToPage(currentPage + 1)}
              disabled={currentPage >= totalPages || loading}
              class="cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-semibold text-zinc-300 shadow-sm transition hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white disabled:cursor-not-allowed disabled:border-zinc-800 disabled:bg-zinc-900/40 disabled:text-zinc-500 disabled:opacity-60 sm:px-3 sm:text-sm"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</main>

<style>
  .custom-scrollbar {
    scrollbar-width: thin;
    scrollbar-color: #52525b #18181b;
  }

  .custom-scrollbar::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }

  .custom-scrollbar::-webkit-scrollbar-track {
    background: #18181b;
  }

  .custom-scrollbar::-webkit-scrollbar-thumb {
    background-color: #52525b;
    border-radius: 9999px;
  }

  .custom-scrollbar::-webkit-scrollbar-thumb:hover {
    background-color: #71717a;
  }

  .custom-scrollbar::-webkit-scrollbar-corner {
    background: #18181b;
  }
</style>