import * as THREE from 'three';
import { CARBON_TWILL_SCALE, createCockpitLighting } from './cockpitLighting.js';
import { COVERAGE_BLENDING } from './cockpitShared.js';

// The suit's red trim: the ivory gloves' piping, the cuff of their sleeves.
const SUIT_RED = 0xb53c3f;

/**
 * Linear R:G:B weights of every cockpit carbon, normalised to blue: grey with
 * a fifth of the bias of the car's `carbon` slot #2B2E33 (0.7297 : 0.8253 : 1).
 * Until W7 the cockpit kept that slot's whole hue. But Neutral subtracts the
 * smallest channel from a dark colour, so a blue bias comes out of its toe as
 * navy: under the blue light of shade the tub showed (17, 35, 54). Grey carbon
 * stays grey there, and the last fifth keeps it from turning brown in golden
 * light. The hue decides nothing about brightness: see carbonTone.
 */
export const CARBON_HUE = Object.freeze([0.946, 0.965, 1]);

/**
 * sRGB hex of a carbon albedo with CARBON_HUE at the given linear
 * luminance.
 *
 * @param {number} luminance
 * @returns {number}
 */
function carbonTone(luminance) {
    const [r, g, b] = CARBON_HUE;
    const scale = luminance / (0.2126 * r + 0.7152 * g + 0.0722 * b);
    return new THREE.Color().setRGB(r * scale, g * scale, b * scale).getHex();
}

/**
 * Cockpit carbon (wheel shell, tub, panel face). Scene-referred: lit by the
 * rig and tone-mapped like the world, it lands at sRGB ~45-90 by day instead
 * of the old navy crush. At equal luminance grey loses more to the toe than
 * blue does, so this is 6% over the blue carbon's 0.17, to hold the shaded
 * tub's brightness. Not more: from sun to shade this large area swings by up
 * to 0.095 in luminance on phones and Low, its brightest threads a little
 * more, and the flash meter counts a step of 0.10.
 */
const CARBON = carbonTone(0.18);
const CARBON_CSS = `#${CARBON.toString(16).padStart(6, '0')}`;
const CARBON_BYTES = [(CARBON >> 16) & 0xff, (CARBON >> 8) & 0xff, CARBON & 0xff, 255];

/**
 * Every colour the camera-space cockpit paints, as ALBEDO: numbers are sRGB
 * hex decoded to linear by shade() (and multiplied by baked occlusion only);
 * strings are canvas styles for printed surfaces (arrays of them, gradient
 * stops); byte arrays are 1x1 texture fallbacks for environments without a
 * canvas. Light comes from the rig in cockpitLighting, never from these values.
 *
 * Darks are lifted well above physical carbon/rubber on purpose (see
 * cockpitLighting LIGHT_TUNING): the cockpit shares the world's exposure, and
 * the darkest surfaces must stay out of the steep part of Neutral's toe.
 * `display` is the exception: the screen is self-lit and keeps display values.
 *
 * The wheel keeps a single warm accent: Padok red only on the shift-paddle
 * tips, the MULTI dot and the wordmark dot. Saturated caps are reserved for
 * the six coded functions (F1 Academy's colour code; OT orange after
 * Mercedes, BOOST violet by estimate); N is white ("gear selection"), and
 * SM, DRINK and PC stay neutral.
 */
export const PALETTE = deepFreeze({
    wheel: {
        body: CARBON,
        paddle: carbonTone(0.233),
        // The shift paddles' end caps: a separate part, so the edge is crisp.
        paddleTip: 0xd02a22,
        // Titanium launch-clutch paddles.
        clutch: 0xa9acb0,
        screenBezel: 0x353538,
        // Kept under 1/1.2 of the darkest glove palm (cockpitHands colourways).
        grip: 0x656567,
        thumbRest: 0x707072,
        // Anodised bezels and rocker frames (alloy); wells fall into the dark.
        buttonBezel: 0xa6a8aa,
        buttonWell: 0x383a3d,
        // Baked into the cap shoulders on low power (no glint geometry).
        buttonGlint: 0xe5e7e8,
        // The raised rims round N and PL, and the rocker paddles.
        guardRing: 0x3a3c40,
        rocker: 0x4a4d52,
        capRadio: 0x4fae6a,
        capBoost: 0x8a64cf,
        capRain: 0x4a74c9,
        capOvertake: 0xe8872c,
        capMark: 0xe0b94a,
        capPitLimiter: 0xc8453e,
        capNeutral: 0xe3e4e5,
        capSteel: 0x8f9398,
        capGraphite: 0x5b5f65,
        // Anodised rotaries: STRAT blue, MULTI navy with a red dot, MODE silver.
        rotaryBezel: 0xaaacad,
        knobStrat: 0x3f64b8,
        knobMulti: 0x2c3a66,
        knobMode: 0xb8bbbe,
        multiDot: 0xd8231d,
        pointerLight: 0xe9eaeb,
        // The dark pointer on the silver MODE knob.
        rotaryPointer: 0x383a3c,
        // Differential thumb rollers, desaturated to anodised tones.
        rollerEntry: 0x6fb3d6,
        rollerMid: 0x3d5cae,
        rollerExit: 0x9a3b36,
        rollerHighSpeed: 0x4f9d6b,
    },
    panel: {
        // Plain carbon: the weave and the lacquer's sheen come from the lit
        // panel's twill and reflections, never from the canvas. Alpha 255:
        // the 1x1 fallback reads as lacquered carbon on a masked panel.
        fallback: CARBON_BYTES,
        base: CARBON_CSS,
        // The matte printed switch plate (canvas alpha 0.5 masks its lacquer).
        // Against the lifted in-game carbon it tones ~0.45x as bright, so the
        // pod reads darker than in the spec's preview, and the legends keep
        // ~6:1 on it; '#7e8288' (~1.45x) would give the lighter pod back at
        // ~3:1 for the legends.
        plate: '#565a60',
        edgeHighlight: '#8b8d8e',
        slot: '#0e0f11',
        rotaryScale: '#b8babc',
        // MODE's harvest-to-deploy arc (green, amber, red) and its ticks.
        modeArc: ['#39c46a', '#e8c23a', '#e5483c'],
        tickOnArc: '#1d1e20',
        // Low power paints the N and PL guards instead of modelling them.
        guardPaint: '#6a6d72',
        // Titanium screws: head gradient, hex socket.
        screwHead: '#b3b5b6',
        screwEdge: '#8e9092',
        screwSocket: '#3f4043',
        label: '#dadbdc',
        logo: '#d1d3d4',
        brandDot: '#e10600',
        // The "BB 57" reminder tape.
        tape: '#ebe6d8',
        tapeInk: '#2a4fa8',
    },
    display: {
        fallback: [7, 14, 19, 255],
        glassTop: '#192b34',
        glassMiddle: '#081319',
        glassBottom: '#03090d',
        topEdge: '#5c7b88',
        ledTray: '#0a1218',
        ledGreen: '#41e69e',
        ledRed: '#fa625b',
        ledBlue: '#76b9ff',
        ledOff: '#23313a',
        ledGlint: '#d5eeec',
        ledGlintOff: '#33434c',
        divider: '#1c333e',
        caption: '#aac1cc',
        value: '#f1fbff',
        rpmCaption: '#9bb4c2',
        rpmValue: '#d2e8ef',
        rpmTrack: '#314952',
        rpmFill: '#48cbae',
        brand: '#55d6b2',
        mode: '#a1bac8',
    },
    halo: {
        frame: carbonTone(0.1),
        pillar: carbonTone(0.08),
    },
    shell: {
        /** Linear albedo of the tub lining (tubShade multiplies occlusion in). */
        carbon: Object.freeze(new THREE.Color(CARBON).toArray()),
        rail: carbonTone(0.19),
        // Desaturated oxblood: lit by the key, it dims in shade and at night
        // instead of reading as a bright red line along the rim.
        railPiping: 0x591f22,
        seam: carbonTone(0.03),
        seamStitch: 0x898a8b,
        fastenerHead: 0xaaacad,
        fastenerSlot: 0x38393b,
        frontLip: carbonTone(0.148),
    },
    // The ivory gloves (cockpitHands GLOVE_COLOURWAYS holds every set).
    glove: {
        fabric: 0xdddbd4,
        // Suede palm, thumb pad and strap: warm grey.
        suedeLight: 0x8c8880,
        cuff: 0xc4c2bc,
        chevron: SUIT_RED,
    },
    sleeve: {
        // All but plain grey: a cloth this dark, with any more blue in it,
        // comes out of Neutral's toe as navy in the shade (see CARBON_HUE).
        suit: 0x6d6d6e,
        trim: SUIT_RED,
    },
});

/**
 * Profile names from the baked-light era. Lighting now comes from the rig, so
 * a profile no longer changes the colours; the names stay accepted (and
 * unknown ones still throw) so every call site keeps working.
 */
const SHADE_PROFILES = new Set(['wheel', 'trim', 'glove', 'sleeve']);

const SOLID_KINDS = new Set(['carbon', 'rubber', 'controls', 'fabric', 'suit', 'padding', 'trim', 'alloy']);
const MAP_KINDS = new Set(['panel', 'display']);
/** The self-lit screen keeps display values on every path. */
const DISPLAY_OVERLAY = Object.freeze({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    fog: false,
    ...COVERAGE_BLENDING,
});
/**
 * The used tear-off film in the driver's hand (visor spec F4): unlit, lit by
 * its vertex colours (the tear-off writes sky reflection and dirt per vertex,
 * RGBA), seen from both sides, tone-mapped with the world like the lit kinds.
 */
const FILM_OVERLAY = Object.freeze({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: true,
    fog: false,
    side: THREE.DoubleSide,
    vertexColors: true,
    ...COVERAGE_BLENDING,
});
const vertexPosition = new THREE.Vector3();
const vertexNormal = new THREE.Vector3();

/**
 * Writes ALBEDO x OCCLUSION into vertex colours (contract K1). Directional
 * light is computed in the shader from the normals, so keep 'normal' and put
 * every ambient, cavity and contact term into `occlusion`; never bake light.
 * An indexed source is expanded (and disposed) so every face keeps its own
 * colour.
 *
 * Callbacks receive scratch vectors that are reused for the next vertex (and
 * shared by both callbacks of one vertex): read them, do not keep or mutate them.
 *
 * @param {THREE.BufferGeometry} source
 * @param {number|((index: number, position: THREE.Vector3, normal: THREE.Vector3) => number)} hex
 *   One sRGB albedo, or a per-vertex pick for pieces painted in several colours.
 * @param {{profile?: 'wheel'|'trim'|'glove'|'sleeve', occlusion?: number|((index: number, position: THREE.Vector3, normal: THREE.Vector3) => number)}} [options]
 *   occlusion (0..1) multiplies the albedo per vertex; profile is accepted for
 *   compatibility and has no effect.
 * @returns {THREE.BufferGeometry} Non-indexed geometry with a colour attribute.
 */
export function shade(source, hex, { profile = 'wheel', occlusion = 1 } = {}) {
    if (!SHADE_PROFILES.has(profile)) throw new Error(`Unknown cockpit shading profile: ${profile}`);
    const geometry = source.index ? source.toNonIndexed() : source;
    if (geometry !== source) source.dispose();
    const pickHex = typeof hex === 'function' ? hex : null;
    const color = new THREE.Color();
    if (!pickHex) color.set(hex);
    const normal = geometry.attributes.normal;
    const position = geometry.attributes.position;
    const occlusionAt = typeof occlusion === 'function' ? occlusion : null;
    const colors = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
        if (pickHex || occlusionAt) {
            vertexPosition.fromBufferAttribute(position, i);
            if (normal) vertexNormal.fromBufferAttribute(normal, i); else vertexNormal.set(0, 0, 1);
        }
        if (pickHex) color.set(pickHex(i, vertexPosition, vertexNormal));
        const occluded = occlusionAt ? occlusionAt(i, vertexPosition, vertexNormal) : occlusion;
        colors[i * 3] = color.r * occluded;
        colors[i * 3 + 1] = color.g * occluded;
        colors[i * 3 + 2] = color.b * occluded;
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.clearGroups();
    return geometry;
}

/**
 * Linear vertex colour of the woven tub lining: its carbon albedo times the
 * caller's occlusion and a gentle sky-visibility falloff below the rim. The
 * caller's occlusion is compressed towards 1: it was authored for baked
 * light, and at full strength the lit footwell would sink into Neutral's toe.
 *
 * @param {number} y Height below the design eye (cockpit space, rim ~0).
 * @param {number} occlusion 0..1 ambient occlusion of this vertex.
 * @returns {[number, number, number]}
 */
export function tubShade(y, occlusion) {
    const [red, green, blue] = PALETTE.shell.carbon;
    const t = THREE.MathUtils.clamp((y + 0.3) / 0.3, 0, 1);
    const light = (0.5 + 0.5 * occlusion) * (0.9 + 0.1 * t * t * (3 - 2 * t));
    return [light * red, light * green, light * blue];
}

/**
 * @typedef {object} CockpitMaterialContext Reused every frame; do not retain.
 * @property {THREE.Group} group
 * @property {THREE.Group} steeringWheel
 * @property {THREE.Camera|null} camera telemetry.camera, else the camera the
 *   cockpit group hangs from (Game.js parents it to the view camera).
 * @property {{bloom?: boolean}|null} telemetry The cockpit telemetry; `bloom`
 *   (this frame has a bloom pass) lets emitters stay above 1.
 */

/**
 * @typedef {ReturnType<typeof createCockpitMaterials>} CockpitMaterials
 */

/**
 * Single owner of the cockpit's GPU look. Lit kinds are small ShaderMaterials
 * from cockpitLighting that share one set of rig uniforms (updated once per
 * frame in update()) and differ only in their surface response, so every
 * plain vertex-coloured kind runs the same program per tier; the woven
 * 'carbon' (twill, metre UVs) has its own. Materials are created on first
 * use, so a module's private set holds only what that module draws.
 *
 * | Kind              | Mesh                                             | Built by       | Lit / tone-mapped |
 * |-------------------|--------------------------------------------------|----------------|-------------------|
 * | get('carbon')     | cockpit-wheel-body (shell, paddles): lacquered   | cockpitWheel   | yes / yes         |
 * |                   | twill, UVs in wheel-local metres                 |                |                   |
 * | get('rubber')     | cockpit-wheel-grips (grips, thumb rests)         | cockpitWheel   | yes / yes         |
 * | get('alloy')      | cockpit-wheel-alloy (anodised bezels, rotaries,  | cockpitWheel   | yes / yes         |
 * |                   | knobs, thumb rollers, rocker frames)             |                |                   |
 * | get('controls')   | cockpit-wheel-controls (caps, guards, rockers,   | cockpitWheel   | yes / yes         |
 * |                   | pointers, housing)                               |                |                   |
 * | get('fabric')     | driver-racing-gloves, driver-digits              | cockpitHands   | yes / yes         |
 * | get('suit')       | driver forearms (sleeves, gauntlets)             | cockpitHands   | yes / yes         |
 * | get('padding')    | cockpit-side-pads (alcantara)                    | cockpitShell   | yes / yes         |
 * | get('trim')       | cockpit-padded-rim (coaming bead, welts);        | cockpitShell,  | yes / yes         |
 * |                   | cockpit-fallback-halo-frame (no GLB loaded)      | cockpit        |                   |
 * | get('fabricFree') | driver-free-fist (the tear-off's free glove,     | cockpitHands   | yes / yes         |
 * |                   | hidden at rest): 'fabric' plus COCKPIT_SMEAR,    |                |                   |
 * |                   | with its own uSmear and uSurfaceD                |                |                   |
 * | get('film')       | the tear-off film in the hand (unlit, RGBA       | cockpitTearOff | no / yes          |
 * |                   | vertex colours, double-sided)                    |                |                   |
 * | get('emissive')   | LEDs, overtake ring, backlight bleed             | cockpitDisplay | no / no           |
 * | tub()             | cockpit-carbon-tub (twill, double-sided)         | cockpitShell   | yes / yes         |
 * | map('panel', t,   | cockpit-carbon-panel (label canvas over twill;   | cockpitWheel   | yes / yes         |
 * |   {mask})         | with mask, alpha 0.5 prints the matte plate)     |                |                   |
 * | map('display', t) | cockpit-telemetry (self-lit screen)              | cockpitDisplay | no / no           |
 *
 * 'emissive' vertex colours are linear radiance, unlit and never dimmed by the
 * rig. Values above 1 are allowed: on the composer path luminance above the
 * bloom threshold (1.08) blooms, so normalise each hue to a common luminance
 * (~1.3 lit, ~0.02 off) rather than scaling RGB flat. On any frame without a
 * bloom pass (telemetry.bloom !== true, and always on lowPower) the shader
 * rescales a colour above 1 by its max channel, keeping the hue; author glow
 * halos there with a 4-component colour (vertex alpha blends).
 *
 * Every material here blends colour like NormalBlending and writes alpha 0
 * (cockpitShared COVERAGE_BLENDING): the grade pass reads scene alpha as the
 * cockpit coverage mask.
 *
 * After dispose() every accessor throws, so a late callback cannot draw with
 * a released material or leak a new one; setLightRig() and update() go quiet.
 *
 * @param {{lowPower?: boolean}} [options] lowPower selects the Gouraud
 *   (vertex-lit, no direct specular) variant of every lit kind for good; a
 *   desktop set can switch to it live with setLowShading().
 */
export function createCockpitMaterials({ lowPower = false } = {}) {
    const lighting = createCockpitLighting({ lowPower });
    const owned = new Set();
    const own = resource => { owned.add(resource); return resource; };
    const kinds = new Map();
    /** Textured surfaces by kind. */
    const maps = new Map();
    let emissiveMaterial = null;
    let tubMaterial = null;
    let lightRig = null;
    let disposed = false;

    function assertLive() {
        if (disposed) throw new Error('Cockpit materials used after dispose');
    }

    /**
     * 'fabricFree' is 'fabric' with the vertex smear (COCKPIT_SMEAR) and its
     * own uSmear/uSurfaceD, for the tear-off's free glove; setLowShading
     * switches it with the others. 'film' is the unlit film strip.
     *
     * @param {'carbon'|'rubber'|'controls'|'fabric'|'suit'|'padding'|'trim'|'alloy'|'emissive'|'fabricFree'|'film'} kind
     * @returns {THREE.ShaderMaterial|THREE.MeshBasicMaterial}
     */
    function get(kind) {
        assertLive();
        if (kind === 'emissive') {
            emissiveMaterial ??= own(lighting.createEmissiveMaterial());
            return emissiveMaterial;
        }
        if (kind === 'fabricFree' || kind === 'film') {
            let material = kinds.get(kind);
            if (!material) {
                material = own(kind === 'film'
                    ? new THREE.MeshBasicMaterial({ name: 'cockpit-film', ...FILM_OVERLAY })
                    : lighting.createSurfaceMaterial('fabric', { smear: true }));
                if (kind === 'fabricFree') material.name = 'cockpit-fabric-free';
                // One pass for the double-sided film in the transparent queue.
                material.forceSinglePass = true;
                kinds.set(kind, material);
            }
            return material;
        }
        if (!SOLID_KINDS.has(kind)) throw new Error(`Unknown cockpit material kind: ${kind}`);
        let material = kinds.get(kind);
        if (!material) {
            // The wheel shell's rolled edge and the paddles continue the
            // printed face's twill: their UVs are wheel-local metres.
            material = own(kind === 'carbon'
                ? lighting.createSurfaceMaterial(kind, { twill: true, twillScale: CARBON_TWILL_SCALE })
                : lighting.createSurfaceMaterial(kind));
            kinds.set(kind, material);
        }
        return material;
    }

    /** Woven carbon for the tub lining: twill in the shader, seen from inside. */
    function tub() {
        assertLive();
        tubMaterial ??= own(lighting.createSurfaceMaterial('tub', { twill: true, side: THREE.DoubleSide }));
        return tubMaterial;
    }

    /**
     * A textured surface; one per kind. The caller keeps ownership of the
     * texture. Asking again with the same texture and options returns the
     * same material; a different texture or mask for a taken kind throws
     * rather than silently adding a draw state. 'panel' is the lit carbon
     * face (the texture is its albedo over the twill); 'display' is the unlit
     * screen.
     *
     * With `mask` the panel reads the texture's alpha as its material
     * (COCKPIT_PANEL_MASK): 1 lacquered twill, 0.5 the matte printed plate,
     * with no clear coat, weave or fibre highlight. Keep the texture's
     * premultiplyAlpha false (the default), so RGB is not scaled by it.
     *
     * @param {'panel'|'display'} kind
     * @param {THREE.Texture} texture
     * @param {{mask?: boolean}} [options] mask: panel only.
     * @returns {THREE.Material}
     */
    function map(kind, texture, { mask = false } = {}) {
        assertLive();
        if (!MAP_KINDS.has(kind)) throw new Error(`Unknown cockpit map kind: ${kind}`);
        if (mask && kind !== 'panel') throw new Error(`Cockpit ${kind} surface takes no material mask`);
        const existing = maps.get(kind);
        if (existing) {
            if (existing.map !== texture) throw new Error(`Cockpit ${kind} surface already has a texture`);
            if (kind === 'panel' && ('COCKPIT_PANEL_MASK' in existing.defines) !== mask) {
                throw new Error(`Cockpit panel surface already built ${mask ? 'without' : 'with'} a material mask`);
            }
            return existing;
        }
        const material = kind === 'panel'
            ? own(lighting.createSurfaceMaterial('panel', { map: texture, twill: true, mask, vertexColors: false }))
            : own(new THREE.MeshBasicMaterial({ map: texture, ...DISPLAY_OVERLAY }));
        maps.set(kind, material);
        return material;
    }

    /**
     * Game passes one reused rig object every frame (contract K1); null
     * returns to the neutral fallback light.
     *
     * @param {import('./cockpitLighting.js').CockpitLightRig|null} rig
     */
    function setLightRig(rig) {
        if (disposed) return;
        lightRig = rig ?? null;
    }

    /**
     * The shell declares where its opening is (shell-local metres) and the
     * object that places it; without a call the measured GLB opening is used.
     *
     * @param {import('./cockpitLighting.js').TubOpening|null} opening
     * @param {THREE.Object3D|null} [frame]
     */
    function setTubOpening(opening, frame = null) {
        if (disposed) return;
        lighting.setTubOpening(opening, frame);
    }

    /**
     * The hands declare their shadow ellipsoid (right hand, mirrored) in the
     * local space of `frame`, by default the steering wheel.
     *
     * @param {{center: ArrayLike<number>, radii: ArrayLike<number>}|null} proxy
     * @param {THREE.Object3D|null} [frame]
     */
    function setHandShadowProxy(proxy, frame = null) {
        if (disposed) return;
        lighting.setHandShadowProxy(proxy, frame);
    }

    /**
     * Live artistic knobs for in-game A/B (ambientFloor, wheelSetback; see
     * cockpitLighting CockpitLightTuning). Not persisted.
     *
     * @param {Partial<import('./cockpitLighting.js').CockpitLightTuning>} values
     */
    function setTuning(values) {
        if (disposed) return;
        lighting.setTuning(values);
    }

    /**
     * Live shading tier: true runs every lit kind (tub and panel included) on
     * the Gouraud variant, false returns a desktop cockpit to per-pixel
     * lighting; low power always stays Gouraud. Changes one define, so the
     * caller should compile afterwards (Game's warm-up) rather than let the
     * next frame link it.
     *
     * @param {boolean} low
     * @returns {boolean} Whether the variant changed
     */
    function setLowShading(low) {
        if (disposed) return false;
        return lighting.setLowShading(low);
    }

    /**
     * Once per frame, from cockpit.update(): reduces the rig to uniforms
     * (directions exact, colours eased). Allocation-free.
     *
     * @param {CockpitMaterialContext} context
     * @param {number} dt
     */
    function update(context, dt) {
        if (disposed) return;
        lighting.update(lightRig, context, dt);
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        for (const resource of owned) resource.dispose();
        owned.clear();
        kinds.clear();
        maps.clear();
        lighting.dispose();
        emissiveMaterial = null;
        tubMaterial = null;
        lightRig = null;
    }

    return {
        lowPower,
        get,
        tub,
        map,
        setLightRig,
        get lightRig() { return lightRig; },
        setTubOpening,
        setHandShadowProxy,
        setTuning,
        setLowShading,
        /** Whether the lit kinds run the Gouraud variant (always on low power). */
        get lowShading() { return lighting.lowShading; },
        /** A copy of the live tuning. */
        get tuning() { return lighting.tuning; },
        /** The shared rig uniforms (read-only outside this module). */
        uniforms: lighting.uniforms,
        update,
        dispose,
    };
}

export function makeCanvas(width, height) {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    return context ? { canvas, context } : null;
}

export function textureFromCanvas(canvas, rgba, staticSurface = false) {
    const texture = canvas ? new THREE.CanvasTexture(canvas) : new THREE.DataTexture(new Uint8Array(rgba), 1, 1);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = staticSurface;
    texture.minFilter = staticSurface ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return texture;
}

/** Fills a rounded rectangle with the current fill style. */
export function roundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.fill();
}

function deepFreeze(value) {
    for (const child of Object.values(value)) {
        if (child !== null && typeof child === 'object') deepFreeze(child);
    }
    return Object.freeze(value);
}
