import * as THREE from 'three';
import { REFLECTION_LAYER, shouldUpdateReflection } from '../data/reflection.js';

/**
 * Reflection passes for TideIsle (plan P1-02 / 海面 B 批):
 * - Low-resolution realtime CubeCamera environment reflection for the ocean.
 * - Mirrored (planar) cameras for the tide pools / plunge pool.
 *
 * Both passes render ONLY the static reflection layer (sky dome, terrain,
 * static architecture/landforms). The sea itself, particles, transparent
 * overlays and the ecology layer are never on REFLECTION_LAYER, so they can
 * never appear inside their own reflection.
 */

/**
 * Enables REFLECTION_LAYER on every opaque static mesh (and light) below the
 * given roots. Returns how many meshes were registered.
 */
export function registerStaticReflectionLayers(roots, layer = REFLECTION_LAYER) {
  let registered = 0;

  function visit(obj) {
    if (!obj || !obj.isObject3D) return;
    if (obj.isLight) {
      obj.layers.enable(layer);
    } else if (obj.isMesh && !obj.isPoints && !obj.isSprite && !obj.isLine) {
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      const isOcean = obj.name === 'DynamicOcean';
      const excluded = Boolean(obj.userData && obj.userData.excludeFromReflection);
      const transparent = Boolean(mat && mat.transparent);
      if (!isOcean && !excluded && !transparent) {
        obj.layers.enable(layer);
        registered += 1;
      }
    }
    const children = obj.children;
    for (let i = 0; i < children.length; i += 1) visit(children[i]);
  }

  for (const root of roots) {
    if (!root) continue;
    if (root.isObject3D) visit(root);
    else if (root.group) visit(root.group);
    else if (root.mesh) visit(root.mesh);
  }
  return registered;
}

/**
 * Low-resolution realtime cube reflection.
 * High tier: 128², every 2 frames, mip-mapped for roughness-aware sampling.
 */
export function createCubeReflection({
  renderer,
  scene,
  camera,
  size = 128,
  updateIntervalFrames = 2,
} = {}) {
  let currentSize = Math.max(8, Math.round(size));
  let updateInterval = Math.max(0, Math.floor(updateIntervalFrames) || 0);
  let renderTarget = createCubeTarget(currentSize);
  const cubeCamera = new THREE.CubeCamera(0.5, 900, renderTarget);
  // The cube camera's 6 faces only see the static reflection layer.
  for (const faceCam of cubeCamera.children) faceCam.layers.set(REFLECTION_LAYER);
  let lastStats = { calls: 0, triangles: 0 };
  let lastUpdateFrame = -1;

  function createCubeTarget(s) {
    return new THREE.WebGLCubeRenderTarget(s, {
      type: THREE.HalfFloatType,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
    });
  }

  function setSize(nextSize) {
    const next = Math.max(0, Math.round(nextSize));
    if (next === currentSize) return;
    if (next === 0) {
      // Disabled: keep the last baked cube texture alive but stop rendering.
      currentSize = 0;
      updateInterval = 0;
      return;
    }
    currentSize = next;
    renderTarget.dispose();
    renderTarget = createCubeTarget(currentSize);
    cubeCamera.renderTarget = renderTarget;
  }

  function setUpdateInterval(nextInterval) {
    updateInterval = Math.max(0, Math.floor(nextInterval) || 0);
  }

  function update(frameIndex, probeHeight = 2) {
    if (updateInterval <= 0 || !renderTarget) return false;
    if (!shouldUpdateReflection(frameIndex, updateInterval)) return false;

    // Probe sits just above the sea surface (not at camera height) so the island
    // occupies the upper hemisphere that upward reflection rays actually sample.
    cubeCamera.position.set(
      camera.position.x,
      THREE.MathUtils.clamp(Number.isFinite(probeHeight) ? probeHeight : 2, 0.5, 40),
      camera.position.z,
    );

    // Shadow maps are shared with the main view: never re-render them 6× per pass.
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevShadowNeeds = renderer.shadowMap.needsUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = false;

    const callsBefore = renderer.info.render.calls;
    const trisBefore = renderer.info.render.triangles;
    cubeCamera.update(renderer, scene);
    lastStats = {
      calls: renderer.info.render.calls - callsBefore,
      triangles: renderer.info.render.triangles - trisBefore,
    };

    renderer.shadowMap.autoUpdate = prevShadowAuto;
    renderer.shadowMap.needsUpdate = prevShadowNeeds;
    lastUpdateFrame = frameIndex;
    return true;
  }

  return {
    get texture() {
      return renderTarget ? renderTarget.texture : null;
    },
    get enabled() {
      return updateInterval > 0;
    },
    get size() {
      return currentSize;
    },
    get updateInterval() {
      return updateInterval;
    },
    get lastStats() {
      return { ...lastStats };
    },
    get lastUpdateFrame() {
      return lastUpdateFrame;
    },
    update,
    setSize,
    setUpdateInterval,
    dispose: () => {
      if (!renderTarget) return;
      renderTarget.dispose();
      renderTarget = null;
      updateInterval = 0;
    },
  };
}

/**
 * Mirrored camera for flat water surfaces (tide pools / plunge pool).
 * Renders the static reflection layer into a 1/2 or 1/4 resolution target and
 * exposes a texture matrix so the water shaders can project it.
 */
export function createPlanarReflection({
  renderer,
  scene,
  camera,
  width = 1440,
  height = 900,
  scale = 0.5,
  updateIntervalFrames = 2,
} = {}) {
  let sizeScale = Math.max(0, Math.min(1, scale));
  let updateInterval = Math.max(0, Math.floor(updateIntervalFrames) || 0);
  let baseWidth = Math.max(1, Math.round(width));
  let baseHeight = Math.max(1, Math.round(height));
  let targetWidth = Math.max(1, Math.round(baseWidth * sizeScale));
  let targetHeight = Math.max(1, Math.round(baseHeight * sizeScale));

  let renderTarget = new THREE.WebGLRenderTarget(targetWidth, targetHeight, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });

  const virtualCamera = new THREE.PerspectiveCamera();
  virtualCamera.layers.set(REFLECTION_LAYER);

  const textureMatrix = new THREE.Matrix4();
  const reflectorPlane = new THREE.Plane();
  const normal = new THREE.Vector3(0, 1, 0);
  const reflectorWorldPosition = new THREE.Vector3();
  const cameraWorldPosition = new THREE.Vector3();
  const rotationMatrix = new THREE.Matrix4();
  const lookAtPosition = new THREE.Vector3(0, 0, -1);
  const clipPlane = new THREE.Vector4();
  const view = new THREE.Vector3();
  const target = new THREE.Vector3();
  const q = new THREE.Vector4();
  const clipBias = 0.003;

  let planeY = 0;
  let lastUpdateFrame = -1;

  function resize(nextWidth, nextHeight, nextScale = sizeScale) {
    baseWidth = Math.max(1, Math.round(nextWidth));
    baseHeight = Math.max(1, Math.round(nextHeight));
    sizeScale = Math.max(0, Math.min(1, nextScale));
    if (sizeScale <= 0) updateInterval = 0;
    targetWidth = Math.max(1, Math.round(baseWidth * sizeScale));
    targetHeight = Math.max(1, Math.round(baseHeight * sizeScale));
    renderTarget.setSize(targetWidth, targetHeight);
  }

  function setScale(nextScale) {
    const s = Math.max(0, Math.min(1, nextScale));
    if (s === sizeScale) return;
    sizeScale = s;
    if (s <= 0) updateInterval = 0;
    targetWidth = Math.max(1, Math.round(baseWidth * sizeScale));
    targetHeight = Math.max(1, Math.round(baseHeight * sizeScale));
    renderTarget.setSize(targetWidth, targetHeight);
  }

  function setUpdateInterval(nextInterval) {
    updateInterval = Math.max(0, Math.floor(nextInterval) || 0);
  }

  function update(planeHeight, frameIndex) {
    if (sizeScale <= 0 || updateInterval <= 0) return false;
    if (!shouldUpdateReflection(frameIndex, updateInterval)) return false;
    planeY = Number.isFinite(planeHeight) ? planeHeight : 0;

    reflectorWorldPosition.set(0, planeY, 0);
    cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld);

    view.subVectors(reflectorWorldPosition, cameraWorldPosition);
    // Camera below the water plane: skip (nothing sensible to mirror).
    if (view.dot(normal) > 0) return false;
    view.reflect(normal).negate();
    view.add(reflectorWorldPosition);

    rotationMatrix.extractRotation(camera.matrixWorld);
    lookAtPosition.set(0, 0, -1).applyMatrix4(rotationMatrix).add(cameraWorldPosition);
    target.subVectors(reflectorWorldPosition, lookAtPosition);
    target.reflect(normal).negate();
    target.add(reflectorWorldPosition);

    virtualCamera.position.copy(view);
    virtualCamera.up.set(0, 1, 0).applyMatrix4(rotationMatrix).reflect(normal);
    virtualCamera.lookAt(target);
    virtualCamera.far = camera.far;
    virtualCamera.updateMatrixWorld();
    virtualCamera.projectionMatrix.copy(camera.projectionMatrix);

    // Project world positions into the mirror camera's clip space.
    textureMatrix.set(
      0.5, 0.0, 0.0, 0.5,
      0.0, 0.5, 0.0, 0.5,
      0.0, 0.0, 0.5, 0.5,
      0.0, 0.0, 0.0, 1.0,
    );
    textureMatrix.multiply(virtualCamera.projectionMatrix);
    textureMatrix.multiply(virtualCamera.matrixWorldInverse);

    // Oblique near-plane clipping so geometry below the water is not mirrored.
    reflectorPlane.setFromNormalAndCoplanarPoint(normal, reflectorWorldPosition);
    reflectorPlane.applyMatrix4(virtualCamera.matrixWorldInverse);
    clipPlane.set(reflectorPlane.normal.x, reflectorPlane.normal.y, reflectorPlane.normal.z, reflectorPlane.constant);

    const projectionMatrix = virtualCamera.projectionMatrix;
    q.x = (Math.sign(clipPlane.x) + projectionMatrix.elements[8]) / projectionMatrix.elements[0];
    q.y = (Math.sign(clipPlane.y) + projectionMatrix.elements[9]) / projectionMatrix.elements[5];
    q.z = -1.0;
    q.w = (1.0 + projectionMatrix.elements[10]) / projectionMatrix.elements[14];
    clipPlane.multiplyScalar(2.0 / clipPlane.dot(q));
    projectionMatrix.elements[2] = clipPlane.x;
    projectionMatrix.elements[6] = clipPlane.y;
    projectionMatrix.elements[10] = clipPlane.z + 1.0 - clipBias;
    projectionMatrix.elements[14] = clipPlane.w;

    const prevRenderTarget = renderer.getRenderTarget();
    const prevActiveCubeFace = renderer.getActiveCubeFace();
    const prevActiveMipmapLevel = renderer.getActiveMipmapLevel();
    const prevXrEnabled = renderer.xr.enabled;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevShadowNeeds = renderer.shadowMap.needsUpdate;

    renderer.xr.enabled = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = false;
    renderer.setRenderTarget(renderTarget);
    renderer.clear();
    renderer.render(scene, virtualCamera);
    renderer.setRenderTarget(prevRenderTarget, prevActiveCubeFace, prevActiveMipmapLevel);
    renderer.xr.enabled = prevXrEnabled;
    renderer.shadowMap.autoUpdate = prevShadowAuto;
    renderer.shadowMap.needsUpdate = prevShadowNeeds;

    lastUpdateFrame = frameIndex;
    return true;
  }

  return {
    get texture() {
      return renderTarget.texture;
    },
    textureMatrix,
    get enabled() {
      return sizeScale > 0 && updateInterval > 0;
    },
    get scale() {
      return sizeScale;
    },
    get updateInterval() {
      return updateInterval;
    },
    get lastUpdateFrame() {
      return lastUpdateFrame;
    },
    get size() {
      return { width: targetWidth, height: targetHeight };
    },
    update,
    resize,
    setScale,
    setUpdateInterval,
    dispose: () => {
      renderTarget.dispose();
    },
  };
}

/**
 * Points a registered water surface's reflection uniforms at a planar target.
 * The texture matrix is shared by reference and updated in place each pass.
 */
export function bindPlanarReflection(surfaces, planar, strength = 1) {
  if (!planar || !Array.isArray(surfaces)) return 0;
  let bound = 0;
  for (const surface of surfaces) {
    const u = surface && surface.uniforms;
    if (!u || !u.uReflectionTex || !u.uReflectionMatrix || !u.uReflectionStrength) continue;
    u.uReflectionTex.value = planar.texture;
    u.uReflectionMatrix.value = planar.textureMatrix;
    u.uReflectionStrength.value = planar.enabled ? strength : 0;
    bound += 1;
  }
  return bound;
}
