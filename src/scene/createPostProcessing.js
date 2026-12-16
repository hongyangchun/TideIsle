import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { clamp, lerp } from '../data/islandMath.js';

/**
 * Combined ultra-fast HDR photographic grading pass (runs in linear HDR space before OutputPass):
 * - Scale-invariant vibrance (0.88 base, extra high-sat compression, warm emissive highlight protection)
 * - Filmic midtone S-curve contrast (+5-6%), calibrated matte black-level toe, highlight shoulder roll-off
 * - Hourly white balance (temperature + green/magenta tint) & restrained cool-shadow split-tone
 * - Soft optical solar veil (no hard radial spokes) only when facing low sun
 * - Subtle elliptical vignette (0.10-0.13) and micro film grain eliminating sky banding
 */
const CINEMATIC_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignetteStrength: { value: 0.11 },
    uGrainStrength: { value: 0.007 },
    uTemp: { value: 0.0 },
    uTint: { value: 0.0 },
    uShadowTint: { value: new THREE.Vector3(0.95, 0.985, 1.04) },
    uHighlightTint: { value: new THREE.Vector3(1.0, 1.0, 1.0) },
    uVibrance: { value: 0.88 },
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
    uniform float uTemp;
    uniform float uTint;
    uniform vec3 uShadowTint;
    uniform vec3 uHighlightTint;
    uniform float uVibrance;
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

      // Restrained optical solar veil + faint anamorphic streak (only facing low sun)
      if (uSunGlowIntensity > 0.003) {
        vec2 delta = (vUv - uSunScreenPos) * vec2(uAspect, 1.0);
        float d = length(delta);
        float veil = exp(-d * 3.1);
        float streak = exp(-abs(delta.y) * 26.0) * exp(-abs(delta.x) * 2.2) * 0.18;
        col += uSunGlowColor * (veil + streak) * uSunGlowIntensity;
      }

      // Hourly white balance: uTemp (+warm / -cool), uTint (-green to suppress sunset magenta)
      vec3 wb = vec3(
        1.0 + uTemp * 0.055 + uTint * 0.04,
        1.0 - uTint * 0.055,
        1.0 - uTemp * 0.055 + uTint * 0.04
      );
      col *= wb;

      // Photographic cool-shadow / neutral-or-warm-highlight split-tone
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col *= mix(uShadowTint, uHighlightTint, smoothstep(0.06, 0.62, luma));

      // Filmic S-curve midtone contrast (+5.5%) + highlight shoulder roll-off (luma > 0.78)
      float safeLuma = max(luma, 1e-4);
      float sCurve = luma + (luma * (1.0 - clamp(luma, 0.0, 1.0)) * (clamp(luma, 0.0, 1.0) - 0.38)) * 0.24;
      float targetLuma = max(sCurve, 0.0);
      if (targetLuma > 0.78) {
        float excess = targetLuma - 0.78;
        targetLuma = 0.78 + excess * 0.72 / (1.0 + excess * 0.22);
      }
      col *= targetLuma / safeLuma;

      // Calibrated matte black-level toe (~0.018-0.024 in sRGB after ACESFilmic encoding)
      col += vec3(0.0014, 0.0015, 0.0018);

      // Vibrance: base 0.88, extra compression for high-saturation pixels (>0.55), warm highlight protection
      float lumaAfter = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float maxC = max(max(col.r, col.g), col.b);
      float minC = min(min(col.r, col.g), col.b);
      float sat = (maxC - minC) / max(maxC, 1e-4);
      float highSatDamp = mix(1.0, 0.88, smoothstep(0.55, 0.92, sat));
      float warmProtect = smoothstep(0.40, 1.25, lumaAfter) * smoothstep(0.04, 0.32, col.r - col.b);
      float satMult = uVibrance * highSatDamp * mix(1.0, 1.18, warmProtect);
      col = mix(vec3(lumaAfter), col, satMult);

      // Subtle elliptical optical vignette (0.10-0.13)
      vec2 centered = (vUv - 0.5) * 2.0;
      centered.x *= mix(1.0, uAspect * 0.62, 0.35);
      float r2 = dot(centered, centered);
      float vig = 1.0 - smoothstep(0.32, 1.75, r2) * uVignetteStrength;
      col *= clamp(vig, 0.84, 1.0);

      // Subtle organic micro film grain to eliminate gradient banding
      float grain = (randGrain(vUv * 512.0 + vec2(fract(uTime * 1.7), fract(uTime * 2.3))) - 0.5) * 2.0;
      col += grain * uGrainStrength * (0.3 + 0.7 * clamp(lumaAfter * 1.8, 0.0, 1.0));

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
      // Photographic time-of-day Bloom: high threshold & subtle in daylight so foam/clouds never bloom;
      // warm emissives (windows, lanterns, campfire, lighthouse) softly bloom at blue hour & night.
      const blueAmt = clamp((1 - celestial.dayFactor) * (1 - celestial.nightFactor) * 1.8, 0, 1);
      const dayThreshold = 1.05;
      const goldenThreshold = 0.98;
      const blueThreshold = 0.86;
      const nightThreshold = 0.78;
      let threshold = lerp(dayThreshold, goldenThreshold, celestial.sunsetFactor);
      threshold = lerp(threshold, blueThreshold, blueAmt * 0.7);
      threshold = lerp(threshold, nightThreshold, celestial.nightFactor);

      let strength = lerp(0.10, 0.18, celestial.sunsetFactor);
      strength = lerp(strength, 0.24, blueAmt * 0.7);
      strength = lerp(strength, 0.30, celestial.nightFactor);

      bloomPass.threshold = threshold;
      bloomPass.strength = strength;
      bloomPass.radius = lerp(0.42, 0.55, celestial.nightFactor);
    }

    if (gradePass) {
      const u = gradePass.uniforms;
      u.uTime.value = elapsedTime;
      const golden = celestial.sunsetFactor;
      const night = celestial.nightFactor;

      // Hourly white balance & split-tone (day neutral, golden slightly warm & -magenta tint, night cool)
      u.uTemp.value = golden * 0.28 - night * 0.12;
      u.uTint.value = -0.04 * golden;
      u.uVibrance.value = lerp(0.88, 0.83, night * 0.85);
      u.uVignetteStrength.value = lerp(0.10, 0.13, night * 0.65 + golden * 0.35);

      u.uShadowTint.value.set(
        lerp(0.95, 0.92, clamp(night + golden * 0.45, 0, 1)),
        lerp(0.985, 0.96, clamp(night + golden * 0.35, 0, 1)),
        lerp(1.04, 1.06, clamp(night + golden * 0.35, 0, 1)),
      );
      u.uHighlightTint.value.set(
        1.0 + golden * 0.045,
        1.0 - golden * 0.005,
        1.0 - golden * 0.065,
      );

      tmpSunWorld.set(celestial.sunDir[0], celestial.sunDir[1], celestial.sunDir[2]).normalize();
      camera.getWorldDirection(tmpCamDir);
      const facingSun = clamp(tmpCamDir.dot(tmpSunWorld), 0, 1);
      const sunAbove = clamp((celestial.sunElevation + 0.03) * 5.0, 0, 1);
      const lowSunMask = clamp(1.0 - (celestial.sunElevation - 0.10) / 0.18, 0, 1);

      if (facingSun > 0.55 && sunAbove > 0.01 && celestial.sunElevation < 0.28) {
        tmpSunProj.copy(tmpSunWorld).multiplyScalar(420).add(camera.position).project(camera);
        u.uSunScreenPos.value.set(tmpSunProj.x * 0.5 + 0.5, tmpSunProj.y * 0.5 + 0.5);
        const sunCone = clamp((facingSun - 0.55) / 0.45, 0, 1);
        u.uSunGlowIntensity.value =
          Math.pow(sunCone, 2.2) * sunAbove * lowSunMask * (0.025 + 0.045 * golden);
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
