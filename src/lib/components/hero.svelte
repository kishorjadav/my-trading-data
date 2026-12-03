<script>
  import { onMount, onDestroy } from "svelte";

  const SHEET_ID = "1pYFPQVgCiLy6sNQAVaiHsIlsWDYfEMt__lb_nkblm_I";
  const PAGE_SIZE = 10;
  const AUTO_REFRESH_MS = 60000; // Check for new Google Sheet rows every 60 seconds

  // Persist alerted transitions across reloads so recent shifts trigger once even if caught 1–2 rows later
  const ALERT_STORAGE_KEY = "pcr_last_alerted_signatures_v1";
  const ALERT_MAX_AGE_MS = 2 * 60 * 60 * 1000; // Catch any shift that happened in the last 2 hours
  const TRIGGER_FROM_LABELS = new Set(["Neutral", "-", "Buy", "Sell"]);
  const TRIGGER_TO_LABELS = new Set(["Buy", "Sell"]);

  // Session window definitions relative to chosen date D:
  // Today:
  //   BTC:  (D - 1) 5:30 PM (17:30) -> D 5:29:59.999 PM (17:29)
  //   XAUT: (D - 1) 9:30 PM (21:30) -> D 9:29:59.999 PM (21:29)
  // Past date:
  //   BTC:  (D - 1) 5:30 PM (17:30) -> D 9:29:59.999 PM (21:29)
  //   XAUT: (D - 1) 9:30 PM (21:30) -> D 9:29:59.999 PM (21:29)
  const BTC_SESSION = {
    startHour: 17,
    startMin: 30,
    todayEndHour: 17,
    todayEndMin: 29,
    pastEndHour: 21,
    pastEndMin: 29
  };
  const XAUT_SESSION = {
    startHour: 21,
    startMin: 30,
    todayEndHour: 21,
    todayEndMin: 29,
    pastEndHour: 21,
    pastEndMin: 29
  };

  // Target times in minutes from midnight (IST)
  // 5:30am (330), 6:30am (390), 10:30am (630), 2:30pm (870), 5:30pm (1050), 9:30pm (1290)
  const TARGET_MINUTES = [
    5 * 60 + 30,
    6 * 60 + 30,
    10 * 60 + 30,
    14 * 60 + 30,
    17 * 60 + 30,
    21 * 60 + 30
  ];
  const MAX_TIME_DIFF_MINUTES = 20;

  const MONTHS = [
    { value: "Nov_2026", label: "Nov 2026" },
    { value: "Dec_2026", label: "Dec 2026" },
    { value: "Jan_2027", label: "Jan 2027" }
  ];

  const MONTH_NAME_TO_NUM = {
    Jan: "01",
    Feb: "02",
    Mar: "03",
    Apr: "04",
    May: "05",
    Jun: "06",
    Jul: "07",
    Aug: "08",
    Sep: "09",
    Oct: "10",
    Nov: "11",
    Dec: "12"
  };

  let selectedCoin = "XAUT";
  let selectedMonth = getCurrentMonthSuffixIST();
  let selectedDate = getTodayIST(); // Defaults to today's date in IST (YYYY-MM-DD)
  let currentPage = 1;
  let allFilteredRows = [];
  let highlightedKeys = new Set();
  let rows = [];
  let loading = true;
  let error = "";
  let lastSyncedAt = "";
  let pollTimer = null;

  // Latest (-> Buy / Sell) transition snapshots inside each session window
  let xautSessionTrend = null; // { trend, from, time, date, pcr, windowLabel } | null
  let btcSessionTrend = null;  // { trend, from, time, date, pcr, windowLabel } | null

  // Alert & Audio state
  let alertsEnabled = true;
  let activeAlert = null; // { coin, from, to, pcr, maxPain, time, date, id }
  let sharedAudioCtx = null;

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

  function getCurrentMonthSuffixIST() {
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      month: "short",
      year: "numeric"
    }).formatToParts(now);

    const month = parts.find((p) => p.type === "month")?.value;
    const year = parts.find((p) => p.type === "year")?.value;
    return `${month}_${year}`;
  }

  function getMonthSuffixFromIsoDate(dateIso) {
    if (!dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
      return getCurrentMonthSuffixIST();
    }
    const [y, m, d] = dateIso.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      month: "short",
      year: "numeric"
    }).formatToParts(dt);

    const month = parts.find((p) => p.type === "month")?.value;
    const year = parts.find((p) => p.type === "year")?.value;
    return `${month}_${year}`;
  }

  function formatHourMin12Hr(hour24, min) {
    const ampm = hour24 >= 12 ? "PM" : "AM";
    let h12 = hour24 % 12;
    if (h12 === 0) h12 = 12;
    return `${h12}:${String(min).padStart(2, "0")} ${ampm}`;
  }

  function getRollingSessionRangeMs(chosenDateIso, cfg) {
    const todayIso = getTodayIST();
    const baseIso = chosenDateIso || todayIso;
    const isToday = baseIso === todayIso;

    const [dy, dm, dd] = baseIso.split("-").map(Number);
    const endHour = isToday ? cfg.todayEndHour : cfg.pastEndHour;
    const endMin = isToday ? cfg.todayEndMin : cfg.pastEndMin;

    const startDt = new Date(dy, dm - 1, dd - 1, cfg.startHour, cfg.startMin, 0, 0);
    const endDt = new Date(dy, dm - 1, dd, endHour, endMin, 59, 999);

    return {
      startMs: startDt.getTime(),
      endMs: endDt.getTime(),
      startDateIso: toIsoDateKey(startDt),
      endDateIso: toIsoDateKey(endDt),
      windowLabel: `${formatHourMin12Hr(cfg.startHour, cfg.startMin)} → ${formatHourMin12Hr(endHour, endMin)} IST`
    };
  }

  function monthSuffixToYearMonth(monthSuffix) {
    const match = String(monthSuffix || "").match(/^([A-Za-z]{3})_(\d{4})$/);
    if (!match) return "";
    const monthNum = MONTH_NAME_TO_NUM[match[1]];
    if (!monthNum) return "";
    return `${match[2]}-${monthNum}`;
  }

  function hasValidCallsAndPuts(callsStr, putsStr) {
    const cleanCalls = String(callsStr ?? "").replace(/[,$]/g, "").trim();
    const cleanPuts = String(putsStr ?? "").replace(/[,$]/g, "").trim();
    if (!cleanCalls || !cleanPuts) return false;
    return Number.isFinite(Number(cleanCalls)) && Number.isFinite(Number(cleanPuts));
  }

  function formatSyncTime12Hr(dateObj = new Date()) {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true
    }).format(dateObj);
  }

  function parseCsvLine(line) {
    const result = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === "," && !inQuotes) {
        result.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }
    result.push(current.trim());
    return result;
  }

  function parseTimestampToDate(rawStr) {
    if (!rawStr) return null;
    const cleaned = String(rawStr)
      .replace(/^"|"$/g, "")
      .replace(/\.\d+$/, "")
      .trim();
    if (!cleaned) return null;

    const isoMatch = cleaned.match(
      /^(\d{4})-(\d{1,2})-(\d{1,2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?/
    );
    if (isoMatch) {
      return new Date(
        Number(isoMatch[1]),
        Number(isoMatch[2]) - 1,
        Number(isoMatch[3]),
        Number(isoMatch[4]),
        Number(isoMatch[5]),
        Number(isoMatch[6] || 0)
      );
    }

    const usMatch = cleaned.match(
      /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/
    );
    if (usMatch) {
      return new Date(
        Number(usMatch[3]),
        Number(usMatch[1]) - 1,
        Number(usMatch[2]),
        Number(usMatch[4]),
        Number(usMatch[5]),
        Number(usMatch[6] || 0)
      );
    }

    const fallback = new Date(cleaned);
    return Number.isNaN(fallback.getTime()) ? null : fallback;
  }

  function toIsoDateKey(dt) {
    if (!dt) return "";
    const yyyy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, "0");
    const dd = String(dt.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  function getMinutesFromMidnight(dt) {
    if (!dt) return null;
    return dt.getHours() * 60 + dt.getMinutes() + dt.getSeconds() / 60;
  }

  function splitDateAndTime12Hr(rawStr) {
    const dt = parseTimestampToDate(rawStr);
    if (!dt) {
      return {
        dateFull: rawStr || "",
        dateShort: rawStr || "",
        timeFormatted: ""
      };
    }

    const dd = String(dt.getDate()).padStart(2, "0");
    const mm = String(dt.getMonth() + 1).padStart(2, "0");
    const yyyy = String(dt.getFullYear());
    const yy = yyyy.slice(-2);

    const hours24 = dt.getHours();
    const ampm = hours24 >= 12 ? "PM" : "AM";
    let hours12 = hours24 % 12;
    if (hours12 === 0) hours12 = 12;

    const hh = String(hours12).padStart(2, "0");
    const min = String(dt.getMinutes()).padStart(2, "0");

    return {
      dateFull: `${dd}-${mm}-${yyyy}`,
      dateShort: `${dd}-${mm}-${yy}`,
      timeFormatted: `${hh}:${min} ${ampm}`
    };
  }

  function getTrendInfo(pcrStr) {
    const pcr = parseFloat(pcrStr);
    if (Number.isNaN(pcr)) {
      return { label: "-", badgeClass: "text-zinc-400" };
    }
    if (pcr >= 1.98 || pcr >= 2) {
      return {
        label: "Buy",
        badgeClass:
          "inline-flex items-center rounded-md border border-purple-400/35 bg-purple-500/15 px-2 py-1 text-xs font-medium text-purple-300"
      };
    }
    if (pcr <= 0.50 || pcr <= 0.52) {
      return {
        label: "Sell",
        badgeClass:
          "inline-flex items-center rounded-md border border-pink-400/35 bg-pink-500/15 px-2 py-1 text-xs font-medium text-pink-300"
      };
    }
    if (pcr < 1.97 && pcr > 0.53) {
      return {
        label: "Neutral",
        badgeClass:
          "inline-flex items-center rounded-md border border-amber-400/35 bg-amber-500/15 px-2 py-1 text-xs font-medium text-amber-300"
      };
    }
    return {
      label: "-",
      badgeClass:
        "inline-flex items-center rounded-md border border-zinc-600/50 bg-zinc-900/80 px-2 py-1 text-xs font-medium text-zinc-300"
    };
  }

  async function fetchSheetRowsForMonth(coin, monthSuffix) {
    const tabName = `${coin}_${monthSuffix}`;
    const expectedYearMonth = monthSuffixToYearMonth(monthSuffix);
    const tqQuery = "select A, D, E, F, G order by A desc";
    const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tabName)}&tq=${encodeURIComponent(tqQuery)}&_t=${Date.now()}`;

    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) {
      throw new Error(`Failed to fetch ${tabName} (HTTP ${res.status})`);
    }

    const csvText = (await res.text()).trim();
    if (
      !csvText ||
      csvText.includes("google.visualization.Query.setResponse") ||
      /^<!doctype html/i.test(csvText)
    ) {
      return [];
    }

    const lines = csvText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const dataLines =
      lines.length > 0 && lines[0].toLowerCase().includes("timestamp")
        ? lines.slice(1)
        : lines;

    const parsed = [];
    for (let index = 0; index < dataLines.length; index++) {
      const cols = parseCsvLine(dataLines[index]);
      const rawTs = cols[0] || "";
      const dt = parseTimestampToDate(rawTs);
      if (!dt) continue;

      const dateKey = toIsoDateKey(dt);
      if (!dateKey) continue;
      if (expectedYearMonth && !dateKey.startsWith(expectedYearMonth)) continue;

      const totCallsM = cols[1] || "";
      const totPutsM = cols[2] || "";
      if (!hasValidCallsAndPuts(totCallsM, totPutsM)) continue;

      const { dateFull, dateShort, timeFormatted } = splitDateAndTime12Hr(rawTs);
      const pcrVal = cols[3] || "";

      parsed.push({
        rowKey: `${dateKey}__${rawTs}__${index}`,
        dateKey,
        timestampMs: dt.getTime(),
        minutesFromMidnight: getMinutesFromMidnight(dt),
        dateFull,
        dateShort,
        timeFormatted,
        totCallsM,
        totPutsM,
        pcr: pcrVal,
        trend: getTrendInfo(pcrVal),
        maxPain: cols[4] || ""
      });
    }

    return parsed;
  }

  function pickLatestInRange(sortedNewestFirstRows, startMs, endMs, windowLabel) {
    let fallbackLatest = null;

    for (let i = 0; i < sortedNewestFirstRows.length; i++) {
      const curr = sortedNewestFirstRows[i];
      if (curr.timestampMs < startMs || curr.timestampMs > endMs) {
        continue;
      }

      if (!fallbackLatest) {
        fallbackLatest = {
          trend: curr.trend,
          from: null,
          time: curr.timeFormatted,
          date: curr.dateShort,
          pcr: curr.pcr,
          windowLabel
        };
      }

      const prev = sortedNewestFirstRows[i + 1];
      const prevLabel = prev?.trend?.label;
      const currLabel = curr?.trend?.label;

      if (
        prevLabel &&
        currLabel &&
        prevLabel !== currLabel &&
        TRIGGER_FROM_LABELS.has(prevLabel) &&
        TRIGGER_TO_LABELS.has(currLabel)
      ) {
        return {
          trend: curr.trend,
          from: prevLabel,
          time: curr.timeFormatted,
          date: curr.dateShort,
          pcr: curr.pcr,
          windowLabel
        };
      }
    }

    return fallbackLatest;
  }

  async function computeSessionTrendForCoin(coin, sessionCfg, chosenDateIso, loadedMonthSuffix, loadedRows) {
    const { startMs, endMs, startDateIso, endDateIso, windowLabel } = getRollingSessionRangeMs(
      chosenDateIso,
      sessionCfg
    );

    const neededMonths = new Set([
      getMonthSuffixFromIsoDate(startDateIso),
      getMonthSuffixFromIsoDate(endDateIso)
    ]);

    const pool = [];
    if (neededMonths.has(loadedMonthSuffix)) {
      pool.push(...loadedRows);
      neededMonths.delete(loadedMonthSuffix);
    }

    for (const monthToFetch of neededMonths) {
      try {
        const extraRows = await fetchSheetRowsForMonth(coin, monthToFetch);
        pool.push(...extraRows);
      } catch {
        // Ignore if adjacent month tab doesn't exist
      }
    }

    pool.sort((a, b) => b.timestampMs - a.timestampMs);
    return pickLatestInRange(pool, startMs, endMs, windowLabel);
  }

  async function refreshSessionTrends(chosenDateIso, activeCoin, activeMonthSuffix, activeRows) {
    try {
      if (activeCoin === "BTC") {
        const [btcSnap, xautMonthRows] = await Promise.all([
          computeSessionTrendForCoin("BTC", BTC_SESSION, chosenDateIso, activeMonthSuffix, activeRows),
          fetchSheetRowsForMonth("XAUT", activeMonthSuffix)
        ]);
        btcSessionTrend = btcSnap;
        xautSessionTrend = await computeSessionTrendForCoin(
          "XAUT",
          XAUT_SESSION,
          chosenDateIso,
          activeMonthSuffix,
          xautMonthRows
        );
      } else {
        const [xautSnap, btcMonthRows] = await Promise.all([
          computeSessionTrendForCoin("XAUT", XAUT_SESSION, chosenDateIso, activeMonthSuffix, activeRows),
          fetchSheetRowsForMonth("BTC", activeMonthSuffix)
        ]);
        xautSessionTrend = xautSnap;
        btcSessionTrend = await computeSessionTrendForCoin(
          "BTC",
          BTC_SESSION,
          chosenDateIso,
          activeMonthSuffix,
          btcMonthRows
        );
      }
    } catch {
      // Keep last known snapshot on transient fetch error
    }
  }

  function hasAlreadyAlerted(signature) {
    if (typeof localStorage === "undefined") return false;
    try {
      const map = JSON.parse(localStorage.getItem(ALERT_STORAGE_KEY) || "{}");
      return Boolean(map[signature]);
    } catch {
      return false;
    }
  }

  function markAsAlerted(signature) {
    if (typeof localStorage === "undefined") return;
    try {
      const map = JSON.parse(localStorage.getItem(ALERT_STORAGE_KEY) || "{}");
      map[signature] = Date.now();
      const trimmed = Object.fromEntries(Object.entries(map).slice(-30));
      localStorage.setItem(ALERT_STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
      // Ignore storage quota errors
    }
  }

  function unlockAudioContext() {
    if (typeof window === "undefined") return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === "suspended") {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  }

  async function playAlertSound(direction) {
    try {
      const ctx = unlockAudioContext();
      if (!ctx) return;

      if (ctx.state === "suspended") {
        await ctx.resume();
      }

      const now = ctx.currentTime;
      const freqs = direction === "Buy" ? [587.33, 880] : [659.25, 440];

      freqs.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, now + idx * 0.16);

        gain.gain.setValueAtTime(0.0001, now + idx * 0.16);
        gain.gain.exponentialRampToValueAtTime(0.28, now + idx * 0.16 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.16 + 0.34);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.16);
        osc.stop(now + idx * 0.16 + 0.36);
      });
    } catch (err) {
      console.warn("Alert audio blocked until user interacts with page:", err);
    }
  }

  function sendBrowserNotification(alertObj) {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    if (Notification.permission === "granted") {
      try {
        new Notification(`${alertObj.coin} Trend Alert: ${alertObj.to.toUpperCase()}`, {
          body: `Changed from ${alertObj.from} → ${alertObj.to.toUpperCase()} at ${alertObj.time} (PCR: ${alertObj.pcr}, Max Pain: ${alertObj.maxPain})`,
          tag: alertObj.id
        });
      } catch (err) {
        console.warn("Browser notification error:", err);
      }
    }
  }

  async function toggleAlerts() {
    alertsEnabled = !alertsEnabled;
    if (alertsEnabled) {
      unlockAudioContext();
      await playAlertSound("Buy");

      if (
        typeof window !== "undefined" &&
        "Notification" in window &&
        Notification.permission === "default"
      ) {
        try {
          await Notification.requestPermission();
        } catch {
          // Permission prompt dismissed
        }
      }
    }
  }

  // Triggers only when trend changes into Buy or Sell from a different label
  // (ignores Buy -> Buy and Sell -> Sell)
  function evaluateTrendTransition(coin, sortedRows) {
    if (!alertsEnabled || !Array.isArray(sortedRows) || sortedRows.length < 2) return;

    const nowMs = Date.now();

    for (let i = 0; i < sortedRows.length - 1; i++) {
      const newer = sortedRows[i];
      const older = sortedRows[i + 1];

      if (newer.timestampMs && nowMs - newer.timestampMs > ALERT_MAX_AGE_MS) {
        break;
      }

      const prevLabel = older?.trend?.label;
      const currLabel = newer?.trend?.label;

      if (
        prevLabel &&
        currLabel &&
        prevLabel !== currLabel &&
        TRIGGER_FROM_LABELS.has(prevLabel) &&
        TRIGGER_TO_LABELS.has(currLabel)
      ) {
        const signature = `${coin}__${newer.dateKey}__${newer.timeFormatted}__${prevLabel}__${currLabel}`;
        if (hasAlreadyAlerted(signature)) return;

        markAsAlerted(signature);
        activeAlert = {
          id: signature,
          coin,
          from: prevLabel,
          to: currLabel,
          pcr: newer.pcr,
          maxPain: newer.maxPain,
          time: newer.timeFormatted,
          date: newer.dateShort
        };

        playAlertSound(currLabel);
        sendBrowserNotification(activeAlert);
        return;
      }
    }
  }

  function buildHighlightedRowKeys(sourceRows) {
    const matchedKeys = new Set();
    const rowsByDate = new Map();

    for (const item of sourceRows) {
      if (!item.dateKey || item.minutesFromMidnight === null) continue;
      if (!rowsByDate.has(item.dateKey)) {
        rowsByDate.set(item.dateKey, []);
      }
      rowsByDate.get(item.dateKey).push(item);
    }

    for (const [, dayRows] of rowsByDate.entries()) {
      for (const targetMin of TARGET_MINUTES) {
        let bestRow = null;
        let bestDiff = Infinity;

        for (const item of dayRows) {
          const diff = Math.abs(item.minutesFromMidnight - targetMin);
          if (diff <= MAX_TIME_DIFF_MINUTES && diff < bestDiff) {
            bestDiff = diff;
            bestRow = item;
          }
        }

        if (bestRow) {
          matchedKeys.add(bestRow.rowKey);
        }
      }
    }

    return matchedKeys;
  }

  function applyPageSlice(sourceRows, page) {
    const totalPages = Math.max(1, Math.ceil(sourceRows.length / PAGE_SIZE));
    const safePage = Math.min(Math.max(1, page), totalPages);
    currentPage = safePage;

    const start = (safePage - 1) * PAGE_SIZE;
    rows = sourceRows.slice(start, start + PAGE_SIZE);
  }

  function resetTableState() {
    allFilteredRows = [];
    highlightedKeys = new Set();
    rows = [];
    currentPage = 1;
  }

  async function fetchAndFilterData(
    coin = selectedCoin,
    monthSuffix = selectedMonth,
    dateIso = selectedDate,
    page = currentPage,
    { silent = false } = {}
  ) {
    if (!silent) {
      loading = true;
      error = "";
    }

    try {
      const monthRows = await fetchSheetRowsForMonth(coin, monthSuffix);

      const filteredByDate = monthRows.filter((item) => {
        if (!dateIso) return true;
        return item.dateKey === dateIso;
      });

      allFilteredRows = filteredByDate;
      highlightedKeys = buildHighlightedRowKeys(filteredByDate);
      applyPageSlice(allFilteredRows, page);
      evaluateTrendTransition(coin, monthRows);
      lastSyncedAt = formatSyncTime12Hr(new Date());
      error = "";

      refreshSessionTrends(dateIso, coin, monthSuffix, monthRows);
    } catch (err) {
      if (!silent) {
        error = err?.message || "Could not load sheet data.";
        resetTableState();
      }
    } finally {
      if (!silent) {
        loading = false;
      }
    }
  }

  function switchCoin(coin) {
    if (selectedCoin === coin) return;
    selectedCoin = coin;
    activeAlert = null;
    resetTableState();
    fetchAndFilterData(coin, selectedMonth, selectedDate, 1);
  }

  function handleMonthChange(event) {
    selectedMonth = event.target.value;
    if (selectedDate && getMonthSuffixFromIsoDate(selectedDate) !== selectedMonth) {
      selectedDate = "";
    }
    resetTableState();
    fetchAndFilterData(selectedCoin, selectedMonth, selectedDate, 1);
  }

  function handleDateChange(event) {
    selectedDate = event.target.value;
    if (selectedDate) {
      selectedMonth = getMonthSuffixFromIsoDate(selectedDate);
    }
    fetchAndFilterData(selectedCoin, selectedMonth, selectedDate, 1);
  }

  function goToPage(pageNum) {
    if (loading || pageNum < 1 || pageNum > totalPages) return;
    applyPageSlice(allFilteredRows, pageNum);
  }

  function getRowHighlight(rowItem) {
    if (highlightedKeys.has(rowItem.rowKey)) {
      return " bg-emerald-950/30 hover:bg-emerald-950/45 tracking-wider text-emerald-200";
    }
    return "";
  }

  onMount(() => {
    window.addEventListener("pointerdown", unlockAudioContext, { passive: true });
    window.addEventListener("keydown", unlockAudioContext, { passive: true });

    fetchAndFilterData(selectedCoin, selectedMonth, selectedDate, 1);

    pollTimer = setInterval(() => {
      fetchAndFilterData(selectedCoin, selectedMonth, selectedDate, currentPage, {
        silent: true
      });
    }, AUTO_REFRESH_MS);
  });

  onDestroy(() => {
    if (pollTimer) clearInterval(pollTimer);
    if (typeof window !== "undefined") {
      window.removeEventListener("pointerdown", unlockAudioContext);
      window.removeEventListener("keydown", unlockAudioContext);
    }
    if (sharedAudioCtx) {
      sharedAudioCtx.close().catch(() => {});
    }
  });

  $: monthOptions = MONTHS.some((m) => m.value === selectedMonth)
    ? MONTHS
    : [{ value: selectedMonth, label: selectedMonth.replace("_", " ") }, ...MONTHS];
  $: totalPages = Math.max(1, Math.ceil(allFilteredRows.length / PAGE_SIZE));
  $: pageNumbers = Array.from({ length: totalPages }, (_, idx) => idx + 1);
</script>

<main class="bg-[#27272a] py-4 sm:py-6">
  <div class="mx-auto max-w-7xl px-3 sm:px-6 lg:px-8">
    <!-- Trend Transition Alert Banner -->
    {#if activeAlert}
      <div
        role="alert"
        class="mb-4 flex flex-col gap-3 rounded-lg border px-4 py-3 shadow-lg sm:flex-row sm:items-center sm:justify-between {activeAlert.to === 'Buy'
          ? 'border-purple-400/50 bg-purple-950/50 text-purple-100'
          : 'border-pink-400/50 bg-pink-950/50 text-pink-100'}"
      >
        <div class="flex items-start gap-3 sm:items-center">
          <span
            class="mt-0.5 inline-flex h-2.5 w-2.5 shrink-0 rounded-full animate-ping sm:mt-0 {activeAlert.to === 'Buy'
              ? 'bg-purple-400'
              : 'bg-pink-400'}"
          />
          <div class="text-xs sm:text-sm">
            <span class="font-bold tracking-wide uppercase">
              {activeAlert.coin} Trend Shift: {activeAlert.from} → {activeAlert.to.toUpperCase()}
            </span>
            <span class="mt-0.5 block text-zinc-300 sm:mt-0 sm:ml-2 sm:inline">
              at <strong class="font-mono">{activeAlert.time}</strong> ({activeAlert.date}) ·
              PCR: <strong class="font-mono">{activeAlert.pcr}</strong> ·
              Max Pain: <strong class="font-mono">{activeAlert.maxPain}</strong>
            </span>
          </div>
        </div>

        <button
          type="button"
          on:click={() => (activeAlert = null)}
          class="self-end rounded-md border border-white/15 bg-black/25 px-2.5 py-1 text-xs font-semibold text-zinc-200 transition hover:bg-black/45 sm:self-auto"
        >
          Dismiss
        </button>
      </div>
    {/if}

    <!-- Top Header & Coin/Action Controls -->
    <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-base font-semibold text-white sm:text-lg">
          My Data Analytics ({selectedCoin} · {selectedMonth})
        </h1>
        <p class="mt-1 text-xs text-zinc-300 sm:text-sm">
          {selectedDate ? `Date: ${selectedDate}` : "All dates in month"} ·
          Page {currentPage} of {totalPages} ({allFilteredRows.length} rows)
          {#if lastSyncedAt}
            <span class="block sm:inline">
              <span class="hidden sm:inline">·</span> Synced {lastSyncedAt} (auto 60s)
            </span>
          {/if}
        </p>
      </div>

      <div class="flex items-center gap-2 sm:flex-none">
        <button
          type="button"
          on:click={() => switchCoin("BTC")}
          class="flex-1 cursor-pointer rounded-md border px-3 py-2 text-center text-sm font-semibold shadow-sm transition sm:flex-none {selectedCoin === 'BTC'
            ? 'border-emerald-300 bg-emerald-950/40 text-emerald-300 hover:bg-emerald-950/60 hover:text-zinc-300'
            : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white'}"
        >
          BTC
        </button>

        <button
          type="button"
          on:click={() => switchCoin("XAUT")}
          class="flex-1 cursor-pointer rounded-md border px-3 py-2 text-center text-sm font-semibold shadow-sm transition sm:flex-none {selectedCoin === 'XAUT'
            ? 'border-emerald-300 bg-emerald-950/40 text-emerald-300 hover:bg-emerald-950/60 hover:text-zinc-300'
            : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600 hover:bg-[#2f2f34] hover:text-white'}"
        >
          XAUT
        </button>

        <!-- Alert Toggle Button -->
        <button
          type="button"
          on:click={toggleAlerts}
          title={alertsEnabled ? "Trend shift alerts active" : "Trend shift alerts muted"}
          class="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-3 py-2 text-xs font-semibold shadow-sm transition sm:text-sm {alertsEnabled
            ? 'border-amber-400/50 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
            : 'border-zinc-700 bg-zinc-900 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200'}"
        >
          <span>{alertsEnabled ? "🔔" : "🔕"}</span>
          <span class="hidden sm:inline">{alertsEnabled ? "Alerts On" : "Muted"}</span>
        </button>

        <button
          type="button"
          on:click={() =>
            fetchAndFilterData(selectedCoin, selectedMonth, selectedDate, currentPage)
          }
          disabled={loading}
          title="Refresh Now"
          aria-label="Refresh Now"
          class="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-zinc-700 bg-zinc-900 p-2 text-zinc-200 shadow-sm transition hover:border-emerald-300 hover:bg-emerald-500/20 hover:text-emerald-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 disabled:cursor-not-allowed disabled:opacity-60"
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
      <div class="w-10 h-10">
  <a
    href="/contact"
    class="inline-flex h-full w-full shrink-0 cursor-pointer items-center justify-center rounded-md border border-zinc-700 bg-zinc-900 p-2 text-zinc-200 shadow-sm transition hover:border-emerald-300 hover:bg-emerald-500/20 hover:text-emerald-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
  >
    <svg
      width="100%"
      height="100%"
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      class="h-5 w-5"
      aria-hidden="true"
    >
      <path
        d="M5 18C3.34315 18 2 16.6569 2 15V7.8C2 6.11984 2 5.27976 2.32698 4.63803C2.6146 4.07354 3.07354 3.6146 3.63803 3.32698C4.27976 3 5.11984 3 6.8 3H17.2C18.8802 3 19.7202 3 20.362 3.32698C20.9265 3.6146 21.3854 4.07354 21.673 4.63803C22 5.27976 22 6.11984 22 7.8V15C22 16.6569 20.6569 18 19 18M8.70803 21H15.292C15.8368 21 16.1093 21 16.2467 20.8889C16.3663 20.7923 16.4347 20.6461 16.4324 20.4925C16.4298 20.3157 16.2554 20.1064 15.9065 19.6879L12.6146 15.7375C12.4035 15.4842 12.298 15.3576 12.1716 15.3114C12.0608 15.2709 11.9392 15.2709 11.8284 15.3114C11.702 15.3576 11.5965 15.4842 11.3854 15.7375L8.09346 19.6879C7.74465 20.1064 7.57024 20.3157 7.56758 20.4925C7.56526 20.6461 7.63373 20.7923 7.75326 20.8889C7.89075 21 8.16318 21 8.70803 21Z"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </a>
</div>
    </div>

    <!-- Top Month & Date Filter Bar -->
    <div class="mt-4 flex flex-col gap-3 rounded-lg border border-zinc-700/90 bg-zinc-900/40 px-3 py-3 shadow-sm sm:mt-6 sm:flex-row sm:flex-wrap sm:items-center sm:px-4">
      <div class="flex items-center gap-2">
        <label for="month-filter" class="text-sm font-medium text-zinc-200">
          Month:
        </label>
        <select
          id="month-filter"
          value={selectedMonth}
          on:change={handleMonthChange}
          class="cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm text-zinc-100 shadow-sm transition [color-scheme:dark] focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 focus:outline-none"
        >
          {#each monthOptions as m}
            <option value={m.value}>{m.label}</option>
          {/each}
        </select>
      </div>

      <div class="flex flex-1 items-center gap-2 sm:flex-initial">
        <label for="date-filter" class="text-sm font-medium text-zinc-200">
          Date:
        </label>
        <input
          id="date-filter"
          type="date"
          value={selectedDate}
          on:change={handleDateChange}
          class="w-full cursor-pointer rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm text-zinc-100 shadow-sm transition [color-scheme:dark] focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 focus:outline-none sm:w-auto"
        />
      </div>
    </div>

    <!-- Session Trend Strip -->
    <div class="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div class="flex items-center justify-between rounded-lg border border-zinc-700/90 bg-zinc-900/50 px-4 py-3 shadow-sm">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span class="text-xs font-bold tracking-wider text-emerald-300 uppercase">BTC</span>
            <span class="text-xs text-zinc-400">
              {btcSessionTrend?.windowLabel || "5:30 PM → 5:29 PM IST"}
            </span>
          </div>
          {#if btcSessionTrend}
            <p class="mt-1 text-xs text-zinc-300 tabular-nums">
              {#if btcSessionTrend.from}
                <span class="text-zinc-400">{btcSessionTrend.from} → {btcSessionTrend.trend.label}</span> at
              {:else}
                At
              {/if}
              <span class="font-mono text-zinc-100">{btcSessionTrend.time}</span>
              ({btcSessionTrend.date}) · PCR:
              <span class="font-mono text-indigo-300">{btcSessionTrend.pcr}</span>
            </p>
          {:else}
            <p class="mt-1 text-xs text-zinc-500">No rows in session window yet</p>
          {/if}
        </div>
        {#if btcSessionTrend}
          <span class={btcSessionTrend.trend.badgeClass}>{btcSessionTrend.trend.label}</span>
        {:else}
          <span class="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-400">
            -
          </span>
        {/if}
      </div>

      <div class="flex items-center justify-between rounded-lg border border-zinc-700/90 bg-zinc-900/50 px-4 py-3 shadow-sm">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span class="text-xs font-bold tracking-wider text-amber-300 uppercase">XAUT</span>
            <span class="text-xs text-zinc-400">
              {xautSessionTrend?.windowLabel || "9:30 PM → 9:29 PM IST"}
            </span>
          </div>
          {#if xautSessionTrend}
            <p class="mt-1 text-xs text-zinc-300 tabular-nums">
              {#if xautSessionTrend.from}
                <span class="text-zinc-400">{xautSessionTrend.from} → {xautSessionTrend.trend.label}</span> at
              {:else}
                At
              {/if}
              <span class="font-mono text-zinc-100">{xautSessionTrend.time}</span>
              ({xautSessionTrend.date}) · PCR:
              <span class="font-mono text-indigo-300">{xautSessionTrend.pcr}</span>
            </p>
          {:else}
            <p class="mt-1 text-xs text-zinc-500">No rows in session window yet</p>
          {/if}
        </div>
        {#if xautSessionTrend}
          <span class={xautSessionTrend.trend.badgeClass}>{xautSessionTrend.trend.label}</span>
        {:else}
          <span class="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-400">
            -
          </span>
        {/if}
      </div>
    </div>

    <!-- Scrollable Table Container with Sticky Header & Sleek Dark Scrollbar -->
    <div class="mt-4 flow-root sm:mt-6">
      <div class="overflow-hidden rounded-lg border border-zinc-700 bg-[#27272a] shadow-md">
        {#if loading}
          <div class="px-4 py-10 text-center text-sm text-zinc-300 sm:px-6">
            Loading page {currentPage}...
          </div>
        {:else if error}
          <div class="px-4 py-10 text-center text-sm font-medium text-red-300 sm:px-6">
            {error}
          </div>
        {:else if rows.length === 0}
          <div class="px-4 py-10 text-center text-sm text-zinc-300 sm:px-6">
            No rows found{selectedDate ? ` for ${selectedDate}` : ""} in {selectedCoin}_{selectedMonth}.
          </div>
        {:else}
          <div class="custom-scrollbar max-h-[44rem] overflow-auto [color-scheme:dark] sm:max-h-[52rem]">
            <table class="min-w-full divide-y divide-zinc-700 bg-[#27272a]">
              <thead class="sticky top-0 z-10 bg-zinc-900/95 backdrop-blur-xs">
                <tr class="divide-x divide-zinc-700/80">
                  <th
                    scope="col"
                    class="py-3 pr-2 pl-3 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:py-3.5 sm:pr-3 sm:pl-6 sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    Time (IST)
                  </th>
                  <th
                    scope="col"
                    class="px-2 py-3 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:px-3 sm:py-3.5 sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    Calls ($M)
                  </th>
                  <th
                    scope="col"
                    class="px-2 py-3 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:px-3 sm:py-3.5 sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    Puts ($M)
                  </th>
                  <th
                    scope="col"
                    class="px-2 py-3 text-left text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:px-3 sm:py-3.5 sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    PCR
                  </th>
                  <th
                    scope="col"
                    class="px-2 py-3 text-center text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:px-3 sm:py-3.5 sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    Trend
                  </th>
                  <th
                    scope="col"
                    class="py-3 pr-3 pl-2 text-right text-xs font-semibold tracking-wider text-zinc-200 uppercase sm:py-3.5 sm:pr-6 sm:pl-3 sm:text-sm sm:normal-case sm:tracking-normal"
                  >
                    Max Pain
                  </th>
                </tr>
              </thead>

              <tbody class="divide-y divide-zinc-700/80 bg-[#27272a]">
                {#each rows as r}
                  <tr class="divide-x divide-zinc-700/60 transition hover:bg-zinc-900/50 {getRowHighlight(r)}">
                    <td class="py-3 pr-2 pl-3 text-xs font-medium whitespace-nowrap tabular-nums sm:py-4 sm:pr-3 sm:pl-6 sm:text-sm {getRowHighlight(r) ? getRowHighlight(r) : 'text-zinc-200'}">
                      {r.timeFormatted}
                    </td>
                    <td class="px-2 py-3 text-xs whitespace-nowrap text-zinc-100 tabular-nums sm:px-3 sm:py-4 sm:text-sm">
                      {r.totCallsM}
                    </td>
                    <td class="px-2 py-3 text-xs whitespace-nowrap text-zinc-100 tabular-nums sm:px-3 sm:py-4 sm:text-sm">
                      {r.totPutsM}
                    </td>
                    <td class="px-2 py-3 text-xs font-medium whitespace-nowrap text-indigo-300 tabular-nums sm:px-3 sm:py-4 sm:text-sm">
                      {r.pcr}
                    </td>
                    <td class="px-2 py-3 text-center text-xs whitespace-nowrap sm:px-3 sm:py-4 sm:text-sm">
                      <span class={r.trend.badgeClass}>{r.trend.label}</span>
                    </td>
                    <td class="py-3 pr-3 pl-2 text-right text-xs font-semibold whitespace-nowrap text-white tabular-nums sm:py-4 sm:pr-6 sm:pl-3 sm:text-sm">
                      {r.maxPain}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}

        <!-- Pagination Footer with 1, 2, 3... buttons -->
        <div class="flex flex-col gap-3 border-t border-zinc-700 bg-zinc-900/40 px-3 py-3 text-zinc-100 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div class="text-center text-xs text-zinc-400 tabular-nums sm:text-left sm:text-sm">
            Showing <span class="font-semibold text-zinc-200">{rows.length}</span> of
            <span class="font-semibold text-zinc-200">{allFilteredRows.length}</span> rows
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