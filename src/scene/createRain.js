import * as THREE from 'three';
import { RAIN_BOX } from '../data/storyMode.js';
import { createRng } from '../data/islandMath.js';

/**
 * F6 optional rain shower (default OFF; High 1500 / Medium 800 / Low off).
 *
 * One LineSegments draw call of camera-local rain streaks. The vertex shader
 * wraps each streak through a 30 x 30 x 14 m volume around the camera, so the
 * JS side only uploads uTime and uCenter per frame (zero allocation, no
 * per-drop matrix work). No SSR puddles, no lightning, no extra light.
 */
export function createRain({ density = 0, seed = 7311 } = {}) {
  const count = Math.max(0, Math.floor(density));
  const group = new THREE.Group();
  group.name = 'RainShower';
  group.visible = false;

  let lines = null;
  let material = null;
  let geometry = null;

  if (count > 0) {
    const rng = createRng(seed);
    const positions = new Float32Array(count * 2 * 3);
    const speeds = new Float32Array(count * 2);
    const tips = new Float32Array(count * 2);
    const halfW = RAIN_BOX.width * 0.5;
    const halfD = RAIN_BOX.depth * 0.5;
    for (let i = 0; i < count; i += 1) {
      const x = (rng() * 2 - 1) * halfW;
      const z = (rng() * 2 - 1) * halfD;
      const phase = rng() * RAIN_BOX.height;
      const speed = RAIN_BOX.fallSpeed * (0.78 + rng() * 0.44);
      for (let v = 0; v < 2; v += 1) {
        const o = (i * 2 + v) * 3;
        positions[o] = x;
        positions[o + 1] = phase;
        positions[o + 2] = z;
        speeds[i * 2 + v] = speed;
        tips[i * 2 + v] = v;
      }
    }

    geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
    geometry.setAttribute('aTip', new THREE.BufferAttribute(tips, 1));

    material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uCenter: { value: new THREE.Vector3() },
        uWind: { value: new THREE.Vector2(0.12, 0.05) },
        uOpacity: { value: 0.55 },
      },
      vertexShader: /* glsl */ `
        attribute float aSpeed;
        attribute float aTip;
        uniform float uTime;
        uniform vec3 uCenter;
        uniform vec2 uWind;
        varying float vFade;
        void main() {
          float span = ${RAIN_BOX.height.toFixed(1)};
          float fall = mod(position.y - uTime * aSpeed, span);
          float x = uCenter.x + position.x + fall * uWind.x;
          float z = uCenter.z + position.z + fall * uWind.y;
          float y = uCenter.y + 8.0 - fall;
          y -= aTip * (0.34 + aSpeed * 0.028);
          x -= aTip * uWind.x * 0.05;
          z -= aTip * uWind.y * 0.05;
          vec4 mv = modelViewMatrix * vec4(x, y, z, 1.0);
          vFade = clamp(1.0 - (-mv.z) / 34.0, 0.0, 1.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying float vFade;
        void main() {
          gl_FragColor = vec4(vec3(0.72, 0.80, 0.88), uOpacity * vFade);
        }
      `,
      transparent: true,
      depthWrite: false,
    });

    lines = new THREE.LineSegments(geometry, material);
    lines.name = 'RainStreaks';
    lines.frustumCulled = false;
    group.add(lines);
  }

  function setEnabled(enabled) {
    const on = Boolean(enabled) && Boolean(lines);
    group.visible = on;
    return on;
  }

  function update(elapsedTime, camera) {
    if (!group.visible || !material) return;
    material.uniforms.uTime.value = elapsedTime;
    if (camera) material.uniforms.uCenter.value.copy(camera.position);
  }

  function dispose() {
    if (geometry) geometry.dispose();
    if (material) material.dispose();
  }

  return {
    group,
    count,
    setEnabled,
    update,
    getState: () => ({ count, visible: group.visible }),
    dispose,
  };
}
