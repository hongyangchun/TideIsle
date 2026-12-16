import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { clamp, lerp } from '../data/islandMath.js';

/**
 * Combined ultra-fast HDR cinematic grading pass (runs in linear HDR space before OutputPass):
 * - Restrained warm-highlight / cool-shadow split-tone balance
 * - Subtle atmospheric golden-hour sun-shaft glow when looking toward low sun
 * - Gentle vignette framing the miniature island diorama
 * - Imperceptible micro film grain eliminating sky banding
 */
const CINEMATIC_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignetteStrength: { value: 0.18 },
    uGrainStrength: { value: 0.009 },
    uWarmth: { value: 0.04 },
    uSunScreenPos: { value: new THREE.Vector2(0.5, 0.5) },
    uSunGlowIntensity: { value: 0.0 },
    uSunGlowColor: { value: new THREE.Color('#ffbd72') },
    uAspect: { value: 1.6 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uVignetteStrength;
    uniform float uGrainStrength;
    uniform float uWarmth;
    uniform vec2 uSunScreenPos;
    uniform float uSunGlowIntensity;
    uniform vec3 uSunGlowColor;
    uniform float uAspect;

    varying vec2 vUv;

    float randGrain(vec2 co) {
      return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      vec3 col = max(tex.rgb, vec3(0.0));

      // Subtle atmospheric sun-shaft / solar veil glow when camera looks toward low golden sun
      if (uSunGlowIntensity > 0.005) {
        vec2 delta = (vUv - uSunScreenPos) * vec2(uAspect, 1.0);
        float d = length(delta);
        float angle = atan(delta.y, delta.x);
        float rays = 0.85 + 0.15 * sin(angle * 10.0 + uTime * 0.25) * cos(angle * 6.0 - uTime * 0.18);
        float halo = exp(-d * 2.9) * rays;
        col += uSunGlowColor * halo * uSunGlowIntensity;
      }

      // Restrained miniature-diorama tonal contrast & warm/cool split balance in linear HDR
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      vec3 shadowTint = vec3(0.96, 0.99, 1.04);
      vec3 highlightTint = vec3(1.0 + uWarmth, 1.0 + uWarmth * 0.35, 1.0 - uWarmth * 0.55);
      col *= mix(shadowTint, highlightTint, smoothstep(0.08, 0.65, luma));

      // Gentle saturation polish (restrained so natural tones stay refined)
      col = mix(vec3(luma), col, 1.06);

      // Soft radial vignette drawing focus toward the island
      vec2 centered = (vUv - 0.5) * 2.0;
      float vig = 1.0 - dot(centered, centered) * uVignetteStrength;
      col *= clamp(vig, 0.72, 1.0);

      // Subtle organic film grain (scaled slightly down in very dark shadows)
      float grain = (randGrain(vUv * 512.0 + vec2(fract(uTime * 1.7), fract(uTime * 2.3))) - 0.5) * 2.0;
      col += grain * uGrainStrength * (0.35 + 0.65 * clamp(luma * 2.0, 0.0, 1.0));

      gl_FragColor = vec4(max(col, vec3(0.0)), tex.a);
    }
  `,
};

/**
 * Builds the HDR post-processing pipeline (RenderPass -> restrained UnrealBloomPass ->
 * CinematicGradePass -> OutputPass with ACESFilmic + sRGB) with automatic fallback to
 * direct renderer.render() on low-tier / mobile devices.
 */
export function createPostProcessing(renderer, scene, camera, quality) {
  let enabled = Boolean(quality.usePostProcessing);
  let bloomActive = Boolean(quality.bloomEnabled);
  const bloomScale = clamp(quality.bloomScale || 0.5, 0.2, 1.0);

  let composer = null;
  let renderPass = null;
  let bloomPass = null;
  let gradePass = null;
  let outputPass = null;
  let renderTarget = null;

  const tmpSunWorld = new THREE.Vector3();
  const tmpSunProj = new THREE.Vector3();
  const tmpCamDir = new THREE.Vector3();

  function applyBloomScaledSize(cssWidth, cssHeight, pixelRatio) {
    if (!bloomPass) return;
    const bw = Math.max(1, Math.floor(cssWidth * pixelRatio * bloomScale));
    const bh = Math.max(1, Math.floor(cssHeight * pixelRatio * bloomScale));
    bloomPass.setSize(bw, bh);
  }

  function disposeResources() {
    if (bloomPass) {
      bloomPass.dispose();
      bloomPass = null;
    }
    if (gradePass) {
      gradePass.dispose();
      gradePass = null;
    }
    if (outputPass) {
      outputPass.dispose();
      outputPass = null;
    }
    if (renderPass) {
      if (typeof renderPass.dispose === 'function') renderPass.dispose();
      renderPass = null;
    }
    if (composer) {
      composer.dispose();
      composer = null;
    }
    if (renderTarget) {
      renderTarget.dispose();
      renderTarget = null;
    }
  }

  if (enabled) {
    try {
      const size = new THREE.Vector2();
      renderer.getDrawingBufferSize(size);
      const width = Math.max(1, Math.floor(size.x));
      const height = Math.max(1, Math.floor(size.y));

      const isWebGL2 = renderer.capabilities.isWebGL2;
      const maxSamples = isWebGL2 ? Math.min(quality.msaaSamples || 0, renderer.capabilities.maxSamples || 4) : 0;

      renderTarget = new THREE.WebGLRenderTarget(width, height, {
        type: THREE.HalfFloatType,
        samples: maxSamples,
      });

      // EffectComposer constructor already adopts renderer's current size & pixelRatio (no double alloc)
      composer = new EffectComposer(renderer, renderTarget);

      renderPass = new RenderPass(scene, camera);
      composer.addPass(renderPass);

      const cssW = window.innerWidth;
      const cssH = Math.max(window.innerHeight, 1);
      const dpr = renderer.getPixelRatio();

      bloomPass = new UnrealBloomPass(
        new THREE.Vector2(
          Math.max(1, Math.floor(cssW * dpr * bloomScale)),
          Math.max(1, Math.floor(cssH * dpr * bloomScale)),
        ),
        0.26, // restrained strength (never blurs terrain or HUD)
        0.42, // tight refined radius
        0.92, // high HDR threshold: only sun, lantern, campfire, and brightest wave sparkles bloom
      );
      bloomPass.enabled = bloomActive;
      composer.addPass(bloomPass);
      // Re-apply quality.bloomScale after addPass (EffectComposer.addPass overrides pass size to full res)
      applyBloomScaledSize(cssW, cssH, dpr);

      gradePass = new ShaderPass(CINEMATIC_GRADE_SHADER);
      gradePass.uniforms.uAspect.value = cssW / cssH;
      composer.addPass(gradePass);

      outputPass = new OutputPass();
      composer.addPass(outputPass);
    } catch {
      enabled = false;
      disposeResources();
    }
  }

  function setSize(width, height, pixelRatio) {
    if (!enabled || !composer) return;
    // Update _pixelRatio before a single setSize call to avoid EffectComposer's double reallocation
    composer._pixelRatio = pixelRatio;
    composer.setSize(width, height);
    // Keep UnrealBloomPass genuinely scaled by quality.bloomScale
    applyBloomScaledSize(width, height, pixelRatio);
    if (gradePass) {
      gradePass.uniforms.uAspect.value = width / Math.max(height, 1);
    }
  }

  function setBloomEnabled(flag) {
    bloomActive = Boolean(flag);
    if (bloomPass) {
      bloomPass.enabled = bloomActive;
    }
  }

  function render(elapsedTime, celestial) {
    if (!enabled || !composer) {
      renderer.render(scene, camera);
      return;
    }

    if (bloomPass && bloomActive) {
      bloomPass.threshold = lerp(0.95, 0.76, celestial.nightFactor * 0.8 + celestial.sunsetFactor * 0.45);
      bloomPass.strength = lerp(0.2, 0.34, celestial.sunsetFactor) + celestial.nightFactor * 0.16;
    }

    if (gradePass) {
      const u = gradePass.uniforms;
      u.uTime.value = elapsedTime;
      u.uWarmth.value = lerp(-0.015, 0.055, celestial.sunsetFactor) + celestial.dayFactor * 0.018;
      u.uVignetteStrength.value = lerp(0.15, 0.22, celestial.nightFactor * 0.7 + celestial.sunsetFactor * 0.3);

      tmpSunWorld.set(celestial.sunDir[0], celestial.sunDir[1], celestial.sunDir[2]).normalize();
      camera.getWorldDirection(tmpCamDir);
      const facingSun = clamp(tmpCamDir.dot(tmpSunWorld), 0, 1);
      const sunAbove = clamp((celestial.sunElevation + 0.04) * 5.0, 0, 1);

      if (facingSun > 0.2 && sunAbove > 0.01) {
        tmpSunProj.copy(tmpSunWorld).multiplyScalar(420).add(camera.position).project(camera);
        u.uSunScreenPos.value.set(tmpSunProj.x * 0.5 + 0.5, tmpSunProj.y * 0.5 + 0.5);
        u.uSunGlowIntensity.value =
          Math.pow(facingSun, 2.8) * sunAbove * (0.045 + 0.115 * celestial.sunsetFactor);
        const p = celestial.palette;
        u.uSunGlowColor.value.setRGB(p.sunGlow[0], p.sunGlow[1], p.sunGlow[2], THREE.SRGBColorSpace);
      } else {
        u.uSunGlowIntensity.value = 0.0;
      }
    }

    composer.render();
  }

  function dispose() {
    disposeResources();
  }

  return {
    get enabled() {
      return enabled;
    },
    get bloomEnabled() {
      return enabled && bloomActive;
    },
    setSize,
    setBloomEnabled,
    render,
    dispose,
  };
}
