(() => {
  'use strict';

  const EVENT_CMD = '__STEALTH_SPEED_CMD_V1__';
  const EVENT_STATE = '__STEALTH_SPEED_STATE_V1__';
  const EVENT_READY = '__STEALTH_SPEED_READY_V1__';

  let currentConfig = {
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
  let lastReport = null;
  let hudDismissedSession = false;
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
    currentConfig = { ...currentConfig, ...config };
    if (currentConfig.showHud) {
      hudDismissedSession = false;
    }
    sendToHook({
      type: 'APPLY_CONFIG',
      config: currentConfig
    });
    updateMiniHud();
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
    updateMiniHud();
  });

  window.addEventListener(EVENT_READY, () => {
    if (currentConfig) {
      applyConfigToHook(currentConfig);
    }
  });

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

  // --- Fullscreen-Aware Mount Helper ---
  function getOverlayMountRoot() {
    return (
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.documentElement ||
      document.body
    );
  }

  // --- 1. Non-intrusive Shadow DOM Toast HUD ---
  let toastContainer = null;
  let toastBox = null;
  let toastTimer = null;

  function showToast(text, subtext) {
    if (window !== window.top && !document.fullscreenElement) return;
    const mountTarget = getOverlayMountRoot();
    if (!mountTarget) return;

    if (!toastContainer) {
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
          min-width: 145px;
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
    }

    if (toastContainer.parentNode !== mountTarget) {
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

  // --- 2. Draggable Fullscreen-Ready In-Page Mini Speed Controller ---
  let hudHost = null;
  let hudRateBtn = null;
  let hudMuteBtn = null;
  let hudPipBtn = null;
  let hudPos = { left: 16, top: 16 };
  let isDragging = false;
  let dragOffset = { x: 0, y: 0 };

  function clampHudPosition(left, top) {
    const maxW = Math.max(20, (window.innerWidth || 800) - 230);
    const maxH = Math.max(20, (window.innerHeight || 600) - 42);
    return {
      left: Math.min(maxW, Math.max(8, left)),
      top: Math.min(maxH, Math.max(8, top))
    };
  }

  function applyHudPosition() {
    if (!hudHost) return;
    hudPos = clampHudPosition(hudPos.left, hudPos.top);
    hudHost.style.left = `${hudPos.left}px`;
    hudHost.style.top = `${hudPos.top}px`;
  }

  function ensureMiniHudCreated() {
    if (hudHost) return;
    hudHost = document.createElement('div');
    hudHost.id = '__stealth_speed_mini_hud__';
    hudHost.style.cssText =
      'position:fixed !important;z-index:2147483646 !important;margin:0 !important;padding:0 !important;border:none !important;background:transparent !important;';

    const shadow = hudHost.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      .pill {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 4px 6px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.86);
        border: 1px solid rgba(148, 163, 184, 0.28);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
        backdrop-filter: blur(8px);
        color: #f8fafc;
        opacity: 0.34;
        transition: opacity 0.18s ease, border-color 0.18s ease;
        user-select: none;
        -webkit-user-select: none;
      }
      .pill:hover,
      .pill.dragging {
        opacity: 0.98;
        border-color: rgba(59, 130, 246, 0.65);
      }
      .drag {
        cursor: grab;
        color: #94a3b8;
        font-size: 12px;
        padding: 0 3px;
        line-height: 1;
      }
      .drag:active {
        cursor: grabbing;
      }
      button {
        border: none;
        background: transparent;
        color: #e2e8f0;
        cursor: pointer;
        font-size: 12px;
        font-weight: 600;
        border-radius: 6px;
        height: 22px;
        min-width: 22px;
        padding: 0 4px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: background 0.14s ease, color 0.14s ease;
      }
      button:hover {
        background: rgba(59, 130, 246, 0.28);
        color: #ffffff;
      }
      .rate-btn {
        min-width: 44px;
        font-variant-numeric: tabular-nums;
        color: #60a5fa;
        font-size: 12.5px;
      }
      .rate-btn.inactive {
        color: #cbd5e1;
      }
      .icon-btn {
        font-size: 11px;
        color: #94a3b8;
        min-width: 20px;
      }
      .icon-btn:hover {
        color: #f8fafc;
      }
      .close-btn:hover {
        background: rgba(239, 68, 68, 0.3);
        color: #fca5a5;
      }
    `;

    const pill = document.createElement('div');
    pill.className = 'pill';
    pill.innerHTML = `
      <span class="drag" title="拖动位置">⋮⋮</span>
      <button class="dec" title="减速 0.25x (Alt+[)">−</button>
      <button class="rate-btn" title="点击切换 1.0x ⇄ 上次倍速 (Alt+\\)">1.00x</button>
      <button class="inc" title="加速 0.25x (Alt+])">+</button>
      <button class="icon-btn mute" title="静音 / 取消静音 (Alt+M)">🔊</button>
      <button class="icon-btn rewind0" title="回到开头 00:00 (Alt+0)">⏮</button>
      <button class="icon-btn pip" title="切换画中画">⧉</button>
      <button class="icon-btn close-btn" title="隐藏浮窗 (Alt+H 恢复)">×</button>
    `;

    // Prevent clicks on HUD from triggering underlying video play/pause/fullscreen
    const stopAll = (e) => {
      e.stopPropagation();
    };
    pill.addEventListener('click', stopAll);
    pill.addEventListener('dblclick', stopAll);
    pill.addEventListener('mousedown', stopAll);
    pill.addEventListener('pointerdown', stopAll);

    const dragHandle = pill.querySelector('.drag');
    const decBtn = pill.querySelector('.dec');
    hudRateBtn = pill.querySelector('.rate-btn');
    const incBtn = pill.querySelector('.inc');
    hudMuteBtn = pill.querySelector('.mute');
    const rewind0Btn = pill.querySelector('.rewind0');
    hudPipBtn = pill.querySelector('.pip');
    const closeBtn = pill.querySelector('.close-btn');

    dragHandle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      isDragging = true;
      pill.classList.add('dragging');
      dragOffset.x = e.clientX - hudPos.left;
      dragOffset.y = e.clientY - hudPos.top;
      dragHandle.setPointerCapture?.(e.pointerId);
    });

    dragHandle.addEventListener('pointermove', (e) => {
      if (!isDragging) return;
      e.preventDefault();
      e.stopPropagation();
      hudPos = clampHudPosition(e.clientX - dragOffset.x, e.clientY - dragOffset.y);
      applyHudPosition();
    });

    const endDrag = (e) => {
      if (!isDragging) return;
      isDragging = false;
      pill.classList.remove('dragging');
      dragHandle.releasePointerCapture?.(e.pointerId);
    };
    dragHandle.addEventListener('pointerup', endDrag);
    dragHandle.addEventListener('pointercancel', endDrag);

    decBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      chrome.runtime.sendMessage({ type: 'ADJUST_RATE_BY_DELTA', delta: -0.25 }, () => {
        void chrome.runtime.lastError;
      });
    });

    incBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      chrome.runtime.sendMessage({ type: 'ADJUST_RATE_BY_DELTA', delta: 0.25 }, () => {
        void chrome.runtime.lastError;
      });
    });

    hudRateBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      chrome.runtime.sendMessage({ type: 'TOGGLE_LAST_RATE' }, () => {
        void chrome.runtime.lastError;
      });
    });

    hudMuteBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      chrome.runtime.sendMessage({ type: 'TOGGLE_MUTE' }, () => {
        void chrome.runtime.lastError;
      });
    });

    rewind0Btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      sendToHook({ type: 'REWIND_TO_START' });
      showToast('进度已回到 00:00', '从头播放');
    });

    hudPipBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      // Dispatch synchronously inside click user-gesture so requestPictureInPicture succeeds
      sendToHook({ type: 'TOGGLE_PIP' });
    });

    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hudDismissedSession = true;
      updateMiniHud();
    });

    shadow.appendChild(style);
    shadow.appendChild(pill);
    applyHudPosition();
  }

  function hasVisualVideoInFrame() {
    if (lastReport && typeof lastReport.visualVideoCount === 'number' && lastReport.visualVideoCount > 0) {
      return true;
    }
    try {
      return document.querySelector('video') !== null;
    } catch (_) {
      return false;
    }
  }

  function shouldShowMiniHud() {
    if (!currentConfig || currentConfig.showHud === false) return false;
    if (hudDismissedSession) return false;
    // Skip tiny/hidden frames (e.g. tracking pixels)
    if ((window.innerWidth || 0) < 200 || (window.innerHeight || 0) < 120) return false;
    return hasVisualVideoInFrame();
  }

  function updateMiniHud() {
    if (!shouldShowMiniHud()) {
      if (hudHost && hudHost.parentNode) {
        hudHost.parentNode.removeChild(hudHost);
      }
      return;
    }

    const mountTarget = getOverlayMountRoot();
    if (!mountTarget) return;

    ensureMiniHudCreated();
    if (hudHost.parentNode !== mountTarget) {
      mountTarget.appendChild(hudHost);
    }
    applyHudPosition();

    if (hudRateBtn) {
      const displayRate = currentConfig.enabled ? currentConfig.rate : (lastReport?.actualRate ?? 1.0);
      hudRateBtn.textContent = `${Number(displayRate || 1).toFixed(2)}x`;
      hudRateBtn.classList.toggle('inactive', !currentConfig.enabled || Math.abs(displayRate - 1) < 0.005);
    }
    if (hudMuteBtn) {
      const isMuted = Boolean(currentConfig.autoMute || lastReport?.muted);
      hudMuteBtn.textContent = isMuted ? '🔇' : '🔊';
      hudMuteBtn.title = isMuted ? '取消静音 (Alt+M)' : '静音播放 (Alt+M)';
    }
    if (hudPipBtn) {
      hudPipBtn.title = lastReport?.inPip ? '退出画中画' : '开启画中画';
    }
  }

  function handleFullscreenOrResize() {
    updateMiniHud();
    if (toastContainer && toastContainer.parentNode) {
      const target = getOverlayMountRoot();
      if (target && toastContainer.parentNode !== target) {
        target.appendChild(toastContainer);
      }
    }
  }

  document.addEventListener('fullscreenchange', handleFullscreenOrResize, true);
  document.addEventListener('webkitfullscreenchange', handleFullscreenOrResize, true);
  window.addEventListener('resize', () => {
    if (hudHost && hudHost.isConnected) {
      applyHudPosition();
    }
  }, { passive: true });

  // Detect videos once DOM finishes loading so HUD appears cleanly on video pages
  window.addEventListener('DOMContentLoaded', () => {
    requestHookReport(300).then(() => updateMiniHud());
  }, { once: true });

  // --- 3. Receive messages from background / popup ---
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return;

    if (message.type === 'APPLY_CONFIG' && message.config) {
      applyConfigToHook(message.config);

      if (message.fromShortcut) {
        if (message.shortcutKind === 'pause') {
          showToast(
            message.config.blockAutoPause ? '防脚本自动暂停：已开启' : '防脚本自动暂停：已关闭',
            `当前倍速 ${message.config.rate.toFixed(2)}x`
          );
        } else if (message.shortcutKind === 'hud') {
          showToast(
            message.config.showHud ? '页内悬浮控制器：已开启' : '页内悬浮控制器：已隐藏',
            '快捷键 Alt+H 随时切换'
          );
        } else if (message.shortcutKind === 'mute') {
          showToast(
            message.config.autoMute ? '静音播放：已开启' : '静音播放：已取消',
            '快捷键 Alt+M 随时切换'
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

    if (message.type === 'TOGGLE_PIP') {
      sendToHook({ type: 'TOGGLE_PIP' });
      sendResponse({ ok: true });
      return;
    }

    if (message.type === 'REWIND_TO_START') {
      sendToHook({ type: 'REWIND_TO_START' });
      sendResponse({ ok: true });
      return;
    }
  });

  // --- 4. Keyboard shortcuts (work without clicking popup / losing focus) ---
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
      msg = { type: 'TOGGLE_LAST_RATE' };
    } else if (event.code === 'KeyP') {
      msg = { type: 'TOGGLE_BLOCK_AUTO_PAUSE' };
    } else if (event.code === 'KeyH') {
      msg = { type: 'TOGGLE_HUD' };
    } else if (event.code === 'KeyM') {
      msg = { type: 'TOGGLE_MUTE' };
    } else if (event.code === 'Digit0') {
      event.preventDefault();
      event.stopPropagation();
      sendToHook({ type: 'REWIND_TO_START' });
      showToast('进度已回到 00:00', '快捷键 Alt+0');
      return;
    }

    if (!msg) return;
    event.preventDefault();
    event.stopPropagation();

    chrome.runtime.sendMessage(msg, () => {
      void chrome.runtime.lastError;
    });
  }, true);
})();
