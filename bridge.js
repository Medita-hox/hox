(() => {
  'use strict';

  const EVENT_CMD = '__STEALTH_SPEED_CMD_V1__';
  const EVENT_STATE = '__STEALTH_SPEED_STATE_V1__';
  const EVENT_READY = '__STEALTH_SPEED_READY_V1__';

  let currentConfig = null;
  let lastReport = null;
  const pendingReportCallbacks = new Map();
  let reqSeq = 0;

  function sendToHook(payload) {
    try {
      window.dispatchEvent(new CustomEvent(EVENT_CMD, {
        detail: JSON.stringify(payload)
      }));
    } catch (_) {}
  }

  function applyConfigToHook(config) {
    if (!config) return;
    currentConfig = { ...config };
    sendToHook({
      type: 'APPLY_CONFIG',
      config: currentConfig
    });
  }

  function requestHookReport(timeoutMs = 300) {
    return new Promise((resolve) => {
      const requestId = `req_${++reqSeq}_${Date.now()}`;
      const timer = setTimeout(() => {
        pendingReportCallbacks.delete(requestId);
        resolve(lastReport);
      }, timeoutMs);

      pendingReportCallbacks.set(requestId, (report) => {
        clearTimeout(timer);
        pendingReportCallbacks.delete(requestId);
        resolve(report);
      });

      sendToHook({
        type: 'GET_REPORT',
        requestId
      });
    });
  }

  // Receive state reports from MAIN-world hook.js
  window.addEventListener(EVENT_STATE, (event) => {
    let data = null;
    try {
      data = typeof event.detail === 'string' ? JSON.parse(event.detail) : event.detail;
    } catch (_) {
      return;
    }
    if (!data || !data.report) return;
    lastReport = data.report;
    if (data.requestId && pendingReportCallbacks.has(data.requestId)) {
      const cb = pendingReportCallbacks.get(data.requestId);
      cb(data.report);
    }
  });

  // If hook.js signals readiness after bridge loaded config, re-send config immediately
  window.addEventListener(EVENT_READY, () => {
    if (currentConfig) {
      applyConfigToHook(currentConfig);
    }
  });

  // Fetch saved config for this tab's top-level domain from background worker
  function loadInitialConfig() {
    try {
      chrome.runtime.sendMessage({ type: 'GET_TAB_CONFIG' }, (response) => {
        if (chrome.runtime.lastError) return;
        if (response && response.config) {
          applyConfigToHook(response.config);
        }
      });
    } catch (_) {}
  }

  loadInitialConfig();

  // --- Non-intrusive Shadow DOM Toast HUD (top frame only) ---
  let toastContainer = null;
  let toastBox = null;
  let toastTimer = null;

  function showToast(text, subtext) {
    if (window !== window.top) return;
    const mountTarget = document.documentElement || document.body;
    if (!mountTarget) return;

    if (!toastContainer || !toastContainer.isConnected) {
      toastContainer = document.createElement('div');
      toastContainer.id = '__stealth_speed_toast_host__';
      toastContainer.style.cssText =
        'position:fixed !important;top:18px !important;right:18px !important;z-index:2147483647 !important;pointer-events:none !important;';
      const shadow = toastContainer.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = `
        .toast {
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
          background: rgba(15, 23, 42, 0.92);
          color: #f8fafc;
          border: 1px solid rgba(148, 163, 184, 0.25);
          border-radius: 10px;
          padding: 9px 14px;
          box-shadow: 0 10px 25px rgba(0, 0, 0, 0.35);
          backdrop-filter: blur(8px);
          display: flex;
          flex-direction: column;
          gap: 2px;
          opacity: 0;
          transform: translateY(-6px);
          transition: opacity 0.16s ease, transform 0.16s ease;
          min-width: 140px;
        }
        .toast.visible {
          opacity: 1;
          transform: translateY(0);
        }
        .main {
          font-size: 14px;
          font-weight: 600;
          letter-spacing: 0.2px;
          color: #60a5fa;
        }
        .sub {
          font-size: 11px;
          color: #cbd5e1;
        }
      `;
      toastBox = document.createElement('div');
      toastBox.className = 'toast';
      toastBox.innerHTML = '<div class="main"></div><div class="sub"></div>';
      shadow.appendChild(style);
      shadow.appendChild(toastBox);
      mountTarget.appendChild(toastContainer);
    }

    const mainEl = toastBox.querySelector('.main');
    const subEl = toastBox.querySelector('.sub');
    if (mainEl) mainEl.textContent = text;
    if (subEl) subEl.textContent = subtext || '';

    toastBox.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (toastBox) toastBox.classList.remove('visible');
    }, 1800);
  }

  // --- Receive messages from background / popup ---
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return;

    if (message.type === 'APPLY_CONFIG' && message.config) {
      applyConfigToHook(message.config);

      if (message.fromShortcut) {
        if (message.shortcutKind === 'pause') {
          showToast(
            message.config.blockAutoPause ? '强制防自动暂停：已开启' : '强制防自动暂停：已关闭',
            `当前倍速 ${message.config.rate.toFixed(2)}x`
          );
        } else {
          showToast(
            `倍速 ${message.config.rate.toFixed(2)}x`,
            message.config.stealth ? '隐身保护中（网页仅见 1.0x）' : '普通倍速模式'
          );
        }
      }
      sendResponse({ ok: true });
      return;
    }

    if (message.type === 'REQUEST_REPORT') {
      requestHookReport(350).then((report) => {
        if (report) {
          chrome.runtime.sendMessage({
            type: 'FRAME_REPORT',
            report
          }).catch(() => {});
        }
      });
      sendResponse({ ok: true });
      return;
    }

    if (message.type === 'FORCE_PLAY') {
      sendToHook({ type: 'FORCE_PLAY' });
      sendResponse({ ok: true });
      return;
    }
  });

  // --- Keyboard shortcuts (work without clicking popup / losing focus) ---
  function isTypingTarget(target) {
    if (!target) return false;
    const tag = (target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if (target.isContentEditable) return true;
    return false;
  }

  window.addEventListener('keydown', (event) => {
    if (!event.altKey || event.ctrlKey || event.metaKey) return;
    if (isTypingTarget(event.target)) return;

    let msg = null;
    if (event.code === 'BracketRight') {
      msg = { type: 'ADJUST_RATE_BY_DELTA', delta: 0.25 };
    } else if (event.code === 'BracketLeft') {
      msg = { type: 'ADJUST_RATE_BY_DELTA', delta: -0.25 };
    } else if (event.code === 'Backslash') {
      msg = { type: 'ADJUST_RATE_BY_DELTA', reset: true };
    } else if (event.code === 'KeyP') {
      msg = { type: 'TOGGLE_BLOCK_AUTO_PAUSE' };
    }

    if (!msg) return;
    event.preventDefault();
    event.stopPropagation();

    chrome.runtime.sendMessage(msg, () => {
      void chrome.runtime.lastError;
    });
  }, true);
})();
