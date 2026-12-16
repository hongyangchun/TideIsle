/**
 * Pure cinematic camera presets, portrait aspect compensation, and transition helpers for TideIsle.
 * Contains 6 distinct viewpoints showcasing the miniature diorama island, sculpted lighthouse,
 * coastal fishing village, sea arch & waterfall, high ridge overlook, and starlit campfire cove.
 */

import { clamp } from './islandMath.js';

export const CAMERA_PRESETS = Object.freeze([
  {
    id: 'bay-panorama',
    index: 1,
    name: '海湾全景',
    en: 'Bay Diorama',
    description: '俯瞰微缩潮屿全貌：双峰飞瀑、溪桥渔村、栈桥渔舟、海蚀拱门与悬崖灯塔',
    position: [-44.0, 30.0, 66.0],
    target: [2.5, 5.6, 6.5],
    fov: 43,
    driftAmp: [0.9, 0.35, 0.7],
    driftSpeed: 0.17,
  },
  {
    id: 'fishing-village',
    index: 2,
    name: '渔村栈桥',
    en: 'Village & Pier',
    description: '掠过泊岸渔舟与灯串栈桥，细赏船屋、木拱溪桥、渔村炊烟与远崖灯塔',
    position: [-40.5, 13.8, 52.5],
    target: [-4.8, 6.2, 16.5],
    fov: 47,
    driftAmp: [0.42, 0.18, 0.34],
    driftSpeed: 0.22,
  },
  {
    id: 'cliff-lighthouse',
    index: 3,
    name: '悬崖灯塔',
    en: 'Cliff Lighthouse',
    description: '仰望东崖红白砖石灯塔、旋转透镜光束、守塔木屋炊烟与海蚀拱门',
    position: [57.5, 22.8, 37.5],
    target: [21.5, 16.5, 5.5],
    fov: 45,
    driftAmp: [0.62, 0.3, 0.52],
    driftSpeed: 0.19,
  },
  {
    id: 'arch-waterfall',
    index: 4,
    name: '拱门飞瀑',
    en: 'Arch & Cascade',
    description: '越过金沙嘴与垂藤海蚀拱门，清晰远眺山腰飞瀑、渔村木屋与悬崖灯塔',
    position: [19.8, 15.2, 58.0],
    target: [8.8, 11.4, 10.0],
    fov: 48,
    driftAmp: [0.46, 0.2, 0.36],
    driftSpeed: 0.23,
  },
  {
    id: 'summit-overlook',
    index: 5,
    name: '高崖俯瞰',
    en: 'Ridge Overlook',
    description: '高空鸟瞰深潭飞瀑、溪桥渔村、海蚀拱门、红白灯塔与无垠翡翠海天',
    position: [-24.5, 51.5, 33.5],
    target: [7.5, 13.0, 4.0],
    fov: 52,
    driftAmp: [0.78, 0.28, 0.6],
    driftSpeed: 0.16,
  },
  {
    id: 'moonlit-camp',
    index: 6,
    name: '星月营火',
    en: 'Starlit Camp',
    description: '越过吊锅营火与暖窗渔村灯串，共赏灯塔光束与月光流金海湾',
    position: [-3.2, 5.6, 36.2],
    target: [12.8, 9.6, 9.6],
    fov: 48,
    driftAmp: [0.34, 0.15, 0.28],
    driftSpeed: 0.21,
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
  const fov = clamp(preset.fov + narrow * 24, preset.fov, 62);
  const distanceScale = clamp(1.0 + narrow * 0.72, 1.0, 1.44);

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
 * Ensures camera position never clips below terrain or ocean surface during transitions or orbit.
 */
export function enforceCameraClearance(pos, getTerrainHeight, minTerrainClearance = 2.0, minSeaClearance = 1.6) {
  const [x, y, z] = pos;
  const terrainY = getTerrainHeight(x, z);
  const minY = Math.max(terrainY + minTerrainClearance, minSeaClearance);
  return [x, Math.max(y, minY), z];
}
