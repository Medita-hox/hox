const DEFAULT_SITE_CONFIG = {
  enabled: false,
  rate: 1.0,
  stealth: true,
  antiBlur: true,
  blockAutoPause: true,
  blockAutoRewind: true,
  debugLog: false
};

const STORAGE_KEY = 'stealth_speed_sites_v2';

function extractHost(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'file:') {
      return parsed.hostname || parsed.protocol;
    }
  } catch (_) {
    // ignore invalid URLs
  }
  return '';
}

async function getAllSiteConfigs() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  return result[STORAGE_KEY] || {};
}

async function getSiteConfig(host) {
  if (!host) return { ...DEFAULT_SITE_CONFIG };
  const all = await getAllSiteConfigs();
  return { ...DEFAULT_SITE_CONFIG, ...(all[host] || {}) };
}

async function saveSiteConfig(host, patch) {
  if (!host) return { ...DEFAULT_SITE_CONFIG };
  const all = await getAllSiteConfigs();
  const next = { ...DEFAULT_SITE_CONFIG, ...(all[host] || {}), ...patch };
  // Clamp playback rate safely
  const numRate = Number(next.rate);
  next.rate = Number.isFinite(numRate) ? Math.min(16, Math.max(0.1, Math.round(numRate * 100) / 100)) : 1.0;
  all[host] = next;
  await chrome.storage.local.set({ [STORAGE_KEY]: all });
  return next;
}

async function resetSiteConfig(host) {
  if (!host) return { ...DEFAULT_SITE_CONFIG };
  const all = await getAllSiteConfigs();
  delete all[host];
  await chrome.storage.local.set({ [STORAGE_KEY]: all });
  return { ...DEFAULT_SITE_CONFIG };
}

function updateBadgeForTab(tabId, config) {
  if (typeof tabId !== 'number') return;
  if (config && config.enabled && Math.abs(config.rate - 1) > 0.001) {
    const text = Number.isInteger(config.rate)
      ? `${config.rate}x`
      : `${Number(config.rate.toFixed(2))}x`.slice(0, 4);
    chrome.action.setBadgeText({ tabId, text }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#2563eb' }).catch(() => {});
  } else if (config && config.enabled) {
    chrome.action.setBadgeText({ tabId, text: 'ON' }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#10b981' }).catch(() => {});
  } else {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  }
}

async function broadcastConfigToTab(tabId, config, extra = {}) {
  if (typeof tabId !== 'number') return;
  updateBadgeForTab(tabId, config);
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'APPLY_CONFIG',
      config,
      ...extra
    });
  } catch (_) {
    // Tab may not have content script injected (e.g. chrome:// pages)
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return;

  if (message.type === 'GET_TAB_CONFIG') {
    const tabUrl = sender.tab?.url || message.url || '';
    const host = message.host || extractHost(tabUrl);
    getSiteConfig(host).then((config) => {
      if (sender.tab?.id != null) {
        updateBadgeForTab(sender.tab.id, config);
      }
      sendResponse({ host, config });
    });
    return true;
  }

  if (message.type === 'SET_TAB_CONFIG') {
    const tabId = message.tabId ?? sender.tab?.id;
    const tabUrl = message.url || sender.tab?.url || '';
    const host = message.host || extractHost(tabUrl);
    saveSiteConfig(host, message.patch || {}).then(async (config) => {
      await broadcastConfigToTab(tabId, config);
      sendResponse({ host, config });
    });
    return true;
  }

  if (message.type === 'RESET_TAB_CONFIG') {
    const tabId = message.tabId ?? sender.tab?.id;
    const tabUrl = message.url || sender.tab?.url || '';
    const host = message.host || extractHost(tabUrl);
    resetSiteConfig(host).then(async (config) => {
      await broadcastConfigToTab(tabId, config);
      sendResponse({ host, config });
    });
    return true;
  }

  if (message.type === 'ADJUST_RATE_BY_DELTA') {
    const tabId = sender.tab?.id;
    const host = extractHost(sender.tab?.url || '');
    getSiteConfig(host).then(async (current) => {
      let nextRate;
      if (message.reset) {
        nextRate = 1.0;
      } else {
        const base = current.enabled ? current.rate : 1.0;
        nextRate = Math.round((base + (message.delta || 0)) * 100) / 100;
        nextRate = Math.min(16, Math.max(0.25, nextRate));
      }
      const next = await saveSiteConfig(host, {
        enabled: true,
        rate: nextRate
      });
      await broadcastConfigToTab(tabId, next, { fromShortcut: true, shortcutKind: 'rate' });
      sendResponse({ host, config: next });
    });
    return true;
  }

  if (message.type === 'TOGGLE_BLOCK_AUTO_PAUSE') {
    const tabId = sender.tab?.id;
    const host = extractHost(sender.tab?.url || '');
    getSiteConfig(host).then(async (current) => {
      const next = await saveSiteConfig(host, {
        enabled: true,
        blockAutoPause: !current.blockAutoPause
      });
      await broadcastConfigToTab(tabId, next, { fromShortcut: true, shortcutKind: 'pause' });
      sendResponse({ host, config: next });
    });
    return true;
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab?.url) {
    const host = extractHost(tab.url);
    if (host) {
      getSiteConfig(host).then((config) => updateBadgeForTab(tabId, config));
    }
  }
});
