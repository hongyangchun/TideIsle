/**
 * Pure cinematic camera presets, portrait aspect compensation, and transition helpers for TideIsle.
 * Contains 6 distinct photographic viewpoints: low bay panorama, sea-level village pier,
 * clifftop lighthouse, sea arch & cascade, ridge overlook, and starlit campfire cove.
 *
 * F7 adds a lightweight close-up depth-of-field config (`dof`) to the near-subject
 * presets only (cam2 village pier, cam6 campfire, cam3 lighthouse optional) and a
 * short `idleCaption` for the viewfinder auto-fade HUD state. Panoramas never get
 * a tilt-shift style blur.
 */

import { clamp } from './islandMath.js';

/** CoC is authored at 1080p and scaled by the actual drawing-buffer height. */
export const DOF_REFERENCE_HEIGHT = 1080;

/** Quality tiers that may run close-up DoF (High only; Medium/Low are off). */
export const DOF_ENABLED_TIERS = Object.freeze(['high']);

export const CAMERA_PRESETS = Object.freeze([
  {
    id: 'bay-panorama',
    index: 1,
    name: '海湾全景',
    en: 'Bay Panorama',
    description: '低空掠过月牙湾：礁石棕榈压角，灯塔落于画面右三分之一',
    position: [-54.0, 16.0, 77.0],
    target: [3.0, 6.0, 5.5],
    fov: 40,
    lensMm: 32,
    recommendedHour: 16.83,
    driftAmp: [0.63, 0.25, 0.49],
    driftSpeed: 0.17,
    dof: null,
    idleCaption: '海湾全景 · 月牙湾',
  },
  {
    id: 'fishing-village',
    index: 2,
    name: '渔村栈桥',
    en: 'Village & Pier',
    description: '船视高贴近泊岸渔舟与灯串栈桥，望渔村炊烟与远崖灯塔',
    position: [-36.0, 3.0, 49.0],
    target: [-4.5, 6.2, 15.2],
    fov: 38,
    lensMm: 35,
    recommendedHour: 17.83,
    driftAmp: [0.29, 0.13, 0.24],
    driftSpeed: 0.22,
    // Focus on the moored boats / pier head ~20 m out; f/2.8 close-up feel.
    dof: { focusDistance: 20, maxCocPx: 7 },
    idleCaption: '渔村栈桥 · 泊舟',
  },
  {
    id: 'cliff-lighthouse',
    index: 3,
    name: '悬崖灯塔',
    en: 'Cliff Lighthouse',
    description: '崖下仰望红白灯塔与旋转光束，守塔屋暖窗与浪花作前景',
    position: [68.0, 13.5, 52.0],
    target: [21.5, 18.0, 5.5],
    fov: 38,
    lensMm: 35,
    recommendedHour: 18.83,
    driftAmp: [0.43, 0.21, 0.36],
    driftSpeed: 0.19,
    // Optional third close-up: focus on the lighthouse shaft ~60 m away, gentler CoC.
    dof: { focusDistance: 60, maxCocPx: 5 },
    idleCaption: '悬崖灯塔 · 守夜人',
  },
  {
    id: 'arch-waterfall',
    index: 4,
    name: '拱门飞瀑',
    en: 'Arch & Cascade',
    description: '借垂藤海蚀拱门框景，远眺山腰飞瀑、村舍与湿沙浪花',
    position: [31.0, 4.2, 58.0],
    target: [10.5, 8.6, 11.0],
    fov: 42,
    lensMm: 29,
    recommendedHour: 15.67,
    driftAmp: [0.32, 0.14, 0.25],
    driftSpeed: 0.23,
    dof: null,
    idleCaption: '拱门飞瀑 · 垂藤',
  },
  {
    id: 'summit-overlook',
    index: 5,
    name: '高崖俯瞰',
    en: 'Ridge Overlook',
    description: '山脊草叶剪影之上俯瞰全岛，海天与晨雾各占大半',
    position: [-27.0, 25.0, 33.5],
    target: [10.5, 17.8, 3.5],
    fov: 40,
    lensMm: 32,
    recommendedHour: 6.67,
    driftAmp: [0.55, 0.2, 0.42],
    driftSpeed: 0.16,
    dof: null,
    idleCaption: '高崖俯瞰 · 晨雾',
  },
  {
    id: 'moonlit-camp',
    index: 6,
    name: '星月营火',
    en: 'Starlit Camp',
    description: '低机位越过吊锅营火与暖窗渔村，看灯塔光束与月光海面',
    position: [-10.0, 3.0, 48.0],
    target: [11.0, 8.2, 9.0],
    fov: 42,
    lensMm: 29,
    recommendedHour: 21.5,
    driftAmp: [0.24, 0.11, 0.2],
    driftSpeed: 0.21,
    // Campfire / warm windows foreground at ~24 m (within the planned 22-26 m band).
    dof: { focusDistance: 24, maxCocPx: 7 },
    idleCaption: '星月营火 · 暖窗',
  },
]);

export function easeInOutCubic(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function isValidVec3(v) {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

/**
 * Dynamically compensates vertical FOV and viewing distance on narrow portrait viewports (aspect < 1)
 * so core island landmarks (peaks, lighthouse, sea arch, village & boats) stay framed without clipping.
 */
export function computeResponsiveCameraParams(preset, aspect = 1.6) {
  const safeAspect = Number.isFinite(aspect) && aspect > 0.1 ? aspect : 1.6;
  if (safeAspect >= 1.0) {
    return {
      fov: preset.fov,
      distanceScale: 1.0,
      position: [...preset.position],
    };
  }

  const narrow = clamp(1.0 - safeAspect, 0, 0.65);
  const fov = clamp(preset.fov + narrow * 14, preset.fov, 62);
  const distanceScale = clamp(1.21 + narrow * 0.42, 1.21, 1.44);

  const tx = preset.target[0];
  const ty = preset.target[1];
  const tz = preset.target[2];
  const dx = preset.position[0] - tx;
  const dy = preset.position[1] - ty;
  const dz = preset.position[2] - tz;

  return {
    fov,
    distanceScale,
    position: [
      tx + dx * distanceScale,
      ty + dy * distanceScale,
      tz + dz * distanceScale,
    ],
  };
}

/**
 * Validates preset integrity for unit tests and runtime safety.
 */
export function validateCameraPresets(presets = CAMERA_PRESETS) {
  const errors = [];
  if (!Array.isArray(presets) || presets.length !== 6) {
    errors.push(`Expected 6 camera presets, got ${Array.isArray(presets) ? presets.length : 'non-array'}`);
    return { valid: false, errors };
  }

  const ids = new Set();
  const names = new Set();
  const indices = new Set();

  for (const preset of presets) {
    if (!preset.id || ids.has(preset.id)) {
      errors.push(`Duplicate or missing preset id: ${preset.id}`);
    }
    ids.add(preset.id);

    if (!preset.name || names.has(preset.name)) {
      errors.push(`Duplicate or missing preset name: ${preset.name}`);
    }
    names.add(preset.name);

    if (!Number.isInteger(preset.index) || preset.index < 1 || preset.index > 6 || indices.has(preset.index)) {
      errors.push(`Invalid or duplicate preset index: ${preset.index}`);
    }
    indices.add(preset.index);

    if (!isValidVec3(preset.position) || !isValidVec3(preset.target)) {
      errors.push(`Invalid position/target vector in preset: ${preset.id}`);
    } else {
      const dist = Math.hypot(
        preset.position[0] - preset.target[0],
        preset.position[1] - preset.target[1],
        preset.position[2] - preset.target[2],
      );
      if (dist < 4) {
        errors.push(`Camera position too close to target in preset: ${preset.id}`);
      }
    }

    if (typeof preset.fov !== 'number' || preset.fov < 25 || preset.fov > 85) {
      errors.push(`Invalid FOV in preset: ${preset.id}`);
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Formats a preset recommended hour (fractional 24h) as HH:MM for HUD hints.
 */
export function formatPresetHour(hours) {
  if (!Number.isFinite(hours)) return '--:--';
  const wrapped = ((hours % 24) + 24) % 24;
  const hh = Math.floor(wrapped);
  const mm = Math.round((wrapped - hh) * 60) % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * Ensures camera position never clips below terrain or ocean surface during transitions or orbit.
 */
export function enforceCameraClearance(pos, getTerrainHeight, minTerrainClearance = 2.0, minSeaClearance = 1.6) {
  const [x, y, z] = pos;
  const terrainY = getTerrainHeight(x, z);
  const minY = Math.max(terrainY + minTerrainClearance, minSeaClearance);
  return [x, Math.max(y, minY), z];
}

/**
 * Resolves the effective close-up DoF settings for a camera preset on a quality tier.
 * Medium/Low always disable DoF; panorama presets (dof: null) never blur.
 * Returns a plain object so it stays unit-testable without a renderer.
 */
export function resolveDofSettings(preset, tier = 'high') {
  const disabled = { enabled: false, focusDistance: 0, maxCocPx: 0 };
  if (!preset || !preset.dof) return disabled;
  if (!DOF_ENABLED_TIERS.includes(tier)) return disabled;
  const { focusDistance, maxCocPx } = preset.dof;
  if (!Number.isFinite(focusDistance) || focusDistance <= 0) return disabled;
  if (!Number.isFinite(maxCocPx) || maxCocPx <= 0) return disabled;
  return { enabled: true, focusDistance, maxCocPx };
}

/**
 * Scales the authored 1080p CoC cap to the actual drawing-buffer height.
 * Clamped to the 6-8 px @1080p design band for near-subject presets.
 */
export function computeDofCocPixels(maxCocPx, drawingBufferHeight, referenceHeight = DOF_REFERENCE_HEIGHT) {
  const safeHeight = Number.isFinite(drawingBufferHeight) && drawingBufferHeight > 0 ? drawingBufferHeight : referenceHeight;
  const safeCoc = Number.isFinite(maxCocPx) ? clamp(maxCocPx, 0, 8) : 0;
  return safeCoc * (safeHeight / referenceHeight);
}

/**
 * Validates the F7 DoF/idle-caption metadata: only near presets may blur, CoC stays
 * within the 6-8 px @1080p band for close-ups, and idle captions stay <=14 chars.
 */
export function validateDofPresets(presets = CAMERA_PRESETS) {
  const errors = [];
  for (const preset of presets) {
    if (preset.dof) {
      const { focusDistance, maxCocPx } = preset.dof;
      if (!['fishing-village', 'cliff-lighthouse', 'moonlit-camp'].includes(preset.id)) {
        errors.push(`DoF must not be enabled on panorama preset: ${preset.id}`);
      }
      if (!Number.isFinite(focusDistance) || focusDistance < 4 || focusDistance > 120) {
        errors.push(`Invalid DoF focus distance in ${preset.id}: ${focusDistance}`);
      }
      if (!Number.isFinite(maxCocPx) || maxCocPx <= 0 || maxCocPx > 8) {
        errors.push(`Invalid DoF CoC cap in ${preset.id}: ${maxCocPx}`);
      }
      if (preset.id !== 'cliff-lighthouse' && (maxCocPx < 6 || maxCocPx > 8)) {
        errors.push(`Close-up CoC must stay within 6-8 px @1080p in ${preset.id}: ${maxCocPx}`);
      }
    }
    if (typeof preset.idleCaption !== 'string' || preset.idleCaption.length === 0 || preset.idleCaption.length > 14) {
      errors.push(`Invalid idleCaption in ${preset.id}: ${preset.idleCaption}`);
    }
  }
  return { valid: errors.length === 0, errors };
}
