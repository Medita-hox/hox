(() => {
  'use strict';

  const INSTALL_SYMBOL = Symbol.for('__stealth_speed_hook_v1__');
  if (window[INSTALL_SYMBOL]) return;
  try {
    Object.defineProperty(window, INSTALL_SYMBOL, {
      value: true,
      enumerable: false,
      configurable: false
    });
  } catch (_) {
    window[INSTALL_SYMBOL] = true;
  }

  const EVENT_CMD = '__STEALTH_SPEED_CMD_V1__';
  const EVENT_STATE = '__STEALTH_SPEED_STATE_V1__';
  const EVENT_READY = '__STEALTH_SPEED_READY_V1__';

  // --- Capture native APIs before page scripts can run ---
  const nativeDefineProperty = Object.defineProperty;
  const nativeGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const nativeFnToString = Function.prototype.toString;
  const nativeAddEventListener = EventTarget.prototype.addEventListener;
  const nativeRemoveEventListener = EventTarget.prototype.removeEventListener;
  const nativeDispatchEvent = EventTarget.prototype.dispatchEvent;
  const nativeCreateElement = Document.prototype.createElement;
  const nativeAttachShadow = Element.prototype.attachShadow;
  const nativeHasFocus = Document.prototype.hasFocus;

  const nativePlaybackRateDesc = nativeGetOwnPropertyDescriptor(HTMLMediaElement.prototype, 'playbackRate');
  const nativeDefaultPlaybackRateDesc = nativeGetOwnPropertyDescriptor(HTMLMediaElement.prototype, 'defaultPlaybackRate');
  const nativeCurrentTimeDesc = nativeGetOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
  const nativeDurationDesc = nativeGetOwnPropertyDescriptor(HTMLMediaElement.prototype, 'duration');
  const nativeEndedDesc = nativeGetOwnPropertyDescriptor(HTMLMediaElement.prototype, 'ended');
  const nativePausedDesc = nativeGetOwnPropertyDescriptor(HTMLMediaElement.prototype, 'paused');
  const nativeReadyStateDesc = nativeGetOwnPropertyDescriptor(HTMLMediaElement.prototype, 'readyState');
  const nativeCurrentSrcDesc = nativeGetOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentSrc');
  const nativeSrcDesc = nativeGetOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
  const nativePlay = HTMLMediaElement.prototype.play;
  const nativePause = HTMLMediaElement.prototype.pause;
  const nativeLoad = HTMLMediaElement.prototype.load;
  const nativeFastSeek = HTMLMediaElement.prototype.fastSeek;

  const nativeHiddenDesc = nativeGetOwnPropertyDescriptor(Document.prototype, 'hidden');
  const nativeVisibilityStateDesc = nativeGetOwnPropertyDescriptor(Document.prototype, 'visibilityState');
  const nativeWebkitHiddenDesc = nativeGetOwnPropertyDescriptor(Document.prototype, 'webkitHidden');
  const nativeWebkitVisibilityStateDesc = nativeGetOwnPropertyDescriptor(Document.prototype, 'webkitVisibilityState');

  const nativeDateNow = Date.now;
  const nativeMathAbs = Math.abs;
  const nativeJSONParse = JSON.parse;
  const nativeJSONStringify = JSON.stringify;
  const NativeCustomEvent = CustomEvent;

  // --- Function.prototype.toString spoofing ---
  const spoofedToStringMap = new WeakMap();
  function markAsNative(fn, nativeName) {
    if (typeof fn === 'function') {
      spoofedToStringMap.set(fn, `function ${nativeName}() { [native code] }`);
    }
    return fn;
  }

  const wrappedFnToString = function toString() {
    if (spoofedToStringMap.has(this)) {
      return spoofedToStringMap.get(this);
    }
    return nativeFnToString.apply(this, arguments);
  };
  markAsNative(wrappedFnToString, 'toString');
  try {
    nativeDefineProperty(Function.prototype, 'toString', {
      value: wrappedFnToString,
      writable: true,
      configurable: true
    });
  } catch (_) {}

  // --- Internal State ---
  const state = {
    enabled: false,
    rate: 1.0,
    stealth: true,
    antiBlur: true,
    blockAutoPause: true,
    blockAutoRewind: true,
    debugLog: false
  };

  const stats = {
    blockedRateChange: 0,
    blockedResets: 0,
    blockedRewinds: 0,
    blockedPauses: 0,
    blockedBlur: 0,
    lastEvent: ''
  };

  let lastInternalChangeAt = 0;
  let lastTrustedInputAt = 0;
  let lastSeekInputAt = 0;

  const NON_USER_EVENT_TYPES = new Set([
    'timeupdate',
    'ratechange',
    'seeking',
    'seeked',
    'playing',
    'play',
    'progress',
    'blur',
    'focusout',
    'visibilitychange',
    'webkitvisibilitychange',
    'mozvisibilitychange',
    'pagehide'
  ]);

  function getCurrentEventType() {
    try {
      return window.event && typeof window.event.type === 'string' ? window.event.type : '';
    } catch (_) {
      return '';
    }
  }

  function isCurrentEventTrustedUserAction() {
    try {
      const ev = window.event;
      if (!ev || !ev.isTrusted) return false;
      return !NON_USER_EVENT_TYPES.has(ev.type);
    } catch (_) {
      return false;
    }
  }

  // Tracked media elements and shadow roots using WeakRef so GC works normally
  const seenMedia = new WeakSet();
  const mediaRefs = new Set();
  const seenShadows = new WeakSet();
  const shadowRefs = new Set();

  // Per-media tracking maps
  const reportedRateMap = new WeakMap();
  const reportedDefaultRateMap = new WeakMap();
  const lastMediaSrcMap = new WeakMap();

  function setLastEvent(msg) {
    stats.lastEvent = msg;
  }

  function debugPrint(...args) {
    if (state.debugLog) {
      try {
        console.log('[StealthSpeed]', ...args);
      } catch (_) {}
    }
  }

  function getMediaSrc(el) {
    try {
      const csrc = nativeCurrentSrcDesc?.get ? nativeCurrentSrcDesc.get.call(el) : el.currentSrc;
      const src = nativeSrcDesc?.get ? nativeSrcDesc.get.call(el) : el.src;
      return csrc || src || '';
    } catch (_) {
      return '';
    }
  }

  function getNativeCurrentTime(el) {
    try {
      return nativeCurrentTimeDesc?.get ? nativeCurrentTimeDesc.get.call(el) : 0;
    } catch (_) {
      return 0;
    }
  }

  function getNativeDuration(el) {
    try {
      return nativeDurationDesc?.get ? nativeDurationDesc.get.call(el) : NaN;
    } catch (_) {
      return NaN;
    }
  }

  function getNativeReadyState(el) {
    try {
      return nativeReadyStateDesc?.get ? nativeReadyStateDesc.get.call(el) : 0;
    } catch (_) {
      return 0;
    }
  }

  function isMediaEnded(el) {
    try {
      return Boolean(nativeEndedDesc?.get ? nativeEndedDesc.get.call(el) : el.ended);
    } catch (_) {
      return false;
    }
  }

  function isUserRecentInteraction(windowMs = 700) {
    const now = nativeDateNow();
    return (now - lastTrustedInputAt < windowMs) && (lastTrustedInputAt >= lastInternalChangeAt);
  }

  function registerMedia(el) {
    if (!el || !(el instanceof HTMLMediaElement)) return;
    const src = getMediaSrc(el);
    if (src) {
      lastMediaSrcMap.set(el, src);
    }
    if (!seenMedia.has(el)) {
      seenMedia.add(el);
      if (typeof WeakRef === 'function') {
        mediaRefs.add(new WeakRef(el));
      } else {
        mediaRefs.add({ deref: () => el });
      }
      if (!reportedRateMap.has(el)) {
        try {
          const current = nativePlaybackRateDesc.get.call(el);
          reportedRateMap.set(el, Number.isFinite(current) && current > 0 ? current : 1);
        } catch (_) {
          reportedRateMap.set(el, 1);
        }
      }
      if (!reportedDefaultRateMap.has(el)) {
        try {
          const currentDef = nativeDefaultPlaybackRateDesc.get.call(el);
          reportedDefaultRateMap.set(el, Number.isFinite(currentDef) && currentDef > 0 ? currentDef : 1);
        } catch (_) {
          reportedDefaultRateMap.set(el, 1);
        }
      }
    }
  }

  function registerShadow(root) {
    if (!root || seenShadows.has(root)) return;
    seenShadows.add(root);
    if (typeof WeakRef === 'function') {
      shadowRefs.add(new WeakRef(root));
    } else {
      shadowRefs.add({ deref: () => root });
    }
  }

  function collectAllMedia() {
    const result = new Set();

    for (const ref of mediaRefs) {
      const el = ref.deref();
      if (!el) {
        mediaRefs.delete(ref);
      } else {
        result.add(el);
      }
    }

    try {
      const nodes = document.querySelectorAll('video, audio');
      for (let i = 0; i < nodes.length; i++) {
        registerMedia(nodes[i]);
        result.add(nodes[i]);
      }
    } catch (_) {}

    for (const ref of shadowRefs) {
      const root = ref.deref();
      if (!root) {
        shadowRefs.delete(ref);
      } else {
        try {
          const nodes = root.querySelectorAll('video, audio');
          for (let i = 0; i < nodes.length; i++) {
            registerMedia(nodes[i]);
            result.add(nodes[i]);
          }
        } catch (_) {}
      }
    }

    return Array.from(result);
  }

  function getNativeRate(el) {
    try {
      return nativePlaybackRateDesc.get.call(el);
    } catch (_) {
      return 1;
    }
  }

  function setNativeRate(el, rate) {
    if (!el || !nativePlaybackRateDesc?.set) return;
    const clamped = Math.min(16, Math.max(0.1, Number(rate) || 1));
    try {
      const current = nativePlaybackRateDesc.get.call(el);
      const currentDef = nativeDefaultPlaybackRateDesc?.get ? nativeDefaultPlaybackRateDesc.get.call(el) : clamped;
      if (nativeMathAbs(current - clamped) > 0.0005 || nativeMathAbs(currentDef - clamped) > 0.0005) {
        lastInternalChangeAt = nativeDateNow();
        if (nativeDefaultPlaybackRateDesc?.set) {
          nativeDefaultPlaybackRateDesc.set.call(el, clamped);
        }
        nativePlaybackRateDesc.set.call(el, clamped);
      }
    } catch (_) {}
  }

  function applyRateToMedia(el) {
    if (!el) return;
    registerMedia(el);
    if (state.enabled) {
      setNativeRate(el, state.rate);
    } else {
      const expected = reportedRateMap.get(el) ?? 1;
      setNativeRate(el, expected);
    }
  }

  function syncAllMedia(forceTimestamp) {
    if (forceTimestamp) {
      lastInternalChangeAt = nativeDateNow();
    }
    const list = collectAllMedia();
    for (let i = 0; i < list.length; i++) {
      applyRateToMedia(list[i]);
    }
    return list;
  }

  function shouldBlockRateChange() {
    if (!state.stealth) return false;
    const now = nativeDateNow();
    if (state.enabled && nativeMathAbs(state.rate - 1) > 0.001) return true;
    if (now - lastInternalChangeAt < 1800) return true;
    return false;
  }

  function shouldBlockBlurOrVisibility(type, target, event) {
    if (!state.enabled || !state.antiBlur) return false;
    if (type === 'visibilitychange' || type === 'webkitvisibilitychange' || type === 'mozvisibilitychange' || type === 'pagehide') {
      return true;
    }
    if (type === 'blur' || type === 'focusout') {
      const evTarget = event?.target || target;
      return evTarget === window || evTarget === document || target === window || target === document;
    }
    return false;
  }

  function shouldBlockEvent(type, target, event) {
    if (type === 'ratechange') {
      return shouldBlockRateChange();
    }
    return shouldBlockBlurOrVisibility(type, target, event);
  }

  function recordBlockedEvent(type) {
    if (type === 'ratechange') {
      stats.blockedRateChange++;
      setLastEvent('拦截 ratechange 倍速检测');
      debugPrint('已拦截 ratechange 检测事件 (总计:', stats.blockedRateChange, ')');
    } else {
      stats.blockedBlur++;
      setLastEvent(`拦截失焦检测 (${type})`);
      debugPrint('已拦截失焦/切屏事件:', type, '(总计:', stats.blockedBlur, ')');
    }
  }

  // --- 1. Hook HTMLMediaElement.prototype.playbackRate & defaultPlaybackRate ---
  if (nativePlaybackRateDesc && nativePlaybackRateDesc.configurable) {
    const hookedPlaybackRateGet = markAsNative(function playbackRate() {
      registerMedia(this);
      if (state.enabled && state.stealth) {
        return reportedRateMap.get(this) ?? 1;
      }
      return nativePlaybackRateDesc.get.call(this);
    }, 'get playbackRate');

    const hookedPlaybackRateSet = markAsNative(function playbackRate(val) {
      registerMedia(this);
      const numeric = Number(val);
      if (!Number.isFinite(numeric)) return val;

      if (state.enabled) {
        if (state.stealth) {
          reportedRateMap.set(this, numeric);
        }
        if (nativeMathAbs(numeric - state.rate) > 0.001) {
          stats.blockedResets++;
          setLastEvent(`拦截网页重置倍速为 ${numeric}x`);
          debugPrint(`拦截网页修改 playbackRate=${numeric}，保持实际倍速 ${state.rate}x`);
          if (state.debugLog) {
            try { console.trace('[StealthSpeed] playbackRate reset trace'); } catch (_) {}
          }
          setNativeRate(this, state.rate);
          return val;
        }
      }

      reportedRateMap.set(this, numeric);
      return nativePlaybackRateDesc.set.call(this, numeric);
    }, 'set playbackRate');

    nativeDefineProperty(HTMLMediaElement.prototype, 'playbackRate', {
      get: hookedPlaybackRateGet,
      set: hookedPlaybackRateSet,
      enumerable: nativePlaybackRateDesc.enumerable,
      configurable: true
    });
  }

  if (nativeDefaultPlaybackRateDesc && nativeDefaultPlaybackRateDesc.configurable) {
    const hookedDefaultRateGet = markAsNative(function defaultPlaybackRate() {
      registerMedia(this);
      if (state.enabled && state.stealth) {
        return reportedDefaultRateMap.get(this) ?? 1;
      }
      return nativeDefaultPlaybackRateDesc.get.call(this);
    }, 'get defaultPlaybackRate');

    const hookedDefaultRateSet = markAsNative(function defaultPlaybackRate(val) {
      registerMedia(this);
      const numeric = Number(val);
      if (!Number.isFinite(numeric)) return val;

      if (state.enabled) {
        if (state.stealth) {
          reportedDefaultRateMap.set(this, numeric);
        }
        if (nativeMathAbs(numeric - state.rate) > 0.001) {
          stats.blockedResets++;
          setLastEvent(`拦截重置默认倍速为 ${numeric}x`);
          setNativeRate(this, state.rate);
          return val;
        }
      }

      reportedDefaultRateMap.set(this, numeric);
      return nativeDefaultPlaybackRateDesc.set.call(this, numeric);
    }, 'set defaultPlaybackRate');

    nativeDefineProperty(HTMLMediaElement.prototype, 'defaultPlaybackRate', {
      get: hookedDefaultRateGet,
      set: hookedDefaultRateSet,
      enumerable: nativeDefaultPlaybackRateDesc.enumerable,
      configurable: true
    });
  }

  // --- 2. Hook HTMLMediaElement.prototype.currentTime & fastSeek (Anti-Rewind) ---
  function shouldBlockBackwardSeek(el, targetTime) {
    if (!state.enabled || !state.blockAutoRewind) return false;
    if (!Number.isFinite(targetTime)) return false;
    if (isMediaEnded(el)) return false;

    const readyState = getNativeReadyState(el);
    if (readyState < 2) return false;

    const actualNow = getNativeCurrentTime(el);
    if (actualNow <= 0.5) return false;

    // Only block backward jumps larger than 0.25s (allows HLS/DASH forward gap-skips & micro-sync)
    if (targetTime >= actualNow - 0.25) return false;

    // Never allow anti-cheat callbacks inside timeupdate / seeking / ratechange / blur to rewind
    const evType = getCurrentEventType();
    if (evType && NON_USER_EVENT_TYPES.has(evType)) {
      return true;
    }

    // Allow direct trusted user click/drag/seek-key actions
    if (isCurrentEventTrustedUserAction()) return false;
    const now = nativeDateNow();
    if ((now - lastSeekInputAt < 180) && (lastSeekInputAt >= lastInternalChangeAt)) return false;

    return true;
  }

  if (nativeCurrentTimeDesc && nativeCurrentTimeDesc.configurable) {
    const hookedCurrentTimeGet = markAsNative(function currentTime() {
      registerMedia(this);
      return nativeCurrentTimeDesc.get.call(this);
    }, 'get currentTime');

    const hookedCurrentTimeSet = markAsNative(function currentTime(val) {
      registerMedia(this);
      const numeric = Number(val);
      const actualNow = getNativeCurrentTime(this);

      if (shouldBlockBackwardSeek(this, numeric)) {
        stats.blockedRewinds++;
        const msg = `拦截强制回退: ${actualNow.toFixed(1)}s → ${numeric.toFixed(1)}s`;
        setLastEvent(msg);
        debugPrint(msg);
        if (state.debugLog) {
          try { console.trace('[StealthSpeed] currentTime rewind trace'); } catch (_) {}
        }
        return val;
      }

      if (state.debugLog && Number.isFinite(numeric) && nativeMathAbs(numeric - actualNow) > 0.5) {
        debugPrint(`允许 currentTime 跳转: ${actualNow.toFixed(1)}s → ${numeric.toFixed(1)}s (用户触发=${isUserRecentInteraction(750)})`);
      }

      return nativeCurrentTimeDesc.set.call(this, val);
    }, 'set currentTime');

    nativeDefineProperty(HTMLMediaElement.prototype, 'currentTime', {
      get: hookedCurrentTimeGet,
      set: hookedCurrentTimeSet,
      enumerable: nativeCurrentTimeDesc.enumerable,
      configurable: true
    });
  }

  if (typeof nativeFastSeek === 'function') {
    const hookedFastSeek = markAsNative(function fastSeek(val) {
      registerMedia(this);
      const numeric = Number(val);
      const actualNow = getNativeCurrentTime(this);

      if (shouldBlockBackwardSeek(this, numeric)) {
        stats.blockedRewinds++;
        const msg = `拦截 fastSeek 回退: ${actualNow.toFixed(1)}s → ${numeric.toFixed(1)}s`;
        setLastEvent(msg);
        debugPrint(msg);
        if (state.debugLog) {
          try { console.trace('[StealthSpeed] fastSeek rewind trace'); } catch (_) {}
        }
        return;
      }

      return nativeFastSeek.apply(this, arguments);
    }, 'fastSeek');

    try {
      nativeDefineProperty(HTMLMediaElement.prototype, 'fastSeek', {
        value: hookedFastSeek,
        writable: true,
        configurable: true
      });
    } catch (_) {}
  }

  // --- 3. Hook HTMLMediaElement.prototype.play / pause / load ---
  const hookedPlay = markAsNative(function play() {
    registerMedia(this);
    if (state.enabled) {
      setNativeRate(this, state.rate);
    }
    return nativePlay.apply(this, arguments);
  }, 'play');

  const hookedPause = markAsNative(function pause() {
    registerMedia(this);
    const now = nativeDateNow();
    const isEnded = isMediaEnded(this);
    const evType = getCurrentEventType();
    const inAntiCheatEvent = Boolean(evType && NON_USER_EVENT_TYPES.has(evType));
    const isUserTriggered = !inAntiCheatEvent && (isCurrentEventTrustedUserAction() || isUserRecentInteraction(550));

    if (state.debugLog) {
      debugPrint(`video.pause() 被调用 (用户手动触发=${isUserTriggered}, event=${evType || 'timer/async'}, ended=${isEnded})`);
      try { console.trace('[StealthSpeed] video.pause() 调用栈'); } catch (_) {}
    }

    if (state.enabled && !isEnded && !isUserTriggered) {
      const inPostRateShield = state.stealth && (now - lastInternalChangeAt < 2200);
      const isPageUnfocused = state.antiBlur && (
        (nativeHiddenDesc?.get ? nativeHiddenDesc.get.call(document) : false) ||
        (nativeHasFocus ? !nativeHasFocus.call(document) : false)
      );

      if (state.blockAutoPause || inAntiCheatEvent || inPostRateShield || isPageUnfocused) {
        stats.blockedPauses++;
        setLastEvent(`拦截自动暂停 (${evType || '脚本调用'})`);
        debugPrint(
          `已拦截脚本自动暂停 (event=${evType || 'async'}, blockAutoPause=${state.blockAutoPause}, postRateShield=${inPostRateShield}, unfocused=${isPageUnfocused})`
        );
        return;
      }
    }

    return nativePause.apply(this, arguments);
  }, 'pause');

  const hookedLoad = markAsNative(function load() {
    const prevSrc = lastMediaSrcMap.get(this) || '';
    const currSrc = getMediaSrc(this);
    const actualNow = getNativeCurrentTime(this);
    const readyState = getNativeReadyState(this);
    const ended = isMediaEnded(this);
    const evType = getCurrentEventType();
    const now = nativeDateNow();
    const isUserTriggered =
      !(evType && NON_USER_EVENT_TYPES.has(evType)) &&
      (isCurrentEventTrustedUserAction() || ((now - lastSeekInputAt < 180) && (lastSeekInputAt >= lastInternalChangeAt)));

    // Block script-triggered video.load() reloading the EXACT same playing video from 0
    if (
      state.enabled &&
      state.blockAutoRewind &&
      !ended &&
      readyState >= 2 &&
      actualNow > 1.5 &&
      prevSrc &&
      currSrc === prevSrc &&
      !isUserTriggered
    ) {
      stats.blockedRewinds++;
      setLastEvent(`拦截同源重载 video.load() (保持 ${actualNow.toFixed(1)}s)`);
      debugPrint('已拦截同源 video.load() 强制重播');
      if (state.debugLog) {
        try { console.trace('[StealthSpeed] video.load() rewind trace'); } catch (_) {}
      }
      return;
    }

    registerMedia(this);
    const res = nativeLoad.apply(this, arguments);
    if (state.enabled) {
      setNativeRate(this, state.rate);
    }
    return res;
  }, 'load');

  try {
    nativeDefineProperty(HTMLMediaElement.prototype, 'play', { value: hookedPlay, writable: true, configurable: true });
    nativeDefineProperty(HTMLMediaElement.prototype, 'pause', { value: hookedPause, writable: true, configurable: true });
    nativeDefineProperty(HTMLMediaElement.prototype, 'load', { value: hookedLoad, writable: true, configurable: true });
  } catch (_) {}

  // --- 4. Hook EventTarget.prototype.addEventListener / removeEventListener ---
  const WATCHED_EVENTS = new Set([
    'ratechange',
    'visibilitychange',
    'webkitvisibilitychange',
    'mozvisibilitychange',
    'blur',
    'focusout',
    'pagehide'
  ]);

  const listenerWrapperMap = new WeakMap();

  function getCaptureFlag(options) {
    if (typeof options === 'boolean') return options;
    if (options && typeof options === 'object') return Boolean(options.capture);
    return false;
  }

  function getOrCreateWrapper(type, listener, capture) {
    let byKey = listenerWrapperMap.get(listener);
    if (!byKey) {
      byKey = new Map();
      listenerWrapperMap.set(listener, byKey);
    }
    const key = `${type}:${capture ? 1 : 0}`;
    let wrapped = byKey.get(key);
    if (!wrapped) {
      wrapped = function (event) {
        if (shouldBlockEvent(type, this, event)) {
          recordBlockedEvent(type);
          return;
        }
        if (typeof listener === 'function') {
          return listener.apply(this, arguments);
        }
        if (listener && typeof listener.handleEvent === 'function') {
          return listener.handleEvent.call(listener, event);
        }
      };
      byKey.set(key, wrapped);
    }
    return wrapped;
  }

  const hookedAddEventListener = markAsNative(function addEventListener(type, listener, options) {
    if (
      typeof type === 'string' &&
      WATCHED_EVENTS.has(type) &&
      listener &&
      (typeof listener === 'function' || typeof listener.handleEvent === 'function')
    ) {
      const capture = getCaptureFlag(options);
      const wrapped = getOrCreateWrapper(type, listener, capture);
      return nativeAddEventListener.call(this, type, wrapped, options);
    }
    return nativeAddEventListener.apply(this, arguments);
  }, 'addEventListener');

  const hookedRemoveEventListener = markAsNative(function removeEventListener(type, listener, options) {
    if (typeof type === 'string' && WATCHED_EVENTS.has(type) && listener) {
      const byKey = listenerWrapperMap.get(listener);
      if (byKey) {
        const capture = getCaptureFlag(options);
        const key = `${type}:${capture ? 1 : 0}`;
        const wrapped = byKey.get(key);
        if (wrapped) {
          return nativeRemoveEventListener.call(this, type, wrapped, options);
        }
      }
    }
    return nativeRemoveEventListener.apply(this, arguments);
  }, 'removeEventListener');

  try {
    nativeDefineProperty(EventTarget.prototype, 'addEventListener', {
      value: hookedAddEventListener,
      writable: true,
      configurable: true
    });
    nativeDefineProperty(EventTarget.prototype, 'removeEventListener', {
      value: hookedRemoveEventListener,
      writable: true,
      configurable: true
    });
  } catch (_) {}

  // --- 5. Hook IDL event handler properties (onratechange, onblur, onvisibilitychange) ---
  function hookIdlEventProperty(protoOrObj, propName, eventType) {
    const desc = nativeGetOwnPropertyDescriptor(protoOrObj, propName);
    if (desc && !desc.configurable) return;

    const handlerStore = new WeakMap();
    const attachedStore = new WeakMap();

    const getter = markAsNative(function () {
      return handlerStore.get(this) ?? null;
    }, `get ${propName}`);

    const setter = markAsNative(function (fn) {
      const validFn = typeof fn === 'function' ? fn : null;
      handlerStore.set(this, validFn);

      if (validFn && !attachedStore.has(this)) {
        const internalListener = function (event) {
          const currentHandler = handlerStore.get(this);
          if (!currentHandler) return;
          if (shouldBlockEvent(eventType, this, event)) {
            recordBlockedEvent(eventType);
            return;
          }
          return currentHandler.call(this, event);
        };
        attachedStore.set(this, internalListener);
        nativeAddEventListener.call(this, eventType, internalListener, false);
      }
      return fn;
    }, `set ${propName}`);

    try {
      nativeDefineProperty(protoOrObj, propName, {
        get: getter,
        set: setter,
        enumerable: desc ? desc.enumerable : true,
        configurable: true
      });
    } catch (_) {}
  }

  hookIdlEventProperty(HTMLMediaElement.prototype, 'onratechange', 'ratechange');
  hookIdlEventProperty(window, 'onblur', 'blur');
  hookIdlEventProperty(Document.prototype, 'onvisibilitychange', 'visibilitychange');
  hookIdlEventProperty(Document.prototype, 'onwebkitvisibilitychange', 'webkitvisibilitychange');

  // --- 6. Capture-phase safety net on window ---
  nativeAddEventListener.call(window, 'ratechange', (event) => {
    if (shouldBlockRateChange()) {
      event.stopImmediatePropagation();
      recordBlockedEvent('ratechange');
    }
  }, true);

  const blurEvents = ['visibilitychange', 'webkitvisibilitychange', 'mozvisibilitychange', 'blur', 'focusout', 'pagehide'];
  for (let i = 0; i < blurEvents.length; i++) {
    const evType = blurEvents[i];
    nativeAddEventListener.call(window, evType, (event) => {
      if (shouldBlockBlurOrVisibility(evType, window, event)) {
        event.stopImmediatePropagation();
        recordBlockedEvent(evType);
      }
    }, true);
  }

  // --- 7. Hook document visibility & focus APIs ---
  function overrideDocProp(propName, origDesc, fakeValue) {
    if (!origDesc || !origDesc.configurable) return;
    const getter = markAsNative(function () {
      if (state.enabled && state.antiBlur) {
        return fakeValue;
      }
      return origDesc.get.call(this);
    }, `get ${propName}`);
    try {
      nativeDefineProperty(Document.prototype, propName, {
        get: getter,
        enumerable: origDesc.enumerable,
        configurable: true
      });
    } catch (_) {}
  }

  overrideDocProp('hidden', nativeHiddenDesc, false);
  overrideDocProp('visibilityState', nativeVisibilityStateDesc, 'visible');
  overrideDocProp('webkitHidden', nativeWebkitHiddenDesc, false);
  overrideDocProp('webkitVisibilityState', nativeWebkitVisibilityStateDesc, 'visible');

  if (typeof nativeHasFocus === 'function') {
    const hookedHasFocus = markAsNative(function hasFocus() {
      if (state.enabled && state.antiBlur) {
        return true;
      }
      return nativeHasFocus.apply(this, arguments);
    }, 'hasFocus');
    try {
      nativeDefineProperty(Document.prototype, 'hasFocus', {
        value: hookedHasFocus,
        writable: true,
        configurable: true
      });
    } catch (_) {}
  }

  // --- 8. Discover dynamically created media elements & closed Shadow DOMs ---
  const hookedCreateElement = markAsNative(function createElement(tagName) {
    const el = nativeCreateElement.apply(this, arguments);
    if (typeof tagName === 'string') {
      const lower = tagName.toLowerCase();
      if (lower === 'video' || lower === 'audio') {
        registerMedia(el);
        if (state.enabled) {
          setNativeRate(el, state.rate);
        }
      }
    }
    return el;
  }, 'createElement');

  try {
    nativeDefineProperty(Document.prototype, 'createElement', {
      value: hookedCreateElement,
      writable: true,
      configurable: true
    });
  } catch (_) {}

  if (typeof nativeAttachShadow === 'function') {
    const hookedAttachShadow = markAsNative(function attachShadow() {
      const root = nativeAttachShadow.apply(this, arguments);
      registerShadow(root);
      return root;
    }, 'attachShadow');
    try {
      nativeDefineProperty(Element.prototype, 'attachShadow', {
        value: hookedAttachShadow,
        writable: true,
        configurable: true
      });
    } catch (_) {}
  }

  // --- 9. Track trusted user interaction (so manual pause & manual seeking always work) ---
  const pointerEvents = ['pointerdown', 'mousedown', 'mouseup', 'click', 'touchstart', 'input', 'change'];
  for (let i = 0; i < pointerEvents.length; i++) {
    nativeAddEventListener.call(window, pointerEvents[i], (event) => {
      if (event && event.isTrusted) {
        const now = nativeDateNow();
        lastTrustedInputAt = now;
        lastSeekInputAt = now;
      }
    }, true);
  }

  // Track active pointer drag (e.g., dragging a custom seek bar)
  nativeAddEventListener.call(window, 'pointermove', (event) => {
    if (event && event.isTrusted && event.buttons) {
      const now = nativeDateNow();
      lastTrustedInputAt = now;
      lastSeekInputAt = now;
    }
  }, true);

  const SEEK_KEY_CODES = new Set([
    'ArrowLeft', 'ArrowRight', 'KeyJ', 'KeyL', 'Home', 'End',
    'Digit0', 'Digit1', 'Digit2', 'Digit3', 'Digit4',
    'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9'
  ]);

  nativeAddEventListener.call(window, 'keydown', (event) => {
    if (!event || !event.isTrusted) return;
    if (
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      (
        event.code === 'BracketLeft' ||
        event.code === 'BracketRight' ||
        event.code === 'Backslash' ||
        event.code === 'KeyP'
      )
    ) {
      return;
    }
    const now = nativeDateNow();
    lastTrustedInputAt = now;
    if (SEEK_KEY_CODES.has(event.code)) {
      lastSeekInputAt = now;
    }
  }, true);

  // --- 10. Auto-sync speed when media starts loading/playing ---
  const mediaLifecycleEvents = ['loadedmetadata', 'loadeddata', 'canplay', 'play', 'playing'];
  for (let i = 0; i < mediaLifecycleEvents.length; i++) {
    nativeAddEventListener.call(window, mediaLifecycleEvents[i], (event) => {
      const target = (typeof event.composedPath === 'function' && event.composedPath()[0]) || event.target;
      if (target instanceof HTMLMediaElement) {
        registerMedia(target);
        if (state.enabled) {
          setNativeRate(target, state.rate);
        }
      }
    }, true);
  }

  setInterval(() => {
    if (!state.enabled) return;
    const list = collectAllMedia();
    for (let i = 0; i < list.length; i++) {
      const actual = getNativeRate(list[i]);
      if (nativeMathAbs(actual - state.rate) > 0.001) {
        setNativeRate(list[i], state.rate);
      }
    }
  }, 1200);

  // --- 11. Bridge communication with ISOLATED world ---
  function buildReport() {
    const mediaList = collectAllMedia();
    let playingCount = 0;
    let actualRate = null;
    let reportedRate = null;
    let currentTime = null;
    let duration = null;

    for (let i = 0; i < mediaList.length; i++) {
      const el = mediaList[i];
      try {
        const paused = nativePausedDesc?.get ? nativePausedDesc.get.call(el) : el.paused;
        const ended = isMediaEnded(el);
        if (!paused && !ended) {
          playingCount++;
          actualRate = getNativeRate(el);
          reportedRate = reportedRateMap.get(el) ?? 1;
          currentTime = getNativeCurrentTime(el);
          duration = getNativeDuration(el);
        }
      } catch (_) {}
    }

    if (actualRate === null && mediaList.length > 0) {
      actualRate = getNativeRate(mediaList[0]);
      reportedRate = reportedRateMap.get(mediaList[0]) ?? 1;
      currentTime = getNativeCurrentTime(mediaList[0]);
      duration = getNativeDuration(mediaList[0]);
    }

    return {
      isTopFrame: window === window.top,
      frameHost: location.hostname || location.protocol,
      videoCount: mediaList.length,
      playingCount,
      actualRate,
      reportedRate,
      currentTime: Number.isFinite(currentTime) ? currentTime : null,
      duration: Number.isFinite(duration) ? duration : null,
      config: { ...state },
      stats: { ...stats }
    };
  }

  function sendStateReport(requestId) {
    const payload = {
      requestId: requestId || null,
      report: buildReport()
    };
    try {
      nativeDispatchEvent.call(
        window,
        new NativeCustomEvent(EVENT_STATE, { detail: nativeJSONStringify(payload) })
      );
    } catch (_) {}
  }

  nativeAddEventListener.call(window, EVENT_CMD, (event) => {
    let cmd = null;
    try {
      cmd = typeof event.detail === 'string' ? nativeJSONParse(event.detail) : event.detail;
    } catch (_) {
      return;
    }
    if (!cmd || typeof cmd.type !== 'string') return;

    if (cmd.type === 'APPLY_CONFIG' && cmd.config) {
      const prevRate = state.rate;
      const prevEnabled = state.enabled;
      state.enabled = Boolean(cmd.config.enabled);
      const parsedRate = Number(cmd.config.rate);
      state.rate = Number.isFinite(parsedRate) ? Math.min(16, Math.max(0.1, parsedRate)) : 1.0;
      state.stealth = cmd.config.stealth !== false;
      state.antiBlur = cmd.config.antiBlur !== false;
      state.blockAutoPause = cmd.config.blockAutoPause !== false;
      state.blockAutoRewind = cmd.config.blockAutoRewind !== false;
      state.debugLog = Boolean(cmd.config.debugLog);

      const rateChanged = prevEnabled !== state.enabled || nativeMathAbs(prevRate - state.rate) > 0.001;
      syncAllMedia(rateChanged);
      sendStateReport(cmd.requestId);
      return;
    }

    if (cmd.type === 'GET_REPORT') {
      sendStateReport(cmd.requestId);
      return;
    }

    if (cmd.type === 'FORCE_PLAY') {
      const list = syncAllMedia(true);
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        try {
          const rs = getNativeReadyState(el);
          if (rs > 0 || getMediaSrc(el)) {
            nativePlay.call(el).catch?.(() => {});
          }
        } catch (_) {}
      }
      sendStateReport(cmd.requestId);
    }
  });

  try {
    nativeDispatchEvent.call(window, new NativeCustomEvent(EVENT_READY));
  } catch (_) {}
})();
