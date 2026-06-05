importScripts("patterns.js");

const { LOG_PREFIX, classifyUrl, buildWebRequestUrlPatterns } = YTAdPatterns;

const DEDUP_TTL_MS = 60_000;
const recentUrls = new Map();
const adPlayingTabs = new Set();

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

  if (recentUrls.has(url)) {
    return false;
  }

  recentUrls.set(url, now + DEDUP_TTL_MS);
  return true;
}

function logDetection(type, url, source, tabId) {
  if (!url || !shouldLog(url)) {
    return;
  }

  const entry = {
    ts: new Date().toISOString(),
    type,
    url,
    source,
    tabId,
  };

  console.log(LOG_PREFIX, entry);
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== "ad-state" || sender.tab?.id == null) {
    return;
  }

  if (message.isAdPlaying) {
    adPlayingTabs.add(sender.tab.id);
  } else {
    adPlayingTabs.delete(sender.tab.id);
  }
});

chrome.webRequest.onCompleted.addListener(
  (details) => {
    const isAdPlaying = adPlayingTabs.has(details.tabId);
    const type = classifyUrl(details.url, { isAdPlaying });

    if (type) {
      logDetection(type, details.url, "webRequest", details.tabId);
    }
  },
  { urls: buildWebRequestUrlPatterns() }
);

console.log(`${LOG_PREFIX} service worker iniciado`);
