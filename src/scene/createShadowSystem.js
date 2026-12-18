/**
 * CSM + PCSS shadow system for TideIsle (F2a).
 *
 * - High:   3 CSM cascades (0–25 / 25–65 / 65–150, near 2048) + PCSS penumbra
 * - Medium: 2 CSM cascades, PCFSoft
 * - Low:    legacy single 1024 directional shadow (unchanged)
 *
 * Static shadow maps are refreshed on a throttled, round-robin cadence: at most
 * one cascade re-renders per frame, only when the sun or camera actually moved.
 * Shadow casters are placed on per-cascade layers so each cascade only draws the
 * objects that can land in it, keeping the shadow-pass draw calls at the legacy
 * single-cascade level.
 */
import * as THREE from 'three';
import { ShaderChunk } from 'three';
import { CSM } from 'three/examples/jsm/csm/CSM.js';
import {
  CSM_CASCADE_RANGES,
  PCSS_DEFAULTS,
  buildPcssChunk,
  createCsmSplitCallback,
  createShadowUpdatePolicy,
  getShadowQualityConfig,
  selectCascades,
} from '../data/shadow.js';

/** First layer index reserved for cascade shadow cameras (0 main, 2 reflection). */
export const CASCADE_LAYER_BASE = 4;

const _sphere = new THREE.Sphere();
const _center = new THREE.Vector3();

function isLitMaterial(material) {
  if (!material || material.isShaderMaterial) return false;
  return Boolean(
    material.isMeshStandardMaterial ||
      material.isMeshPhysicalMaterial ||
      material.isMeshLambertMaterial ||
      material.isMeshPhongMaterial,
  );
}

/** Caches the local-space bounding sphere of a shadow caster. */
function readCasterBounds(object) {
  if (object.isInstancedMesh) {
    if (!object.boundingSphere) object.computeBoundingSphere();
    if (object.boundingSphere) {
      return { center: object.boundingSphere.center.clone(), radius: object.boundingSphere.radius };
    }
  }
  const geometry = object.geometry;
  if (!geometry) return null;
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  if (!geometry.boundingSphere) return null;
  return { center: geometry.boundingSphere.center.clone(), radius: geometry.boundingSphere.radius };
}

/**
 * Creates the shadow system. Call once after the world is built and before the
 * first render. Returns an inspection-friendly API used by main.js and QA.
 */
export function createShadowSystem({
  renderer,
  scene,
  camera,
  quality,
  keyLight,
  rimLight = null,
  requestedMode = null,
  pcssEnabled = null,
  pcssParams = PCSS_DEFAULTS,
}) {
  const config = getShadowQualityConfig(quality.tier);
  const ranges = CSM_CASCADE_RANGES[quality.tier] || CSM_CASCADE_RANGES.high;
  const wantCsm = requestedMode ? requestedMode !== 'legacy' : config.mode === 'csm';
  const usePcss = wantCsm && config.pcss && pcssEnabled !== false;

  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const state = {
    mode: wantCsm ? 'csm' : 'legacy',
    tier: quality.tier,
    cascades: wantCsm ? config.cascades : 1,
    cascadeRanges: wantCsm ? ranges : [[0, config.maxFar]],
    cascadeMapSizes: wantCsm ? [...config.cascadeMapSizes] : [quality.shadowMapSize],
    pcss: Boolean(usePcss),
    updateIntervalFrames: config.updateIntervalFrames,
    assignmentCounts: [],
    updates: 0,
    pcssTaps: usePcss ? { blocker: pcssParams.blockerSearchTaps, pcf: pcssParams.pcfTaps } : null,
  };

  // ---------------------------------------------------------------------------
  // Legacy path (Low tier): exactly the previous single-cascade behaviour.
  // ---------------------------------------------------------------------------
  if (!wantCsm) {
    keyLight.castShadow = true;
    keyLight.visible = true;
    keyLight.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
    keyLight.shadow.camera.near = 10;
    keyLight.shadow.camera.far = 250;
    const span = 58;
    keyLight.shadow.camera.left = -span;
    keyLight.shadow.camera.right = span;
    keyLight.shadow.camera.top = span;
    keyLight.shadow.camera.bottom = -span;
    keyLight.shadow.camera.updateProjectionMatrix();
    keyLight.shadow.bias = -0.00045;
    keyLight.shadow.normalBias = 0.04;
    return {
      mode: 'legacy',
      config,
      getLights: () => [keyLight],
      update: () => {},
      getState: () => ({ ...state }),
      dispose: () => {},
    };
  }

  // ---------------------------------------------------------------------------
  // CSM path (High / Medium)
  // ---------------------------------------------------------------------------
  const csm = new CSM({
    maxFar: config.maxFar,
    cascades: config.cascades,
    parent: scene,
    camera,
    mode: 'custom',
    customSplitsCallback: createCsmSplitCallback(ranges, config.maxFar),
    shadowMapSize: config.cascadeMapSizes[0],
    lightDirection: new THREE.Vector3(0, -1, 0),
    lightIntensity: keyLight.intensity,
    lightNear: 1,
    lightFar: 320,
    lightMargin: 140,
    shadowBias: -0.0002,
  });

  // The key light stays as the celestial sun/moon state holder but must not be
  // part of the render light list: CSM assumes its cascade lights come first.
  keyLight.visible = false;
  keyLight.castShadow = false;
  keyLight.shadow.autoUpdate = false;
  keyLight.shadow.needsUpdate = false;
  // Re-append the fill/rim light after the cascade lights so the CSM shader sees
  // the cascades at directional-light indices 0..N-1.
  if (rimLight && rimLight.parent === scene) {
    scene.remove(rimLight);
    scene.add(rimLight);
  }

  const nearBias = [-0.00018, -0.00042, -0.0009];
  const normalBias = [0.022, 0.06, 0.14];
  csm.lights.forEach((light, i) => {
    const size = config.cascadeMapSizes[i] ?? config.cascadeMapSizes[config.cascadeMapSizes.length - 1];
    light.shadow.mapSize.set(size, size);
    light.shadow.bias = nearBias[i] ?? nearBias[nearBias.length - 1];
    light.shadow.normalBias = normalBias[i] ?? normalBias[normalBias.length - 1];
    light.shadow.radius = 1;
    light.shadow.autoUpdate = false;
    light.shadow.needsUpdate = true;
    // Each cascade's shadow camera only sees the casters assigned to it.
    light.shadow.camera.layers.set(CASCADE_LAYER_BASE + i);
  });

  // ---- Material registration: CSM lighting + optional PCSS chunk ----
  const pcssChunk = usePcss ? buildPcssChunk(ShaderChunk.shadowmap_pars_fragment, pcssParams) : null;
  const patched = new Set();
  const pcssCompiled = new Set();
  scene.traverse((object) => {
    if (!(object.isMesh || object.isInstancedMesh || object.isSkinnedMesh)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material || patched.has(material) || !isLitMaterial(material)) continue;
      patched.add(material);
      const previousHook = material.onBeforeCompile;
      const previousCacheKey = material.customProgramCacheKey;
      const previousHookSource = previousHook ? previousHook.toString() : '';
      csm.setupMaterial(material);
      const csmHook = material.onBeforeCompile;
      material.onBeforeCompile = function onBeforeCompile(shader, rendererRef) {
        if (previousHook) previousHook.call(this, shader, rendererRef);
        csmHook.call(this, shader, rendererRef);
        if (pcssChunk) {
          const replaced = shader.fragmentShader.replace(
            '#include <shadowmap_pars_fragment>',
            pcssChunk,
          );
          if (replaced !== shader.fragmentShader) pcssCompiled.add(material.uuid);
          shader.fragmentShader = replaced;
        }
      };
      // The default cache key stringifies onBeforeCompile; the wrapper above is
      // textually identical for every material, so fold the previous hook and
      // the shadow variant back into the key to keep program reuse correct.
      material.customProgramCacheKey = function customProgramCacheKey() {
        const base = previousCacheKey ? previousCacheKey.call(this) : '';
        return `${base}|csm:${config.cascades}|pcss:${usePcss ? 1 : 0}|${previousHookSource}`;
      };
      material.needsUpdate = true;
    }
  });

  // ---- Per-cascade caster assignment ----
  scene.updateMatrixWorld(true);
  const casters = [];
  scene.traverse((object) => {
    if (!object.castShadow || !(object.isMesh || object.isInstancedMesh || object.isSkinnedMesh)) return;
    const bounds = readCasterBounds(object);
    if (bounds) casters.push({ object, center: bounds.center, radius: bounds.radius });
  });

  const _lastAssignPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  const _lastAssignQuat = new THREE.Quaternion();

  function assignCascades() {
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    const counts = new Array(ranges.length).fill(0);
    for (const caster of casters) {
      _sphere.center.copy(caster.center).applyMatrix4(caster.object.matrixWorld);
      _sphere.radius = caster.radius;
      _center.copy(_sphere.center).applyMatrix4(camera.matrixWorldInverse);
      const depth = -_center.z;
      const maxPer = _sphere.radius > config.maxFar * 0.6 ? ranges.length : 2;
      let indices = selectCascades(depth - _sphere.radius, depth + _sphere.radius, ranges, maxPer);
      if (indices.length === 0) {
        indices = [depth <= ranges[0][1] ? 0 : ranges.length - 1];
      }
      for (let i = 0; i < ranges.length; i += 1) {
        if (indices.includes(i)) {
          caster.object.layers.enable(CASCADE_LAYER_BASE + i);
          counts[i] += 1;
        } else {
          caster.object.layers.disable(CASCADE_LAYER_BASE + i);
        }
      }
    }
    state.assignmentCounts = counts;
    _lastAssignPos.copy(camera.position);
    _lastAssignQuat.copy(camera.quaternion);
  }
  assignCascades();

  const policy = createShadowUpdatePolicy({
    intervalFrames: config.updateIntervalFrames,
    sunDotEpsilon: config.sunDotEpsilon,
    cameraMoveEpsilon: config.cameraMoveEpsilon,
    cascades: config.cascades,
    maxCascadesPerFrame: config.maxCascadesPerFrame,
  });

  let frame = 0;
  let firstUpdate = true;
  let lastFov = camera.fov;
  let lastAspectRatio = camera.aspect;
  const sunDir = new THREE.Vector3();

  function update({ sunDirection } = {}) {
    frame += 1;

    let force = false;
    if (camera.fov !== lastFov || camera.aspect !== lastAspectRatio) {
      lastFov = camera.fov;
      lastAspectRatio = camera.aspect;
      csm.updateFrustums();
      force = true;
    }

    if (sunDirection) sunDir.set(sunDirection[0], sunDirection[1], sunDirection[2]);
    else sunDir.copy(keyLight.position).normalize();

    // Cascade lights mirror the key light's colour/intensity and travel direction.
    csm.lightDirection.copy(sunDir).negate().normalize();
    for (const light of csm.lights) {
      light.color.copy(keyLight.color);
      light.intensity = keyLight.intensity;
    }
    csm.update();

    // The caster↔cascade mapping depends on the camera pose: refresh it when
    // the pose drifts (layers are cheap, no shader recompilation involved).
    if (
      camera.position.distanceToSquared(_lastAssignPos) > 1e-4 ||
      Math.abs(camera.quaternion.dot(_lastAssignQuat)) < 1 - 1e-6
    ) {
      assignCascades();
    }

    if (policy.shouldUpdate({ frame, sunDirection: sunDir.toArray(), cameraPosition: camera.position, force })) {
      state.updates += 1;
      if (force || firstUpdate) {
        // Bootstrap / resize: every cascade must have a valid map before the
        // round-robin cadence takes over.
        for (const light of csm.lights) light.shadow.needsUpdate = true;
      } else {
        for (const cascade of policy.nextCascades()) {
          csm.lights[cascade].shadow.needsUpdate = true;
        }
      }
    }
    firstUpdate = false;
  }

  return {
    mode: 'csm',
    config,
    getLights: () => csm.lights,
    update,
    getState: () => ({
      ...state,
      assignmentCounts: [...state.assignmentCounts],
      updates: state.updates,
      pcssMaterialCount: pcssCompiled.size,
      policy: policy.getState(),
    }),
    dispose: () => {
      csm.dispose();
      csm.remove();
    },
  };
}
