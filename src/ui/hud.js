import { CAMERA_PRESETS } from '../data/cameras.js';

/**
 * Wires the restrained cinematic HUD controls, keyboard shortcuts, and state sync.
 */
export function createHud(callbacks) {
  const hudRoot = document.getElementById('hud');
  const restoreHudBtn = document.getElementById('restore-hud-btn');
  const timeTextEl = document.getElementById('time-text');
  const phaseZhEl = document.getElementById('phase-zh');
  const phaseEnEl = document.getElementById('phase-en');
  const timeSlider = document.getElementById('time-slider');
  const playPauseBtn = document.getElementById('play-pause-btn');
  const playPauseIcon = document.getElementById('play-pause-icon');
  const audioBtn = document.getElementById('audio-btn');
  const audioIcon = document.getElementById('audio-icon');
  const audioLabel = document.getElementById('audio-label');
  const volumeSlider = document.getElementById('volume-slider');
  const resetCamBtn = document.getElementById('reset-cam-btn');
  const hideHudBtn = document.getElementById('hide-hud-btn');
  const cameraBar = document.getElementById('camera-bar');
  const cameraDescEl = document.getElementById('camera-desc');
  const mobileControlsToggle = document.getElementById('mobile-controls-toggle');
  const controlsPanel = document.getElementById('controls-panel');

  let isScrubbingTime = false;
  let hudHidden = false;
  const cameraButtons = [];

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
      callbacks.onSelectCamera(i);
    });
    cameraBar.appendChild(btn);
    cameraButtons.push(btn);
  }

  // Time scrubber events
  timeSlider.addEventListener('pointerdown', () => {
    isScrubbingTime = true;
  });
  timeSlider.addEventListener('pointerup', () => {
    isScrubbingTime = false;
  });
  timeSlider.addEventListener('change', () => {
    isScrubbingTime = false;
    callbacks.onSetTime(parseFloat(timeSlider.value));
  });
  timeSlider.addEventListener('input', () => {
    callbacks.onSetTime(parseFloat(timeSlider.value));
  });

  playPauseBtn.addEventListener('click', () => {
    callbacks.onTogglePlay();
  });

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
    hudRoot.classList.toggle('hud-hidden', hudHidden);
    restoreHudBtn.hidden = !hudHidden;
    restoreHudBtn.setAttribute('aria-hidden', String(!hudHidden));
  }

  hideHudBtn.addEventListener('click', () => setHudHidden(true));
  restoreHudBtn.addEventListener('click', () => setHudHidden(false));

  if (mobileControlsToggle && controlsPanel) {
    mobileControlsToggle.addEventListener('click', () => {
      const expanded = controlsPanel.classList.toggle('is-open');
      mobileControlsToggle.setAttribute('aria-expanded', String(expanded));
    });
  }

  // Keyboard shortcuts: 1-6 camera, Space day/night play-pause, M mute, R reset, H hide HUD
  function handleKeyDown(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' && e.code === 'Space') return;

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
    if (!isScrubbingTime) {
      timeSlider.value = celestial.hours.toFixed(2);
    }
    playPauseBtn.setAttribute('aria-pressed', String(!isPlaying));
    playPauseBtn.setAttribute('aria-label', isPlaying ? '暂停昼夜循环 (Space)' : '继续昼夜循环 (Space)');
    playPauseIcon.textContent = isPlaying ? '❚❚' : '▶';
  }

  function updateCameraUI(preset, activeIndex) {
    for (let i = 0; i < cameraButtons.length; i += 1) {
      const active = i === activeIndex;
      cameraButtons[i].classList.toggle('is-active', active);
      cameraButtons[i].setAttribute('aria-pressed', String(active));
    }
    if (cameraDescEl) {
      cameraDescEl.textContent = `${preset.name} · ${preset.en} — ${preset.description}`;
    }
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
    audioBtn.setAttribute('aria-label', isPlaying ? '静音海浪与海鸥音效 (M)' : '开启海浪与海鸥音效 (M)');
    audioIcon.textContent = isPlaying ? '🔊' : '🔇';
    audioLabel.textContent = isPlaying ? '音效开' : '已静音';
    volumeSlider.value = String(audioState.volume);
  }

  return {
    updateTimeUI,
    updateCameraUI,
    updateAudioUI,
    setHudHidden,
    dispose: () => {
      window.removeEventListener('keydown', handleKeyDown);
    },
  };
}
