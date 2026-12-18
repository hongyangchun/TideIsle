/**
 * M2-2 ocean A-batch ③: shared atmospheric sky GLSL.
 *
 * Single source of truth for the analytic sky model used by the sky dome, the
 * ocean reflection & the ocean horizon blend (plan P0-05: 「抽 atmosphereSky
 * 同源给天穹/海面反射/雾」). The math is moved verbatim from createSky.js so
 * sky visuals stay identical while the water now reflects the *same* sky.
 * `dir`, `sunDir` and `moonDir` must be normalized by the caller.
 */
export const ATMOSPHERE_SKY_GLSL = /* glsl */ `
  vec3 atmosphereSky(
    vec3 dir,
    vec3 sunDir,
    vec3 moonDir,
    vec3 zenithColor,
    vec3 midColor,
    vec3 horizonColor,
    vec3 sunGlowColor,
    float sunsetFactor,
    float nightFactor
  ) {
    float up = clamp(dir.y, 0.0, 1.0);

    // 3-stop atmospheric sky gradient:
    // Horizon (warm gold/apricot) -> Mid Band (peach/rose/lavender) -> Zenith (deep cobalt/indigo)
    float lowerBand = smoothstep(0.0, 0.25, up);
    float upperBand = smoothstep(0.18, 0.78, up);
    vec3 sky = mix(horizonColor, midColor, lowerBand);
    sky = mix(sky, zenithColor, upperBand);

    // Seamless below-horizon blend matching horizon color
    if (dir.y < 0.0) {
      sky = mix(horizonColor, midColor * 0.7, clamp(-dir.y * 4.5, 0.0, 1.0));
    }

    // Solar atmospheric scatter halo + luminous solar disc (pow bases protected >= 1e-4)
    float sunCos = max(dot(dir, sunDir), 1e-4);
    float sunHaloWide = pow(sunCos, 7.0) * (0.16 + 0.32 * sunsetFactor);
    float sunHaloTight = pow(sunCos, 54.0) * 0.55;
    float sunDisc = smoothstep(0.9985, 0.99945, sunCos) * 2.4;
    float sunVisibility = smoothstep(-0.08, 0.04, sunDir.y);

    sky += sunGlowColor * (sunHaloWide + sunHaloTight) * sunVisibility;
    sky += vec3(1.0, 0.97, 0.88) * sunDisc * sunVisibility;

    // Gentle directional horizon warmth concentrated near the sun azimuth
    float sunAzimuthGlow = pow(sunCos, 3.2) * pow(max(1.0 - up, 1e-4), 5.5) * sunsetFactor * 0.38;
    sky += sunGlowColor * sunAzimuthGlow;

    // Luminous full moon disc & dreamy silver-blue night halo
    float moonCos = max(dot(dir, moonDir), 1e-4);
    float moonVis = smoothstep(-0.05, 0.08, moonDir.y) * (0.28 + 0.72 * nightFactor);
    float moonHaloWide = pow(moonCos, 10.0) * 0.14;
    float moonHaloTight = pow(moonCos, 85.0) * 0.42;
    float moonDisc = smoothstep(0.9982, 0.99905, moonCos) * 1.85;
    sky += vec3(0.45, 0.65, 1.0) * (moonHaloWide + moonHaloTight) * moonVis;
    sky += vec3(0.95, 0.98, 1.0) * moonDisc * moonVis;

    // Subtle Milky Way diagonal glow at deep night
    float mwCoord = abs(dot(dir, normalize(vec3(0.42, 0.25, -0.87))));
    float milkyWay = exp(-mwCoord * mwCoord * 16.0) * smoothstep(0.04, 0.45, up) * nightFactor;
    sky += vec3(0.015, 0.03, 0.07) * milkyWay;

    return sky;
  }
`;
