import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  CAMERA_PRESETS,
  computeResponsiveCameraParams,
  easeInOutCubic,
  enforceCameraClearance,
} from '../data/cameras.js';
import { TELESCOPE_PHASE, createTelescopeOverride } from '../data/storyMode.js';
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

  // ---- F6 telescope "eyepiece view" override -------------------------------
  // While locked, OrbitControls is disabled and the rig drives the camera on an
  // eased path to the scope eye position with a slow bounded sweep at FOV 18°.
  const telescope = createTelescopeOverride({ fov: 18, enterDuration: 1.2, exitDuration: 0.7 });
  const telescopeEye = new THREE.Vector3();
  const telescopeLook = new THREE.Vector3();
  const telescopeBaseDir = new THREE.Vector3();
  const telescopeSweep = { yaw: 0, pitch: 0 };
  const overStartPos = new THREE.Vector3();
  const overStartTarget = new THREE.Vector3();
  const exitStartPos = new THREE.Vector3();
  const exitStartTarget = new THREE.Vector3();
  const savedPos = new THREE.Vector3();
  const savedTarget = new THREE.Vector3();
  let telescopeBaseYaw = 0;
  let telescopeBasePitch = 0;
  let telescopeFov = 18;
  let telescopeSweepTime = 0;
  let telescopeLastPhase = TELESCOPE_PHASE.IDLE;
  let overStartFov = 45;
  let exitStartFov = 18;
  let savedFov = 45;
  let savedUserInteracted = false;

  function restoreAfterTelescope() {
    camera.position.copy(savedPos);
    camera.fov = savedFov;
    camera.updateProjectionMatrix();
    controls.target.copy(savedTarget);
    controls.enabled = true;
    userInteracted = savedUserInteracted;
    controls.update();
  }

  function cancelTelescope() {
    if (!telescope.isLockingControls()) return false;
    telescope.cancel();
    telescopeLastPhase = TELESCOPE_PHASE.IDLE;
    restoreAfterTelescope();
    return true;
  }

  function enterTelescope({ eye, target, fov = 18 } = {}) {
    if (!eye || !target || telescope.isLockingControls()) return false;
    savedPos.copy(camera.position);
    savedTarget.copy(controls.target);
    savedFov = camera.fov;
    savedUserInteracted = userInteracted;

    telescopeFov = fov;
    telescopeEye.set(eye[0], eye[1], eye[2]);
    telescopeBaseDir.set(target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]);
    const len = telescopeBaseDir.length() || 1;
    telescopeBaseDir.divideScalar(len);
    telescopeBaseYaw = Math.atan2(telescopeBaseDir.x, telescopeBaseDir.z);
    telescopeBasePitch = Math.asin(clamp(telescopeBaseDir.y, -1, 1));

    overStartPos.copy(camera.position);
    overStartTarget.copy(controls.target);
    overStartFov = camera.fov;
    telescopeSweepTime = 0;

    telescope.enter();
    telescopeLastPhase = TELESCOPE_PHASE.ENTERING;
    controls.enabled = false;
    isTransitioning = false;
    return true;
  }

  function exitTelescope(reason = 'user') {
    if (!telescope.isLockingControls() || telescope.getPhase() === TELESCOPE_PHASE.EXITING) return false;
    exitStartPos.copy(camera.position);
    exitStartTarget.copy(controls.target);
    exitStartFov = camera.fov;
    telescope.requestExit(reason);
    return true;
  }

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
    cancelTelescope();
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
    cancelTelescope();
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
    cancelTelescope();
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

  // F7 photographic state: close-up DoF only while the curated preset view is
  // settled (not during flights, manual orbit, telescope or free inspection).
  function getDofState() {
    if (telescope.isLockingControls() || inspectMode || isTransitioning || userInteracted) return null;
    const preset = CAMERA_PRESETS[activeIndex];
    if (!preset || !preset.dof) return null;
    return { enabled: true, focusDistance: preset.dof.focusDistance, maxCocPx: preset.dof.maxCocPx };
  }

  function update(dt, elapsedTime) {    // ---- F6 telescope override drives the camera exclusively while locked ----
    const scopeFrame = telescope.update(dt);
    if (scopeFrame.phase !== TELESCOPE_PHASE.IDLE) {
      if (scopeFrame.phase === TELESCOPE_PHASE.ENTERING) {
        const t = scopeFrame.progress;
        tmpPos.lerpVectors(overStartPos, telescopeEye, t);
        tmpTarget.lerpVectors(overStartTarget, telescopeLook.set(
          telescopeEye.x + telescopeBaseDir.x * 40,
          telescopeEye.y + telescopeBaseDir.y * 40,
          telescopeEye.z + telescopeBaseDir.z * 40,
        ), t);
        camera.position.copy(tmpPos);
        camera.fov = lerp(overStartFov, telescopeFov, t);
        camera.updateProjectionMatrix();
        controls.target.copy(tmpTarget);
        camera.lookAt(tmpTarget);
      } else if (scopeFrame.phase === TELESCOPE_PHASE.ACTIVE) {
        telescopeSweepTime += dt;
        telescope.getSweep(telescopeSweepTime, telescopeSweep);
        const yaw = telescopeBaseYaw + telescopeSweep.yaw;
        const pitch = clamp(telescopeBasePitch + telescopeSweep.pitch, -1.2, 1.2);
        const cp = Math.cos(pitch);
        telescopeLook.set(
          telescopeEye.x + Math.sin(yaw) * cp * 40,
          telescopeEye.y + Math.sin(pitch) * 40,
          telescopeEye.z + Math.cos(yaw) * cp * 40,
        );
        camera.position.copy(telescopeEye);
        camera.fov = telescopeFov;
        camera.updateProjectionMatrix();
        controls.target.copy(telescopeLook);
        camera.lookAt(telescopeLook);
      } else if (scopeFrame.phase === TELESCOPE_PHASE.EXITING) {
        const t = 1 - scopeFrame.progress;
        tmpPos.lerpVectors(exitStartPos, savedPos, t);
        tmpTarget.lerpVectors(exitStartTarget, savedTarget, t);
        camera.position.copy(tmpPos);
        camera.fov = lerp(exitStartFov, savedFov, t);
        camera.updateProjectionMatrix();
        controls.target.copy(tmpTarget);
        camera.lookAt(tmpTarget);
      }
      telescopeLastPhase = scopeFrame.phase;
      return;
    }
    if (telescopeLastPhase !== TELESCOPE_PHASE.IDLE) {
      telescopeLastPhase = TELESCOPE_PHASE.IDLE;
      restoreAfterTelescope();
      return;
    }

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
    // F6 eyepiece view: enter locks OrbitControls and eases to the scope eye,
    // exit eases back to the saved view; switching camera presets cancels it.
    enterTelescope,
    exitTelescope,
    cancelTelescope,
    isTelescopeLocked: () => telescope.isLockingControls(),
    getTelescopeState: () => ({
      phase: telescope.getPhase(),
      reason: telescope.getReason(),
      locked: telescope.isLockingControls(),
    }),
    getActiveIndex: () => activeIndex,
    getActivePreset: () => CAMERA_PRESETS[activeIndex],
    getDofState,
    dispose: () => {
      controls.dispose();
    },
  };
}
