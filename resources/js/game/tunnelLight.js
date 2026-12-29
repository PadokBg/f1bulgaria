/**
 * One tunnel light model for everything that must agree inside a tunnel: the
 * road, the walls, the car paint's sky light, the cockpit key and ambient,
 * and the scripted auto-exposure darkness.
 *
 * Indirect light (sky, hemisphere, IBL) is scaled by an openness k: 1 in the
 * open, kInside deep in the tunnel, eased over rampM metres inward from each
 * portal. The luminaires add `luminance · (1 − k)`. Deep inside the lamps
 * carry the bore (about 80 % of the road's light at Monaco's day sky, step 5
 * QA): with the sky left at 10 % and lamps a third of that, the residual
 * IBL sky lit the interior navy blue. The interior sits about 4 stops under
 * sunlit asphalt (TUNNEL_LIGHT.evBelowSun; the exposure keys meter 3.9), not
 * a real tunnel's 5–6: in this game's light units the IBL sky on the road is
 * as strong as the sun, and the level is the one the AE was keyed on (a
 * darker bore lengthens the entry). The ramp lies inside the portals, so
 * nothing outside a tunnel ever darkens.
 *
 * Progress is lap metres (circuit.tunnel {from, to}); `to <= from` means no
 * tunnel. The road samples the same function in GLSL (TUNNEL_OPENNESS_GLSL)
 * from a vec4 (from, to, rampM, kInside). The car and cockpit use the car's
 * progress, AE and flare the camera's. Leaf module: no imports.
 */

/**
 * Linear sRGB of a blackbody at `kelvin` (Kang et al. 2002 Planckian locus in
 * CIE xy, then XYZ → linear sRGB/D65), scaled to Rec. 709 luminance 1.
 * Valid 1667–25000 K (clamped).
 *
 * @param {number} kelvin
 * @param {number[]|Float32Array} [out]
 * @returns {number[]|Float32Array} `out`
 */
export function cctToLinearSrgb(kelvin, out = [0, 0, 0]) {
    const t = Math.min(Math.max(Number(kelvin) || 6500, 1667), 25000);
    const t2 = t * t;
    const t3 = t2 * t;
    const x = t <= 4000
        ? -0.2661239e9 / t3 - 0.2343589e6 / t2 + 0.8776956e3 / t + 0.179910
        : -3.0258469e9 / t3 + 2.1070379e6 / t2 + 0.2226347e3 / t + 0.240390;
    const x2 = x * x;
    const x3 = x2 * x;
    let y;
    if (t <= 2222) {
        y = -1.1063814 * x3 - 1.34811020 * x2 + 2.18555832 * x - 0.20219683;
    } else if (t <= 4000) {
        y = -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867;
    } else {
        y = 3.0817580 * x3 - 5.87338670 * x2 + 3.75112997 * x - 0.37001483;
    }
    const X = x / y;
    const Z = (1 - x - y) / y;
    const r = Math.max(3.2404542 * X - 1.5371385 - 0.4985314 * Z, 0);
    const g = Math.max(-0.9692660 * X + 1.8760108 + 0.0415560 * Z, 0);
    const b = Math.max(0.0556434 * X - 0.2040259 + 1.0572252 * Z, 0);
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    out[0] = r / luma;
    out[1] = g / luma;
    out[2] = b / luma;

    return out;
}

/**
 * Neutral LED (owner decision O4, ultra plan v2): 5000 K [E; 4500–5700
 * allowed]. The colour is luminance-normalised, so the level and the stops
 * below stay as derived from IRRADIANCE and kInside.
 */
const CCT_K = 5000;
/**
 * The sky left deep inside a bore of the Monaco tunnel's length (a few per
 * cent through the portals and the gallery's openings). Step 5 QA: at 0.1 the
 * residual IBL sky was 82 % of the lit road's light and tinted it navy.
 */
const K_INSIDE = 0.02;
/**
 * Monaco's sunlit asphalt, in three.js light units: about 2.2·sin 52° of sun
 * plus the sky. The sky is the game's: the scene's IBL (environmentIntensity
 * 0.5 of the HDRI) and the hemisphere fill on an upward-facing road,
 * [measured] 2.6 at Monaco's day preset (step 5 QA, the lit road's
 * scene-linear decomposition: sky ÷ lamps per unit irradiance), the
 * calibration sky; weaker skies (golden, overcast) down to about 1.9
 * [estimate] leave the lamps a larger share (tunnel-light-selftest).
 */
const SUN_ON_ASPHALT = 2.2 * Math.sin((52 * Math.PI) / 180);
const SKY_REFERENCE = 2.6;
/**
 * Luminaire irradiance on an upward-facing surface, in the same units (a
 * DirectionalLight's intensity·cos). [Calibrated] So that the lit interior,
 * lamps plus kInside of the sky, keeps the level the step-5 exposure keys
 * metered (≈ 0.28: 4 stops under sunlit asphalt) with the lamps ≈ 80 % of it
 * at the calibration sky, and more under a weaker one.
 */
const IRRADIANCE = 0.23;
/**
 * The onboard exposure key's ΔD = D_lit − D_today (exposureKeys.js, Monaco,
 * metered through the wired copy on 09.10.2026: 2.875 − 1.062 EV): how much
 * darker the metered frame gets when the bore is lit by P0. [Calibrated;
 * tunnel-light-selftest pins it to the keys.] Smaller than the road's own
 * drop (log2(SKY_REFERENCE / interior) = 3.2): the lamps light the walls as
 * much as the road, and the LED strip does not darken at all.
 */
const ONBOARD_DELTA_D = 1.813;
/**
 * What the eye's (and the scripted camera's) compensation adds on top of the
 * keys' ΔD in a lit bore, [desktop, phone] EV. [Calibrated: step 5 fix QA
 * U6, the pilot view's displayed log-mean, lit vs unlit.] The reference
 * meter rejects the near field (the car's body, the road under the nose),
 * which loses the whole open sky and darkens more than the far world the
 * keys follow (desktop: the pilot frame read 0.45 EV under today's with ΔD
 * alone and the cockpit at today's, 0.14 EV over with 0.62). A phone's bore
 * is sunlit today (no shadow casters): its pilot frame read 2.06 EV under
 * today's with ΔD alone and 0.47 over with 2.69 (in the dark bore the
 * phone's tone map gives more than an EV per EV).
 */
const EYE_EXTRA_EV = Object.freeze([0.47, 2.1]);
const COLOR = Object.freeze(cctToLinearSrgb(CCT_K));

/**
 * The interior's irradiance on an upward-facing surface deep inside: the
 * shader's `sky·k + lamps·(1 − k)` at k = kInside (also the selftest's).
 *
 * @param {number} sky  Sky irradiance on asphalt in the open
 * @returns {number}
 */
function interior(sky) {
    return K_INSIDE * sky + IRRADIANCE * (1 - K_INSIDE);
}

/**
 * @type {Readonly<{
 *   kInside: number, rampM: number, cctK: number, irradiance: number,
 *   color: ReadonlyArray<number>, luminance: ReadonlyArray<number>,
 *   evBelowSun: number, eyeExtraEV: ReadonlyArray<number>,
 *   cockpitScale: ReadonlyArray<number>
 * }>}
 */
export const TUNNEL_LIGHT = Object.freeze({
    /** Share of the sky/IBL light left deep inside. */
    kInside: K_INSIDE,
    /** Metres from a portal to full tunnel light, measured inward. */
    rampM: 15,
    /** Neutral LED (the reference's modern Monaco tunnel), not the old orange halogen. Owner decision O4 (5000 K). */
    cctK: CCT_K,
    irradiance: IRRADIANCE,
    /** Unit-luminance linear sRGB of cctK. */
    color: COLOR,
    /** color · irradiance: what the road/wall patch adds as `irradiance += luminance·(1 − k)`. */
    luminance: Object.freeze(COLOR.map((channel) => channel * IRRADIANCE)),
    /**
     * The interior against sunlit asphalt at the calibration sky, derived from
     * the constants above: the skid marks' tone and the lit darkness of a
     * tunnel circuit the exposure keys have not metered.
     */
    evBelowSun: Math.log2((SUN_ON_ASPHALT + SKY_REFERENCE) / interior(SKY_REFERENCE)),
    /** [desktop, phone] EV on top of the keys' ΔD for the eye and the scripted camera (atmosphere keys[4]). */
    eyeExtraEV: EYE_EXTRA_EV,
    /**
     * The cockpit's light in the lit bore over today's, [desktop, phone]:
     * 2^−(ΔD + eyeExtraEV), so the cockpit darkens with the world it sits in
     * (cockpitLighting TUNNEL_LIT), and the pilot's eye, which lifts the bore
     * by as much, gives it back at today's level and balance.
     */
    cockpitScale: Object.freeze(EYE_EXTRA_EV.map((extra) => 2 ** -(ONBOARD_DELTA_D + extra))),
});

/**
 * How deep in the tunnel a point is: 0 outside and at the portals, 1 once
 * rampM metres inside (smoothstep, so the road shows no Mach band).
 *
 * @param {number} progressM Lap metres
 * @param {{from: number, to: number}|null|undefined} tunnel circuit.tunnel
 * @param {{rampM: number}} [light]
 * @returns {number}
 */
export function tunnelInside(progressM, tunnel, light = TUNNEL_LIGHT) {
    if (!tunnel || !(tunnel.to > tunnel.from) || !Number.isFinite(progressM)) {
        return 0;
    }
    const depth = Math.min(progressM - tunnel.from, tunnel.to - progressM);
    const t = Math.min(Math.max(depth / Math.max(light.rampM, 1e-3), 0), 1);

    return t * t * (3 - 2 * t);
}

/**
 * Openness k: the factor on sky, hemisphere and IBL light.
 *
 * @param {number} progressM Lap metres
 * @param {{from: number, to: number}|null|undefined} tunnel circuit.tunnel
 * @param {{rampM: number, kInside: number}} [light]
 * @returns {number} 1 in the open, light.kInside deep inside
 */
export function tunnelOpenness(progressM, tunnel, light = TUNNEL_LIGHT) {
    return 1 + (light.kInside - 1) * tunnelInside(progressM, tunnel, light);
}

/**
 * Packs the GLSL vec4 (from, to, rampM, kInside). No tunnel packs from > to,
 * which the shader reads as "open everywhere", so one program serves every
 * circuit and nothing recompiles.
 *
 * @template {{x: number, y: number, z: number, w: number, set: Function}|number[]|Float32Array} T
 * @param {{from: number, to: number}|null|undefined} tunnel
 * @param {T} out A THREE.Vector4 (anything with x..w and set) or an array of 4
 * @param {{rampM: number, kInside: number}} [light]
 * @returns {T} `out`
 */
export function writeTunnelUniform(tunnel, out, light = TUNNEL_LIGHT) {
    const on = Boolean(tunnel) && tunnel.to > tunnel.from;
    const from = on ? tunnel.from : 1;
    const to = on ? tunnel.to : 0;
    const ramp = Math.max(light.rampM, 1e-3);
    if (typeof out.set === 'function' && 'w' in out) {
        out.set(from, to, ramp, light.kInside);
    } else {
        out[0] = from;
        out[1] = to;
        out[2] = ramp;
        out[3] = light.kInside;
    }

    return out;
}

/**
 * GLSL twin of tunnelInside/tunnelOpenness (include-guarded). `tunnel` is the
 * vec4 from writeTunnelUniform.
 */
export const TUNNEL_OPENNESS_GLSL = /* glsl */ `
#ifndef PADOK_TUNNEL_OPENNESS
#define PADOK_TUNNEL_OPENNESS
float padokTunnelInside( float s, vec4 tunnel ) {
	float depth = min( s - tunnel.x, tunnel.y - s );
	return tunnel.y > tunnel.x ? smoothstep( 0.0, max( tunnel.z, 1e-3 ), depth ) : 0.0;
}
float padokTunnelOpenness( float s, vec4 tunnel ) {
	return mix( 1.0, tunnel.w, padokTunnelInside( s, tunnel ) );
}
#endif
`;
