import * as THREE from 'three';
import './styles/main.css';
import {
  DEFAULT_CYCLE_SPEED,
  DEFAULT_START_HOUR,
  computeCelestialState,
  createCelestialStateBuffer,
  normalizeHours,
} from './data/dayNight.js';
import { CAMERA_PRESETS } from './data/cameras.js';
import {
  computeEffectiveDpr,
  createAdaptiveQualityController,
  detectQualityTier,
  getQualityConfig,
} from './data/quality.js';
import {
  createProceduralEnvironments,
  createProceduralTextureLibrary,
} from './scene/createProceduralTextures.js';
import { createTerrain } from './scene/createTerrain.js';
import { createLandforms } from './scene/createLandforms.js';
import { createOcean } from './scene/createOcean.js';
import { createSky } from './scene/createSky.js';
import { createProps } from './scene/createProps.js';
import { createPostProcessing } from './scene/createPostProcessing.js';
import { createCameraRig } from './scene/createCameraRig.js';
import { createSoundEngine } from './audio/soundEngine.js';
import { createHud } from './ui/hud.js';

function initApp() {
  const canvas = document.getElementById('scene-canvas');
  if (!canvas) return;

  // ---- Quality Tier Detection & Adaptive Scaling ----
  const initialTier = detectQualityTier({
    width: window.innerWidth,
    height: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio || 1,
    isTouch: 'ontouchstart' in window || navigator.maxTouchPoints > 0,
    userAgent: navigator.userAgent || '',
    hardwareConcurrency: navigator.hardwareConcurrency || 8,
  });
  const quality = getQualityConfig(initialTier);
  const adaptiveQuality = createAdaptiveQualityController(quality);
  let activeDpr = computeEffectiveDpr(window.devicePixelRatio || 1, quality, 1.0);

  // ---- Renderer Setup (ACESFilmic + PCFSoftShadowMap + Quality-Capped DPR) ----
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: !quality.usePostProcessing, // Post-processing target handles MSAA on WebGL2
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(activeDpr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  // ---- Scene & Fog ----
  const scene = new THREE.Scene();
  const fog = new THREE.FogExp2('#a67f6f', 0.00165);
  scene.fog = fog;

  // ---- Camera ----
  const camera = new THREE.PerspectiveCamera(
    45,
    window.innerWidth / Math.max(window.innerHeight, 1),
    0.5,
    1200,
  );

  // ---- 3-Point Miniature-Diorama Lighting + Pre-baked PMREM IBL ----
  const keyLight = new THREE.DirectionalLight('#ffd0a0', 2.4);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
  keyLight.shadow.camera.near = 10;
  keyLight.shadow.camera.far = 250;
  const shadowSpan = 58;
  keyLight.shadow.camera.left = -shadowSpan;
  keyLight.shadow.camera.right = shadowSpan;
  keyLight.shadow.camera.top = shadowSpan;
  keyLight.shadow.camera.bottom = -shadowSpan;
  keyLight.shadow.bias = -0.00045;
  keyLight.shadow.normalBias = 0.04;
  scene.add(keyLight);

  // Sculpted counter-rim bounce light (zero shadow cost, gives chiseled diorama contact & depth)
  const rimLight = new THREE.DirectionalLight('#7db0e8', 0.52);
  rimLight.position.set(-65, 32, -55);
  scene.add(rimLight);

  const hemiLight = new THREE.HemisphereLight('#8db2d6', '#3c4230', 0.78);
  scene.add(hemiLight);

  // ---- Procedural Textures, IBL Environments & World Modules ----
  const textures = createProceduralTextureLibrary();
  const environments = quality.enableEnvMap ? createProceduralEnvironments(renderer) : null;

  const sky = createSky();
  const terrain = createTerrain({ segments: quality.terrainSegments });
  const landforms = createLandforms({ textures, quality });
  const ocean = createOcean({
    radialRings: quality.oceanRings,
    angularSegs: quality.oceanAngular,
    heightMapSize: quality.heightMapSize,
  });
  const props = createProps({ textures });

  scene.add(sky.group, terrain.mesh, landforms.group, ocean.mesh, props.group);

  // ---- HDR Post-Processing Pipeline (Bloom + Cinematic Grade + ACES OutputPass) ----
  const postProcessing = createPostProcessing(renderer, scene, camera, quality);

  // ---- Application State ----
  let currentHours = DEFAULT_START_HOUR;
  let isCyclePlaying = true;
  let elapsedTime = 0;
  let lastFrameMs = performance.now();
  const celestialState = createCelestialStateBuffer();

  // Lightweight rolling FPS tracker (zero per-frame allocation)
  let fpsFrameCount = 0;
  let fpsWindowStart = performance.now();
  let measuredFps = 60;

  // ---- Audio Engine ----
  let hud = null;
  const soundEngine = createSoundEngine((audioState) => {
    if (hud) hud.updateAudioUI(audioState);
  });

  // Unlock Web Audio safely on first user gesture:
  // - Uses click / touchend / keydown (iOS Safari compatible)
  // - Skips direct #audio-btn clicks and KeyM (handled exclusively by toggleMute to prevent races)
  // - Only unbinds after AudioContext is confirmed 'running' (or user explicitly muted)
  let gestureListenersAttached = false;

  function removeGestureListeners() {
    if (!gestureListenersAttached) return;
    gestureListenersAttached = false;
    window.removeEventListener('click', unlockOnGesture);
    window.removeEventListener('touchend', unlockOnGesture);
    window.removeEventListener('keydown', unlockOnGesture);
  }

  async function unlockOnGesture(ev) {
    if (ev.type === 'keydown' && ev.code === 'KeyM') return;
    if (ev.target && ev.target.closest && ev.target.closest('#audio-btn')) return;

    const state = await soundEngine.handleFirstUserGesture();
    if (!state.supported || state.contextState === 'running' || state.userExplicitlyMuted) {
      removeGestureListeners();
    }
  }

  if (soundEngine.supported) {
    gestureListenersAttached = true;
    window.addEventListener('click', unlockOnGesture, { passive: true });
    window.addEventListener('touchend', unlockOnGesture, { passive: true });
    window.addEventListener('keydown', unlockOnGesture, { passive: true });
  }

  // ---- Camera Rig ----
  const cameraRig = createCameraRig(camera, renderer.domElement, (preset, idx) => {
    if (hud) hud.updateCameraUI(preset, idx);
  });

  // ---- HUD ----
  hud = createHud({
    onSelectCamera: (index) => cameraRig.transitionTo(index),
    onResetCamera: () => cameraRig.resetCurrent(),
    onTogglePlay: () => {
      isCyclePlaying = !isCyclePlaying;
      computeCelestialState(currentHours, celestialState);
      hud.updateTimeUI(celestialState, isCyclePlaying);
    },
    onSetTime: (hours) => {
      currentHours = normalizeHours(hours);
      computeCelestialState(currentHours, celestialState);
      hud.updateTimeUI(celestialState, isCyclePlaying);
      soundEngine.updateAtmosphere(celestialState.dayFactor);
    },
    onToggleAudio: () => {
      soundEngine.toggleMute().then((st) => {
        if (st.contextState === 'running' || st.userExplicitlyMuted) {
          removeGestureListeners();
        }
      });
    },
    onSetVolume: (vol) => {
      soundEngine.setVolume(vol);
    },
  });

  // Sync initial HUD state
  computeCelestialState(currentHours, celestialState);
  hud.updateCameraUI(cameraRig.getActivePreset(), cameraRig.getActiveIndex());
  hud.updateTimeUI(celestialState, isCyclePlaying);
  hud.updateAudioUI(soundEngine.getState());

  // ---- Atmosphere & Lighting Application ----
  function applyCelestialLighting(cel) {
    const p = cel.palette;

    const dir = cel.useMoonShadow ? cel.moonDir : cel.sunDir;
    const dist = 112;
    keyLight.position.set(dir[0] * dist, Math.max(dir[1] * dist, 14), dir[2] * dist);

    if (cel.useMoonShadow) {
      keyLight.color.setRGB(p.moonLight[0], p.moonLight[1], p.moonLight[2], THREE.SRGBColorSpace);
      keyLight.intensity = cel.moonLightIntensity * 1.55;
    } else {
      keyLight.color.setRGB(p.sunLight[0], p.sunLight[1], p.sunLight[2], THREE.SRGBColorSpace);
      keyLight.intensity = cel.sunLightIntensity * 1.18;
    }

    // Opposite-side sky/horizon bounce rim light sculpts rock strata & shaded cliff faces
    rimLight.position.set(-dir[0] * 76, 36, -dir[2] * 76);
    rimLight.color.setRGB(p.hemiSky[0], p.hemiSky[1], p.hemiSky[2], THREE.SRGBColorSpace);
    rimLight.intensity = 0.28 + cel.dayFactor * 0.26 + cel.sunsetFactor * 0.24;

    hemiLight.color.setRGB(p.hemiSky[0], p.hemiSky[1], p.hemiSky[2], THREE.SRGBColorSpace);
    hemiLight.groundColor.setRGB(p.hemiGround[0], p.hemiGround[1], p.hemiGround[2], THREE.SRGBColorSpace);
    hemiLight.intensity = cel.hemiIntensity * 0.88;

    fog.color.setRGB(p.fog[0], p.fog[1], p.fog[2], THREE.SRGBColorSpace);
    fog.density = cel.fogDensity * 0.94;

    if (environments) {
      environments.update(scene, cel);
    }

    renderer.toneMappingExposure = 1.08 + cel.sunsetFactor * 0.06 + cel.nightFactor * 0.14;
  }

  // ---- Resize & Visibility Handling (cancels rAF in background tabs to save CPU/GPU) ----
  function applyRendererSize(dprScale = adaptiveQuality.getState().dprScale) {
    const w = window.innerWidth;
    const h = Math.max(window.innerHeight, 1);
    const aspect = w / h;
    camera.aspect = aspect;
    cameraRig.setAspect(aspect);
    camera.updateProjectionMatrix();
    activeDpr = computeEffectiveDpr(window.devicePixelRatio || 1, quality, dprScale);
    renderer.setPixelRatio(activeDpr);
    renderer.setSize(w, h, false);
    postProcessing.setSize(w, h, activeDpr);
  }

  function handleResize() {
    applyRendererSize();
  }
  window.addEventListener('resize', handleResize);

  let rafId = 0;
  let lastHudMinute = -1;
  let lastAudioSyncSec = 0;

  function animate(nowMs) {
    if (document.hidden) {
      rafId = 0;
      return;
    }
    rafId = requestAnimationFrame(animate);

    const dt = Math.min((nowMs - lastFrameMs) / 1000, 0.05);
    lastFrameMs = nowMs;
    elapsedTime += dt;

    if (isCyclePlaying) {
      currentHours = normalizeHours(currentHours + dt * DEFAULT_CYCLE_SPEED);
    }

    computeCelestialState(currentHours, celestialState);
    applyCelestialLighting(celestialState);

    sky.update(elapsedTime, dt, celestialState);
    terrain.update(elapsedTime, celestialState);
    landforms.update(elapsedTime, celestialState);
    ocean.update(elapsedTime, celestialState);
    props.update(elapsedTime, celestialState);
    cameraRig.update(dt, elapsedTime);

    if (celestialState.minuteBucket !== lastHudMinute) {
      lastHudMinute = celestialState.minuteBucket;
      hud.updateTimeUI(celestialState, isCyclePlaying);
    }

    if (elapsedTime - lastAudioSyncSec > 0.75) {
      lastAudioSyncSec = elapsedTime;
      soundEngine.updateAtmosphere(celestialState.dayFactor);
    }

    postProcessing.render(elapsedTime, celestialState);

    fpsFrameCount += 1;
    const fpsElapsed = nowMs - fpsWindowStart;
    if (fpsElapsed >= 500) {
      measuredFps = Math.round((fpsFrameCount * 1000) / fpsElapsed);
      fpsFrameCount = 0;
      fpsWindowStart = nowMs;

      const decision = adaptiveQuality.evaluate(measuredFps);
      if (decision.changed) {
        postProcessing.setBloomEnabled(decision.bloomActive);
        applyRendererSize(decision.dprScale);
      }
    }
  }

  function startRenderLoop() {
    if (rafId === 0 && !document.hidden) {
      lastFrameMs = performance.now();
      fpsWindowStart = lastFrameMs;
      fpsFrameCount = 0;
      rafId = requestAnimationFrame(animate);
    }
  }

  function stopRenderLoop() {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function handleVisibilityChange() {
    if (document.hidden) {
      stopRenderLoop();
    } else {
      startRenderLoop();
    }
  }
  document.addEventListener('visibilitychange', handleVisibilityChange);

  // Expose lightweight runtime inspection hook for QA & automated verification
  window.__TIDEISLE__ = {
    getFps: () => measuredFps,
    getHours: () => currentHours,
    setHours: (h) => {
      currentHours = normalizeHours(h);
      computeCelestialState(currentHours, celestialState);
      hud.updateTimeUI(celestialState, isCyclePlaying);
      soundEngine.updateAtmosphere(celestialState.dayFactor);
    },
    setPlaying: (playing) => {
      isCyclePlaying = Boolean(playing);
      computeCelestialState(currentHours, celestialState);
      hud.updateTimeUI(celestialState, isCyclePlaying);
    },
    selectCamera: (idx, immediate = false) => cameraRig.transitionTo(idx, immediate),
    getActiveCamera: () => cameraRig.getActivePreset(),
    getPresets: () => CAMERA_PRESETS,
    getAudioState: () => soundEngine.getState(),
    toggleAudio: () => soundEngine.toggleMute(),
    getHudDebugState: () => hud.getDebugState(),
    getQualityInfo: () => ({
      tier: quality.tier,
      dpr: activeDpr,
      terrainSegments: quality.terrainSegments,
      shadowMapSize: quality.shadowMapSize,
      postProcessing: postProcessing.enabled,
      bloom: postProcessing.bloomEnabled,
    }),
    getRenderStats: () => {
      let pointLights = 0;
      scene.traverse((obj) => {
        if (obj.isPointLight) pointLights += 1;
      });
      return {
        calls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
        pointLights,
        fov: Number(camera.fov.toFixed(1)),
      };
    },
  };

  startRenderLoop();

  // Clean disposal on page unload
  window.addEventListener('beforeunload', () => {
    stopRenderLoop();
    removeGestureListeners();
    window.removeEventListener('resize', handleResize);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    hud.dispose();
    cameraRig.dispose();
    soundEngine.dispose();
    postProcessing.dispose();
    sky.dispose();
    terrain.dispose();
    landforms.dispose();
    ocean.dispose();
    props.dispose();
    if (environments) environments.dispose();
    textures.dispose();
    renderer.dispose();
  });
}

initApp();
