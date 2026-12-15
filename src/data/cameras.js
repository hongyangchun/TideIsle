/**
 * Pure cinematic camera presets and transition interpolation helpers for TideIsle.
 * Contains 6 distinct viewpoints covering the entire island experience.
 */

import { clamp } from './islandMath.js';

export const CAMERA_PRESETS = Object.freeze([
  {
    id: 'bay-panorama',
    index: 1,
    name: '海湾全景',
    en: 'Bay Aerial Panorama',
    description: '高空俯瞰整座潮屿：翡翠海湾、栈桥、渔舟、椰林、主峰与悬崖灯塔尽收眼底',
    position: [-50, 29, 65],
    target: [1.5, 4.2, 5.5],
    fov: 45,
    driftAmp: [1.1, 0.45, 0.8],
    driftSpeed: 0.18,
  },
  {
    id: 'palm-beach',
    index: 2,
    name: '椰林沙滩',
    en: 'Palm Beach Low Angle',
    description: '漫步东侧金色白沙咀，沿浪花泡沫、翡翠浅湾与摇曳椰林望向栈桥与远峰',
    position: [21.5, 4.6, 37.5],
    target: [-8.5, 4.8, 14.5],
    fov: 48,
    driftAmp: [0.45, 0.2, 0.35],
    driftSpeed: 0.24,
  },
  {
    id: 'cliff-lighthouse',
    index: 3,
    name: '悬崖灯塔',
    en: 'Cliffside Lighthouse',
    description: '近距离仰望东岸礁岩岬角上的红白灯塔、守塔木屋、旋转光束与拍岸涌浪',
    position: [51, 20.5, 27],
    target: [23.5, 17.5, 3.0],
    fov: 45,
    driftAmp: [0.7, 0.35, 0.6],
    driftSpeed: 0.2,
  },
  {
    id: 'jetty-waves',
    index: 4,
    name: '栈桥掠浪',
    en: 'Jetty & Surfing Cove',
    description: '掠过碧绿海面与随波轻晃的渔舟，沿木栈桥回望岛屿山影与灯笼暖光',
    position: [-25.5, 3.6, 44.5],
    target: [-5.5, 6.0, 9.0],
    fov: 46,
    driftAmp: [0.5, 0.24, 0.4],
    driftSpeed: 0.26,
  },
  {
    id: 'summit-overlook',
    index: 5,
    name: '山顶俯瞰',
    en: 'Summit Overlook',
    description: '立于主峰高处广角俯瞰，将热带椰谷、红白灯塔、月牙海湾、栈桥与海天一线尽收眼底',
    position: [-15.5, 40.5, -18.5],
    target: [6.5, 17.5, 32.0],
    fov: 56,
    driftAmp: [0.85, 0.3, 0.65],
    driftSpeed: 0.16,
  },
  {
    id: 'moonlit-camp',
    index: 6,
    name: '星月营火',
    en: 'Starlit Camp & Cove',
    description: '越过暖光跃动的沙滩营火与椰林剪影，远眺灯塔光束、月光海面与漫天繁星',
    position: [-14.2, 5.2, 30.8],
    target: [12.0, 6.8, 19.5],
    fov: 50,
    driftAmp: [0.35, 0.16, 0.3],
    driftSpeed: 0.22,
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
