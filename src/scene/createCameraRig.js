import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  CAMERA_PRESETS,
  easeInOutCubic,
  enforceCameraClearance,
} from '../data/cameras.js';
import { clamp, getIslandHeight, lerp } from '../data/islandMath.js';

/**
 * Manages the 6 curated cinematic camera presets, smooth non-clipping transitions,
 * gentle idle drift, and optional OrbitControls free inspection.
 */
export function createCameraRig(camera, domElement, onPresetChange) {
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.065;
  controls.enablePan = false;
  controls.minDistance = 8;
  controls.maxDistance = 135;
  controls.maxPolarAngle = Math.PI * 0.485;
  controls.minPolarAngle = 0.14;

  let activeIndex = 0;
  let userInteracted = false;
  let isTransitioning = false;
  let transitionElapsed = 0;
  const transitionDuration = 1.35;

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

  function applyPresetImmediate(index) {
    const idx = clamp(index, 0, CAMERA_PRESETS.length - 1);
    const preset = CAMERA_PRESETS[idx];
    activeIndex = idx;
    userInteracted = false;
    isTransitioning = false;

    const safe = enforceCameraClearance(preset.position, getIslandHeight, 2.0, 1.6);
    basePos.set(safe[0], safe[1], safe[2]);
    baseTarget.set(preset.target[0], preset.target[1], preset.target[2]);

    camera.position.copy(basePos);
    camera.fov = preset.fov;
    camera.updateProjectionMatrix();
    controls.target.copy(baseTarget);
    controls.update();

    if (typeof onPresetChange === 'function') {
      onPresetChange(preset, idx);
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
    transitionElapsed = 0;

    startPos.copy(camera.position);
    startTarget.copy(controls.target);
    startFov = camera.fov;

    const safe = enforceCameraClearance(preset.position, getIslandHeight, 2.0, 1.6);
    endPos.set(safe[0], safe[1], safe[2]);
    endTarget.set(preset.target[0], preset.target[1], preset.target[2]);
    endFov = preset.fov;

    basePos.copy(endPos);
    baseTarget.copy(endTarget);

    if (typeof onPresetChange === 'function') {
      onPresetChange(preset, idx);
    }
  }

  function resetCurrent(immediate = false) {
    transitionTo(activeIndex, immediate);
  }

  function update(dt, elapsedTime) {
    if (isTransitioning) {
      transitionElapsed += dt;
      const rawT = clamp(transitionElapsed / transitionDuration, 0, 1);
      const t = easeInOutCubic(rawT);

      // Gentle upward arc during long camera flights so we soar gracefully over terrain ridges
      const chord = startPos.distanceTo(endPos);
      const arcLift = Math.sin(rawT * Math.PI) * Math.min(10, chord * 0.12);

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
    transitionTo,
    resetCurrent,
    update,
    getActiveIndex: () => activeIndex,
    getActivePreset: () => CAMERA_PRESETS[activeIndex],
    dispose: () => {
      controls.dispose();
    },
  };
}
