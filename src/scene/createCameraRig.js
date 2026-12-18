import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  CAMERA_PRESETS,
  computeResponsiveCameraParams,
  easeInOutCubic,
  enforceCameraClearance,
} from '../data/cameras.js';
import { clamp, getIslandHeight, lerp } from '../data/islandMath.js';

/**
 * Manages the 6 curated cinematic camera presets, smooth non-clipping transitions,
 * portrait-aspect FOV/distance compensation, gentle idle drift, and OrbitControls.
 */
export function createCameraRig(camera, domElement, onPresetChange) {
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.065;
  controls.enablePan = false;
  controls.minDistance = 8;
  controls.maxDistance = 165;
  controls.maxPolarAngle = Math.PI * 0.485;
  controls.minPolarAngle = 0.14;

  let activeIndex = 0;
  let currentAspect = camera.aspect || 1.6;
  let userInteracted = false;
  let isTransitioning = false;
  let inspectMode = false;
  let transitionElapsed = 0;
  const transitionDuration = 2.2;

  const startPos = new THREE.Vector3();
  const startTarget = new THREE.Vector3();
  let startFov = 45;

  const endPos = new THREE.Vector3();
  const endTarget = new THREE.Vector3();
  let endFov = 45;

  const basePos = new THREE.Vector3();
  const baseTarget = new THREE.Vector3();
  const tmpPos = new THREE.Vector3();
  const tmpTarget = new THREE.Vector3();
  const scratchArr = [0, 0, 0];

  controls.addEventListener('start', () => {
    userInteracted = true;
    isTransitioning = false;
  });

  function resolveResponsivePreset(preset) {
    const responsive = computeResponsiveCameraParams(preset, currentAspect);
    const safePos = enforceCameraClearance(responsive.position, getIslandHeight, 2.0, 1.6);
    return { safePos, fov: responsive.fov };
  }

  function applyPresetImmediate(index, emitChange = true) {
    const idx = clamp(index, 0, CAMERA_PRESETS.length - 1);
    const preset = CAMERA_PRESETS[idx];
    activeIndex = idx;
    userInteracted = false;
    isTransitioning = false;
    inspectMode = false;
    controls.minDistance = 8;
    controls.maxDistance = 165;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.minPolarAngle = 0.14;

    const { safePos, fov } = resolveResponsivePreset(preset);
    basePos.set(safePos[0], safePos[1], safePos[2]);
    baseTarget.set(preset.target[0], preset.target[1], preset.target[2]);

    camera.position.copy(basePos);
    camera.fov = fov;
    camera.updateProjectionMatrix();
    controls.target.copy(baseTarget);
    controls.update();

    if (emitChange && typeof onPresetChange === 'function') {
      onPresetChange(preset, idx);
    }
  }

  function setAspect(aspect) {
    if (!Number.isFinite(aspect) || aspect <= 0.1) return;
    currentAspect = aspect;
    const preset = CAMERA_PRESETS[activeIndex];
    const { safePos, fov } = resolveResponsivePreset(preset);

    basePos.set(safePos[0], safePos[1], safePos[2]);
    endPos.copy(basePos);
    endFov = fov;

    if (!userInteracted && !isTransitioning) {
      camera.position.copy(basePos);
      camera.fov = fov;
      camera.updateProjectionMatrix();
      controls.target.copy(baseTarget);
      controls.update();
    } else if (userInteracted) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }

  function transitionTo(index, immediate = false) {
    const idx = clamp(index, 0, CAMERA_PRESETS.length - 1);
    if (immediate) {
      applyPresetImmediate(idx);
      return;
    }

    const preset = CAMERA_PRESETS[idx];
    activeIndex = idx;
    userInteracted = false;
    isTransitioning = true;
    inspectMode = false;
    controls.minDistance = 8;
    controls.maxDistance = 165;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.minPolarAngle = 0.14;
    transitionElapsed = 0;

    startPos.copy(camera.position);
    startTarget.copy(controls.target);
    startFov = camera.fov;

    const { safePos, fov } = resolveResponsivePreset(preset);
    endPos.set(safePos[0], safePos[1], safePos[2]);
    endTarget.set(preset.target[0], preset.target[1], preset.target[2]);
    endFov = fov;

    basePos.copy(endPos);
    baseTarget.copy(endTarget);

    if (typeof onPresetChange === 'function') {
      onPresetChange(preset, idx);
    }
  }

  function resetCurrent(immediate = false) {
    transitionTo(activeIndex, immediate);
  }

  // QA / inspection hook: place camera at an explicit viewpoint (evidence screenshots & geometry checks)
  function setFreeView(position, target, fov = 45) {
    inspectMode = true;
    userInteracted = true;
    isTransitioning = false;
    controls.minDistance = 0.8;
    controls.maxDistance = 400;
    // Free inspection views may look up at the sky (QA captures of moon/meteors/
    // migration); the cinematic horizon clamp is restored when a preset is applied.
    controls.maxPolarAngle = Math.PI * 0.98;
    controls.minPolarAngle = 0.02;
    camera.position.set(position[0], position[1], position[2]);
    camera.fov = fov;
    camera.updateProjectionMatrix();
    controls.target.set(target[0], target[1], target[2]);
    baseTarget.set(target[0], target[1], target[2]);
    controls.update();
    camera.lookAt(controls.target);
  }

  function update(dt, elapsedTime) {
    if (isTransitioning) {
      transitionElapsed += dt;
      const rawT = clamp(transitionElapsed / transitionDuration, 0, 1);
      const t = easeInOutCubic(rawT);

      // Gentle upward arc during long camera flights so we soar gracefully over terrain ridges
      const chord = startPos.distanceTo(endPos);
      const arcLift = Math.sin(rawT * Math.PI) * Math.min(4, chord * 0.05);

      tmpPos.lerpVectors(startPos, endPos, t);
      tmpPos.y += arcLift;

      scratchArr[0] = tmpPos.x;
      scratchArr[1] = tmpPos.y;
      scratchArr[2] = tmpPos.z;
      const safe = enforceCameraClearance(scratchArr, getIslandHeight, 2.2, 1.8);
      camera.position.set(safe[0], safe[1], safe[2]);

      tmpTarget.lerpVectors(startTarget, endTarget, t);
      controls.target.copy(tmpTarget);

      camera.fov = lerp(startFov, endFov, t);
      camera.updateProjectionMatrix();
      camera.lookAt(controls.target);

      if (rawT >= 1) {
        isTransitioning = false;
        controls.update();
      }
      return;
    }

    if (!userInteracted) {
      // Subtle atmospheric drift keeping static viewpoints cinematic
      const preset = CAMERA_PRESETS[activeIndex];
      const sp = preset.driftSpeed;
      const dx = Math.sin(elapsedTime * sp) * preset.driftAmp[0];
      const dy = Math.sin(elapsedTime * sp * 1.35 + 0.7) * preset.driftAmp[1];
      const dz = Math.cos(elapsedTime * sp * 0.85) * preset.driftAmp[2];

      scratchArr[0] = basePos.x + dx;
      scratchArr[1] = basePos.y + dy;
      scratchArr[2] = basePos.z + dz;
      const safe = enforceCameraClearance(scratchArr, getIslandHeight, 2.0, 1.6);

      camera.position.set(safe[0], safe[1], safe[2]);
      controls.target.copy(baseTarget);
      camera.lookAt(controls.target);
    } else {
      controls.update();
      // Keep manual orbit camera safely above terrain & ocean surface
      scratchArr[0] = camera.position.x;
      scratchArr[1] = camera.position.y;
      scratchArr[2] = camera.position.z;
      const safe = enforceCameraClearance(scratchArr, getIslandHeight, 2.0, 1.5);
      if (camera.position.y < safe[1]) {
        camera.position.y = safe[1];
      }
    }
  }

  // Initialize on Preset 1 immediately
  applyPresetImmediate(0);

  return {
    controls,
    setAspect,
    transitionTo,
    resetCurrent,
    setFreeView,
    update,
    getActiveIndex: () => activeIndex,
    getActivePreset: () => CAMERA_PRESETS[activeIndex],
    dispose: () => {
      controls.dispose();
    },
  };
}
