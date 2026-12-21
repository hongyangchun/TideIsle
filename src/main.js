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
import { TIDE_CONFIG, createTideStateBuffer, getTideExtrema, getTideState } from './data/tide.js';
import { createWindStateBuffer, getWindState } from './data/wind.js';
import { LANDMARKS } from './data/islandMath.js';
import { computeProximityPan } from './data/audioParams.js';
import { createReflectionGovernor, getReflectionConfig, REFLECTION_RAY_MARCH_STEPS } from './data/reflection.js';
import { createCloudShadowGovernor, getCloudShadowConfig } from './data/cloudShadow.js';
import {
  computeEffectiveDpr,
  computeRenderPixelRatio,
  createAdaptiveQualityController,
  detectQualityTier,
  getQualityConfig,
} from './data/quality.js';
import {
  createProceduralEnvironments,
  createProceduralTextureLibrary,
  getSharedCloudNoiseTexture,
} from './scene/createProceduralTextures.js';
import { createTerrain } from './scene/createTerrain.js';
import { createLandforms } from './scene/createLandforms.js';
import { createOcean } from './scene/createOcean.js';
import { createSky } from './scene/createSky.js';
import { createProps } from './scene/createProps.js';
import { createPostProcessing } from './scene/createPostProcessing.js';
import { createCameraRig } from './scene/createCameraRig.js';
import {
  bindPlanarReflection,
  createCubeReflection,
  createPlanarReflection,
  registerStaticReflectionLayers,
} from './scene/createReflections.js';
import { createShadowSystem } from './scene/createShadowSystem.js';
import { createCloudShadows } from './scene/createCloudShadows.js';
import { CSM_CASCADE_RANGES, computeCascadeBreaks, getShadowQualityConfig } from './data/shadow.js';
import { createSoundEngine } from './audio/soundEngine.js';
import { createHud } from './ui/hud.js';
import { createRain } from './scene/createRain.js';
import {
  classifyPointerGesture,
  getRainDensity,
  getRainLighting,
  getSeason,
  parseStoryOptions,
  pickStoryHotspot,
  screenRadiusForWorldRadius,
} from './data/storyMode.js';

function initApp() {
  const initStartMs = performance.now();
  const canvas = document.getElementById('scene-canvas');
  if (!canvas) return;

  // ---- Quality Tier Detection & Adaptive Scaling ----
  // QA/debug override: ?quality=high|medium|low pins a tier for A/B captures.
  const qualityOverride = new URLSearchParams(window.location.search).get('quality');
  const detectedTier = detectQualityTier({
    width: window.innerWidth,
    height: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio || 1,
    isTouch: 'ontouchstart' in window || navigator.maxTouchPoints > 0,
    userAgent: navigator.userAgent || '',
    hardwareConcurrency: navigator.hardwareConcurrency || 8,
  });
  const initialTier = ['high', 'medium', 'low'].includes(qualityOverride) ? qualityOverride : detectedTier;
  const quality = getQualityConfig(initialTier);
  // QA override: ?dof=0 pins the close-up depth-of-field off for same-build A/B captures.
  // Runtime override is also exposed on __TIDEISLE__.setDofOverride for evidence shots.
  let dofOverride = new URLSearchParams(window.location.search).get('dof') === '0' ? false : null;
  // F6 story modes are default OFF; URL config (?season=autumn&festival=1&rain=1)
  // only enables them for the opt-in easter-egg captures.
  const storyOptions = parseStoryOptions(window.location.search, quality.tier);
  let activeSeason = storyOptions.season;
  let rainEnabled = storyOptions.rain;
  const seasonTintColor = new THREE.Color(1, 1, 1);
  function refreshSeasonTint() {
    const tint = getSeason(activeSeason).tint;
    seasonTintColor.setRGB(tint[0], tint[1], tint[2]);
  }
  refreshSeasonTint();
  const adaptiveQuality = createAdaptiveQualityController(quality);
  const baseResScale = quality.defaultResolutionScale ?? 1.0;
  const cappedDpr = computeEffectiveDpr(window.devicePixelRatio || 1, quality, 1.0);
  let activeDpr = computeRenderPixelRatio(window.devicePixelRatio || 1, quality, baseResScale, 1.0);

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
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.info.autoReset = false;

  // ---- Scene & Fog ----
  const scene = new THREE.Scene();
  const fog = new THREE.FogExp2('#9fa3a1', 0.00145);
  scene.fog = fog;

  // ---- Camera ----
  const camera = new THREE.PerspectiveCamera(
    45,
    window.innerWidth / Math.max(window.innerHeight, 1),
    0.5,
    1200,
  );

  // ---- Natural Key-Dominant Coastal Lighting + Pre-baked PMREM IBL ----
  const keyLight = new THREE.DirectionalLight('#fff2e0', 2.6);
  // Shadow rig (legacy single map or CSM cascades) is configured by createShadowSystem
  // once the world is built, so the map budget can follow the quality tier.
  keyLight.castShadow = false;
  scene.add(keyLight);

  // Faint atmospheric sky bounce (heavily attenuated from legacy studio rimLight to preserve shadow volume)
  const rimLight = new THREE.DirectionalLight('#7a9ec2', 0.1);
  rimLight.position.set(-65, 32, -55);
  scene.add(rimLight);

  const hemiLight = new THREE.HemisphereLight('#7fa4c8', '#2c3024', 0.36);
  scene.add(hemiLight);

  // ---- Procedural Textures, IBL Environments & World Modules ----
  const textures = createProceduralTextureLibrary({ renderer, quality });
  const environments = quality.enableEnvMap ? createProceduralEnvironments(renderer) : null;

  const sky = createSky();
  const terrain = createTerrain({ segments: quality.terrainSegments, textures });
  const landforms = createLandforms({ textures, quality });
  const ocean = createOcean({
    radialRings: quality.oceanRings,
    angularSegs: quality.oceanAngular,
    heightMapSize: quality.heightMapSize,
    cascadeBreaks: computeCascadeBreaks(
      CSM_CASCADE_RANGES[quality.tier] || CSM_CASCADE_RANGES.high,
      getShadowQualityConfig(quality.tier).maxFar,
    ),
    shadowFar: getShadowQualityConfig(quality.tier).maxFar,
  });
  const beamModeOverride = new URLSearchParams(window.location.search).get('beam');
  const props = createProps({ textures, quality, beamMode: beamModeOverride, storyModes: storyOptions });

  scene.add(sky.group, terrain.mesh, landforms.group, ocean.mesh, props.group);
  sky.setRainFactor(rainEnabled ? 1 : 0);

  // F6 optional rain shower (High 1500 / Medium 800 / Low off), one draw call.
  // Built at tier density but hidden unless ?rain=1 (or a QA toggle) enables it.
  const rain = createRain({ density: getRainDensity(quality.tier) });
  rain.setEnabled(rainEnabled);
  scene.add(rain.group);

  // ---- 海面 B 批: realtime cube + planar water reflections (P1-02) ----
  let reflectionConfig = getReflectionConfig(quality.tier);
  const reflectionGovernor = createReflectionGovernor(reflectionConfig);
  const cubeReflection = createCubeReflection({
    renderer,
    scene,
    camera,
    size: reflectionConfig.cubeSize || 8,
    updateIntervalFrames: reflectionConfig.updateIntervalFrames,
  });
  const planarTide = createPlanarReflection({
    renderer,
    scene,
    camera,
    width: window.innerWidth,
    height: Math.max(window.innerHeight, 1),
    scale: reflectionConfig.planarScale,
    updateIntervalFrames: reflectionConfig.planarUpdateIntervalFrames,
  });
  const planarPlunge = createPlanarReflection({
    renderer,
    scene,
    camera,
    width: window.innerWidth,
    height: Math.max(window.innerHeight, 1),
    scale: reflectionConfig.planarScale,
    updateIntervalFrames: reflectionConfig.planarUpdateIntervalFrames,
  });

  // Static reflection layer: sky, terrain, static architecture/landforms.
  // Sea, particles, transparent overlays and the ecology layer stay off it.
  const architectureGroup = props.group.getObjectByName('TideIsleArchitecture');
  const reflectionLayerCount = registerStaticReflectionLayers(
    [sky.group, terrain.mesh, landforms.group, architectureGroup].filter(Boolean),
  );
  registerStaticReflectionLayers([keyLight, rimLight, hemiLight]);

  const tidePoolSurfaces = (landforms.reflectionSurfaces || []).filter((s) => s.kind === 'tidePool');
  const plungePoolSurfaces = (landforms.reflectionSurfaces || []).filter((s) => s.kind === 'plungePool');

  function applyReflectionConfig(nextConfig) {
    reflectionConfig = nextConfig;
    cubeReflection.setSize(nextConfig.cubeSize || 0);
    cubeReflection.setUpdateInterval(nextConfig.updateIntervalFrames);
    const hasCube =
      nextConfig.mode === 'realtime' && nextConfig.cubeSize > 0 && nextConfig.updateIntervalFrames > 0;
    ocean.setReflection({
      cubeTexture: cubeReflection.texture,
      hasCube,
      cubeMipBias: nextConfig.cubeMipBias,
      cubeBlend: 0.9,
      usePmrem: nextConfig.mode === 'pmrem',
      pmremBlend: 0.55,
      pmremRoughness: nextConfig.pmremRoughness,
      pmremLevels: nextConfig.pmremLevels,
      islandShadowStrength: 1.0,
    });
    for (const planar of [planarTide, planarPlunge]) {
      planar.setScale(nextConfig.planarEnabled ? nextConfig.planarScale : 0);
      planar.setUpdateInterval(nextConfig.planarUpdateIntervalFrames);
    }
    bindPlanarReflection(tidePoolSurfaces, planarTide, 0.85);
    bindPlanarReflection(plungePoolSurfaces, planarPlunge, 0.7);
  }
  applyReflectionConfig(reflectionConfig);
  // Provide a PMREM texture up front so the CubeUV sampling chunk always has
  // valid size defines, even when the High tier never samples it.
  if (environments) {
    ocean.setReflection({ pmremTexture: environments.getTextures().day });
  }
  let reflectionFrame = 0;
  let lastPmremTexture = null;

  // ---- HDR Post-Processing Pipeline (Bloom + Photographic Grade + ACES OutputPass) ----
  const postProcessing = createPostProcessing(renderer, scene, camera, quality);

  // ---- Shadow rig: CSM cascades + PCSS on High, 2 cascades on Medium, legacy 1024 on Low ----
  const shadowParams = new URLSearchParams(window.location.search);
  const shadowModeOverride = shadowParams.get('shadow');
  const shadowSystem = createShadowSystem({
    renderer,
    scene,
    camera,
    quality,
    keyLight,
    rimLight,
    requestedMode: shadowModeOverride === 'legacy' ? 'legacy' : null,
    pcssEnabled: shadowParams.get('pcss') !== '0',
  });
  registerStaticReflectionLayers(shadowSystem.getLights());

  // ---- F2c cloud shadows: project the shared M2-3 cloud sheet onto ground/buildings ----
  // Patches existing lit materials only (no extra pass, no extra light). High refreshes
  // every frame, Medium every other frame, Low is off; ?cloudshadow=0|1 forces an A/B.
  const cloudShadowParam = new URLSearchParams(window.location.search).get('cloudshadow');
  const cloudShadows = createCloudShadows({
    roots: [terrain.mesh, landforms.group, architectureGroup].filter(Boolean),
    quality,
    cloudTexture: getSharedCloudNoiseTexture(),
    enabled: cloudShadowParam === '0' ? false : cloudShadowParam === '1' ? true : null,
  });
  const cloudShadowGovernor = createCloudShadowGovernor(getCloudShadowConfig(quality.tier));
  const skyCloudState = sky.getCloudState();
  const initDurationMs = Number((performance.now() - initStartMs).toFixed(1));

  // ---- Application State ----
  let currentHours = DEFAULT_START_HOUR;
  let isCyclePlaying = true;
  let elapsedTime = 0;
  let lastFrameMs = performance.now();
  const celestialState = createCelestialStateBuffer();
  // M2-5: tide shares the same virtual-hours clock as the day/night cycle
  const tideState = createTideStateBuffer();
  const windState = createWindStateBuffer();

  // Lightweight rolling FPS & frame-time percentile tracker (zero per-frame allocation)
  let fpsFrameCount = 0;
  let fpsWindowStart = performance.now();
  let measuredFps = 60;
  const frameHistory = new Float32Array(300);
  let frameHistoryIdx = 0;
  let frameHistoryCount = 0;
  let lastFullFrameCalls = 0;
  let lastFullFrameTriangles = 0;

  // ---- Audio Engine (M2-5 3-layer procedural soundscape) ----
  let hud = null;
  const soundEngine = createSoundEngine((audioState) => {
    if (hud) hud.updateAudioUI(audioState);
  });
  // Reused per-update input object (zero allocation in steady state)
  const soundMixInput = {
    dayFactor: 0.65,
    tideLevel: 0,
    windStrength: 1,
    windGust: 0.4,
    waterfallDistance: 60,
    waterfallPan: 0,
  };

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
    onSelectCamera: (index) => {
      hud.setScopeActive(false);
      cameraRig.transitionTo(index);
    },
    onResetCamera: () => {
      hud.setScopeActive(false);
      cameraRig.resetCurrent();
    },
    onMatchCameraTime: () => {
      const preset = CAMERA_PRESETS[cameraRig.getActiveIndex()];
      if (!preset || !Number.isFinite(preset.recommendedHour)) return;
      isCyclePlaying = false;
      currentHours = normalizeHours(preset.recommendedHour);
      computeCelestialState(currentHours, celestialState);
      getTideState(currentHours, TIDE_CONFIG, tideState);
      hud.updateTimeUI(celestialState, isCyclePlaying);
      hud.updateTideUI(tideState);
      syncSoundscape();
    },
    onTogglePlay: () => {
      isCyclePlaying = !isCyclePlaying;
      computeCelestialState(currentHours, celestialState);
      getTideState(currentHours, TIDE_CONFIG, tideState);
      hud.updateTimeUI(celestialState, isCyclePlaying);
      hud.updateTideUI(tideState);
    },
    onSetTime: (hours) => {
      currentHours = normalizeHours(hours);
      computeCelestialState(currentHours, celestialState);
      getTideState(currentHours, TIDE_CONFIG, tideState);
      hud.updateTimeUI(celestialState, isCyclePlaying);
      hud.updateTideUI(tideState);
      syncSoundscape();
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
  getTideState(currentHours, TIDE_CONFIG, tideState);
  hud.updateCameraUI(cameraRig.getActivePreset(), cameraRig.getActiveIndex());
  hud.updateTimeUI(celestialState, isCyclePlaying);
  hud.updateTideUI(tideState);
  hud.updateAudioUI(soundEngine.getState());

  // ---- F6 story hotspots: tap = press/release < 6 px, touch targets >= 44 px ----
  // Picking happens in screen space against projected world spheres, so no
  // extra raycast geometry and no extra draw calls are needed. OrbitControls
  // keeps receiving every event; only a recognised tap activates a hotspot.
  const storyHotspots = props.story ? props.story.hotspots : [];
  const pointerDownState = { x: 0, y: 0, t: 0, active: false, touch: false };
  const pointerPoint = { x: 0, y: 0 };
  const pickProject = new THREE.Vector3();
  const hotspotCandidates = storyHotspots.map((h) => ({
    id: h.id,
    x: 0,
    y: 0,
    radiusPx: 0,
    priority: h.priority || 0,
    enabled: false,
  }));
  let hoverCursor = '';

  function pickHotspotAt(clientX, clientY, isTouch) {
    const w = window.innerWidth;
    const h = Math.max(window.innerHeight, 1);
    for (let i = 0; i < storyHotspots.length; i += 1) {
      const hotspot = storyHotspots[i];
      const candidate = hotspotCandidates[i];
      pickProject.copy(hotspot.center).project(camera);
      const visible = pickProject.z > -1 && pickProject.z < 1;
      candidate.enabled = visible;
      if (!visible) continue;
      candidate.x = (pickProject.x * 0.5 + 0.5) * w;
      candidate.y = (-pickProject.y * 0.5 + 0.5) * h;
      const distance = camera.position.distanceTo(hotspot.center);
      candidate.radiusPx = screenRadiusForWorldRadius(hotspot.radius, distance, camera.fov, h);
    }
    pointerPoint.x = clientX;
    pointerPoint.y = clientY;
    return pickStoryHotspot(hotspotCandidates, pointerPoint, { isTouch });
  }

  function activateStoryHotspot(hit) {
    const spec = storyHotspots.find((s) => s.id === hit.id);
    if (!spec) return;
    if (spec.kind === 'telescope') {
      if (spec.view && cameraRig.enterTelescope({ eye: spec.view.eye, target: spec.view.target, fov: 18 })) {
        hud.setScopeActive(true);
      }
      return;
    }
    const result = props.story.activateHotspot(spec.id);
    if (result && result.kind === 'lamp') {
      soundEngine.playUiClick(result.lampLit ? 'on' : 'off');
    }
  }

  function handleStoryPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (cameraRig.isTelescopeLocked()) {
      cameraRig.exitTelescope('tap');
      hud.setScopeActive(false);
      pointerDownState.active = false;
      return;
    }
    pointerDownState.x = e.clientX;
    pointerDownState.y = e.clientY;
    pointerDownState.t = performance.now();
    pointerDownState.touch = e.pointerType === 'touch' || e.pointerType === 'pen';
    pointerDownState.active = true;
  }

  function handleStoryPointerUp(e) {
    if (!pointerDownState.active) return;
    pointerDownState.active = false;
    if (
      classifyPointerGesture(
        { x: pointerDownState.x, y: pointerDownState.y, t: pointerDownState.t },
        { x: e.clientX, y: e.clientY, t: performance.now() },
      ) !== 'tap'
    ) {
      return;
    }
    const hit = pickHotspotAt(e.clientX, e.clientY, pointerDownState.touch);
    if (hit) activateStoryHotspot(hit);
  }

  function handleStoryPointerMove(e) {
    if (e.pointerType === 'touch' || e.pointerType === 'pen' || e.buttons !== 0) {
      if (hoverCursor) {
        hoverCursor = '';
        renderer.domElement.style.cursor = '';
      }
      return;
    }
    const hit = pickHotspotAt(e.clientX, e.clientY, false);
    const next = hit ? 'pointer' : '';
    if (next !== hoverCursor) {
      hoverCursor = next;
      renderer.domElement.style.cursor = next;
    }
  }

  function handleStoryPointerCancel() {
    pointerDownState.active = false;
  }

  function handleStoryKeyDown(e) {
    if (e.key === 'Escape' && cameraRig.isTelescopeLocked()) {
      cameraRig.exitTelescope('escape');
      hud.setScopeActive(false);
    }
  }

  renderer.domElement.addEventListener('pointerdown', handleStoryPointerDown);
  renderer.domElement.addEventListener('pointerup', handleStoryPointerUp);
  renderer.domElement.addEventListener('pointermove', handleStoryPointerMove);
  renderer.domElement.addEventListener('pointercancel', handleStoryPointerCancel);
  window.addEventListener('keydown', handleStoryKeyDown);

  // Push day/night, tide, shared wind field and waterfall distance/pan to the soundscape.
  function syncSoundscape() {
    getWindState(elapsedTime, celestialState.dayFactor, windState);
    soundMixInput.dayFactor = celestialState.dayFactor;
    soundMixInput.tideLevel = tideState.level;
    soundMixInput.windStrength = windState.strength;
    soundMixInput.windGust = windState.gust;
    const wfx = LANDMARKS.plungePool.x;
    const wfz = LANDMARKS.plungePool.z - 2.0;
    const dx = wfx - camera.position.x;
    const dy = 8.0 - camera.position.y;
    const dz = wfz - camera.position.z;
    const planar = Math.hypot(dx, dz);
    soundMixInput.waterfallDistance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const e = camera.matrixWorld.elements;
    soundMixInput.waterfallPan = computeProximityPan(dx, dz, e[0], e[2], planar);
    soundEngine.updateSoundscape(soundMixInput);
  }

  // ---- Atmosphere & Lighting Application ----
  function applyCelestialLighting(cel) {
    const p = cel.palette;

    const dir = cel.useMoonShadow ? cel.moonDir : cel.sunDir;
    const dist = 112;
    keyLight.position.set(dir[0] * dist, Math.max(dir[1] * dist, 14), dir[2] * dist);

    if (cel.useMoonShadow) {
      keyLight.color.setRGB(p.moonLight[0], p.moonLight[1], p.moonLight[2], THREE.SRGBColorSpace);
      keyLight.intensity = cel.moonLightIntensity * 0.92;
    } else {
      keyLight.color.setRGB(p.sunLight[0], p.sunLight[1], p.sunLight[2], THREE.SRGBColorSpace);
      keyLight.intensity = cel.sunLightIntensity * 1.15;
    }

    // Minimal indirect sky-fill opposite the sun (attenuated ~80% vs legacy studio rim light)
    rimLight.position.set(-dir[0] * 76, 36, -dir[2] * 76);
    rimLight.color.setRGB(p.hemiSky[0], p.hemiSky[1], p.hemiSky[2], THREE.SRGBColorSpace);
    rimLight.intensity = 0.05 + cel.dayFactor * 0.05 + cel.sunsetFactor * 0.03;

    hemiLight.color.setRGB(p.hemiSky[0], p.hemiSky[1], p.hemiSky[2], THREE.SRGBColorSpace);
    hemiLight.groundColor.setRGB(p.hemiGround[0], p.hemiGround[1], p.hemiGround[2], THREE.SRGBColorSpace);
    hemiLight.intensity = cel.hemiIntensity * 0.85;

    fog.color.setRGB(p.fog[0], p.fog[1], p.fog[2], THREE.SRGBColorSpace);
    fog.density = cel.fogDensity;

    // F6 default-off mood layers: palette multiply only (no texture / PMREM rebuild).
    if (activeSeason !== 'none') {
      keyLight.color.multiply(seasonTintColor);
      hemiLight.color.multiply(seasonTintColor);
      fog.color.multiply(seasonTintColor);
    }
    if (rainEnabled) {
      const rainLight = getRainLighting();
      keyLight.intensity *= rainLight.sunScale;
      hemiLight.intensity *= rainLight.hemiScale;
      fog.density *= rainLight.fogScale;
    }

    if (environments) {
      environments.update(scene, cel);
      if (reflectionConfig.mode === 'pmrem') {
        const envTex = environments.getActiveTexture();
        if (envTex && envTex !== lastPmremTexture) {
          lastPmremTexture = envTex;
          ocean.setReflection({ pmremTexture: envTex });
        }
      }
    }

    // Photographic exposure calibration: day ~1.00, golden ~1.03, blue hour/night ~0.98 (no night boost!)
    renderer.toneMappingExposure = 1.0 + cel.sunsetFactor * 0.03 - cel.nightFactor * 0.02;
  }

  // ---- Resize & Visibility Handling (cancels rAF in background tabs to save CPU/GPU) ----
  function applyRendererSize(dprScale = adaptiveQuality.getState().dprScale) {
    const w = window.innerWidth;
    const h = Math.max(window.innerHeight, 1);
    const aspect = w / h;
    camera.aspect = aspect;
    cameraRig.setAspect(aspect);
    camera.updateProjectionMatrix();
    activeDpr = computeRenderPixelRatio(window.devicePixelRatio || 1, quality, baseResScale, dprScale);
    renderer.setPixelRatio(activeDpr);
    renderer.setSize(w, h, false);
    postProcessing.setSize(w, h, activeDpr);
    planarTide.resize(w, h, reflectionConfig.planarEnabled ? reflectionConfig.planarScale : 0);
    planarPlunge.resize(w, h, reflectionConfig.planarEnabled ? reflectionConfig.planarScale : 0);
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

    const rawDeltaMs = nowMs - lastFrameMs;
    const dt = Math.min(rawDeltaMs / 1000, 0.05);
    lastFrameMs = nowMs;
    elapsedTime += dt;

    if (rawDeltaMs > 0.5 && rawDeltaMs < 250) {
      frameHistory[frameHistoryIdx] = rawDeltaMs;
      frameHistoryIdx = (frameHistoryIdx + 1) % frameHistory.length;
      if (frameHistoryCount < frameHistory.length) frameHistoryCount += 1;
    }

    if (isCyclePlaying) {
      currentHours = normalizeHours(currentHours + dt * DEFAULT_CYCLE_SPEED);
    }

    computeCelestialState(currentHours, celestialState);
    getTideState(currentHours, TIDE_CONFIG, tideState);
    applyCelestialLighting(celestialState);

    sky.update(elapsedTime, dt, celestialState);
    // F2c: cloud shadows ride the same drift offsets as the sky cloud sheet.
    cloudShadows.update({
      sunDir: celestialState.sunDir,
      dayFactor: celestialState.dayFactor,
      cloudOffset: skyCloudState.offset,
      coverage: skyCloudState.coverage,
    });
    terrain.update(elapsedTime, celestialState, tideState.level);
    landforms.update(elapsedTime, celestialState, tideState.level);
    ocean.update(elapsedTime, celestialState, tideState.level);
    props.update(elapsedTime, celestialState, tideState.level);
    rain.update(elapsedTime, camera);
    cameraRig.update(dt, elapsedTime);
    postProcessing.setDof(dofOverride === false ? null : cameraRig.getDofState());
    shadowSystem.update();

    if (celestialState.minuteBucket !== lastHudMinute) {
      lastHudMinute = celestialState.minuteBucket;
      hud.updateTimeUI(celestialState, isCyclePlaying);
      hud.updateTideUI(tideState);
    }

    if (elapsedTime - lastAudioSyncSec > 0.2) {
      lastAudioSyncSec = elapsedTime;
      syncSoundscape();
    }

    // 海面 B 批 reflections: cube on its frame cadence, planar mirrors on theirs.
    const reflectionFrameIndex = reflectionFrame;
    reflectionFrame += 1;
    cubeReflection.update(reflectionFrameIndex, tideState.level + 1.8);
    if (reflectionConfig.planarEnabled) {
      const tideY = tidePoolSurfaces.length ? tidePoolSurfaces[0].mesh.position.y : 0;
      planarTide.update(tideY, reflectionFrameIndex);
      const plungeY = plungePoolSurfaces.length ? plungePoolSurfaces[0].mesh.position.y : 0;
      planarPlunge.update(plungeY, reflectionFrameIndex);
    }

    renderer.info.reset();
    postProcessing.render(elapsedTime, celestialState);
    lastFullFrameCalls = renderer.info.render.calls;
    lastFullFrameTriangles = renderer.info.render.triangles;

    fpsFrameCount += 1;
    const fpsElapsed = nowMs - fpsWindowStart;
    if (fpsElapsed >= 500) {
      measuredFps = Math.round((fpsFrameCount * 1000) / fpsElapsed);
      fpsFrameCount = 0;
      fpsWindowStart = nowMs;

      // Degradation order: reflections first (plan order ③), then cloud shadows,
      // only then the legacy DPR/bloom controller.
      const reflectionDecision = reflectionGovernor.evaluate(measuredFps);
      let cloudDecision = null;
      if (reflectionGovernor.isExhausted() || cloudShadowGovernor.getLevel() > 0) {
        cloudDecision = cloudShadowGovernor.evaluate(measuredFps);
      }
      const decision = adaptiveQuality.evaluate(measuredFps);
      if (reflectionDecision.changed) {
        applyReflectionConfig(reflectionDecision.config);
      } else if (cloudDecision && cloudDecision.changed) {
        cloudShadows.setDegradationLevel(cloudDecision.level);
      } else if (decision.changed) {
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
  window.__TIDEISLE_DEBUG__ = { scene, renderer, camera, keyLight, postProcessing, shadowSystem };
  window.__TIDEISLE__ = {
    getFps: () => measuredFps,
    getHours: () => currentHours,
    setHours: (h) => {
      currentHours = normalizeHours(h);
      computeCelestialState(currentHours, celestialState);
      getTideState(currentHours, TIDE_CONFIG, tideState);
      hud.updateTimeUI(celestialState, isCyclePlaying);
      hud.updateTideUI(tideState);
      syncSoundscape();
    },
    setPlaying: (playing) => {
      isCyclePlaying = Boolean(playing);
      computeCelestialState(currentHours, celestialState);
      getTideState(currentHours, TIDE_CONFIG, tideState);
      hud.updateTimeUI(celestialState, isCyclePlaying);
      hud.updateTideUI(tideState);
    },
    selectCamera: (idx, immediate = false) => cameraRig.transitionTo(idx, immediate),
    getActiveCamera: () => cameraRig.getActivePreset(),
    getPresets: () => CAMERA_PRESETS,
    getAudioState: () => soundEngine.getState(),
    toggleAudio: () => soundEngine.toggleMute(),
    getTideState: () => ({
      hours: tideState.hours,
      level: Number(tideState.level.toFixed(4)),
      normalized: Number(tideState.normalized.toFixed(4)),
      phase: Number(tideState.phase.toFixed(4)),
      rate: Number(tideState.rate.toFixed(4)),
      rising: tideState.rising,
      falling: tideState.falling,
      state: tideState.state,
    }),
    getTideExtrema: () => getTideExtrema(TIDE_CONFIG),
    getTideConfig: () => ({ ...TIDE_CONFIG }),
    getWindState: () => ({
      angle: Number(windState.angle.toFixed(4)),
      strength: Number(windState.strength.toFixed(4)),
      gust: Number(windState.gust.toFixed(4)),
    }),
    getHudDebugState: () => hud.getDebugState(),
    setInspectView: ({ position, target, fov = 45 } = {}) => {
      if (!position || !target) return false;
      cameraRig.setFreeView(position, target, fov);
      return true;
    },
    getQualityInfo: () => ({
      tier: quality.tier,
      dpr: Number(activeDpr.toFixed(3)),
      deviceDpr: window.devicePixelRatio || 1,
      cappedDpr: Number(cappedDpr.toFixed(3)),
      resolutionScale: Number((baseResScale * adaptiveQuality.getState().dprScale).toFixed(3)),
      defaultResolutionScale: baseResScale,
      adaptiveDprScale: adaptiveQuality.getState().dprScale,
      drawingBuffer: `${canvas.width}x${canvas.height}`,
      terrainSegments: quality.terrainSegments,
      shadowMapSize: quality.shadowMapSize,
      textureSize: quality.textureSize,
      postProcessing: postProcessing.enabled,
      bloom: postProcessing.bloomEnabled,
      reflection: {
        mode: reflectionConfig.mode,
        cubeSize: cubeReflection.size,
        cubeUpdateInterval: cubeReflection.updateInterval,
        cubeEnabled: cubeReflection.enabled,
        planarScale: planarTide.scale,
        planarEnabled: planarTide.enabled,
        degradationLevel: reflectionGovernor.getLevel(),
        layerObjects: reflectionLayerCount,
      },
      initDurationMs,
      forge: textures.getForgeStatus ? textures.getForgeStatus() : null,
    }),
    getShadowState: () => shadowSystem.getState(),
    getCloudShadowState: () => cloudShadows.getState(),
    // F7 close-up DoF / viewfinder idle HUD inspection hooks.
    getDofState: () => ({ ...postProcessing.getDofState(), preset: cameraRig.getActivePreset().id, override: dofOverride }),
    setDofOverride: (flag) => {
      dofOverride = flag === null ? null : Boolean(flag);
      return dofOverride;
    },
    setHudIdle: (idle) => hud.setIdle(Boolean(idle)),
    // F5 living ambience: perched-gull anchors, migration gate, moon phase and meteor event.
    getLife2State: () => ({
      ...props.getLifeState(),
      moonPhase: Number(celestialState.moonPhase.toFixed(4)),
      moonIllumination: Number(celestialState.moonIllumination.toFixed(4)),
      meteor: sky.getMeteorState(),
    }),
    setCloudShadowDebug: (opts = {}) => cloudShadows.setDebug(opts),
    // F6 story / easter-egg QA hooks (all modes are default OFF).
    getStoryState: () => ({
      ...(props.story ? props.story.getState() : {}),
      season: activeSeason,
      rain: rainEnabled,
      rainCount: rain.getState().count,
      rainVisible: rain.getState().visible,
      telescope: cameraRig.getTelescopeState(),
      hotspots: storyHotspots.map((h) => {
        pickProject.copy(h.center).project(camera);
        return {
          id: h.id,
          label: h.label,
          kind: h.kind,
          worldRadius: h.radius,
          screen: [
            Math.round((pickProject.x * 0.5 + 0.5) * window.innerWidth),
            Math.round((-pickProject.y * 0.5 + 0.5) * window.innerHeight),
          ],
        };
      }),
    }),
    setStoryLamp: (lit) => {
      if (props.story) props.story.setLampLit(lit);
      return props.story ? props.story.isLampLit() : false;
    },
    toggleStoryLamp: () => {
      const res = props.story ? props.story.activateHotspot('lighthouse-lamp') : null;
      if (res) soundEngine.playUiClick(res.lampLit ? 'on' : 'off');
      return res;
    },
    setFestivalEnabled: (on) => (props.story ? props.story.setFestivalEnabled(on) : false),
    setSeason: (id) => {
      activeSeason = getSeason(id).id;
      refreshSeasonTint();
      return activeSeason;
    },
    setRainEnabled: (on) => {
      rainEnabled = Boolean(on) && rain.getState().count > 0;
      rain.setEnabled(rainEnabled);
      sky.setRainFactor(rainEnabled ? 1 : 0);
      return rainEnabled;
    },
    setScopeView: (on) => {
      if (on) {
        const spec = storyHotspots.find((s) => s.kind === 'telescope');
        if (!spec || !spec.view) return false;
        const entered = cameraRig.enterTelescope({ eye: spec.view.eye, target: spec.view.target, fov: 18 });
        hud.setScopeActive(entered);
        return entered;
      }
      cameraRig.exitTelescope('api');
      hud.setScopeActive(false);
      return true;
    },
    activateHotspot: (id) => {
      activateStoryHotspot({ id });
      return id;
    },
    pickStoryHotspotAt: (x, y, isTouch = false) => {
      const hit = pickHotspotAt(x, y, isTouch);
      return hit ? hit.id : null;
    },
    resetPerfMetrics: () => {
      frameHistoryIdx = 0;
      frameHistoryCount = 0;
      fpsFrameCount = 0;
      fpsWindowStart = performance.now();
      measuredFps = 0;
    },
    // Capture/automation affordance: restarts the render loop if the visibility gate
    // stopped it (e.g. occluded automation window). No-op while the loop is running.
    startRenderLoop: () => {
      startRenderLoop();
    },
    getPerfMetrics: () => {
      if (frameHistoryCount === 0) {
        return { samples: 0, avgFps: measuredFps, p95Ms: 0, onePercentLowFps: measuredFps, initDurationMs };
      }
      const arr = Array.from(frameHistory.subarray(0, frameHistoryCount)).sort((a, b) => a - b);
      const sum = arr.reduce((a, b) => a + b, 0);
      const avgMs = sum / arr.length;
      const p95Ms = arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.95))];
      const p99Ms = arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.99))];
      return {
        samples: arr.length,
        avgFps: Number((1000 / Math.max(avgMs, 0.1)).toFixed(1)),
        p95Ms: Number(p95Ms.toFixed(2)),
        onePercentLowFps: Number((1000 / Math.max(p99Ms, 0.1)).toFixed(1)),
        initDurationMs,
      };
    },
    getRenderStats: () => {
      let pointLights = 0;
      scene.traverse((obj) => {
        if (obj.isPointLight) pointLights += 1;
      });
      return {
        calls: lastFullFrameCalls || renderer.info.render.calls,
        triangles: lastFullFrameTriangles || renderer.info.render.triangles,
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
        pointLights,
        fov: Number(camera.fov.toFixed(1)),
        drawingBufferWidth: canvas.width,
        drawingBufferHeight: canvas.height,
        cssWidth: window.innerWidth,
        cssHeight: window.innerHeight,
      };
    },
    // Reflection QA: toggle individual reflection sources to isolate visual/perf cost.
    setReflectionDebug: ({ cube = null, pmrem = null, planar = null, islandShadow = null, passes = null, debugCube = null } = {}) => {
      if (cube !== null) ocean.setReflection({ hasCube: Boolean(cube) });
      if (pmrem !== null) ocean.setReflection({ usePmrem: Boolean(pmrem) });
      if (islandShadow !== null) ocean.setReflection({ islandShadowStrength: islandShadow ? 1 : 0 });
      if (debugCube !== null) ocean.setReflection({ debugCube: Boolean(debugCube) });
      if (planar !== null) {
        bindPlanarReflection(tidePoolSurfaces, planarTide, planar ? 0.85 : 0);
        bindPlanarReflection(plungePoolSurfaces, planarPlunge, planar ? 0.7 : 0);
      }
      if (passes !== null) {
        cubeReflection.setUpdateInterval(passes ? reflectionConfig.updateIntervalFrames : 0);
        const planarInterval = passes ? reflectionConfig.planarUpdateIntervalFrames : 0;
        planarTide.setUpdateInterval(planarInterval);
        planarPlunge.setUpdateInterval(planarInterval);
      }
      return {
        cube: ocean.uniforms.uHasCubeReflection.value > 0.5,
        pmrem: ocean.uniforms.uUsePmrem.value > 0.5,
        planar: Boolean(planarTide.enabled && planar),
        islandShadow: ocean.uniforms.uIslandShadowStrength.value > 0,
        cubePassInterval: cubeReflection.updateInterval,
        planarPassInterval: planarTide.updateInterval,
      };
    },
    // Reflection QA: current tier config, cube pass cost and planar target sizes.
    getReflectionState: () => ({
      mode: reflectionConfig.mode,
      cubeSize: cubeReflection.size,
      cubeUpdateInterval: cubeReflection.updateInterval,
      cubeEnabled: cubeReflection.enabled,
      cubeLastStats: cubeReflection.lastStats,
      cubeLastUpdateFrame: cubeReflection.lastUpdateFrame,
      planarTide: { ...planarTide.size, enabled: planarTide.enabled, scale: planarTide.scale },
      planarPlunge: { ...planarPlunge.size, enabled: planarPlunge.enabled, scale: planarPlunge.scale },
      degradationLevel: reflectionGovernor.getLevel(),
      layerObjects: reflectionLayerCount,
      rayMarchSteps: REFLECTION_RAY_MARCH_STEPS,
    }),
  };

  startRenderLoop();

  // Clean disposal on page unload
  window.addEventListener('beforeunload', () => {
    stopRenderLoop();
    removeGestureListeners();
    window.removeEventListener('resize', handleResize);
    window.removeEventListener('keydown', handleStoryKeyDown);
    renderer.domElement.removeEventListener('pointerdown', handleStoryPointerDown);
    renderer.domElement.removeEventListener('pointerup', handleStoryPointerUp);
    renderer.domElement.removeEventListener('pointermove', handleStoryPointerMove);
    renderer.domElement.removeEventListener('pointercancel', handleStoryPointerCancel);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    hud.dispose();
    cameraRig.dispose();
    soundEngine.dispose();
    postProcessing.dispose();
    sky.dispose();
    terrain.dispose();
    landforms.dispose();
    ocean.dispose();
    rain.dispose();
    props.dispose();
    cubeReflection.dispose();
    planarTide.dispose();
    planarPlunge.dispose();
    shadowSystem.dispose();
    cloudShadows.dispose();
    if (environments) environments.dispose();
    textures.dispose();
    renderer.dispose();
  });
}

initApp();
