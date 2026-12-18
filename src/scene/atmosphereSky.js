/**
 * M2-3 analytic atmosphere + shared 2D cloud layer.
 *
 * Single source of truth for the analytic sky used by the sky dome, the ocean
 * reflection & the ocean horizon blend (plan P0-05: 「抽 atmosphereSky 同源给
 * 天穹/海面反射/雾」). M2-3 upgrades the M2-2 3-band+halo model to an
 * analytic-scattering hybrid while keeping the same 9-argument contract:
 * - per-channel Rayleigh transmittance βR (view & sun airmass): sight-lines
 *   near the horizon cross more air (B≫G≫R extinction), and the sun glow/disc
 *   takes the sunlight colour after atmospheric passage — high sun stays pale
 *   white, low sun turns amber (sun azimuth/elevation consistent);
 * - Henyey-Greenstein Mie forward scattering drives the solar aureole;
 * - horizon haze band (地平线雾霭): cool grey-blue veil, warm on the sun side;
 * - Venus belt (维纳斯带): muted anti-solar twilight band;
 * - moon disc/halo and milky way kept from M2-2.
 *
 * The shared 2D procedural cloud layer (plan P0-06 ②, MVP 2D scope) lives in
 * CLOUD_LAYER_GLSL: the view direction is projected onto a cloud sheet,
 * density = coverage-eroded broad field × detail/erosion from a shared noise
 * texture, 2-tap cheap self-shadow toward the sun, day/night palette tinting,
 * moonlit night forms and stretched high cirrus. Both the sky dome and the
 * ocean reflection call atmosphereCloudLayer() so the sea mirrors the *same*
 * sky and clouds — one implementation, zero forks.
 *
 * `dir`, `sunDir` and `moonDir` must be normalized by the caller.
 */
export const ATMOSPHERE_SKY_GLSL = /* glsl */ `
  // Cheap value-noise hash shared by the moon disc maria and the Milky Way band.
  float atmHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }
  float atmNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(atmHash(i), atmHash(i + vec2(1.0, 0.0)), u.x),
      mix(atmHash(i + vec2(0.0, 1.0)), atmHash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  vec3 atmosphereSky(
    vec3 dir,
    vec3 sunDir,
    vec3 moonDir,
    vec3 zenithColor,
    vec3 midColor,
    vec3 horizonColor,
    vec3 sunGlowColor,
    float sunsetFactor,
    float nightFactor,
    float moonPhase
  ) {
    float up = clamp(dir.y, 0.0, 1.0);

    // ---- Analytic Rayleigh: per-channel optical depth vs view elevation ----
    // βR with B≫G≫R; sight-lines grazing the horizon cross far more air.
    vec3 betaR = vec3(0.36, 0.90, 2.12);
    float viewAirmass = 1.0 / max(dir.y * 0.62 + 0.115, 0.062);
    vec3 rayleighTint = exp(-betaR * viewAirmass * 0.055);

    // 3-stop atmospheric sky gradient (palette keyframes keep the day cycle smooth):
    // Horizon (warm gold/apricot) -> Mid Band -> Zenith (deep cobalt/indigo)
    float lowerBand = smoothstep(0.0, 0.25, up);
    float upperBand = smoothstep(0.18, 0.78, up);
    vec3 sky = mix(horizonColor, midColor, lowerBand);
    sky = mix(sky, zenithColor, upperBand);

    // Rayleigh altitude tint: saturates the zenith, warms/veils the horizon band
    sky *= mix(vec3(1.0), rayleighTint, 0.45);

    // Seamless below-horizon blend matching horizon color
    if (dir.y < 0.0) {
      sky = mix(horizonColor, midColor * 0.7, clamp(-dir.y * 4.5, 0.0, 1.0));
    }

    // Sunlight colour after atmospheric passage (elevation-consistent sun):
    // high sun ~white, low sun ~amber
    float sunAirmass = 1.0 / max(sunDir.y * 0.85 + 0.10, 0.055);
    vec3 sunTransmit = exp(-betaR * sunAirmass * 0.075);

    // Solar aureole: Mie forward scattering (Henyey-Greenstein, g=0.68) + tight halo
    // + luminous disc (pow bases protected >= 1e-4)
    float sunCos = max(dot(dir, sunDir), 1e-4);
    float mieG = 0.68;
    float mieHG = (1.0 - mieG * mieG) / (12.566 * pow(1.0 + mieG * mieG - 2.0 * mieG * sunCos, 1.5));
    float sunHaloWide = mieHG * 2.1;
    float sunHaloTight = pow(sunCos, 54.0) * 0.55;
    float sunDisc = smoothstep(0.9985, 0.99945, sunCos) * 2.4;
    float sunVisibility = smoothstep(-0.08, 0.04, sunDir.y);

    sky += sunGlowColor * sunTransmit * (sunHaloWide + sunHaloTight) * sunVisibility;
    sky += vec3(1.0, 0.97, 0.88) * sunTransmit * sunDisc * sunVisibility;

    // Gentle directional horizon warmth concentrated near the sun azimuth
    float sunAzimuthGlow = pow(sunCos, 3.2) * pow(max(1.0 - up, 1e-4), 5.5) * sunsetFactor * 0.38;
    sky += sunGlowColor * sunAzimuthGlow;

    // Horizon haze band (地平线雾霭): cool grey-blue veil, warm on the sun side
    float hazeBand = exp(-max(dir.y + 0.012, 0.0) * 7.5) * smoothstep(-0.06, 0.02, dir.y);
    vec2 dirH = normalize(dir.xz + vec2(1e-4, 1e-4));
    vec2 sunH = normalize(sunDir.xz + vec2(1e-4, 1e-4));
    float sunAzH = max(dot(dirH, sunH), 0.0);
    float dayLight = clamp(1.0 - nightFactor, 0.0, 1.0);
    vec3 hazeCool = mix(midColor, vec3(0.60, 0.68, 0.80), 0.55);
    vec3 hazeWarm = mix(sunGlowColor, vec3(1.0, 0.80, 0.58), 0.35);
    vec3 hazeColor = mix(hazeCool, hazeWarm, clamp(pow(sunAzH, 2.2), 0.0, 1.0) * dayLight);
    sky = mix(sky, hazeColor, hazeBand * 0.24 * (0.30 + 0.70 * dayLight));

    // Venus belt: muted anti-solar twilight band floating slightly above the horizon
    float antiCos = max(dot(dirH, -sunH), 0.0);
    float beltElev = clamp(1.0 - abs(up - 0.075) * 6.5, 0.0, 1.0);
    float venusBelt = pow(antiCos, 3.5) * beltElev * sunsetFactor;
    sky += vec3(0.30, 0.26, 0.38) * venusBelt * 0.42;
    sky += vec3(0.44, 0.34, 0.30) * venusBelt * 0.22;

    // Luminous moon disc (phase-clipped crescent/gibbous with maria noise)
    // & dreamy silver-blue night halo.
    float moonCos = max(dot(dir, moonDir), 1e-4);
    float moonVis = smoothstep(-0.05, 0.08, moonDir.y) * (0.28 + 0.72 * nightFactor);
    float moonHaloWide = pow(moonCos, 10.0) * 0.14;
    float moonHaloTight = pow(moonCos, 85.0) * 0.42;
    float moonDiscMask = smoothstep(0.9982, 0.99905, moonCos);
    // Local disc coordinates (unit radius ~ the 0.045 rad disc) for the terminator.
    vec3 moonRight = normalize(cross(moonDir, vec3(0.0, 1.0, 0.0)) + vec3(1e-5, 0.0, 0.0));
    vec3 moonUp = cross(moonRight, moonDir);
    vec2 mp = vec2(dot(dir, moonRight), dot(dir, moonUp)) / 0.045;
    float phaseAngle = moonPhase * 6.2831853;
    float termX = cos(phaseAngle) * sqrt(max(1.0 - mp.y * mp.y, 0.0));
    float litSide = moonPhase < 0.5 ? 1.0 : -1.0;
    float moonLit = smoothstep(termX - 0.07, termX + 0.07, mp.x * litSide);
    float maria = 0.72 + 0.28 * atmNoise(mp * 2.6 + 11.3);
    float moonDisc = moonDiscMask * moonLit * maria;
    sky += vec3(0.45, 0.65, 1.0) * (moonHaloWide + moonHaloTight) * moonVis;
    sky += vec3(0.95, 0.98, 1.0) * moonDisc * moonVis * 0.9;

    // Milky Way: anisotropic band around the galactic great circle (mwCoord),
    // broken by 2D fbm-ish noise with a dark dust lane; night-gated squared.
    float moonIllum = 0.5 - 0.5 * cos(phaseAngle);
    float mwCoord = abs(dot(dir, normalize(vec3(0.42, 0.25, -0.87))));
    float mwBand = exp(-mwCoord * mwCoord * 16.0) * smoothstep(0.04, 0.45, up);
    float mwNoise = atmNoise(dir.xz * 5.2 + dir.y * 2.7) * 0.6 + atmNoise(dir.xz * 13.1 - dir.y * 4.2) * 0.4;
    float mwDust = smoothstep(0.42, 0.72, atmNoise(dir.xz * 8.4 + 3.1));
    float milkyWay = mwBand * nightFactor * nightFactor;
    sky += vec3(0.015, 0.03, 0.07) * milkyWay * (0.55 + 0.9 * mwNoise) * (1.0 - 0.55 * mwDust);
    // Moonlit band: the same great-circle coordinate picks up cool silver light
    // from the moon (widened, soft, scaled by illumination and moon height).
    float moonBand = mwBand * nightFactor * smoothstep(0.0, 0.32, moonDir.y) * moonIllum;
    sky += vec3(0.055, 0.075, 0.115) * moonBand * (0.6 + 0.5 * mwNoise);

    return sky;
  }
`;

/**
 * Shared cloud-sheet density field (M2-3). Single source used by the sky dome,
 * the ocean reflection AND the F2c cloud shadows, so the shadow footprint is
 * the very same cloud that is drawn overhead.
 * Needs `uniform sampler2D uCloudTex` declared by the embedding shader, passed
 * in as `cloudTex`.
 */
export const CLOUD_DENSITY_GLSL = /* glsl */ `
  // Density = coverage-eroded broad field x detail/erosion channels.
  // Texture channels: R broad Perlin field, G mid detail, B high-freq erosion,
  // A inverted Worley (cirrus breakup).
  float cloudSheetDensity(vec2 uv, sampler2D cloudTex, float coverage) {
    vec4 n = texture2D(cloudTex, uv);
    float base = smoothstep(1.0 - coverage, 1.0 - coverage + 0.35, n.r);
    float detail = n.g * 0.68 + n.b * 0.32;
    // detail carves soft edges; cores stay solid so blobs read puffy, not shredded
    return clamp(max(base * (0.40 + 0.60 * detail), base * base * 0.85), 0.0, 1.0);
  }
`;

/**
 * Shared 2D procedural cloud layer (M2-3 / plan P0-06 ②).
 * One implementation projected by BOTH the sky dome and the ocean reflection.
 * Needs `uniform sampler2D uCloudTex` declared by the embedding shader, passed
 * in as `cloudTex`; drift offsets come from cloudDrift.js (unified wind field).
 */
export const CLOUD_LAYER_GLSL = /* glsl */ `
  ${CLOUD_DENSITY_GLSL}

  vec4 atmosphereCloudLayer(
    vec3 dir,
    sampler2D cloudTex,
    vec2 cloudOffset,
    vec2 cirrusOffset,
    float coverage,
    vec3 sunDir,
    vec3 moonDir,
    vec3 cloudLitColor,
    vec3 cloudShadowColor,
    vec3 sunTint,
    vec3 moonTint,
    float dayFactor,
    float sunsetFactor,
    float nightFactor
  ) {
    if (dir.y < 0.032) return vec4(0.0);

    // Project the view direction onto the cloud sheet; fade into the haze band
    // well before the projection blows up near the horizon.
    float up = dir.y;
    float sheetScale = up + 0.11;
    float horizDist = length(dir.xz) / sheetScale;
    vec2 uv = dir.xz / sheetScale * 0.5 + cloudOffset;
    float density = cloudSheetDensity(uv, cloudTex, coverage);
    density *= 1.0 - smoothstep(4.2, 7.6, horizDist);

    // Lighting: cheap 2-tap self-shadow marched toward the sun azimuth on the
    // sheet; skipped entirely on clear-sky pixels
    vec2 sunAz = normalize(sunDir.xz + vec2(1e-4, 1e-4));
    float sunSlant = clamp(sunDir.y, 0.12, 1.0);
    float selfShadow = 1.0;
    if (density > 0.004) {
      float d2 = cloudSheetDensity(uv + sunAz * (0.055 / sunSlant), cloudTex, coverage);
      float d3 = cloudSheetDensity(uv + sunAz * (0.13 / sunSlant), cloudTex, coverage);
      float occlusion = clamp(d2 * 0.55 + d3 * 0.45 - density * 0.5, 0.0, 1.0);
      selfShadow = exp(-occlusion * 4.2);
    }
    float lum = clamp(0.24 + 0.76 * selfShadow, 0.0, 1.0);

    // Day: near-white crowns with sky-shaded bases; low sun gilds the light
    // (sun azimuth warmth); looking toward the sun adds a silver/gold rim.
    float towardSun = pow(max(dot(dir, sunDir), 0.0), 6.0);
    vec3 litColor = mix(cloudLitColor, sunTint, clamp(sunsetFactor * 0.62 + towardSun * 0.38, 0.0, 1.0));
    vec3 cloudCol = mix(cloudShadowColor, litColor, lum);

    // Night: faint silver moonlit forms; day/night crossfade uses the same
    // factors as the sky dome (no second lighting model).
    float moonUp = smoothstep(-0.05, 0.10, moonDir.y);
    vec3 moonCloud = moonTint * (0.30 + 0.42 * moonUp);
    cloudCol = mix(cloudCol, moonCloud, nightFactor);
    float alpha = smoothstep(0.06, 0.72, density) * 0.94 * mix(1.0, 0.22 + 0.20 * moonUp, nightFactor);

    // Stretched high cirrus: thin anisotropic streaks drifting a bit faster.
    vec2 cirrusUv = dir.xz / sheetScale * vec2(0.22, 0.95) + cirrusOffset;
    vec4 cn = texture2D(cloudTex, cirrusUv);
    float cirrus = smoothstep(0.55, 0.90, cn.r * 0.55 + cn.a * 0.45) * (1.0 - smoothstep(3.4, 7.0, horizDist));
    vec3 cirrusCol = mix(cloudCol, litColor, 0.55);
    float cirrusAlpha = cirrus * 0.16 * mix(1.0, 0.40, nightFactor);

    float outAlpha = clamp(alpha + cirrusAlpha, 0.0, 0.95);
    vec3 col = (cloudCol * alpha + cirrusCol * cirrusAlpha) / max(outAlpha, 1e-4);
    return vec4(col, outAlpha);
  }

  // Reflection variant: same field & lighting, 2 taps instead of 4 (no
  // self-shadow march). Used by the ocean, where distortions hide the
  // difference and the pixel budget matters most.
  vec4 atmosphereCloudLayerCheap(
    vec3 dir,
    sampler2D cloudTex,
    vec2 cloudOffset,
    vec2 cirrusOffset,
    float coverage,
    vec3 sunDir,
    vec3 moonDir,
    vec3 cloudLitColor,
    vec3 cloudShadowColor,
    vec3 sunTint,
    vec3 moonTint,
    float dayFactor,
    float sunsetFactor,
    float nightFactor
  ) {
    if (dir.y < 0.032) return vec4(0.0);
    float up = dir.y;
    float sheetScale = up + 0.11;
    float horizDist = length(dir.xz) / sheetScale;
    vec2 uv = dir.xz / sheetScale * 0.5 + cloudOffset;
    float density = cloudSheetDensity(uv, cloudTex, coverage);
    density *= 1.0 - smoothstep(4.2, 7.6, horizDist);

    float towardSun = pow(max(dot(dir, sunDir), 0.0), 6.0);
    vec3 litColor = mix(cloudLitColor, sunTint, clamp(sunsetFactor * 0.62 + towardSun * 0.38, 0.0, 1.0));
    vec3 cloudCol = mix(cloudShadowColor, litColor, 0.62);

    float moonUp = smoothstep(-0.05, 0.10, moonDir.y);
    vec3 moonCloud = moonTint * (0.30 + 0.42 * moonUp);
    cloudCol = mix(cloudCol, moonCloud, nightFactor);
    float alpha = smoothstep(0.06, 0.72, density) * 0.94 * mix(1.0, 0.22 + 0.20 * moonUp, nightFactor);

    vec2 cirrusUv = dir.xz / sheetScale * vec2(0.22, 0.95) + cirrusOffset;
    vec4 cn = texture2D(cloudTex, cirrusUv);
    float cirrus = smoothstep(0.55, 0.90, cn.r * 0.55 + cn.a * 0.45) * (1.0 - smoothstep(3.4, 7.0, horizDist));
    vec3 cirrusCol = mix(cloudCol, litColor, 0.55);
    float cirrusAlpha = cirrus * 0.16 * mix(1.0, 0.40, nightFactor);

    float outAlpha = clamp(alpha + cirrusAlpha, 0.0, 0.95);
    vec3 col = (cloudCol * alpha + cirrusCol * cirrusAlpha) / max(outAlpha, 1e-4);
    return vec4(col, outAlpha);
  }
`;
