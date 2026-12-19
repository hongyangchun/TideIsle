/**
 * F2c: ground/building cloud shadows from the shared M2-3 cloud sheet.
 *
 * Instead of a second render pass or a shadow-mapping trick, this patches the
 * existing lit materials' shaders: the fragment shader reconstructs the world
 * position, projects it up onto the cloud sheet along the sun direction and
 * samples the very same procedural cloud noise texture (and density field) the
 * sky dome draws with. The result scales the direct-light contributions fully
 * and the sky/IBL fill only partially, so CSM cascades, PCF/PCSS penumbrae, IBL
 * and the volumetric beam all keep working unchanged.
 *
 * Drift offsets are fed from createSky's cloud state, so the shadow pattern
 * moves exactly with the clouds overhead. High refreshes the uniforms every
 * frame, Medium every other frame, Low does not patch at all.
 */
import * as THREE from 'three';
import { CLOUD_DENSITY_GLSL } from './atmosphereSky.js';
import {
  CLOUD_SHADOW_PROJECTION,
  applyCloudShadowDegradation,
  computeCloudShadowFade,
  coverageToShadowStrength,
  getCloudShadowConfig,
  shouldUpdateCloudShadow,
} from '../data/cloudShadow.js';

/**
 * Fragment-shader chunk shared by every patched material. Samples the cloud
 * density at the sun-projected world position and returns a visibility factor
 * in [0, 1] for the direct sun.
 */
export const CLOUD_SHADOW_GLSL = /* glsl */ `
  uniform sampler2D uCloudShadowTex;
  uniform vec2 uCloudShadowOffset;
  uniform vec3 uCloudShadowSunDir;
  uniform float uCloudShadowCoverage;
  uniform float uCloudShadowStrength;
  uniform vec2 uCloudShadowParams; // x: uv scale, y: cloud-sheet height

  ${CLOUD_DENSITY_GLSL}

  float cloudShadowVisibility(vec3 worldPos) {
    vec3 sun = uCloudShadowSunDir;
    float elev = max(sun.y, 0.045);
    float travel = (uCloudShadowParams.y - worldPos.y) / elev;
    vec2 uv = (worldPos.xz + sun.xz * travel) * uCloudShadowParams.x + uCloudShadowOffset;
    float density = cloudSheetDensity(uv, uCloudShadowTex, uCloudShadowCoverage);
    // Contrast curve: dense cores reach full attenuation while edges stay soft,
    // so the footprint reads as distinct drifting patches instead of a veil.
    return 1.0 - smoothstep(0.08, 0.55, density) * uCloudShadowStrength;
  }
`;

const VERTEX_HEAD = 'varying vec3 vCloudShadowWorldPos;';

const VERTEX_WORLD_POS = /* glsl */ `
  {
    vec4 cloudShadowWorld = vec4( transformed, 1.0 );
    #ifdef USE_BATCHING
      cloudShadowWorld = batchingMatrix * cloudShadowWorld;
    #endif
    #ifdef USE_INSTANCING
      cloudShadowWorld = instanceMatrix * cloudShadowWorld;
    #endif
    vCloudShadowWorldPos = ( modelMatrix * cloudShadowWorld ).xyz;
  }
`;

const FRAGMENT_APPLY = /* glsl */ `
  {
    float cloudShadowVis = cloudShadowVisibility( vCloudShadowWorldPos );
    reflectedLight.directDiffuse *= cloudShadowVis;
    reflectedLight.directSpecular *= cloudShadowVis;
    // Clouds also thin the sky/IBL fill beneath them, but far less than the sun.
    reflectedLight.indirectDiffuse *= mix( 1.0, cloudShadowVis, 0.38 );
    reflectedLight.indirectSpecular *= mix( 1.0, cloudShadowVis, 0.26 );
  }
`;

/** Same lit-material filter the shadow system uses. */
function isLitMaterial(material) {
  if (!material || material.isShaderMaterial) return false;
  return Boolean(
    material.isMeshStandardMaterial ||
      material.isMeshPhysicalMaterial ||
      material.isMeshLambertMaterial ||
      material.isMeshPhongMaterial,
  );
}

/**
 * Injects the cloud-shadow sampling into one lit material. Chains onto any
 * existing onBeforeCompile (terrain, wind, CSM/PCSS ...) and folds the previous
 * hook into the program cache key so program reuse stays correct.
 * Returns true when the material was patched.
 */
export function injectCloudShadow(material, uniforms) {
  if (!isLitMaterial(material) || material.userData.cloudShadowInjected) return false;
  material.userData.cloudShadowInjected = true;

  const previousHook = material.onBeforeCompile;
  const previousCacheKey = material.customProgramCacheKey;
  const previousHookSource = previousHook ? previousHook.toString() : '';
  material.userData.cloudShadowPreviousHook = previousHook;
  material.userData.cloudShadowPreviousCacheKey = previousCacheKey;
  const hasOwnCacheKey = Boolean(
    previousCacheKey && previousCacheKey !== THREE.Material.prototype.customProgramCacheKey,
  );

  material.onBeforeCompile = function onBeforeCompile(shader, renderer) {
    if (previousHook) previousHook.call(this, shader, renderer);
    for (const key of Object.keys(uniforms)) shader.uniforms[key] = uniforms[key];

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VERTEX_WORLD_POS}`);

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\n${CLOUD_SHADOW_GLSL}\nvarying vec3 vCloudShadowWorldPos;`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>\n${FRAGMENT_APPLY}`,
      );
  };

  material.customProgramCacheKey = function customProgramCacheKey() {
    const base = hasOwnCacheKey ? previousCacheKey.call(this) : previousHookSource;
    return `${base}|cloudshadow:1`;
  };
  material.needsUpdate = true;
  return true;
}

/**
 * Creates the cloud-shadow controller. When the tier disables the feature (or
 * `enabled: false` is forced for an A/B baseline) nothing is patched at all, so
 * the "off" measurement carries zero shader cost.
 */
export function createCloudShadows({
  roots = [],
  quality = { tier: 'high' },
  cloudTexture = null,
  enabled = null,
} = {}) {
  const baseConfig = getCloudShadowConfig(quality.tier);
  const requested = enabled === null ? baseConfig.enabled : Boolean(enabled);

  const uniforms = {
    uCloudShadowTex: { value: cloudTexture },
    uCloudShadowOffset: { value: new THREE.Vector2(0, 0) },
    uCloudShadowSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uCloudShadowCoverage: { value: 0.44 },
    uCloudShadowStrength: { value: 0 },
    uCloudShadowParams: {
      value: new THREE.Vector2(CLOUD_SHADOW_PROJECTION.uvScale, CLOUD_SHADOW_PROJECTION.height),
    },
  };

  const patchedEntries = [];
  if (requested) {
    const seen = new Set();
    for (const root of roots) {
      if (!root || typeof root.traverse !== 'function') continue;
      root.traverse((object) => {
        if (!(object.isMesh || object.isInstancedMesh || object.isSkinnedMesh)) return;
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
          if (!material || seen.has(material)) continue;
          seen.add(material);
          if (!injectCloudShadow(material, uniforms)) continue;
          patchedEntries.push({ material });
        }
      });
    }
  }

  let intervalFrames = baseConfig.updateIntervalFrames;
  let degradationLevel = 0;
  let degradationEnabled = baseConfig.enabled;
  let strengthScale = 1;
  let frame = 0;
  let updates = 0;
  let lastStrength = 0;
  let lastFade = 0;

  function update({ sunDir = null, dayFactor = 1, cloudOffset = null, coverage = 0.44 } = {}) {
    if (patchedEntries.length === 0) return;
    frame += 1;
    if (!shouldUpdateCloudShadow(frame, intervalFrames)) return;
    const sun = sunDir || [0, 1, 0];
    uniforms.uCloudShadowSunDir.value.set(sun[0], sun[1], sun[2]);
    if (cloudOffset) uniforms.uCloudShadowOffset.value.set(cloudOffset.x, cloudOffset.y);
    uniforms.uCloudShadowCoverage.value = coverage;
    const fade = computeCloudShadowFade(sun[1], dayFactor);
    const strength =
      coverageToShadowStrength(coverage) *
      fade *
      baseConfig.strengthScale *
      strengthScale *
      (degradationEnabled ? 1 : 0);
    uniforms.uCloudShadowStrength.value = strength;
    lastFade = fade;
    lastStrength = strength;
    updates += 1;
  }

  function getState() {
    return {
      enabled: patchedEntries.length > 0 && baseConfig.enabled && degradationEnabled,
      tier: quality.tier,
      requested,
      materialCount: patchedEntries.length,
      updateIntervalFrames: intervalFrames,
      degradationLevel,
      updates,
      strength: Number(lastStrength.toFixed(4)),
      fade: Number(lastFade.toFixed(4)),
      coverage: Number(uniforms.uCloudShadowCoverage.value.toFixed(4)),
      offset: [
        Number(uniforms.uCloudShadowOffset.value.x.toFixed(4)),
        Number(uniforms.uCloudShadowOffset.value.y.toFixed(4)),
      ],
      sunDir: [
        Number(uniforms.uCloudShadowSunDir.value.x.toFixed(4)),
        Number(uniforms.uCloudShadowSunDir.value.y.toFixed(4)),
        Number(uniforms.uCloudShadowSunDir.value.z.toFixed(4)),
      ],
      projection: {
        height: CLOUD_SHADOW_PROJECTION.height,
        uvScale: CLOUD_SHADOW_PROJECTION.uvScale,
      },
    };
  }

  function setDegradationLevel(level) {
    const degraded = applyCloudShadowDegradation(baseConfig, level);
    degradationLevel = degraded.degradationLevel;
    intervalFrames = degraded.updateIntervalFrames;
    degradationEnabled = degraded.enabled !== false;
    if (!degradationEnabled) uniforms.uCloudShadowStrength.value = 0;
    return getState();
  }

  function setDebug({ strengthScale: nextStrength = null, updateIntervalFrames = null } = {}) {
    if (Number.isFinite(nextStrength)) strengthScale = Math.max(0, nextStrength);
    if (Number.isFinite(updateIntervalFrames)) {
      intervalFrames = Math.max(0, Math.floor(updateIntervalFrames));
    }
    return getState();
  }

  function dispose() {
    for (const entry of patchedEntries) {
      const { material } = entry;
      material.onBeforeCompile = material.userData.cloudShadowPreviousHook;
      if (material.userData.cloudShadowPreviousCacheKey) {
        material.customProgramCacheKey = material.userData.cloudShadowPreviousCacheKey;
      }
      material.userData.cloudShadowInjected = false;
      material.needsUpdate = true;
    }
    patchedEntries.length = 0;
  }

  return {
    uniforms,
    update,
    getState,
    setDegradationLevel,
    setDebug,
    dispose,
    get materialCount() {
      return patchedEntries.length;
    },
  };
}
