​(() => {
    const LOG_PREFIX = "[YT-AdDetector]";
    const PANEL_ID = "yt-ad-detector-panel";
    const TOAST_ID = "yt-ad-detector-toast";

    if (document.getElementById(PANEL_ID) && window.__ytAdDetector) {
      window.__ytAdDetector.refreshUI();
      console.warn(`${LOG_PREFIX} painel já existe — UI atualizada`);
      return window.__ytAdDetector;
    }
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

    const ui = {
      panel: null,
      toast: null,
      toastTimer: null,
      refreshTimer: null,
      minimized: false,
      refs: {},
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

      scheduleRefreshUI();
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

    const UI_THEME = {
      font: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif",
      panelBg: "rgba(12,12,16,0.94)",
      cardBg: "rgba(255,255,255,0.04)",
      cardBorder: "rgba(255,255,255,0.07)",
      text: "#f1f5f9",
      muted: "#94a3b8",
      accent: "#ff0033",
      accentSoft: "rgba(255,0,51,0.15)",
      success: "#22c55e",
      successSoft: "rgba(34,197,94,0.15)",
      warning: "#f59e0b",
      warningSoft: "rgba(245,158,11,0.15)",
      danger: "#ef4444",
      dangerSoft: "rgba(239,68,68,0.12)",
    };

    function uiEl(tag, styles) {
      const node = document.createElement(tag);
      if (styles) {
        node.style.cssText = styles;
      }
      return node;
    }

    function uiText(text, styles) {
      const node = uiEl("span", styles);
      node.textContent = text;
      return node;
    }

    function bindButtonHover(button, normalBg, hoverBg) {
      button.addEventListener("mouseenter", () => {
        if (!button.disabled) {
          button.style.background = hoverBg;
        }
      });
      button.addEventListener("mouseleave", () => {
        if (!button.disabled) {
          button.style.background = normalBg;
        }
      });
    }

    function createActionButton(label, variant) {
      const variants = {
        primary: {
          bg: "linear-gradient(135deg,#16a34a,#22c55e)",
          hover: "linear-gradient(135deg,#15803d,#16a34a)",
          color: "#fff",
          border: "1px solid rgba(34,197,94,0.35)",
          shadow: "0 4px 14px rgba(34,197,94,0.25)",
        },
        secondary: {
          bg: "rgba(255,255,255,0.06)",
          hover: "rgba(255,255,255,0.1)",
          color: UI_THEME.text,
          border: `1px solid ${UI_THEME.cardBorder}`,
          shadow: "none",
        },
        danger: {
          bg: UI_THEME.dangerSoft,
          hover: "rgba(239,68,68,0.2)",
          color: "#fca5a5",
          border: "1px solid rgba(239,68,68,0.25)",
          shadow: "none",
        },
        warn: {
          bg: "linear-gradient(135deg,#d97706,#f59e0b)",
          hover: "linear-gradient(135deg,#b45309,#d97706)",
          color: "#fff",
          border: "1px solid rgba(245,158,11,0.35)",
          shadow: "0 4px 14px rgba(245,158,11,0.2)",
        },
      };

      const v = variants[variant] || variants.secondary;
      const button = uiEl(
        "button",
        "width:100%;padding:11px 14px;border-radius:10px;cursor:pointer;" +
          `font-family:${UI_THEME.font};font-size:13px;font-weight:600;letter-spacing:0.01em;` +
          `color:${v.color};background:${v.bg};border:${v.border};box-shadow:${v.shadow};` +
          "transition:transform 0.15s ease,opacity 0.15s ease,background 0.15s ease;"
      );
      button.type = "button";
      button.textContent = label;
      bindButtonHover(button, v.bg, v.hover);
      button.addEventListener("mousedown", () => {
        if (!button.disabled) {
          button.style.transform = "scale(0.98)";
        }
      });
      button.addEventListener("mouseup", () => {
        button.style.transform = "scale(1)";
      });
      return button;
    }

    function createStatCard(label, valueId) {
      const card = uiEl(
        "div",
        `background:${UI_THEME.cardBg};border:1px solid ${UI_THEME.cardBorder};` +
          "border-radius:10px;padding:10px 12px;min-width:0;flex:1;"
      );

      const labelEl = uiText(label, `display:block;font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;color:${UI_THEME.muted};margin-bottom:4px;`);
      const valueEl = uiEl("div", `font-size:20px;font-weight:700;color:${UI_THEME.text};line-height:1;`);
      valueEl.dataset.stat = valueId;
      valueEl.textContent = "0";

      card.appendChild(labelEl);
      card.appendChild(valueEl);
      return { card, valueEl };
    }

    function createStatusPill(label) {
      const pill = uiEl(
        "div",
        "display:flex;align-items:center;gap:7px;padding:7px 10px;border-radius:999px;" +
          `background:${UI_THEME.cardBg};border:1px solid ${UI_THEME.cardBorder};flex:1;min-width:0;`
      );

      const dot = uiEl("span", "width:8px;height:8px;border-radius:50%;flex-shrink:0;background:#64748b;box-shadow:0 0 0 3px rgba(100,116,139,0.2);");
      const text = uiEl("span", `font-size:11px;font-weight:600;color:${UI_THEME.muted};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`);
      text.textContent = label;

      pill.appendChild(dot);
      pill.appendChild(text);
      return { pill, dot, text };
    }

    function setStatusPill(pillRefs, label, color, glow) {
      if (!pillRefs) {
        return;
      }
      pillRefs.text.textContent = label;
      pillRefs.text.style.color = color;
      pillRefs.dot.style.background = color;
      pillRefs.dot.style.boxShadow = `0 0 0 3px ${glow}`;
      pillRefs.pill.style.borderColor = glow;
      pillRefs.pill.style.background = glow.replace(/[\d.]+\)$/, "0.08)");
    }

    function showToast(message, duration = 4000) {
      if (!ui.toast) {
        ui.toast = uiEl(
          "div",
          "position:fixed;bottom:96px;right:20px;z-index:2147483647;display:flex;align-items:flex-start;gap:12px;" +
            `background:${UI_THEME.panelBg};color:${UI_THEME.text};padding:14px 16px;border-radius:12px;` +
            `font-family:${UI_THEME.font};font-size:13px;line-height:1.45;max-width:340px;` +
            "box-shadow:0 12px 40px rgba(0,0,0,0.45),0 0 0 1px rgba(255,255,255,0.06);" +
            "backdrop-filter:blur(16px);opacity:0;transition:opacity 0.25s ease,transform 0.25s ease;transform:translateY(8px);"
        );
        ui.toast.id = TOAST_ID;

        const icon = uiEl(
          "div",
          `width:28px;height:28px;border-radius:8px;background:${UI_THEME.accentSoft};` +
            `color:${UI_THEME.accent};display:flex;align-items:center;justify-content:center;` +
            "font-size:14px;font-weight:700;flex-shrink:0;"
        );
        icon.textContent = "!";

        const text = uiEl("div", "flex:1;");
        ui.toast.appendChild(icon);
        ui.toast.appendChild(text);
        ui.toast._text = text;
        mountToPage(ui.toast);
      }

      ui.toast._text.textContent = message;
      ui.toast.style.opacity = "1";
      ui.toast.style.transform = "translateY(0)";

      if (ui.toastTimer) {
        clearTimeout(ui.toastTimer);
      }

      ui.toastTimer = setTimeout(() => {
        if (ui.toast) {
          ui.toast.style.opacity = "0";
          ui.toast.style.transform = "translateY(8px)";
        }
        ui.toastTimer = null;
      }, duration);
    }

    function scheduleRefreshUI() {
      if (ui.refreshTimer) {
        return;
      }

      ui.refreshTimer = setTimeout(() => {
        ui.refreshTimer = null;
        refreshUI();
      }, 300);
    }

    function setButtonDisabled(button, disabled) {
      if (!button) {
        return;
      }

      button.disabled = disabled;
      button.style.opacity = disabled ? "0.38" : "1";
      button.style.cursor = disabled ? "not-allowed" : "pointer";
      button.style.transform = "scale(1)";
    }

    function refreshUI() {
      if (!ui.panel) {
        return;
      }

      const { refs } = ui;
      const { running, blockingEnabled, blockedCount } = state;

      if (running) {
        setStatusPill(
          refs.detectorPill,
          "Detector ativo",
          UI_THEME.warning,
          UI_THEME.warningSoft
        );
      } else {
        setStatusPill(refs.detectorPill, "Detector parado", "#64748b", "rgba(100,116,139,0.2)");
      }

      if (blockingEnabled && running) {
        setStatusPill(
          refs.blockingPill,
          "Bloqueio ativo",
          UI_THEME.success,
          UI_THEME.successSoft
        );
        ui.panel.style.boxShadow =
          "0 20px 50px rgba(0,0,0,0.5),0 0 0 1px rgba(34,197,94,0.25),0 0 32px rgba(34,197,94,0.08)";
      } else {
        setStatusPill(
          refs.blockingPill,
          "Bloqueio off",
          UI_THEME.muted,
          "rgba(148,163,184,0.15)"
        );
        ui.panel.style.boxShadow =
          "0 20px 50px rgba(0,0,0,0.5),0 0 0 1px rgba(255,255,255,0.06)";
      }

      if (refs.statTotal) {
        refs.statTotal.textContent = String(blockedCount.total);
      }
      if (refs.statAds) {
        refs.statAds.textContent = String(blockedCount.ads);
        refs.statAds.style.color = blockedCount.ads > 0 ? UI_THEME.accent : UI_THEME.text;
      }
      if (refs.statTracking) {
        refs.statTracking.textContent = String(blockedCount.tracking);
      }
      if (refs.statStream) {
        refs.statStream.textContent = String(blockedCount.stream);
      }
      if (refs.statMeta) {
        refs.statMeta.textContent = String(blockedCount.metadata);
      }

      setButtonDisabled(refs.btnEnable, !running || blockingEnabled);
      setButtonDisabled(refs.btnDisable, !running || !blockingEnabled);
      setButtonDisabled(refs.btnClear, !running);
      setButtonDisabled(refs.btnStop, !running);
    }

    function mountToPage(element) {
      const root = document.body || document.documentElement;
      root.appendChild(element);
    }

    function createUI() {
      if (document.getElementById(PANEL_ID)) {
        ui.panel = document.getElementById(PANEL_ID);
        refreshUI();
        return;
      }

      const panel = uiEl(
        "div",
        "position:fixed;bottom:20px;right:20px;z-index:2147483647;width:300px;" +
          `background:${UI_THEME.panelBg};border-radius:16px;` +
          `font-family:${UI_THEME.font};font-size:13px;color:${UI_THEME.text};` +
          "box-shadow:0 20px 50px rgba(0,0,0,0.5),0 0 0 1px rgba(255,255,255,0.06);" +
          "backdrop-filter:blur(20px);overflow:hidden;box-sizing:border-box;"
      );
      panel.id = PANEL_ID;

      const header = uiEl(
        "div",
        "display:flex;align-items:center;gap:12px;padding:16px 16px 12px;" +
          `border-bottom:1px solid ${UI_THEME.cardBorder};`
      );

      const logo = uiEl(
        "div",
        `width:36px;height:36px;border-radius:10px;background:linear-gradient(135deg,${UI_THEME.accent},#cc0028);` +
          "display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:800;color:#fff;" +
          "box-shadow:0 4px 12px rgba(255,0,51,0.35);flex-shrink:0;"
      );
      logo.textContent = "Ad";

      const titleWrap = uiEl("div", "flex:1;min-width:0;");
      const title = uiText("Ad Blocker", "display:block;font-size:15px;font-weight:700;color:#fff;letter-spacing:-0.02em;");
      const subtitle = uiText("YouTube DevTools", `display:block;font-size:11px;color:${UI_THEME.muted};margin-top:2px;`);
      titleWrap.appendChild(title);
      titleWrap.appendChild(subtitle);

      const btnMinimize = uiEl(
        "button",
        `width:28px;height:28px;border-radius:8px;border:1px solid ${UI_THEME.cardBorder};` +
          `background:${UI_THEME.cardBg};color:${UI_THEME.muted};font-size:16px;line-height:1;` +
          "cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;" +
          "transition:background 0.15s ease,color 0.15s ease;"
      );
      btnMinimize.type = "button";
      btnMinimize.textContent = "−";
      btnMinimize.title = "Minimizar";
      btnMinimize.addEventListener("mouseenter", () => {
        btnMinimize.style.background = "rgba(255,255,255,0.1)";
        btnMinimize.style.color = UI_THEME.text;
      });
      btnMinimize.addEventListener("mouseleave", () => {
        btnMinimize.style.background = UI_THEME.cardBg;
        btnMinimize.style.color = UI_THEME.muted;
      });

      header.appendChild(logo);
      header.appendChild(titleWrap);
      header.appendChild(btnMinimize);

      const statusRow = uiEl("div", "display:flex;gap:8px;padding:12px 16px;");
      const detectorPill = createStatusPill("Iniciando...");
      const blockingPill = createStatusPill("Bloqueio off");
      statusRow.appendChild(detectorPill.pill);
      statusRow.appendChild(blockingPill.pill);

      const body = uiEl("div", "padding:0 16px 16px;display:flex;flex-direction:column;gap:8px;");

      const btnEnable = createActionButton("Ativar bloqueio", "primary");
      const btnDisable = createActionButton("Desativar bloqueio", "warn");

      const secondaryRow = uiEl("div", "display:flex;gap:8px;");
      const btnClear = createActionButton("Limpar", "secondary");
      const btnStop = createActionButton("Parar", "danger");
      btnClear.style.flex = "1";
      btnStop.style.flex = "1";
      secondaryRow.appendChild(btnClear);
      secondaryRow.appendChild(btnStop);

      body.appendChild(btnEnable);
      body.appendChild(btnDisable);
      body.appendChild(secondaryRow);

      const statsSection = uiEl(
        "div",
        `padding:14px 16px 16px;border-top:1px solid ${UI_THEME.cardBorder};background:rgba(0,0,0,0.2);`
      );

      const statsTitle = uiText(
        "Estatísticas",
        `display:block;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:${UI_THEME.muted};margin-bottom:10px;`
      );

      const statsRow1 = uiEl("div", "display:flex;gap:8px;margin-bottom:8px;");
      const totalCard = createStatCard("Total", "total");
      const adsCard = createStatCard("Anúncios", "ads");
      statsRow1.appendChild(totalCard.card);
      statsRow1.appendChild(adsCard.card);

      const statsRow2 = uiEl("div", "display:flex;gap:8px;");
      const trackingCard = createStatCard("Tracking", "tracking");
      const streamCard = createStatCard("Stream", "stream");
      const metaCard = createStatCard("Meta", "meta");
      statsRow2.appendChild(trackingCard.card);
      statsRow2.appendChild(streamCard.card);
      statsRow2.appendChild(metaCard.card);

      statsSection.appendChild(statsTitle);
      statsSection.appendChild(statsRow1);
      statsSection.appendChild(statsRow2);

      panel.appendChild(header);
      panel.appendChild(statusRow);
      panel.appendChild(body);
      panel.appendChild(statsSection);
      mountToPage(panel);

      ui.panel = panel;
      ui.refs = {
        detectorPill,
        blockingPill,
        btnEnable,
        btnDisable,
        btnClear,
        btnStop,
        statTotal: totalCard.valueEl,
        statAds: adsCard.valueEl,
        statTracking: trackingCard.valueEl,
        statStream: streamCard.valueEl,
        statMeta: metaCard.valueEl,
        body,
        btnMinimize,
        stats: statsSection,
        statusRow,
      };

      btnEnable.addEventListener("click", () => {
        enableBlocking();
        showToast("Bloqueio ativado. Anúncios e tracking serão bloqueados.");
      });

      btnDisable.addEventListener("click", () => {
        disableBlocking();
        showToast("Bloqueio desativado. Apenas detecção ativa.");
      });

      btnClear.addEventListener("click", () => {
        clearLogs();
      });

      btnStop.addEventListener("click", () => {
        stop();
      });

      btnMinimize.addEventListener("click", () => {
        ui.minimized = !ui.minimized;
        const hidden = ui.minimized ? "none" : "flex";
        body.style.display = ui.minimized ? "none" : "block";
        statsSection.style.display = ui.minimized ? "none" : "block";
        statusRow.style.display = hidden;
        btnMinimize.textContent = ui.minimized ? "+" : "−";
        btnMinimize.title = ui.minimized ? "Expandir" : "Minimizar";
      });

      refreshUI();
    }

    function destroyUI() {
      if (ui.toastTimer) {
        clearTimeout(ui.toastTimer);
        ui.toastTimer = null;
      }

      if (ui.refreshTimer) {
        clearTimeout(ui.refreshTimer);
        ui.refreshTimer = null;
      }

      document.getElementById(PANEL_ID)?.remove();
      document.getElementById(TOAST_ID)?.remove();

      ui.panel = null;
      ui.toast = null;
      ui.refs = {};
      ui.minimized = false;
    }

    function start() {
      if (state.running) {
        console.warn(`${LOG_PREFIX} já está ativo — use __ytAdDetector.stop() antes de reiniciar`);
        refreshUI();
        return window.__ytAdDetector;
      }

      state.running = true;
      refreshUI();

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

      refreshUI();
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
      destroyUI();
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
      refreshUI();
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
      refreshUI();
      return window.__ytAdDetector;
    }

    function disableBlocking() {
      state.blockingEnabled = false;
      console.log(`${LOG_PREFIX} bloqueio desativado`);
      refreshUI();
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
      refreshUI,
      showToast,
      createUI,
      logs: state.logs,
      blockedCount: state.blockedCount,
    };

    createUI();
    showToast(
      "YT Ad Blocker carregado — painel ativo. Clique em \"Ativar bloqueio\" para bloquear anúncios.",
      5000
    );
    start();
  })();
