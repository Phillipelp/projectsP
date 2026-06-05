(() => {
  const { LOG_PREFIX, classifyUrl, isPlayerApiUrl, extractAdUrlsFromJson } = YTAdPatterns;

  const DEDUP_TTL_MS = 60_000;
  const recentUrls = new Map();
  let isAdPlaying = false;

  function pruneDedupCache(now = Date.now()) {
    for (const [url, expiresAt] of recentUrls.entries()) {
      if (expiresAt <= now) {
        recentUrls.delete(url);
      }
    }
  }

  function shouldLog(url) {
    const now = Date.now();
    pruneDedupCache(now);

    const key = url;
    if (recentUrls.has(key)) {
      return false;
    }

    recentUrls.set(key, now + DEDUP_TTL_MS);
    return true;
  }

  function logDetection(type, url, source) {
    if (!url || !shouldLog(url)) {
      return;
    }

    const entry = {
      ts: new Date().toISOString(),
      type,
      url,
      source,
    };

    console.log(LOG_PREFIX, entry);
  }

  function inspectRequestUrl(url, source) {
    const type = classifyUrl(url, { isAdPlaying });
    if (type) {
      logDetection(type, url, source);
    }
  }

  async function inspectResponseBody(url, response, source) {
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
      const urls = extractAdUrlsFromJson(data);
      for (const adUrl of urls) {
        logDetection("metadata", adUrl, "playerJson");
      }
    } catch {
      // Resposta não-JSON ou corpo indisponível.
    }
  }

  function hookFetch() {
    const originalFetch = window.fetch.bind(window);

    window.fetch = async (...args) => {
      const request = args[0];
      const url = typeof request === "string" ? request : request?.url;

      if (url) {
        inspectRequestUrl(url, "fetch");
      }

      const response = await originalFetch(...args);

      if (url) {
        void inspectResponseBody(url, response, "fetch");
      }

      return response;
    };
  }

  function hookXHR() {
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function open(method, url, ...rest) {
      this.__ytAdDetectorUrl = typeof url === "string" ? url : String(url);
      return originalOpen.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.send = function send(...args) {
      const url = this.__ytAdDetectorUrl;

      if (url) {
        inspectRequestUrl(url, "xhr");

        this.addEventListener("load", () => {
          if (!isPlayerApiUrl(url)) {
            return;
          }

          try {
            const contentType = this.getResponseHeader("content-type") || "";
            if (!contentType.includes("json")) {
              return;
            }

            const data = JSON.parse(this.responseText);
            const urls = extractAdUrlsFromJson(data);
            for (const adUrl of urls) {
              logDetection("metadata", adUrl, "playerJson");
            }
          } catch {
            // Ignora respostas inválidas.
          }
        });
      }

      return originalSend.apply(this, args);
    };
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
        const urls = extractAdUrlsFromJson(parsed);
        for (const adUrl of urls) {
          logDetection("metadata", adUrl, "playerJson");
        }
      } catch {
        // Fonte indisponível ou JSON inválido.
      }
    }
  }

  function notifyBackgroundAdState(playing) {
    try {
      chrome.runtime.sendMessage({ type: "ad-state", isAdPlaying: playing });
    } catch {
      // Extensão recarregada ou contexto inválido.
    }
  }

  function updateAdPlayingState(playerEl) {
    if (!playerEl) {
      isAdPlaying = false;
      notifyBackgroundAdState(false);
      return;
    }

    const nextState = playerEl.classList.contains("ad-showing") || playerEl.classList.contains("ad-interrupting");
    if (nextState !== isAdPlaying) {
      isAdPlaying = nextState;
      notifyBackgroundAdState(isAdPlaying);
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
  }

  function onNavigationFinished() {
    readEmbeddedPlayerData();
    observePlayerAdState();
  }

  function bindSpaNavigation() {
    window.addEventListener("yt-navigate-finish", onNavigationFinished);
    window.addEventListener("yt-page-data-updated", readEmbeddedPlayerData);
  }

  hookFetch();
  hookXHR();
  bindSpaNavigation();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", onNavigationFinished, { once: true });
  } else {
    onNavigationFinished();
  }
})();
