(() => {
  'use strict';

  const els = {
    siteHost: document.getElementById('siteHost'),
    toggleEnabled: document.getElementById('toggleEnabled'),
    unsupportedNotice: document.getElementById('unsupportedNotice'),
    reloadNotice: document.getElementById('reloadNotice'),
    mainControls: document.getElementById('mainControls'),
    rateInput: document.getElementById('rateInput'),
    rateSlider: document.getElementById('rateSlider'),
    btnDecrease: document.getElementById('btnDecrease'),
    btnIncrease: document.getElementById('btnIncrease'),
    presetButtons: document.querySelectorAll('#presetButtons button'),
    toggleStealth: document.getElementById('toggleStealth'),
    toggleBlockAutoRewind: document.getElementById('toggleBlockAutoRewind'),
    toggleAntiBlur: document.getElementById('toggleAntiBlur'),
    toggleBlockAutoPause: document.getElementById('toggleBlockAutoPause'),
    toggleDebugLog: document.getElementById('toggleDebugLog'),
    videoSummary: document.getElementById('videoSummary'),
    lastEventBar: document.getElementById('lastEventBar'),
    statRateChange: document.getElementById('statRateChange'),
    statResets: document.getElementById('statResets'),
    statRewinds: document.getElementById('statRewinds'),
    statPauses: document.getElementById('statPauses'),
    statBlur: document.getElementById('statBlur'),
    btnForcePlay: document.getElementById('btnForcePlay'),
    btnResetSite: document.getElementById('btnResetSite')
  };

  let activeTab = null;
  let currentHost = '';
  let currentConfig = {
    enabled: false,
    rate: 1.0,
    stealth: true,
    antiBlur: true,
    blockAutoPause: true,
    blockAutoRewind: true,
    debugLog: false
  };

  const frameReports = new Map();

  function formatRate(val) {
    const num = Number(val);
    if (!Number.isFinite(num)) return '1.00';
    return num.toFixed(2);
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '--:--';
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function renderConfig(cfg) {
    currentConfig = { ...currentConfig, ...cfg };
    els.toggleEnabled.checked = Boolean(currentConfig.enabled);
    els.rateInput.value = formatRate(currentConfig.rate);
    els.rateSlider.value = String(Math.min(4, Math.max(0.25, currentConfig.rate)));
    els.toggleStealth.checked = Boolean(currentConfig.stealth);
    els.toggleBlockAutoRewind.checked = currentConfig.blockAutoRewind !== false;
    els.toggleAntiBlur.checked = Boolean(currentConfig.antiBlur);
    els.toggleBlockAutoPause.checked = currentConfig.blockAutoPause !== false;
    els.toggleDebugLog.checked = Boolean(currentConfig.debugLog);

    els.presetButtons.forEach((btn) => {
      const r = Number(btn.dataset.rate);
      const isActive = currentConfig.enabled && Math.abs(currentConfig.rate - r) < 0.005;
      btn.classList.toggle('active', isActive);
    });
  }

  function renderAggregatedStats() {
    let totalVideos = 0;
    let totalPlaying = 0;
    let blockedRateChange = 0;
    let blockedResets = 0;
    let blockedRewinds = 0;
    let blockedPauses = 0;
    let blockedBlur = 0;
    let sampleActual = null;
    let sampleTime = null;
    let sampleDuration = null;
    let latestEvent = '';

    for (const report of frameReports.values()) {
      totalVideos += report.videoCount || 0;
      totalPlaying += report.playingCount || 0;
      if (report.stats) {
        blockedRateChange += report.stats.blockedRateChange || 0;
        blockedResets += report.stats.blockedResets || 0;
        blockedRewinds += report.stats.blockedRewinds || 0;
        blockedPauses += report.stats.blockedPauses || 0;
        blockedBlur += report.stats.blockedBlur || 0;
        if (report.stats.lastEvent) {
          latestEvent = report.stats.lastEvent;
        }
      }
      if (report.actualRate != null && (sampleActual === null || report.playingCount > 0)) {
        sampleActual = report.actualRate;
        sampleTime = report.currentTime;
        sampleDuration = report.duration;
      }
    }

    if (totalVideos > 0) {
      els.videoSummary.classList.add('detected');
      const actualText = sampleActual != null ? `${Number(sampleActual).toFixed(2)}x` : '';
      const timeText = sampleTime != null ? ` · ${formatTime(sampleTime)}/${formatTime(sampleDuration)}` : '';
      els.videoSummary.textContent = `${totalVideos} 视频 (${totalPlaying} 播) · ${actualText}${timeText}`;
    } else {
      els.videoSummary.classList.remove('detected');
      els.videoSummary.textContent = '已连接，暂未发现视频';
    }

    if (latestEvent) {
      els.lastEventBar.textContent = `最近拦截：${latestEvent}`;
      els.lastEventBar.classList.remove('hidden');
    } else {
      els.lastEventBar.classList.add('hidden');
    }

    els.statRateChange.textContent = String(blockedRateChange);
    els.statResets.textContent = String(blockedResets);
    els.statRewinds.textContent = String(blockedRewinds);
    els.statPauses.textContent = String(blockedPauses);
    els.statBlur.textContent = String(blockedBlur);
  }

  function requestFrameReports() {
    if (!activeTab?.id) return;
    chrome.tabs.sendMessage(activeTab.id, { type: 'REQUEST_REPORT' }).then(() => {
      els.reloadNotice.classList.add('hidden');
    }).catch(() => {
      els.reloadNotice.classList.remove('hidden');
      els.videoSummary.classList.remove('detected');
      els.videoSummary.textContent = '未注入，请刷新网页';
    });
  }

  function updateConfig(patch) {
    if (!activeTab?.id || !currentHost) return;
    chrome.runtime.sendMessage(
      {
        type: 'SET_TAB_CONFIG',
        tabId: activeTab.id,
        url: activeTab.url,
        host: currentHost,
        patch
      },
      (res) => {
        if (chrome.runtime.lastError) return;
        if (res && res.config) {
          renderConfig(res.config);
          setTimeout(requestFrameReports, 120);
        }
      }
    );
  }

  function setSpeed(nextRate) {
    const num = Number(nextRate);
    if (!Number.isFinite(num)) return;
    const clamped = Math.min(16, Math.max(0.1, Math.round(num * 100) / 100));
    updateConfig({
      enabled: true,
      rate: clamped
    });
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (!message || message.type !== 'FRAME_REPORT' || !message.report) return;
    if (!activeTab || sender.tab?.id !== activeTab.id) return;
    const frameKey = sender.frameId ?? 0;
    frameReports.set(frameKey, message.report);
    els.reloadNotice.classList.add('hidden');
    renderAggregatedStats();
  });

  els.toggleEnabled.addEventListener('change', () => {
    updateConfig({ enabled: els.toggleEnabled.checked });
  });

  els.rateSlider.addEventListener('input', () => {
    els.rateInput.value = formatRate(els.rateSlider.value);
  });

  els.rateSlider.addEventListener('change', () => {
    setSpeed(els.rateSlider.value);
  });

  els.rateInput.addEventListener('change', () => {
    setSpeed(els.rateInput.value);
  });

  els.rateInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      setSpeed(els.rateInput.value);
    }
  });

  els.btnDecrease.addEventListener('click', () => {
    const base = currentConfig.enabled ? currentConfig.rate : 1.0;
    setSpeed(Math.max(0.25, base - 0.25));
  });

  els.btnIncrease.addEventListener('click', () => {
    const base = currentConfig.enabled ? currentConfig.rate : 1.0;
    setSpeed(Math.min(16, base + 0.25));
  });

  els.presetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      setSpeed(Number(btn.dataset.rate));
    });
  });

  els.toggleStealth.addEventListener('change', () => {
    updateConfig({ enabled: true, stealth: els.toggleStealth.checked });
  });

  els.toggleBlockAutoRewind.addEventListener('change', () => {
    updateConfig({ enabled: true, blockAutoRewind: els.toggleBlockAutoRewind.checked });
  });

  els.toggleAntiBlur.addEventListener('change', () => {
    updateConfig({ enabled: true, antiBlur: els.toggleAntiBlur.checked });
  });

  els.toggleBlockAutoPause.addEventListener('change', () => {
    updateConfig({ enabled: true, blockAutoPause: els.toggleBlockAutoPause.checked });
  });

  els.toggleDebugLog.addEventListener('change', () => {
    updateConfig({ enabled: true, debugLog: els.toggleDebugLog.checked });
  });

  els.btnForcePlay.addEventListener('click', () => {
    if (!activeTab?.id) return;
    chrome.tabs.sendMessage(activeTab.id, { type: 'FORCE_PLAY' }).catch(() => {});
    setTimeout(requestFrameReports, 200);
  });

  els.btnResetSite.addEventListener('click', () => {
    if (!activeTab?.id || !currentHost) return;
    chrome.runtime.sendMessage(
      {
        type: 'RESET_TAB_CONFIG',
        tabId: activeTab.id,
        url: activeTab.url,
        host: currentHost
      },
      (res) => {
        if (chrome.runtime.lastError) return;
        if (res && res.config) {
          renderConfig(res.config);
          setTimeout(requestFrameReports, 150);
        }
      }
    );
  });

  async function init() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tab || null;

    if (!activeTab || !activeTab.url || !/^(https?|file):/i.test(activeTab.url)) {
      els.siteHost.textContent = '不支持的页面';
      els.toggleEnabled.disabled = true;
      els.unsupportedNotice.classList.remove('hidden');
      els.mainControls.classList.add('hidden');
      return;
    }

    chrome.runtime.sendMessage(
      { type: 'GET_TAB_CONFIG', url: activeTab.url },
      (res) => {
        if (chrome.runtime.lastError) return;
        currentHost = res?.host || '';
        els.siteHost.textContent = currentHost || activeTab.url;
        if (res?.config) {
          renderConfig(res.config);
        }
        requestFrameReports();
        setInterval(requestFrameReports, 1000);
      }
    );
  }

  init();
})();
