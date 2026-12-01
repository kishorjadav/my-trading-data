<script>
  import { onMount, onDestroy } from "svelte";

  const SHEET_ID = "1pYFPQVgCiLy6sNQAVaiHsIlsWDYfEMt__lb_nkblm_I";
  const TAB_NAME = "FF_Events";
  const TAB_GID = "0"; // Replace with the #gid= number from your FF_Events tab URL
  const AUTO_REFRESH_MS = 60000;
  const STORAGE_KEY_ALERT_MINS = "ff_alert_lead_minutes";
  const STORAGE_KEY_SOUND_ON = "ff_alert_sound_enabled";

  function getTodayIstIso() {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date());
    const get = (t) => parts.find((p) => p.type === t)?.value || "";
    return `${get("year")}-${get("month")}-${get("day")}`;
  }

  function addDaysToIso(isoDate, deltaDays) {
    const dt = new Date(`${isoDate}T12:00:00+05:30`);
    dt.setUTCDate(dt.getUTCDate() + deltaDays);
    return dt.toISOString().slice(0, 10);
  }

  function getCurrentIstWeekBounds(todayIso) {
    const dt = new Date(`${todayIso}T12:00:00+05:30`);
    const dayOfWeek = dt.getUTCDay();
    const diffFromMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const weekStartIso = addDaysToIso(todayIso, diffFromMonday);
    const weekEndIso = addDaysToIso(weekStartIso, 6);
    return { weekStartIso, weekEndIso };
  }

  function parseEventIstTimestamp(dateIso, timeIst) {
    if (!dateIso || !timeIst || timeIst === "All Day") return null;
    const match = String(timeIst)
      .trim()
      .match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (!match) return null;

    let hours = Number(match[1]);
    const minutes = Number(match[2]);
    const meridiem = match[3].toUpperCase();

    if (meridiem === "PM" && hours !== 12) hours += 12;
    if (meridiem === "AM" && hours === 12) hours = 0;

    const hh = String(hours).padStart(2, "0");
    const mm = String(minutes).padStart(2, "0");
    const dt = new Date(`${dateIso}T${hh}:${mm}:00+05:30`);
    return isNaN(dt.getTime()) ? null : dt.getTime();
  }

  // Parses numeric values with optional K, M, B, T, or % suffixes (e.g. "7.44M", "-4.7K", "3.80%")
  function parseMetricValue(raw) {
    if (raw === null || raw === undefined) return null;
    const cleaned = String(raw).trim().replace(/,/g, "");
    if (!cleaned || cleaned === "—" || cleaned === "-") return null;

    const match = cleaned.match(/^([+-]?\d+(?:\.\d+)?)\s*([KMBT%])?$/i);
    if (!match) return null;

    const num = Number(match[1]);
    if (Number.isNaN(num)) return null;

    const suffix = (match[2] || "").toUpperCase();
    const multipliers = {
      K: 1e3,
      M: 1e6,
      B: 1e9,
      T: 1e12,
      "%": 1
    };

    return num * (multipliers[suffix] || 1);
  }

  function compareForecastVsPrevious(forecastRaw, previousRaw) {
    const fVal = parseMetricValue(forecastRaw);
    const pVal = parseMetricValue(previousRaw);
    if (fVal === null || pVal === null) return "none";
    if (fVal > pVal) return "up";
    if (fVal < pVal) return "down";
    return "equal";
  }

  let events = [];
  let selectedDate = getTodayIstIso();
  let selectedCurrency = "ALL";
  let selectedImpact = "ALL";
  let searchQuery = "";

  let isMobile = false;
  let isLoading = false;
  let hasLoadedOnce = false;
  let errorMsg = "";
  let lastUpdated = "";
  let nowMs = Date.now();
  let pollTimer = null;
  let clockTimer = null;

  // Configurable pre-news alert state (defaults to 15 minutes)
  let alertLeadMinutes = 15;
  let soundEnabled = true;
  let audioCtx = null;
  let alertedSlots = new Set();
  let activeAlertEvents = [];

  $: alertLeadMs = Math.max(1, Number(alertLeadMinutes) || 15) * 60 * 1000;

  function playAlertChime() {
    if (typeof window === "undefined") return;
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;

      if (!audioCtx) {
        audioCtx = new AudioContextClass();
      }
      if (audioCtx.state === "suspended") {
        audioCtx.resume();
      }

      const now = audioCtx.currentTime;
      const notes = [880, 1174.66, 1318.51]; // A5 -> D6 -> E6 chime

      notes.forEach((freq, idx) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);

        gain.gain.setValueAtTime(0.0001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.22, now + idx * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.45);

        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.48);
      });
    } catch {
      // Browser blocked audio until user interacts once
    }
  }

  function handleSoundToggle() {
    soundEnabled = !soundEnabled;
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY_SOUND_ON, String(soundEnabled));
    }
    if (soundEnabled) {
      playAlertChime();
    }
  }

  function handleLeadMinutesChange(e) {
    const val = Math.max(1, Math.min(180, Number(e.currentTarget.value) || 15));
    alertLeadMinutes = val;
    alertedSlots = new Set();
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY_ALERT_MINS, String(val));
    }
    if (soundEnabled) {
      playAlertChime();
    }
    checkUpcomingAlerts(Date.now());
  }

  function checkUpcomingAlerts(currentMs) {
    if (!events.length) return;

    const leadMs = Math.max(1, Number(alertLeadMinutes) || 15) * 60 * 1000;
    const dueBySlot = new Map();

    for (const row of events) {
      if (row.timestampMs === null) continue;
      const diff = row.timestampMs - currentMs;
      if (diff > 0 && diff <= leadMs) {
        const slotKey = `${row.date}|${row.timeIst}|${alertLeadMinutes}`;
        if (!alertedSlots.has(slotKey)) {
          if (!dueBySlot.has(slotKey)) dueBySlot.set(slotKey, []);
          dueBySlot.get(slotKey).push(row);
        }
      }
    }

    if (dueBySlot.size > 0) {
      const newlyTriggered = [];
      for (const [slotKey, slotRows] of dueBySlot.entries()) {
        alertedSlots.add(slotKey);
        newlyTriggered.push(...slotRows);
      }
      activeAlertEvents = newlyTriggered;
      if (soundEnabled) {
        playAlertChime();
      }
    }
  }

  function updateViewport() {
    if (typeof window !== "undefined") {
      isMobile = window.innerWidth < 640;
    }
  }

  function parseCsvRow(line) {
    const result = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        result.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    result.push(current.trim());
    return result;
  }

  function formatDisplayDate(rawDate, mobile) {
    if (!rawDate) return "";
    const match = String(rawDate).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return String(rawDate).trim();
    const [, yyyy, mm, dd] = match;
    return mobile ? `${dd}-${mm}-${yyyy.slice(2)}` : `${dd}-${mm}-${yyyy}`;
  }

  function getWeekdayShort(rawDate) {
    const match = String(rawDate || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return "";
    const dt = new Date(`${rawDate}T00:00:00+05:30`);
    if (isNaN(dt.getTime())) return "";
    return dt.toLocaleDateString("en-US", {
      timeZone: "Asia/Kolkata",
      weekday: "short"
    });
  }

  function normalizeImpact(raw) {
    const val = String(raw || "").trim().toLowerCase();
    if (val === "high" || val === "red") return "High";
    if (val === "medium" || val === "orange") return "Medium";
    return String(raw || "").trim();
  }

  function normalizeTimeIst(rawTime) {
    const val = String(rawTime || "").trim();
    if (!val || /^all\s*day$/i.test(val) || val === "12:59 PM" || val === "12:59 AM") {
      return "All Day";
    }
    return val;
  }

  function handleDatePickerInput(e) {
    const val = e.currentTarget.value;
    selectedDate = val || "ALL";
  }

  async function fetchForexEvents({ silent = false } = {}) {
    if (!silent || !hasLoadedOnce) {
      isLoading = true;
    }
    errorMsg = "";

    try {
      const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${TAB_GID}&_t=${Date.now()}`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const csvText = await res.text();
      const lines = csvText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      if (lines.length <= 1) {
        events = [];
        hasLoadedOnce = true;
        return;
      }

      const dedupMap = new Map();

      for (let i = 1; i < lines.length; i++) {
        const cols = parseCsvRow(lines[i]);
        const date = cols[0] || "";
        if (!date || date.toLowerCase() === "date") continue;

        const impact = normalizeImpact(cols[3]);
        if (impact !== "High" && impact !== "Medium") continue;

        const timeIst = normalizeTimeIst(cols[1]);

        const row = {
          date,
          timeIst,
          timestampMs: parseEventIstTimestamp(date, timeIst),
          currency: (cols[2] || "").toUpperCase(),
          impact,
          event: cols[4] || "",
          actual: cols[5] || "",
          forecast: cols[6] || "",
          previous: cols[7] || ""
        };

        const isAllDay = row.timeIst === "All Day";
        const eventBase = `${row.date}|${row.currency}|${row.event.toLowerCase()}`;
        const allDayKey = `${eventBase}|ALL_DAY`;
        const morningKey = `${eventBase}|6:35 AM`;
        const key = isAllDay ? allDayKey : `${eventBase}|${row.timeIst}`;

        const existingCompanion = isAllDay
          ? dedupMap.get(morningKey)
          : row.timeIst === "6:35 AM"
            ? dedupMap.get(allDayKey)
            : null;

        if (existingCompanion) {
          row.actual = row.actual || existingCompanion.actual || "";
          row.forecast = row.forecast || existingCompanion.forecast || "";
          row.previous = row.previous || existingCompanion.previous || "";
        }

        if (isAllDay) {
          dedupMap.delete(morningKey);
        } else if (row.timeIst === "6:35 AM" && dedupMap.has(allDayKey)) {
          dedupMap.set(allDayKey, {
            ...dedupMap.get(allDayKey),
            actual: dedupMap.get(allDayKey).actual || row.actual,
            forecast: dedupMap.get(allDayKey).forecast || row.forecast,
            previous: dedupMap.get(allDayKey).previous || row.previous
          });
          continue;
        }

        dedupMap.set(key, row);
      }

      events = Array.from(dedupMap.values());
      hasLoadedOnce = true;
      nowMs = Date.now();
      checkUpcomingAlerts(nowMs);
      lastUpdated = new Date().toLocaleTimeString("en-IN", {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: true
      });
    } catch (err) {
      if (!hasLoadedOnce) {
        errorMsg = `Failed to load ${TAB_NAME}: ${err.message}`;
      }
    } finally {
      isLoading = false;
    }
  }

  $: todayIso = getTodayIstIso();
  $: ({ weekStartIso, weekEndIso } = getCurrentIstWeekBounds(todayIso));
  $: availableDates = [
    ...new Set(
      events
        .map((e) => e.date)
        .filter((d) => d && d >= weekStartIso && d <= weekEndIso)
    )
  ].sort();
  $: availableCurrencies = [...new Set(events.map((e) => e.currency).filter(Boolean))].sort();

  $: filteredEvents = events.filter((e) => {
    if (selectedDate !== "ALL" && e.date !== selectedDate) return false;
    if (selectedCurrency !== "ALL" && e.currency !== selectedCurrency) return false;
    if (selectedImpact !== "ALL" && e.impact !== selectedImpact) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const hay = `${e.event} ${e.currency} ${e.impact}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  $: nextUpcomingTimestampMs = (() => {
    let earliest = Infinity;
    for (const row of filteredEvents) {
      if (row.timestampMs !== null && row.timestampMs >= nowMs && row.timestampMs < earliest) {
        earliest = row.timestampMs;
      }
    }
    return earliest === Infinity ? null : earliest;
  })();

  onMount(() => {
    if (typeof localStorage !== "undefined") {
      const savedMins = Number(localStorage.getItem(STORAGE_KEY_ALERT_MINS));
      if (savedMins >= 1 && savedMins <= 180) {
        alertLeadMinutes = savedMins;
      }
      const savedSound = localStorage.getItem(STORAGE_KEY_SOUND_ON);
      if (savedSound === "false") {
        soundEnabled = false;
      }
    }

    updateViewport();
    window.addEventListener("resize", updateViewport);
    fetchForexEvents({ silent: false });

    if (AUTO_REFRESH_MS > 0) {
      pollTimer = setInterval(() => {
        fetchForexEvents({ silent: true });
      }, AUTO_REFRESH_MS);
    }

    clockTimer = setInterval(() => {
      nowMs = Date.now();
      checkUpcomingAlerts(nowMs);
    }, 5000);
  });

  onDestroy(() => {
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", updateViewport);
    }
    if (pollTimer) {
      clearInterval(pollTimer);
    }
    if (clockTimer) {
      clearInterval(clockTimer);
    }
    if (audioCtx) {
      audioCtx.close().catch(() => {});
    }
  });
</script>

<svelte:head>
  <title>Forex Factory Calendar — {formatDisplayDate(selectedDate, false) || "All Dates"}</title>
</svelte:head>

<div class="min-h-screen bg-[#27272a] py-6 text-zinc-100 sm:py-8">
  <div class="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
    <div class="rounded-xl border border-zinc-700 bg-[#27272a] p-4 shadow-lg sm:p-6 lg:p-8">
      <!-- Header Section -->
      <div class="sm:flex sm:items-center sm:justify-between">
        <div class="sm:flex-auto">
          <div class="flex flex-wrap items-center gap-2.5">
            <h1 class="text-base font-semibold text-white sm:text-lg">
              My News Calendar
            </h1>
            {#if lastUpdated}
              <span class="rounded-full border border-zinc-600 bg-zinc-900/70 px-2.5 py-0.5 text-xs font-medium text-zinc-300">
                Synced {lastUpdated} IST
              </span>
            {/if}
          </div>
          <p class="mt-1.5 text-sm text-zinc-300">
            High and medium impact economic events in IST with live Actual, Forecast, and Previous figures.
          </p>
        </div>

        <div class="mt-4 flex flex-wrap items-center gap-2 sm:mt-0 sm:ml-6 sm:flex-none">
          <!-- Configurable Pre-News Sound Alert Control -->
          <div class="inline-flex items-center rounded-md border border-zinc-700 bg-zinc-900 shadow-sm">
            <button
              type="button"
              on:click={handleSoundToggle}
              title={soundEnabled
                ? `Alert sound ON (${alertLeadMinutes}m before event — click to mute)`
                : "Alert sound MUTED (click to enable & test)"}
              aria-label="Toggle pre-news alert sound"
              class="inline-flex cursor-pointer items-center gap-1.5 rounded-l-md px-2.5 py-2 text-xs font-semibold transition {soundEnabled
                ? 'bg-emerald-950/40 text-emerald-300 hover:bg-emerald-950/60'
                : 'text-zinc-400 hover:text-zinc-200'}"
            >
              {#if soundEnabled}
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-4 w-4 text-emerald-400" aria-hidden="true">
                  <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
                  <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                </svg>
                <span>Alert</span>
              {:else}
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-4 w-4" aria-hidden="true">
                  <path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5" />
                  <path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7" />
                  <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                  <line x1="2" x2="22" y1="2" y2="22" />
                </svg>
                <span>Muted</span>
              {/if}
            </button>

            <label class="inline-flex items-center border-l border-zinc-700 px-2 py-1.5 text-xs text-zinc-300">
              <span class="sr-only">Alert lead time in minutes</span>
              <select
                value={alertLeadMinutes}
                on:change={handleLeadMinutesChange}
                aria-label="Alert minutes before news"
                class="cursor-pointer bg-zinc-900 font-semibold text-white focus:outline-none"
              >
                <option value={5}>5 min</option>
                <option value={10}>10 min</option>
                <option value={15}>15 min</option>
                <option value={20}>20 min</option>
                <option value={30}>30 min</option>
                <option value={60}>60 min</option>
              </select>
            </label>
          </div>

          <button
            type="button"
            on:click={() => fetchForexEvents({ silent: false })}
            disabled={isLoading}
            title="Refresh Now"
            aria-label="Refresh Now"
            class="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-zinc-700 bg-zinc-900 p-2 text-zinc-200 shadow-sm transition hover:border-indigo-400 hover:bg-indigo-500/20 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="h-5 w-5 {isLoading ? 'animate-spin text-indigo-300' : ''}"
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

      <!-- Upcoming News Alert Banner -->
      {#if activeAlertEvents.length > 0}
        <div class="mt-4 flex items-start justify-between gap-3 rounded-lg border border-emerald-500/45 bg-emerald-950/35 px-4 py-3 text-sm text-emerald-100">
          <div class="space-y-1">
            <p class="font-semibold text-emerald-300">
              Upcoming News Within {alertLeadMinutes} Minutes
            </p>
            <ul class="space-y-0.5 text-xs text-emerald-100/90">
              {#each activeAlertEvents as item}
                <li>
                  <span class="font-semibold">{item.timeIst}</span> •
                  <span class="font-semibold">{item.currency}</span> ({item.impact}) — {item.event}
                </li>
              {/each}
            </ul>
          </div>
          <button
            type="button"
            on:click={() => (activeAlertEvents = [])}
            class="shrink-0 cursor-pointer rounded px-2 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-900/50"
          >
            Dismiss
          </button>
        </div>
      {/if}

      <!-- Date Picker + Current Week Date Pills -->
      <div class="mt-6 flex flex-col gap-3 border-t border-zinc-700 pt-4 sm:flex-row sm:items-center">
        <div class="flex items-center gap-2">
          <label class="inline-flex flex-1 items-center gap-2 rounded-md border border-zinc-600 bg-zinc-900/75 px-3 py-1.5 text-sm text-zinc-200 shadow-sm focus-within:border-indigo-400 focus-within:ring-1 focus-within:ring-indigo-400 sm:flex-initial">
            <span class="text-xs font-semibold tracking-wider text-zinc-400 uppercase">Date</span>
            <input
              type="date"
              value={selectedDate === "ALL" ? "" : selectedDate}
              on:input={handleDatePickerInput}
              aria-label="Pick a specific date"
              class="w-full cursor-pointer bg-transparent text-sm font-medium text-white focus:outline-none [color-scheme:dark] sm:w-auto"
            />
          </label>
        </div>

        <div class="flex min-w-0 flex-1 gap-1.5 overflow-x-auto pb-1 sm:pb-0">
          {#each availableDates as d}
            <button
              type="button"
              on:click={() => (selectedDate = d)}
              class="shrink-0 cursor-pointer rounded-md border px-2.5 py-1.5 text-xs font-medium transition {selectedDate === d
                ? 'border-indigo-400 bg-indigo-500/20 font-semibold text-indigo-200'
                : 'border-zinc-700 bg-zinc-900/60 text-zinc-300 hover:border-zinc-500 hover:text-white'}"
            >
              <span class="mr-1 font-semibold uppercase {d === todayIso ? 'text-indigo-300' : 'text-zinc-400'}">
                {d === todayIso ? "Today" : getWeekdayShort(d)}
              </span>
              <span>{formatDisplayDate(d, isMobile)}</span>
            </button>
          {/each}
        </div>
      </div>

      <!-- Content Area -->
      {#if errorMsg}
        <div class="mt-6 rounded-md border border-red-500/40 bg-red-950/50 p-4 text-sm text-red-200">
          {errorMsg}
        </div>
      {:else if isLoading && !hasLoadedOnce}
        <div class="mt-6 rounded-md border border-zinc-700 bg-zinc-900/60 p-8 text-center text-sm text-zinc-300">
          Loading economic calendar events...
        </div>
      {:else if filteredEvents.length === 0}
        <div class="mt-6 rounded-md border border-zinc-700 bg-zinc-900/60 p-8 text-center text-sm text-zinc-300">
          No High or Medium impact events found for
          <span class="font-semibold text-white">
            {selectedDate === "ALL" ? "the current filters" : formatDisplayDate(selectedDate, isMobile)}
          </span>.
        </div>
      {:else}
        <!-- Mobile Stacked Cards (< sm) -->
        <div class="mt-6 space-y-3 sm:hidden">
          {#each filteredEvents as row}
            {@const isNextUp =
              nextUpcomingTimestampMs !== null && row.timestampMs === nextUpcomingTimestampMs}
            {@const forecastTrend = compareForecastVsPrevious(row.forecast, row.previous)}
            <div
              class="rounded-lg border p-4 transition {isNextUp
                ? 'border-emerald-400/60 bg-emerald-950/25 shadow-sm'
                : 'border-zinc-700 bg-zinc-900/65'}"
            >
              <div class="flex items-start justify-between gap-2">
                <div>
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="text-sm font-semibold text-white">{row.currency}</span>
                    <span
                      class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-semibold {isNextUp
                        ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40'
                        : 'text-zinc-400'}"
                    >
                      {#if isNextUp}
                        <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400"></span>
                      {/if}
                      {formatDisplayDate(row.date, true)} • {row.timeIst}
                      {#if isNextUp}
                        <span class="ml-0.5 text-[10px] tracking-wide uppercase">Next</span>
                      {/if}
                    </span>
                  </div>
                  <p class="mt-1 text-sm font-medium text-zinc-100">{row.event}</p>
                </div>

                <span
                  class="shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold {row.impact === 'High'
                    ? 'bg-red-500/15 text-red-300 ring-1 ring-red-400/35'
                    : 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-400/35'}"
                >
                  {row.impact}
                </span>
              </div>

              <dl class="mt-3 grid grid-cols-3 divide-x divide-zinc-700 rounded-md border border-zinc-700 bg-[#27272a] text-center">
                <div class="px-2 py-2">
                  <dt class="text-[11px] font-medium text-zinc-400">Actual</dt>
                  <dd class="mt-0.5 text-xs font-semibold {row.actual ? 'text-indigo-300' : 'text-zinc-500'}">
                    {row.actual || "—"}
                  </dd>
                </div>
                <div class="px-2 py-2">
                  <dt class="text-[11px] font-medium text-zinc-400">Forecast</dt>
                  <dd class="mt-0.5 inline-flex items-center justify-center gap-1 text-xs font-medium text-zinc-100">
                    <span>{row.forecast || "—"}</span>
                    {#if forecastTrend === "up"}
                      <span
                        title="Forecast higher than Previous ({row.previous})"
                        class="inline-flex items-center text-emerald-400 animate-arrow-up"
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-3.5 w-3.5" aria-hidden="true">
                          <path fill-rule="evenodd" d="M10 17a.75.75 0 0 1-.75-.75V5.612L5.29 9.77a.75.75 0 0 1-1.08-1.04l5.25-5.5a.75.75 0 0 1 1.08 0l5.25 5.5a.75.75 0 1 1-1.08 1.04l-3.96-4.158V16.25A.75.75 0 0 1 10 17Z" clip-rule="evenodd" />
                        </svg>
                      </span>
                    {:else if forecastTrend === "down"}
                      <span
                        title="Forecast lower than Previous ({row.previous})"
                        class="inline-flex items-center text-rose-400 animate-arrow-down"
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-3.5 w-3.5" aria-hidden="true">
                          <path fill-rule="evenodd" d="M10 3a.75.75 0 0 1 .75.75v10.638l3.96-4.158a.75.75 0 1 1 1.08 1.04l-5.25 5.5a.75.75 0 0 1-1.08 0l-5.25-5.5a.75.75 0 1 1 1.08-1.04l3.96 4.158V3.75A.75.75 0 0 1 10 3Z" clip-rule="evenodd" />
                        </svg>
                      </span>
                    {/if}
                  </dd>
                </div>
                <div class="px-2 py-2">
                  <dt class="text-[11px] font-medium text-zinc-400">Previous</dt>
                  <dd class="mt-0.5 text-xs font-medium text-zinc-300">
                    {row.previous || "—"}
                  </dd>
                </div>
              </dl>
            </div>
          {/each}
        </div>

        <!-- Desktop / Tablet Bordered Grid Table (>= sm) -->
        <div class="mt-6 hidden flow-root sm:block">
          <div class="-mx-4 -my-2 overflow-x-auto sm:-mx-6 lg:-mx-8">
            <div class="inline-block min-w-full py-2 align-middle sm:px-6 lg:px-8">
              <div class="overflow-hidden rounded-lg border border-zinc-700">
                <table class="min-w-full divide-y divide-zinc-700 bg-[#27272a]">
                  <thead>
                    <tr class="divide-x divide-zinc-700 bg-zinc-900/70">
                      <th scope="col" class="hidden py-3.5 pr-4 pl-4 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:pl-4">
                        Date
                      </th>
                      <th scope="col" class="px-4 py-3.5 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase">
                        Time (IST)
                      </th>
                      <th scope="col" class="px-4 py-3.5 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase">
                        Currency
                      </th>
                      <th scope="col" class="px-4 py-3.5 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase">
                        Impact
                      </th>
                      <th scope="col" class="px-4 py-3.5 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase">
                        Event
                      </th>
                      <th scope="col" class="px-4 py-3.5 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase">
                        Actual
                      </th>
                      <th scope="col" class="px-4 py-3.5 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase">
                        Forecast
                      </th>
                      <th scope="col" class="py-3.5 pr-4 pl-4 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:pr-4">
                        Previous
                      </th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-zinc-700 bg-[#27272a]">
                    {#each filteredEvents as row}
                      {@const isNextUp =
                        nextUpcomingTimestampMs !== null && row.timestampMs === nextUpcomingTimestampMs}
                      {@const forecastTrend = compareForecastVsPrevious(row.forecast, row.previous)}
                      <tr
                        class="divide-x divide-zinc-700 transition {isNextUp
                          ? 'bg-emerald-950/30 hover:bg-emerald-950/45'
                          : 'hover:bg-zinc-900/45'}"
                      >
                        <td class="hidden py-3.5 pr-4 pl-4 text-sm font-medium whitespace-nowrap text-zinc-100 sm:pl-4">
                          {formatDisplayDate(row.date, isMobile)}
                        </td>
                        <td class="p-3.5 text-sm whitespace-nowrap">
                          {#if isNextUp}
                            <span class="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/20 px-2 py-0.5 font-semibold text-emerald-300 ring-1 ring-emerald-400/45">
                              <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400"></span>
                              {row.timeIst}
                              <span class="text-[10px] tracking-wider text-emerald-200 uppercase">Next</span>
                            </span>
                          {:else}
                            <span class="text-zinc-300">{row.timeIst}</span>
                          {/if}
                        </td>
                        <td class="p-3.5 text-sm font-semibold whitespace-nowrap text-white">
                          {row.currency}
                        </td>
                        <td class="p-3.5 text-sm whitespace-nowrap">
                          <span
                            class="inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold {row.impact === 'High'
                              ? 'bg-red-500/15 text-red-300 ring-1 ring-red-400/35'
                              : 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-400/35'}"
                          >
                            {row.impact}
                          </span>
                        </td>
                        <td class="p-3.5 text-sm font-medium text-zinc-100">
                          {row.event}
                        </td>
                        <td class="p-3.5 text-sm font-semibold whitespace-nowrap {row.actual ? 'text-indigo-300' : 'text-zinc-500'}">
                          {row.actual || "—"}
                        </td>
                        <td class="p-3.5 text-sm whitespace-nowrap text-zinc-200">
                          <span class="inline-flex items-center gap-1.5">
                            <span>{row.forecast || "—"}</span>
                            {#if forecastTrend === "up"}
                              <span
                                title="Forecast higher than Previous ({row.previous})"
                                class="inline-flex items-center rounded bg-emerald-500/15 p-0.5 text-emerald-400 ring-1 ring-emerald-400/30 animate-arrow-up"
                              >
                                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-3.5 w-3.5" aria-hidden="true">
                                  <path fill-rule="evenodd" d="M10 17a.75.75 0 0 1-.75-.75V5.612L5.29 9.77a.75.75 0 0 1-1.08-1.04l5.25-5.5a.75.75 0 0 1 1.08 0l5.25 5.5a.75.75 0 1 1-1.08 1.04l-3.96-4.158V16.25A.75.75 0 0 1 10 17Z" clip-rule="evenodd" />
                                </svg>
                              </span>
                            {:else if forecastTrend === "down"}
                              <span
                                title="Forecast lower than Previous ({row.previous})"
                                class="inline-flex items-center rounded bg-rose-500/15 p-0.5 text-rose-400 ring-1 ring-rose-400/30 animate-arrow-down"
                              >
                                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-3.5 w-3.5" aria-hidden="true">
                                  <path fill-rule="evenodd" d="M10 3a.75.75 0 0 1 .75.75v10.638l3.96-4.158a.75.75 0 1 1 1.08 1.04l-5.25 5.5a.75.75 0 0 1-1.08 0l-5.25-5.5a.75.75 0 1 1 1.08-1.04l3.96 4.158V3.75A.75.75 0 0 1 10 3Z" clip-rule="evenodd" />
                                </svg>
                              </span>
                            {/if}
                          </span>
                        </td>
                        <td class="py-3.5 pr-4 pl-4 text-sm whitespace-nowrap text-zinc-300 sm:pr-4">
                          {row.previous || "—"}
                        </td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  @keyframes nudgeUp {
    0%, 100% {
      transform: translateY(0);
    }
    50% {
      transform: translateY(-2.5px);
    }
  }

  @keyframes nudgeDown {
    0%, 100% {
      transform: translateY(0);
    }
    50% {
      transform: translateY(2.5px);
    }
  }

  :global(.animate-arrow-up) {
    animation: nudgeUp 1.6s ease-in-out infinite;
  }

  :global(.animate-arrow-down) {
    animation: nudgeDown 1.6s ease-in-out infinite;
  }
</style>