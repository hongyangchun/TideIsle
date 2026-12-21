import { CAMERA_PRESETS, formatPresetHour } from '../data/cameras.js';

const FORM_CONTROL_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/** F7 viewfinder auto-fade: idle delay and short-caption lifetime. */
export const HUD_IDLE_DELAY_MS = 7000;
export const HUD_IDLE_CAPTION_MS = 4000;

const IDLE_WAKE_EVENTS = new Set(['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart', 'focusin']);

/**
 * Pure helper: any of these input events restores the full HUD from its idle state.
 */
export function isIdleWakeEvent(type) {
  return IDLE_WAKE_EVENTS.has(type);
}

/**
 * Pure helper deciding whether the viewfinder idle state may be entered.
 * `isBlocked` covers help/menu open, HUD hidden, focus inside controls, etc.
 */
export function shouldEnterIdle({ elapsedMs = 0, delayMs = HUD_IDLE_DELAY_MS, isIdle = false, isBlocked = false } = {}) {
  if (isIdle || isBlocked) return false;
  return Number.isFinite(elapsedMs) && elapsedMs >= delayMs;
}

/** Formats the idle bottom-center page counter as `02 / 06`. */
export function formatIdlePage(index, total = CAMERA_PRESETS.length) {
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.round(total) : 6;
  const clamped = Number.isFinite(index) ? Math.min(Math.max(Math.round(index), 0), safeTotal - 1) : 0;
  return `${String(clamped + 1).padStart(2, '0')} / ${String(safeTotal).padStart(2, '0')}`;
}

/** Uppercases the English phase label for the idle timecode corner. */
export function formatIdlePhase(phaseEn) {
  return String(phaseEn || '').trim().toUpperCase();
}

/**
 * Pure helper determining whether global single-key shortcuts should be ignored
 * because a form control or editable region currently holds focus.
 */
export function shouldIgnoreGlobalShortcut(activeElement) {
  if (!activeElement) return false;
  const tag = typeof activeElement.tagName === 'string' ? activeElement.tagName.toUpperCase() : '';
  if (FORM_CONTROL_TAGS.has(tag)) return true;
  if (activeElement.isContentEditable) return true;
  return false;
}

/**
 * Pure helper determining whether programmatic time updates should avoid overwriting
 * the time range slider while the user is scrubbing via pointer or keyboard arrows.
 */
export function shouldSyncTimeSlider({ isScrubbing, isSliderFocused, nowMs, lastManualInputMs, holdMs = 700 }) {
  if (isScrubbing || isSliderFocused) return false;
  if (nowMs - lastManualInputMs < holdMs) return false;
  return true;
}

/**
 * Pure helper selecting the HUD atmospheric surface theme ('day' | 'dusk' | 'night')
 * so panels blend subtly into starlit night skies without losing contrast.
 */
/**
 * Formats the lightweight HUD tide readout (rising/falling/high/low + level).
 */
export function formatTideReadout(tide) {
  if (!tide) return '';
  const level = Number.isFinite(tide.level) ? tide.level : 0;
  const meters = `${level >= 0 ? '+' : ''}${level.toFixed(2)}m`;
  const arrows = { rising: '↑ 涨潮', falling: '↓ 退潮', high: '● 高潮', low: '○ 低潮' };
  return `${arrows[tide.state] || '涨潮'} ${meters}`;
}

export function resolveHudAtmosphere(celestial) {
  if (!celestial) return 'day';
  if (celestial.nightFactor >= 0.52) return 'night';
  if (celestial.sunsetFactor >= 0.34) return 'dusk';
  return 'day';
}

/**
 * Wires the restrained cinematic HUD controls, on-demand shortcut help popover,
 * keyboard shortcuts, and state sync.
 */
export function createHud(callbacks) {
  const hudRoot = document.getElementById('hud');
  const restoreHudBtn = document.getElementById('restore-hud-btn');
  const timeTextEl = document.getElementById('time-text');
  const phaseZhEl = document.getElementById('phase-zh');
  const phaseEnEl = document.getElementById('phase-en');
  const tideReadoutEl = document.getElementById('tide-readout');
  const timeSlider = document.getElementById('time-slider');
  const matchTimeBtn = document.getElementById('match-time-btn');
  const matchTimeLabel = document.getElementById('match-time-label');
  const playPauseBtn = document.getElementById('play-pause-btn');
  const playPauseIcon = document.getElementById('play-pause-icon');
  const audioBtn = document.getElementById('audio-btn');
  const audioIcon = document.getElementById('audio-icon');
  const audioLabel = document.getElementById('audio-label');
  const volumeSlider = document.getElementById('volume-slider');
  const resetCamBtn = document.getElementById('reset-cam-btn');
  const helpBtn = document.getElementById('help-btn');
  const closeHelpBtn = document.getElementById('close-help-btn');
  const shortcutPopover = document.getElementById('shortcut-popover');
  const hideHudBtn = document.getElementById('hide-hud-btn');
  const moreControlsBtn = document.getElementById('more-controls-btn');
  const controlsPanel = document.getElementById('controls-panel');
  const cameraBar = document.getElementById('camera-bar');
  const cameraDescEl = document.getElementById('camera-desc');
  const scopeOverlay = document.getElementById('scope-overlay');

  let isScrubbingTime = false;
  let lastManualTimeInputMs = -Infinity;
  let hudHidden = false;
  let helpOpen = false;
  let lastAtmosphere = '';
  const cameraButtons = [];

  // ---- F7 viewfinder auto-fade ----
  const idleTimeEl = document.getElementById('idle-time');
  const idlePhaseEl = document.getElementById('idle-phase');
  const idleCaptionEl = document.getElementById('idle-caption');
  const idlePageEl = document.getElementById('idle-page');
  let isIdle = false;
  let activeCameraIndex = 0;
  let idleTimer = 0;
  let idleCaptionTimer = 0;
  let lastActivityMs = performance.now();
  let lastIdleScheduleMs = 0;

  function idleBlocked() {
    if (hudHidden || helpOpen || document.hidden) return true;
    if (controlsPanel && controlsPanel.classList.contains('is-mobile-open')) return true;
    if (isScrubbingTime) return true;
    if (scopeOverlay && !scopeOverlay.hidden) return true;
    if (hudRoot.contains(document.activeElement)) return true;
    return false;
  }

  function updateIdleMeta() {
    if (!isIdle) return;
    const preset = CAMERA_PRESETS[activeCameraIndex] || CAMERA_PRESETS[0];
    if (idlePageEl) idlePageEl.textContent = formatIdlePage(activeCameraIndex);
    if (idleCaptionEl) idleCaptionEl.textContent = preset.idleCaption || preset.name;
  }

  function scheduleIdle(delay = HUD_IDLE_DELAY_MS) {
    window.clearTimeout(idleTimer);
    idleTimer = 0;
    if (isIdle || hudHidden) return;
    idleTimer = window.setTimeout(() => {
      idleTimer = 0;
      const elapsed = performance.now() - lastActivityMs;
      if (shouldEnterIdle({ elapsedMs: elapsed, isIdle, isBlocked: idleBlocked() })) {
        setIdle(true);
      } else {
        scheduleIdle(Math.max(500, HUD_IDLE_DELAY_MS - elapsed));
      }
    }, Math.max(0, delay));
  }

  function setIdle(next) {
    const target = Boolean(next);
    if (isIdle === target) return;
    isIdle = target;
    hudRoot.classList.toggle('is-idle', isIdle);
    if (isIdle) {
      setMobileControlsOpen(false);
      if (helpOpen) setHelpOpen(false);
      updateIdleMeta();
      if (idleCaptionEl) {
        idleCaptionEl.classList.remove('is-visible');
        // Restart the CSS fade when re-entering idle.
        void idleCaptionEl.offsetWidth;
        idleCaptionEl.classList.add('is-visible');
        window.clearTimeout(idleCaptionTimer);
        idleCaptionTimer = window.setTimeout(() => idleCaptionEl.classList.remove('is-visible'), HUD_IDLE_CAPTION_MS);
      }
      window.clearTimeout(idleTimer);
      idleTimer = 0;
    } else {
      window.clearTimeout(idleCaptionTimer);
      if (idleCaptionEl) idleCaptionEl.classList.remove('is-visible');
      lastActivityMs = performance.now();
      scheduleIdle();
    }
  }

  function handleIdleActivity(e) {
    if (!isIdleWakeEvent(e.type)) return;
    lastActivityMs = performance.now();
    if (isIdle) {
      setIdle(false);
      return;
    }
    // Throttle pointermove so we do not churn timers on every mouse event.
    if (e.type === 'pointermove' && lastActivityMs - lastIdleScheduleMs < 250) return;
    lastIdleScheduleMs = lastActivityMs;
    scheduleIdle();
  }

  for (const type of IDLE_WAKE_EVENTS) {
    window.addEventListener(type, handleIdleActivity, { passive: type !== 'keydown' && type !== 'focusin' });
  }
  scheduleIdle();

  // Build 6 camera buttons dynamically from pure CAMERA_PRESETS data
  cameraBar.innerHTML = '';
  for (let i = 0; i < CAMERA_PRESETS.length; i += 1) {
    const preset = CAMERA_PRESETS[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cam-btn';
    btn.dataset.index = String(i);
    btn.setAttribute('aria-label', `切换到机位 ${preset.index}：${preset.name} (${preset.en})`);
    btn.setAttribute('aria-pressed', i === 0 ? 'true' : 'false');
    btn.innerHTML = `<span class="cam-num">${preset.index}</span><span class="cam-name">${preset.name}</span>`;
    btn.addEventListener('click', () => {
      setMobileControlsOpen(false);
      callbacks.onSelectCamera(i);
    });
    cameraBar.appendChild(btn);
    cameraButtons.push(btn);
  }

  // On-demand shortcut help popover toggle (keeps viewport clutter-free by default)
  function setMobileControlsOpen(open) {
    if (!controlsPanel || !moreControlsBtn) return;
    const expanded = Boolean(open);
    controlsPanel.classList.toggle('is-mobile-open', expanded);
    moreControlsBtn.setAttribute('aria-expanded', String(expanded));
    moreControlsBtn.setAttribute('aria-label', expanded ? '收起时间与声景控制' : '展开时间与声景控制');
    moreControlsBtn.title = expanded ? '收起时间与声景控制' : '展开时间与声景控制';
  }

  if (moreControlsBtn) {
    moreControlsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setMobileControlsOpen(!controlsPanel.classList.contains('is-mobile-open'));
    });
  }

  function setHelpOpen(open) {
    helpOpen = Boolean(open);
    if (shortcutPopover) {
      shortcutPopover.hidden = !helpOpen;
    }
    if (helpBtn) {
      helpBtn.classList.toggle('is-active', helpOpen);
      helpBtn.setAttribute('aria-expanded', String(helpOpen));
    }
    if (helpOpen) setMobileControlsOpen(false);
  }

  if (helpBtn) {
    helpBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setHelpOpen(!helpOpen);
    });
  }
  if (closeHelpBtn) {
    closeHelpBtn.addEventListener('click', () => setHelpOpen(false));
  }

  function handleDocumentClick(e) {
    if (controlsPanel && controlsPanel.classList.contains('is-mobile-open')) {
      if (!controlsPanel.contains(e.target) && !(moreControlsBtn && moreControlsBtn.contains(e.target))) {
        setMobileControlsOpen(false);
      }
    }
    if (!helpOpen || !shortcutPopover) return;
    if (shortcutPopover.contains(e.target) || (helpBtn && helpBtn.contains(e.target))) return;
    setHelpOpen(false);
  }
  document.addEventListener('click', handleDocumentClick);

  // Time scrubber pointer & keyboard tracking (releases reliably even if pointer ends outside slider)
  const releaseTimeScrub = () => {
    isScrubbingTime = false;
  };

  timeSlider.addEventListener('pointerdown', (e) => {
    isScrubbingTime = true;
    lastManualTimeInputMs = performance.now();
    if (typeof timeSlider.setPointerCapture === 'function' && e.pointerId !== undefined) {
      try {
        timeSlider.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors on synthetic events
      }
    }
  });
  window.addEventListener('pointerup', releaseTimeScrub);
  window.addEventListener('pointercancel', releaseTimeScrub);
  timeSlider.addEventListener('blur', releaseTimeScrub);

  timeSlider.addEventListener('change', () => {
    isScrubbingTime = false;
    lastManualTimeInputMs = performance.now();
    callbacks.onSetTime(parseFloat(timeSlider.value));
  });
  timeSlider.addEventListener('input', () => {
    lastManualTimeInputMs = performance.now();
    callbacks.onSetTime(parseFloat(timeSlider.value));
  });

  playPauseBtn.addEventListener('click', () => {
    callbacks.onTogglePlay();
  });

  if (matchTimeBtn) {
    matchTimeBtn.addEventListener('click', () => {
      callbacks.onMatchCameraTime();
    });
  }

  audioBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    callbacks.onToggleAudio();
  });

  volumeSlider.addEventListener('input', () => {
    callbacks.onSetVolume(parseFloat(volumeSlider.value));
  });

  resetCamBtn.addEventListener('click', () => {
    callbacks.onResetCamera();
  });

  function setHudHidden(hidden) {
    hudHidden = Boolean(hidden);
    if (hudHidden) {
      setIdle(false);
      window.clearTimeout(idleTimer);
      idleTimer = 0;
      setMobileControlsOpen(false);
    } else {
      scheduleIdle();
    }
    if (hudHidden && helpOpen) setHelpOpen(false);
    hudRoot.classList.toggle('hud-hidden', hudHidden);
    hudRoot.setAttribute('aria-hidden', String(hudHidden));
    if ('inert' in hudRoot) {
      hudRoot.inert = hudHidden;
    }
    restoreHudBtn.hidden = !hudHidden;
    restoreHudBtn.setAttribute('aria-hidden', String(!hudHidden));
    if (hudHidden && hudRoot.contains(document.activeElement)) {
      restoreHudBtn.focus();
    }
  }

  hideHudBtn.addEventListener('click', () => setHudHidden(true));
  restoreHudBtn.addEventListener('click', () => setHudHidden(false));

  // Keyboard shortcuts: 1-6 camera, Space day/night play-pause, M mute, R reset, H hide HUD, ? help, Escape close help
  function handleKeyDown(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (e.key === 'Escape' && helpOpen) {
      e.preventDefault();
      setHelpOpen(false);
      if (helpBtn) helpBtn.focus();
      return;
    }

    if (e.key === 'Escape' && controlsPanel && controlsPanel.classList.contains('is-mobile-open')) {
      e.preventDefault();
      setMobileControlsOpen(false);
      if (moreControlsBtn) moreControlsBtn.focus();
      return;
    }

    if (shouldIgnoreGlobalShortcut(document.activeElement)) return;

    if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
      e.preventDefault();
      setHelpOpen(!helpOpen);
      return;
    }

    if (e.key >= '1' && e.key <= '6') {
      e.preventDefault();
      callbacks.onSelectCamera(Number(e.key) - 1);
      return;
    }

    switch (e.code) {
      case 'Space':
        e.preventDefault();
        callbacks.onTogglePlay();
        break;
      case 'KeyM':
        e.preventDefault();
        callbacks.onToggleAudio();
        break;
      case 'KeyR':
        e.preventDefault();
        callbacks.onResetCamera();
        break;
      case 'KeyH':
        e.preventDefault();
        setHudHidden(!hudHidden);
        break;
      default:
        break;
    }
  }
  window.addEventListener('keydown', handleKeyDown);

  function updateTimeUI(celestial, isPlaying) {
    timeTextEl.textContent = celestial.formattedTime;
    phaseZhEl.textContent = celestial.phase.zh;
    phaseEnEl.textContent = celestial.phase.en;
    if (idleTimeEl) idleTimeEl.textContent = celestial.formattedTime;
    if (idlePhaseEl) idlePhaseEl.textContent = formatIdlePhase(celestial.phase.en);

    const atm = resolveHudAtmosphere(celestial);
    if (atm !== lastAtmosphere) {
      lastAtmosphere = atm;
      hudRoot.dataset.atmosphere = atm;
    }

    const canSyncSlider = shouldSyncTimeSlider({
      isScrubbing: isScrubbingTime,
      isSliderFocused: document.activeElement === timeSlider,
      nowMs: performance.now(),
      lastManualInputMs: lastManualTimeInputMs,
    });
    if (canSyncSlider) {
      timeSlider.value = celestial.hours.toFixed(2);
    }

    playPauseBtn.setAttribute('aria-pressed', String(!isPlaying));
    playPauseBtn.setAttribute('aria-label', isPlaying ? '暂停昼夜循环 (Space)' : '继续昼夜循环 (Space)');
    playPauseIcon.textContent = isPlaying ? '❚❚' : '▶';
  }

  function updateCameraUI(preset, activeIndex) {
    activeCameraIndex = activeIndex;
    for (let i = 0; i < cameraButtons.length; i += 1) {
      const active = i === activeIndex;
      cameraButtons[i].classList.toggle('is-active', active);
      cameraButtons[i].setAttribute('aria-pressed', String(active));
    }
    if (cameraDescEl) {
      cameraDescEl.innerHTML = `<span class="caption-title">${preset.name} · ${preset.en}</span><span class="caption-sep" aria-hidden="true"> · </span><span class="caption-detail">${preset.description}</span>`;
    }
    if (matchTimeBtn && Number.isFinite(preset.recommendedHour)) {
      const clock = formatPresetHour(preset.recommendedHour);
      if (matchTimeLabel) matchTimeLabel.textContent = `匹配 ${clock}`;
      matchTimeBtn.setAttribute('aria-label', `匹配当前机位推荐时段 ${clock}`);
      matchTimeBtn.title = `匹配当前机位推荐时段 ${clock}（${preset.name}）`;
    }
    updateIdleMeta();
  }

  function updateTideUI(tideState) {
    if (!tideReadoutEl || !tideState) return;
    tideReadoutEl.textContent = formatTideReadout(tideState);
    tideReadoutEl.dataset.state = tideState.state;
  }

  // F6 telescope view: CSS-only circular vignette, zero WebGL cost.
  function setScopeActive(active) {
    if (!scopeOverlay) return;
    scopeOverlay.hidden = !active;
  }

  function updateAudioUI(audioState) {
    if (!audioState.supported) {
      audioBtn.disabled = true;
      audioIcon.textContent = '🔇';
      audioLabel.textContent = '不可用';
      audioBtn.classList.remove('is-active');
      return;
    }
    const isPlaying = !audioState.muted && audioState.contextState === 'running';
    audioBtn.classList.toggle('is-active', isPlaying);
    audioBtn.setAttribute('aria-pressed', String(isPlaying));
    audioBtn.setAttribute('aria-label', isPlaying ? '静音三层声景 (M)' : '开启三层声景 (M)');
    audioIcon.textContent = isPlaying ? '🔊' : '🔇';
    audioLabel.textContent = isPlaying ? '声景开' : '已静音';
    volumeSlider.value = String(audioState.volume);
  }

  return {
    updateTimeUI,
    updateCameraUI,
    updateAudioUI,
    updateTideUI,
    setScopeActive,
    setHudHidden,
    setHelpOpen,
    setIdle,
    getDebugState: () => ({
      isScrubbingTime,
      hudHidden,
      helpOpen,
      atmosphere: lastAtmosphere,
      idle: isIdle,
      idleBlocked: idleBlocked(),
      idleDelayMs: HUD_IDLE_DELAY_MS,
      lastActivityAgeMs: Math.round(performance.now() - lastActivityMs),
    }),
    dispose: () => {
      window.clearTimeout(idleTimer);
      window.clearTimeout(idleCaptionTimer);
      for (const type of IDLE_WAKE_EVENTS) window.removeEventListener(type, handleIdleActivity);
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('click', handleDocumentClick);
      window.removeEventListener('pointerup', releaseTimeScrub);
      window.removeEventListener('pointercancel', releaseTimeScrub);
    },
  };
}
