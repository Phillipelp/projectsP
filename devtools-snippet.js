(() => {
  const LOG_PREFIX = "[YT-AdDetector]";
  const DEDUP_TTL_MS = 60_000;

  const TRACKING_PATH_PATTERNS = [
    /\/api\/stats\/ads/i,
    /\/ptracking/i,
    /\/pagead\//i,
    /\/pagead\?/i,
    /\/aclk/i,
    /\/viewthroughconversion/i,
    /\/pcs\/activeview/i,
    /\/get_midroll_info/i,
  ];

  const TRACKING_HOST_PATTERNS = [
    /(^|\.)doubleclick\.net$/i,
    /(^|\.)googlesyndication\.com$/i,
    /(^|\.)googleadservices\.com$/i,
    /(^|\.)googleads\.g\.doubleclick\.net$/i,
  ];

  const STREAM_PATH_PATTERN = /\/videoplayback/i;
  const STREAM_HOST_PATTERN = /(^|\.)googlevideo\.com$/i;

  const PLAYER_API_PATH_PATTERNS = [
    /\/youtubei\/v1\/player/i,
    /\/youtubei\/v1\/get_watch/i,
    /\/youtubei\/v1\/reel\/reel_watch/i,
  ];

  const METADATA_KEYS = new Set([
    "adPlacements",
    "playerAds",
    "adBreakHeartbeatUrls",
    "adSlots",
    "adBreakUrl",
    "adVideoId",
    "adSystem",
    "adTagUrl",
    "adTracking",
    "clickTrackingUrl",
    "impressionUrl",
    "trackingUrl",
    "pingUrl",
    "monitoringUrl",
    "heartbeatUrl",
    "wrapperUrl",
    "vastTag",
    "vmapUrl",
  ]);

  const URL_LIKE_KEYS = new Set([
    "url",
    "baseUrl",
    "adBreakUrl",
    "adTagUrl",
    "clickTrackingUrl",
    "impressionUrl",
    "trackingUrl",
    "pingUrl",
    "monitoringUrl",
    "heartbeatUrl",
    "wrapperUrl",
    "vastTag",
    "vmapUrl",
    "webCommandMetadata",
  ]);

  function getHostname(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  }

  function getPathname(url) {
    try {
      return new URL(url).pathname;
    } catch {
      return "";
    }
  }

  function hostMatches(hostname, patterns) {
    return patterns.some((pattern) => pattern.test(hostname));
  }

  function isTrackingUrl(url) {
    const hostname = getHostname(url);

    if (hostMatches(hostname, TRACKING_HOST_PATTERNS)) {
      return true;
    }

    if (/(\.|^)youtube\.com$/i.test(hostname)) {
      return TRACKING_PATH_PATTERNS.some((pattern) => pattern.test(url));
    }

    return false;
  }

  function isStreamUrl(url) {
    const hostname = getHostname(url);
    const pathname = getPathname(url);
    return STREAM_HOST_PATTERN.test(hostname) && STREAM_PATH_PATTERN.test(pathname);
  }

  function isPlayerApiUrl(url) {
    return PLAYER_API_PATH_PATTERNS.some((pattern) => pattern.test(url));
  }

  function classifyUrl(url, options = {}) {
    if (!url || typeof url !== "string") {
      return null;
    }

    if (isTrackingUrl(url)) {
      return "tracking";
    }

    if (options.isAdPlaying && isStreamUrl(url)) {
      return "stream";
    }

    return null;
  }

  function shouldBlockUrl(url) {
    if (!state.blockingEnabled) {
      return false;
    }

    if (isTrackingUrl(url)) {
      return true;
    }

    if (state.isAdPlaying && isStreamUrl(url)) {
      return true;
    }

    return false;
  }

  function getBlockedRequestType(url) {
    if (isTrackingUrl(url)) {
      return "tracking";
    }

    if (isStreamUrl(url)) {
      return "stream";
    }

    return "tracking";
  }

  function looksLikeUrl(value) {
    return typeof value === "string" && /^https?:\/\//i.test(value);
  }

  function extractUrlsFromValue(value, urls, inAdContext) {
    if (value == null) {
      return;
    }

    if (looksLikeUrl(value)) {
      if (inAdContext || isTrackingUrl(value)) {
        urls.add(value);
      }
      return;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        extractUrlsFromValue(item, urls, inAdContext);
      }
      return;
    }

    if (typeof value === "object") {
      for (const [key, nested] of Object.entries(value)) {
        const nextContext = inAdContext || METADATA_KEYS.has(key);
        if (URL_LIKE_KEYS.has(key) && looksLikeUrl(nested)) {
          if (inAdContext || isTrackingUrl(nested)) {
            urls.add(nested);
          }
          continue;
        }
        if (key === "commandMetadata" && nested && typeof nested === "object") {
          const webCommand = nested.webCommandMetadata;
          if (webCommand && looksLikeUrl(webCommand.url)) {
            urls.add(webCommand.url);
          }
        }
        extractUrlsFromValue(nested, urls, nextContext);
      }
    }
  }

  function extractAdUrlsFromJson(data) {
    const urls = new Set();
    extractUrlsFromValue(data, urls, false);
    return [...urls];
  }

  function stripAdsFromPlayerData(value) {
    if (value == null || typeof value !== "object") {
      return value;
    }

    if (Array.isArray(value)) {
      return value.map(stripAdsFromPlayerData);
    }

    const result = {};
    for (const [key, nested] of Object.entries(value)) {
      if (METADATA_KEYS.has(key)) {
        continue;
      }
      result[key] = stripAdsFromPlayerData(nested);
    }
    return result;
  }

  const state = {
    running: false,
    blockingEnabled: false,
    isAdPlaying: false,
    logs: [],
    recentUrls: new Map(),
    originalFetch: null,
    originalXhrOpen: null,
    originalXhrSend: null,
    observers: [],
    eventHandlers: [],
    documentHandlers: [],
    performanceObserver: null,
    adSkipTimer: null,
    adBlockedThisSession: false,
    blockedCount: {
      total: 0,
      ads: 0,
      tracking: 0,
      stream: 0,
      metadata: 0,
    },
  };

  function pruneDedupCache(now = Date.now()) {
    for (const [url, expiresAt] of state.recentUrls.entries()) {
      if (expiresAt <= now) {
        state.recentUrls.delete(url);
      }
    }
  }

  function shouldLog(url) {
    const now = Date.now();
    pruneDedupCache(now);

    if (state.recentUrls.has(url)) {
      return false;
    }

    state.recentUrls.set(url, now + DEDUP_TTL_MS);
    return true;
  }

  function recordBlocked(entry) {
    state.blockedCount.total += 1;

    if (entry.type === "tracking") {
      state.blockedCount.tracking += 1;
    } else if (entry.type === "stream") {
      state.blockedCount.stream += 1;
      if (entry.source === "dom" && !state.adBlockedThisSession) {
        state.blockedCount.ads += 1;
        state.adBlockedThisSession = true;
        console.log(
          `${LOG_PREFIX} anúncio bloqueado (#${state.blockedCount.ads}) — total: ${state.blockedCount.total}`
        );
      }
    } else if (entry.type === "metadata") {
      state.blockedCount.metadata += 1;
    }
  }

  function logDetection(type, url, source, extra = {}) {
    if (!url || !shouldLog(url)) {
      return;
    }

    const entry = {
      ts: new Date().toISOString(),
      type,
      url,
      source,
      ...extra,
    };

    state.logs.push(entry);

    if (entry.blocked) {
      recordBlocked(entry);
    }

    console.log(LOG_PREFIX, entry);
  }

  function inspectRequestUrl(url, source) {
    const type = classifyUrl(url, { isAdPlaying: state.isAdPlaying });
    if (type) {
      logDetection(type, url, source);
    }
  }

  async function inspectResponseBody(url, response) {
    if (!isPlayerApiUrl(url)) {
      return;
    }

    try {
      const clone = response.clone();
      const contentType = clone.headers.get("content-type") || "";
      if (!contentType.includes("json")) {
        return;
      }

      const data = await clone.json();
      for (const adUrl of extractAdUrlsFromJson(data)) {
        logDetection("metadata", adUrl, "playerJson");
      }
    } catch {
      // Resposta não-JSON ou corpo indisponível.
    }
  }

  async function maybeStripPlayerResponse(url, response) {
    if (!state.blockingEnabled || !isPlayerApiUrl(url)) {
      return response;
    }

    try {
      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("json")) {
        return response;
      }

      const data = await response.clone().json();
      const stripped = stripAdsFromPlayerData(data);
      const headers = new Headers(response.headers);
      headers.set("content-type", "application/json");

      logDetection("metadata", url, "playerJson", { blocked: true, action: "stripAds" });

      return new Response(JSON.stringify(stripped), {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch {
      return response;
    }
  }

  function hookFetch() {
    state.originalFetch = window.fetch;

    window.fetch = async (...args) => {
      const request = args[0];
      const url = typeof request === "string" ? request : request?.url;

      if (url) {
        if (state.blockingEnabled && shouldBlockUrl(url)) {
          logDetection(getBlockedRequestType(url), url, "fetch", { blocked: true });
          return new Response(null, { status: 204, statusText: "Blocked by YT-AdDetector" });
        }

        inspectRequestUrl(url, "fetch");
      }

      let response = await state.originalFetch.apply(window, args);
      response = await maybeStripPlayerResponse(url, response);

      if (url) {
        void inspectResponseBody(url, response);
      }

      return response;
    };
  }

  function unhookFetch() {
    if (state.originalFetch) {
      window.fetch = state.originalFetch;
      state.originalFetch = null;
    }
  }

  function hookXHR() {
    state.originalXhrOpen = XMLHttpRequest.prototype.open;
    state.originalXhrSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function open(method, url, ...rest) {
      this.__ytAdDetectorUrl = typeof url === "string" ? url : String(url);
      return state.originalXhrOpen.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.send = function send(...args) {
      const url = this.__ytAdDetectorUrl;

      if (url) {
        if (state.blockingEnabled && shouldBlockUrl(url)) {
          logDetection(getBlockedRequestType(url), url, "xhr", { blocked: true });

          const xhr = this;
          setTimeout(() => {
            Object.defineProperty(xhr, "readyState", { configurable: true, value: 4 });
            Object.defineProperty(xhr, "status", { configurable: true, value: 204 });
            Object.defineProperty(xhr, "responseText", { configurable: true, value: "" });
            Object.defineProperty(xhr, "response", { configurable: true, value: "" });
            xhr.dispatchEvent(new Event("readystatechange"));
            xhr.dispatchEvent(new Event("load"));
            xhr.dispatchEvent(new Event("loadend"));
          }, 0);

          return;
        }

        inspectRequestUrl(url, "xhr");

        this.addEventListener("load", function onLoad() {
          if (!isPlayerApiUrl(url)) {
            return;
          }

          try {
            const contentType = this.getResponseHeader("content-type") || "";
            if (!contentType.includes("json")) {
              return;
            }

            const data = JSON.parse(this.responseText);

            if (state.blockingEnabled) {
              const stripped = stripAdsFromPlayerData(data);
              const body = JSON.stringify(stripped);
              Object.defineProperty(this, "responseText", { configurable: true, value: body });
              Object.defineProperty(this, "response", { configurable: true, value: body });
              logDetection("metadata", url, "playerJson", { blocked: true, action: "stripAds" });
              return;
            }

            for (const adUrl of extractAdUrlsFromJson(data)) {
              logDetection("metadata", adUrl, "playerJson");
            }
          } catch {
            // Ignora respostas inválidas.
          }
        });
      }

      return state.originalXhrSend.apply(this, args);
    };
  }

  function unhookXHR() {
    if (state.originalXhrOpen) {
      XMLHttpRequest.prototype.open = state.originalXhrOpen;
      state.originalXhrOpen = null;
    }
    if (state.originalXhrSend) {
      XMLHttpRequest.prototype.send = state.originalXhrSend;
      state.originalXhrSend = null;
    }
  }

  function stripEmbeddedPlayerData() {
    try {
      if (window.ytInitialPlayerResponse) {
        window.ytInitialPlayerResponse = stripAdsFromPlayerData(window.ytInitialPlayerResponse);
      }
    } catch {
      // Ignora falha ao limpar dados embutidos.
    }
  }

  function readEmbeddedPlayerData() {
    const sources = [
      () => window.ytInitialPlayerResponse,
      () => window.ytplayer?.config?.args?.player_response,
      () => {
        const raw = window.ytplayer?.config?.args?.raw_player_response;
        return typeof raw === "string" ? JSON.parse(raw) : raw;
      },
    ];

    for (const getSource of sources) {
      try {
        const data = getSource();
        if (!data) {
          continue;
        }

        const parsed = typeof data === "string" ? JSON.parse(data) : data;
        for (const adUrl of extractAdUrlsFromJson(parsed)) {
          logDetection("metadata", adUrl, "playerJson");
        }
      } catch {
        // Fonte indisponível ou JSON inválido.
      }
    }
  }

  function trySkipAd() {
    if (!state.blockingEnabled || !state.isAdPlaying) {
      return false;
    }

    const player = document.getElementById("movie_player");
    if (!player) {
      return false;
    }

    if (typeof player.skipAd === "function") {
      player.skipAd();
      logDetection("stream", "ad-skip:skipAd()", "dom", { blocked: true, action: "skipAd" });
      return true;
    }

    const skipButton = document.querySelector(
      ".ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-slot"
    );
    if (skipButton) {
      skipButton.click();
      logDetection("stream", "ad-skip:button", "dom", { blocked: true, action: "skipButton" });
      return true;
    }

    const videos = player.querySelectorAll("video");
    for (const video of videos) {
      if (!Number.isFinite(video.duration) || video.duration <= 0) {
        continue;
      }

      video.playbackRate = 16;
      if (video.currentTime < video.duration - 0.5) {
        video.currentTime = video.duration;
        logDetection("stream", "ad-skip:seek", "dom", { blocked: true, action: "seekEnd" });
        return true;
      }
    }

    return false;
  }

  function startAdSkipLoop() {
    if (state.adSkipTimer) {
      return;
    }

    state.adSkipTimer = window.setInterval(() => {
      if (state.blockingEnabled && state.isAdPlaying) {
        trySkipAd();
      }
    }, 500);
  }

  function stopAdSkipLoop() {
    if (state.adSkipTimer) {
      window.clearInterval(state.adSkipTimer);
      state.adSkipTimer = null;
    }
  }

  function updateAdPlayingState(playerEl) {
    if (!playerEl) {
      state.isAdPlaying = false;
      state.adBlockedThisSession = false;
      return;
    }

    const nextState =
      playerEl.classList.contains("ad-showing") || playerEl.classList.contains("ad-interrupting");
    const wasAdPlaying = state.isAdPlaying;
    state.isAdPlaying = nextState;

    if (!nextState) {
      state.adBlockedThisSession = false;
    } else if (!wasAdPlaying) {
      state.adBlockedThisSession = false;
    }

    if (state.blockingEnabled && nextState && !wasAdPlaying) {
      trySkipAd();
    }
  }

  function observePlayerAdState() {
    const attach = () => {
      const playerEl = document.getElementById("movie_player");
      if (!playerEl) {
        return false;
      }

      updateAdPlayingState(playerEl);

      const observer = new MutationObserver(() => {
        updateAdPlayingState(playerEl);
      });

      observer.observe(playerEl, {
        attributes: true,
        attributeFilter: ["class"],
      });

      state.observers.push(observer);
      return true;
    };

    if (attach()) {
      return;
    }

    const bootstrapObserver = new MutationObserver(() => {
      if (attach()) {
        bootstrapObserver.disconnect();
      }
    });

    bootstrapObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });

    state.observers.push(bootstrapObserver);
  }

  function bindSpaNavigation() {
    const onNavigateFinish = () => {
      readEmbeddedPlayerData();
      observePlayerAdState();
    };

    window.addEventListener("yt-navigate-finish", onNavigateFinish);
    window.addEventListener("yt-page-data-updated", readEmbeddedPlayerData);

    state.eventHandlers.push(["yt-navigate-finish", onNavigateFinish]);
    state.eventHandlers.push(["yt-page-data-updated", readEmbeddedPlayerData]);
  }

  function unbindSpaNavigation() {
    for (const [eventName, handler] of state.eventHandlers) {
      window.removeEventListener(eventName, handler);
    }
    state.eventHandlers = [];

    for (const [eventName, handler] of state.documentHandlers) {
      document.removeEventListener(eventName, handler);
    }
    state.documentHandlers = [];
  }

  function hookPerformanceObserver() {
    if (typeof PerformanceObserver === "undefined") {
      return;
    }

    try {
      state.performanceObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const url = entry.name;
          inspectRequestUrl(url, "performance");
        }
      });

      state.performanceObserver.observe({ entryTypes: ["resource"] });
    } catch {
      // PerformanceObserver indisponível neste contexto.
    }
  }

  function disconnectObservers() {
    for (const observer of state.observers) {
      observer.disconnect();
    }
    state.observers = [];

    if (state.performanceObserver) {
      state.performanceObserver.disconnect();
      state.performanceObserver = null;
    }
  }

  function start() {
    if (state.running) {
      console.warn(`${LOG_PREFIX} já está ativo — use __ytAdDetector.stop() antes de reiniciar`);
      return window.__ytAdDetector;
    }

    state.running = true;
    hookFetch();
    hookXHR();
    hookPerformanceObserver();
    bindSpaNavigation();
    startAdSkipLoop();

    if (document.readyState === "loading") {
      const onReady = () => {
        readEmbeddedPlayerData();
        observePlayerAdState();
      };
      document.addEventListener("DOMContentLoaded", onReady, { once: true });
      state.documentHandlers.push(["DOMContentLoaded", onReady]);
    } else {
      readEmbeddedPlayerData();
      observePlayerAdState();
    }

    console.log(`${LOG_PREFIX} ativo — use __ytAdDetector.getLogs()`);
    return window.__ytAdDetector;
  }

  function stop() {
    if (!state.running) {
      console.warn(`${LOG_PREFIX} não está ativo`);
      return window.__ytAdDetector;
    }

    unhookFetch();
    unhookXHR();
    unbindSpaNavigation();
    disconnectObservers();
    stopAdSkipLoop();

    state.running = false;
    state.isAdPlaying = false;
    console.log(`${LOG_PREFIX} parado`);
    return window.__ytAdDetector;
  }

  function getLogs() {
    return [...state.logs];
  }

  function clearLogs() {
    state.logs = [];
    state.recentUrls.clear();
    state.adBlockedThisSession = false;
    state.blockedCount = {
      total: 0,
      ads: 0,
      tracking: 0,
      stream: 0,
      metadata: 0,
    };
    console.log(`${LOG_PREFIX} logs e contadores limpos`);
    return window.__ytAdDetector;
  }

  function getBlockedCount() {
    return { ...state.blockedCount };
  }

  function isRunning() {
    return state.running;
  }

  function enableBlocking() {
    state.blockingEnabled = true;
    stripEmbeddedPlayerData();
    startAdSkipLoop();
    if (state.isAdPlaying) {
      trySkipAd();
    }
    console.log(
      `${LOG_PREFIX} bloqueio ativado (tracking + vídeo) — use __ytAdDetector.disableBlocking()`
    );
    return window.__ytAdDetector;
  }

  function disableBlocking() {
    state.blockingEnabled = false;
    console.log(`${LOG_PREFIX} bloqueio desativado`);
    return window.__ytAdDetector;
  }

  function isBlocking() {
    return state.blockingEnabled;
  }

  window.__ytAdDetector = {
    start,
    stop,
    getLogs,
    clearLogs,
    getBlockedCount,
    isRunning,
    enableBlocking,
    disableBlocking,
    isBlocking,
    logs: state.logs,
    blockedCount: state.blockedCount,
  };

  start();
})();
