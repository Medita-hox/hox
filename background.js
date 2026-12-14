const DEFAULT_SITE_CONFIG = {
  enabled: false,
  rate: 1.0,
  lastActiveRate: 2.0,
  stealth: true,
  antiBlur: true,
  blockAutoPause: true,
  blockAutoRewind: true,
  rewindOnEnd: true,
  startFromZero: false,
  autoMute: false,
  showHud: true,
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

function clampRate(val) {
  const numRate = Number(val);
  if (!Number.isFinite(numRate)) return 1.0;
  const clamped = Math.min(16, Math.max(0.0625, numRate));
  return clamped < 0.1 ? Math.round(clamped * 10000) / 10000 : Math.round(clamped * 100) / 100;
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
  const prev = { ...DEFAULT_SITE_CONFIG, ...(all[host] || {}) };
  const next = { ...prev, ...patch };
  next.rate = clampRate(next.rate);
  if (Math.abs(next.rate - 1) > 0.001) {
    next.lastActiveRate = next.rate;
  } else {
    next.lastActiveRate = clampRate(next.lastActiveRate || prev.lastActiveRate || 2.0);
    if (Math.abs(next.lastActiveRate - 1) <= 0.001) {
      next.lastActiveRate = 2.0;
    }
  }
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
        nextRate = clampRate(base + (message.delta || 0));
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

  if (message.type === 'TOGGLE_LAST_RATE') {
    const tabId = sender.tab?.id;
    const host = extractHost(sender.tab?.url || '');
    getSiteConfig(host).then(async (current) => {
      const isCurrentlyCustom = current.enabled && Math.abs(current.rate - 1) > 0.001;
      const targetRate = isCurrentlyCustom ? 1.0 : (current.lastActiveRate && Math.abs(current.lastActiveRate - 1) > 0.001 ? current.lastActiveRate : 2.0);
      const next = await saveSiteConfig(host, {
        enabled: true,
        rate: targetRate,
        lastActiveRate: isCurrentlyCustom ? current.rate : current.lastActiveRate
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

  if (message.type === 'TOGGLE_HUD') {
    const tabId = sender.tab?.id;
    const host = extractHost(sender.tab?.url || '');
    getSiteConfig(host).then(async (current) => {
      const next = await saveSiteConfig(host, {
        showHud: current.showHud === false
      });
      await broadcastConfigToTab(tabId, next, { fromShortcut: true, shortcutKind: 'hud' });
      sendResponse({ host, config: next });
    });
    return true;
  }

  if (message.type === 'TOGGLE_MUTE') {
    const tabId = sender.tab?.id;
    const host = extractHost(sender.tab?.url || '');
    getSiteConfig(host).then(async (current) => {
      const next = await saveSiteConfig(host, {
        enabled: true,
        autoMute: !current.autoMute
      });
      await broadcastConfigToTab(tabId, next, { fromShortcut: true, shortcutKind: 'mute' });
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
