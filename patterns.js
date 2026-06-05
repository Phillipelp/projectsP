/* global self */

const YTAdPatterns = (() => {
  const LOG_PREFIX = "[YT-AdDetector]";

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
    const pathname = getPathname(url);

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

  /**
   * @param {string} url
   * @param {{ isAdPlaying?: boolean }} [options]
   * @returns {"tracking"|"stream"|null}
   */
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

  function buildWebRequestUrlPatterns() {
    return [
      "*://*.youtube.com/api/stats/ads*",
      "*://*.youtube.com/ptracking*",
      "*://*.youtube.com/youtubei/v1/player*",
      "*://*.youtube.com/youtubei/v1/get_watch*",
      "*://*.googlevideo.com/videoplayback*",
      "*://*.doubleclick.net/*",
      "*://*.googlesyndication.com/*",
      "*://*.googleadservices.com/*",
    ];
  }

  return {
    LOG_PREFIX,
    classifyUrl,
    isPlayerApiUrl,
    isStreamUrl,
    isTrackingUrl,
    extractAdUrlsFromJson,
    buildWebRequestUrlPatterns,
  };
})();

if (typeof self !== "undefined") {
  self.YTAdPatterns = YTAdPatterns;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = YTAdPatterns;
}
