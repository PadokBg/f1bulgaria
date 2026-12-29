import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import * as THREE from 'three';
import { CHASE_TUNING, onboardVerticalFov } from '../../resources/js/game/camera.js';
import { createCockpit } from '../../resources/js/game/cockpit.js';
import { createCockpitActions } from '../../resources/js/game/cockpitActions.js';
import {
    BACKLIGHT, DISPLAY_LIGHTS, DISPLAY_SCREEN, FACE_LIGHTS, NIGHT_CAP_BACKLIGHT, SHIFT_LIGHT_COUNT, backlightGain, createCockpitDisplay,
    faceLightAt, shiftLightCount, shiftLightFlash,
} from '../../resources/js/game/cockpitDisplay.js';
import {
    INFO_MODE, LAP_STATE, LAUNCH_PHASE, LED_MODE, OT_KIND, PILL, createActionOutputs, createCockpitEvents,
} from '../../resources/js/game/cockpitEvents.js';
import { ONBOARD_EYE } from '../../resources/js/game/cockpitFraming.js';
import { COCKPIT_LAYOUT } from '../../resources/js/game/cockpitLayout.js';
import { neutralToneMap } from '../../resources/js/game/cockpitLighting.js';
import { PALETTE, createCockpitMaterials } from '../../resources/js/game/cockpitMaterials.js';
import { SHIFT_RPM, UPSHIFT, createDrivetrain, shiftEta, updateDrivetrain } from '../../resources/js/game/drivetrain.js';
import { TIMING_STATE_CODE, timingState, timingStateCode } from '../../resources/js/game/format.js';

// The allocation check re-runs this file in a child process (see the end).
const ALLOCATION_PROBE = '--allocation-probe';
if (process.argv[2] === ALLOCATION_PROBE) {
    await allocationProbe(process.argv[3]);
    process.exit(0);
}

// Bloom threshold of the desktop composer (Game.js BLOOM.threshold) and the
// display's backlight gain cap.
const BLOOM_THRESHOLD = 1.08;
const MAX_BACKLIGHT_GAIN = 1.2;
const AUTO_UPSHIFT = 11900;
const FRAME = 1 / 60;
// Game's flags per path: the desktop composer (bloom + OutputPass), the
// lightweightAa fallback (OutputPass, no bloom), the direct path (neither).
const COMPOSER = Object.freeze({ bloom: true, hdr: true });
const LIGHTWEIGHT_AA = Object.freeze({ bloom: false, hdr: true });

/**
 * cockpitWheel's side of the PDK-26 contract (wheel spec §3.2, §4.1),
 * mirrored: each ring sits in its button's well, between cap and lip; the
 * flag LEDs sit on the housing's side bezels; the screen shows a 2 mm border
 * inside the housing opening. Change both files together.
 */
const WHEEL = Object.freeze({
    // R2 hero: cap r 0.0100 (top z 0.0434), bezel lip r 0.0130 over a well floor at z 0.0335, bezel r 0.0155.
    overtakeButton: Object.freeze({ x: 0.148, y: 0.030, capR: 0.0100, lipR: 0.0130, bezelR: 0.0155, wellZ: 0.0335, capTopZ: 0.0434 }),
    // L4 standard: cap r 0.0088 (top z 0.0424), bezel crest r 0.0108, bezel r 0.0125, well z 0.0322.
    rainButton: Object.freeze({ x: -0.148, y: -0.038, capR: 0.0088, lipR: 0.0108, bezelR: 0.0125, wellZ: 0.0322, capTopZ: 0.0424 }),
    // HOUSING 0.202 x 0.113 r 0.010 at y 0.043, front at z 0.0457; SCREEN_OPENING 0.174 x 0.0996 at y 0.0465.
    housing: Object.freeze({ halfWidth: 0.101, bottom: -0.0135, top: 0.0995, radius: 0.010, frontZ: 0.0457 }),
    opening: Object.freeze({ halfWidth: 0.087, y: 0.0465, halfHeight: 0.0498 }),
    // WHEEL_BODY.halfWidth and the outline's top and bottom (with the rolled edge).
    face: Object.freeze({ halfWidth: 0.181, top: 0.126, bottom: -0.124 }),
});
/**
 * The spec's two screen layouts (wheel spec §4.2), in canvas px: [x, y, width, height].
 * Compact's info size is 66, not the spec's 56 (living plan X15: see PHONE_LEGIBILITY).
 * `band` is the living cockpit's status band (plan v2 §5 DISPLAY), `rpmSize` its launch RPM page.
 */
const SPEC_LAYOUTS = Object.freeze({
    wide: Object.freeze({
        info: [12, 8, 488, 50], delta: [256, 8, 244, 50], infoSize: 44, mguK: [12, 64, 488, 14], centreX: 256,
        gear: [12, 86, 160, 194], gearCentreX: 92, gearSize: 176, speedRight: 500, speedSize: 112, speedBaseline: 236,
        soc: [184, 244, 316, 32], band: [184, 86, 316, 62], bandSize: 36, rpmSize: 92,
    }),
    compact: Object.freeze({
        info: [8, 6, 496, 62], delta: [256, 6, 248, 62], infoSize: 66, mguK: [8, 74, 496, 10], centreX: 256,
        gear: [8, 90, 168, 192], gearCentreX: 92, gearSize: 184, speedRight: 504, speedSize: 124, speedBaseline: 240,
        soc: [188, 248, 316, 30], band: [188, 90, 316, 56], bandSize: 36, rpmSize: 96,
    }),
});
/**
 * Exo 2 800 as the browser measures it (headless Chrome, 2026-09-23, the
 * face the page loads from fonts.bunny.net): digit advance and cap height of
 * '0'..'9' in em. The fake context below measures 0.6 / 0.7 em; the layout
 * must hold with both.
 */
const EXO2 = Object.freeze({ digit: 0.646, digitHeight: 0.71 });
/**
 * Plan X15: on an 812x375 phone in 'close' framing the compact info text's
 * cap height stays at least 9 CSS px up to the slider's widest FOV. The
 * screen measured 75.7 CSS px tall at 90° in the live build (plan §12) with
 * the old car's framing, where this projection gave 75.6. The P26 R1
 * framing (the eye 2 cm back, the view pitched 7°, the 'close' top edge on
 * its 14.5° line) projects it at 72.9 (`projectedScreenAt90`, car wave 4)
 * and 55.8 at 105°, which is why compact's info size went 64 -> 66.
 * `liveScreenAt90` is the live build's measurement the projection is held
 * to (within 1.5 px): 72.7 CSS px, measured on the P26 build (car wave 5
 * INT, 08.10.2026) at 812x375 mobile emulation, 'close', onboard, FOV 90,
 * the compact panel: the cockpit-telemetry mesh projected through the
 * running Game's camera, median of 30 frames at rest (72.71-72.75).
 */
const PHONE_LEGIBILITY = Object.freeze({
    width: 812, height: 375, fovs: [90, 105], minCapCss: 9, projectedScreenAt90: 72.9, liveScreenAt90: 72.7,
});
const INKS = Object.freeze({ deploy: '#35f07c', harvest: '#3fc3ff', zeroTick: '#8a8f96', soc: '#cfd6de', caution: '#ffb020' });

const luma = (red, green, blue) => 0.2126 * red + 0.7152 * green + 0.0722 * blue;
const srgbToLinear = value => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const linearToSrgb = value => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
const hexChannels = hex => [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
const inkLuma = hex => luma(...hexChannels(hex).map(level => srgbToLinear(level / 255)));
const fontSize = font => Number(/(\d+(?:\.\d+)?)px/.exec(font)[1]);
const near = (actual, expected, tolerance, message) => assert.ok(Math.abs(actual - expected) <= tolerance,
    `${message}: ${actual} not within ${tolerance} of ${expected}`);

// ---------------------------------------------------------------- pure rules
assert.equal(shiftLightCount(0), 0);
assert.equal(shiftLightCount(Number.NaN), 0, 'a missing rpm lights nothing');
assert.equal(shiftLightCount(AUTO_UPSHIFT - 1701, AUTO_UPSHIFT), 0);
// The top ~14% of the rev range, the common race setting.
assert.equal(shiftLightCount(AUTO_UPSHIFT - 1700, AUTO_UPSHIFT), 1, 'the first LED lights 1700 rpm before the shift');
assert.equal(shiftLightCount(AUTO_UPSHIFT - 401, AUTO_UPSHIFT), SHIFT_LIGHT_COUNT - 1);
assert.equal(shiftLightCount(AUTO_UPSHIFT - 400, AUTO_UPSHIFT), SHIFT_LIGHT_COUNT,
    'the bar is full before the automatic box shifts, despite visualRpm lag');
assert.equal(shiftLightCount(AUTO_UPSHIFT, AUTO_UPSHIFT), SHIFT_LIGHT_COUNT, 'full exactly at the upshift point');
assert.equal(shiftLightCount(14000, AUTO_UPSHIFT), SHIFT_LIGHT_COUNT);
assert.equal(shiftLightCount(SHIFT_RPM), SHIFT_LIGHT_COUNT, 'the default shift point is the drivetrain SHIFT_RPM');
assert.equal(shiftLightCount(SHIFT_RPM - 1700, Number.NaN), 1, 'an invalid shift point falls back to SHIFT_RPM');
assert.equal(shiftLightCount(SHIFT_RPM - 1700, 0), 1);
let previousCount = 0;
for (let rpm = 4000; rpm <= 12000; rpm += 7) {
    const count = shiftLightCount(rpm, AUTO_UPSHIFT);
    assert.ok(count >= previousCount && count - previousCount <= 1, `the strip fills one LED at a time (${rpm} rpm)`);
    previousCount = count;
}
// After an automatic upshift the next gear lands at ~9 150-10 580 rpm: the
// strip starts low again, so each gear sweeps it (drivetrain GEAR_TOP).
for (const landing of [9152, 9678, 10019, 10260, 10441, 10583]) {
    assert.ok(shiftLightCount(landing, AUTO_UPSHIFT) <= 7, `a fresh gear starts the sweep low (${landing} rpm)`);
}
assert.equal(shiftLightFlash(AUTO_UPSHIFT + 200, AUTO_UPSHIFT, false, false), false, 'the automatic box never flashes');
assert.equal(shiftLightFlash(SHIFT_RPM, SHIFT_RPM, true, false), true, 'manual: flash at the shift point');
assert.equal(shiftLightFlash(SHIFT_RPM - 1, SHIFT_RPM, true, false), false);
assert.equal(shiftLightFlash(9000, SHIFT_RPM, false, true), true, 'the limiter always flashes');

// ---------------------------------------------------------------- helpers
function lightsOf(display) {
    return display.object.getObjectByName('cockpit-display-lights');
}

function ringOf(display) {
    return display.object.getObjectByName('cockpit-overtake-ring');
}

function screenOf(display) {
    return display.object.getObjectByName('cockpit-telemetry');
}

function vertexAt(mesh, x, y, z) {
    const positions = mesh.geometry.attributes.position;
    for (let i = 0; i < positions.count; i++) {
        if (Math.abs(positions.getX(i) - x) < 1e-7 && Math.abs(positions.getY(i) - y) < 1e-7
            && Math.abs(positions.getZ(i) - z) < 1e-7) return i;
    }
    throw new Error(`no ${mesh.name} vertex at ${x}, ${y}, ${z}`);
}

function colorAt(mesh, vertex) {
    const colors = mesh.geometry.attributes.color;
    return [colors.getX(vertex), colors.getY(vertex), colors.getZ(vertex), colors.getW(vertex)];
}

const { led, strip, flags, overtake, rain } = DISPLAY_LIGHTS;
const ledX = index => (index - (led.count - 1) / 2) * led.pitch;
const dominantOf = ([red, green, blue]) => ['red', 'green', 'blue'][[red, green, blue].indexOf(Math.max(red, green, blue))];

function ledCore(display, index) {
    const lights = lightsOf(display);
    return colorAt(lights, vertexAt(lights, ledX(index), led.y, led.z));
}

function litLeds(display) {
    const lit = [];
    for (let i = 0; i < led.count; i++) {
        const [red, green, blue] = ledCore(display, i);
        if (luma(red, green, blue) > 0.1) lit.push(i);
    }
    return lit;
}

/** Centre colour of a flag LED: row 0 top .. 2 bottom, side -1 left or 1 right. */
function flagCore(display, row, side) {
    const lights = lightsOf(display);
    return colorAt(lights, vertexAt(lights, side * flags.x, flags.y[row], flags.z));
}

/** [row, side] of every lit flag LED. */
function litFlags(display) {
    const lit = [];
    for (let row = 0; row < flags.y.length; row++) {
        for (const side of [-1, 1]) {
            if (luma(...flagCore(display, row, side).slice(0, 3)) > 0.1) lit.push([row, side]);
        }
    }
    return lit;
}

/** Mean luminance of each ring segment of `light`, clockwise from 12 o'clock. */
function ringSegments(display, light = overtake) {
    const ring = ringOf(display);
    const positions = ring.geometry.attributes.position;
    const span = Math.PI * 2 / light.segments;
    const sums = new Array(light.segments).fill(0);
    const counts = new Array(light.segments).fill(0);
    for (let i = 0; i < positions.count; i++) {
        const dx = positions.getX(i) - light.x;
        const dy = positions.getY(i) - light.y;
        if (Math.abs(Math.hypot(dx, dy) - light.inner) > 1e-6) continue;
        const clockwise = ((Math.PI / 2 - Math.atan2(dy, dx)) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
        const segment = Math.floor(clockwise / span);
        const [red, green, blue] = colorAt(ring, i);
        sums[segment] += luma(red, green, blue);
        counts[segment]++;
    }
    assert.ok(counts.every(count => count === 2), 'every ring segment has its own two inner vertices');
    return sums.map((sum, segment) => sum / counts[segment]);
}

/** Mean colour of the RAIN ring's inner edge. */
function rainColor(display) {
    const ring = ringOf(display);
    const positions = ring.geometry.attributes.position;
    const sum = [0, 0, 0];
    let count = 0;
    for (let i = 0; i < positions.count; i++) {
        if (Math.abs(Math.hypot(positions.getX(i) - rain.x, positions.getY(i) - rain.y) - rain.inner) > 1e-6) continue;
        colorAt(ring, i).slice(0, 3).forEach((channel, c) => { sum[c] += channel; });
        count++;
    }
    return sum.map(channel => channel / count);
}

function maxChannel(display) {
    let peak = 0;
    for (const mesh of [lightsOf(display), ringOf(display)]) {
        const colors = mesh.geometry.attributes.color;
        for (let i = 0; i < colors.count; i++) peak = Math.max(peak, colors.getX(i), colors.getY(i), colors.getZ(i));
    }
    return peak;
}

function trianglesOf(mesh) {
    return (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
}

// A fake 2D context: records what gets painted (with each filled path's
// bounds), measures glyphs like a 0.6 em monospace font with a 0.7 em digit
// height. This tests layout rules, not typography.
function recordingContext() {
    let shadowBlur = 0;
    const context = {
        ops: [],
        path: [0, 0, 0, 0],
        measured: 0,
        font: '10px sans-serif',
        fillStyle: '#000000',
        strokeStyle: '#000000',
        textAlign: 'start',
        textBaseline: 'alphabetic',
        lineWidth: 1,
        get shadowBlur() { return shadowBlur; },
        set shadowBlur(value) {
            shadowBlur = value;
            if (value > 0) this.ops.push({ op: 'shadowBlur', value });
        },
        // The clip rectangle, [x, y, width, height] of the path clipped to, or null; save/restore stack it.
        clipBox: null,
        clipStack: [],
        save() { this.clipStack.push(this.clipBox); },
        restore() { this.clipBox = this.clipStack.pop() ?? null; },
        clip() {
            const [x0, y0, x1, y1] = this.path;
            this.clipBox = [x0, y0, x1 - x0, y1 - y0];
        },
        scale() {}, setTransform() {}, translate() {}, closePath() {}, arc() {},
        beginPath() { this.path = [Infinity, Infinity, -Infinity, -Infinity]; },
        extend(x, y) {
            this.path = [Math.min(this.path[0], x), Math.min(this.path[1], y), Math.max(this.path[2], x), Math.max(this.path[3], y)];
        },
        moveTo(x, y) { this.extend(x, y); },
        lineTo(x, y) { this.extend(x, y); },
        quadraticCurveTo(controlX, controlY, x, y) { this.extend(controlX, controlY); this.extend(x, y); },
        fill() {
            const [x0, y0, x1, y1] = this.path;
            this.ops.push({ op: 'fill', style: this.fillStyle, x: x0, y: y0, width: x1 - x0, height: y1 - y0, clip: this.clipBox });
        },
        fillRect(x, y, width, height) {
            this.ops.push({ op: 'rect', x, y, width, height, style: this.fillStyle, clip: this.clipBox });
        },
        fillText(text, x, y, maxWidth) {
            this.ops.push({ op: 'text', text: String(text), x, y, maxWidth, font: this.font, style: this.fillStyle, align: this.textAlign });
        },
        stroke() { this.ops.push({ op: 'stroke' }); },
        strokeRect() { this.ops.push({ op: 'stroke' }); },
        strokeText() { this.ops.push({ op: 'stroke' }); },
        measureText(text) {
            this.measured++;
            const size = fontSize(this.font);
            return { width: size * 0.6 * text.length, actualBoundingBoxAscent: size * 0.7 };
        },
        createLinearGradient() { this.ops.push({ op: 'gradient' }); return { addColorStop() {} }; },
        createRadialGradient() { this.ops.push({ op: 'gradient' }); return { addColorStop() {} }; },
    };
    return context;
}

/** Text drawn since the ops were last cleared, grouped by font size (largest first). */
function textFields(context) {
    const texts = context.ops.filter(op => op.op === 'text');
    const sizes = [...new Set(texts.map(op => fontSize(op.font)))].sort((a, b) => b - a);
    return sizes.map(size => texts.filter(op => fontSize(op.font) === size));
}

const glyphs = field => field?.map(op => op.text).join('') ?? '';
const boxOf = op => [op.x, op.y, op.width, op.height];
const rectsOf = (context, style) => context.ops.filter(op => op.op === 'rect' && (style === undefined || op.style === style));
const fillsOf = context => context.ops.filter(op => op.op === 'fill');

// ---------------------------------------------------------------- structure without a canvas
{
    const materials = createCockpitMaterials();
    const display = createCockpitDisplay({ materials });
    assert.ok(display.object.isGroup);
    assert.equal(display.object.name, 'cockpit-display');
    assert.equal(display.object.renderOrder, 0, "a Group's renderOrder would reorder its whole subtree");
    const meshes = [];
    display.object.traverse(node => { if (node.isMesh) meshes.push(node); });
    assert.ok(meshes.length <= 3, `display slice: ${meshes.length} meshes > 3`);
    const triangles = meshes.reduce((sum, mesh) => sum + trianglesOf(mesh), 0);
    assert.ok(triangles <= 1500, `display slice: ${triangles} triangles > 1500`);
    // Wheel spec §8: 450 before PDK-26, +72 for the flag LEDs, +64 for the RAIN
    // ring; the living cockpit's face lights add 306 (ten cap discs of 10 + 20
    // glow-band triangles, three pointer quads), plan v2 §7's "about +300".
    assert.equal(triangles, 892, 'desktop display: screen 2, lights 762, OT and RAIN rings 128');
    const textures = new Set(meshes.map(mesh => mesh.material.map).filter(Boolean));
    assert.ok(textures.size <= 2, 'display slice: at most two textures');

    const screen = screenOf(display);
    assert.equal(screen.renderOrder, 105);
    assert.equal(screen.material, materials.map('display', screen.material.map), 'the screen is the display map surface');
    const map = screen.material.map;
    assert.equal(map.generateMipmaps, true, 'the screen is minified 2-3x: without mipmaps the digits shimmer');
    assert.equal(map.minFilter, THREE.LinearMipmapLinearFilter);
    assert.equal(map.colorSpace, THREE.SRGBColorSpace);

    // The 16:9 screen (95 x 54 mm) inside the wheel's housing opening.
    assert.deepEqual({ ...DISPLAY_SCREEN }, { width: 0.170, height: 0.0956, x: 0, y: 0.0465, z: 0.047 });
    near(DISPLAY_SCREEN.width / DISPLAY_SCREEN.height, 16 / 9, 0.002, 'a 16:9 screen');
    assert.deepEqual(screen.position.toArray(), [DISPLAY_SCREEN.x, DISPLAY_SCREEN.y, DISPLAY_SCREEN.z]);
    const screenBox = new THREE.Box3().setFromBufferAttribute(screen.geometry.attributes.position);
    near(screenBox.max.x - screenBox.min.x, DISPLAY_SCREEN.width, 1e-7, 'screen width');
    near(screenBox.max.y - screenBox.min.y, DISPLAY_SCREEN.height, 1e-7, 'screen height');
    const { opening, housing } = WHEEL;
    near(opening.halfWidth - DISPLAY_SCREEN.width / 2, 0.002, 1e-6, 'a 2 mm dark border beside the glass');
    near(opening.halfHeight - DISPLAY_SCREEN.height / 2, 0.002, 1e-6, 'and above and below it');
    near(DISPLAY_SCREEN.y, opening.y, 1e-9, 'the glass is centred in the opening');
    assert.ok(DISPLAY_SCREEN.z > housing.frontZ, 'the glass sits proud of the housing front');

    const lights = lightsOf(display);
    const ring = ringOf(display);
    assert.equal(lights.renderOrder, 105.5, 'after the screen (105), before the gloves (106)');
    assert.ok(ring.renderOrder > 103.5 && ring.renderOrder < 104,
        'the rings paint after the alloy bezels (103.5) and under the button caps (104)');
    assert.equal(lights.geometry.attributes.position.count, 800,
        'LIGHT_VERTICES: bleed 16, strip 9, 15 LEDs x 25, 6 flags x 13, 10 caps x 31, 3 pointers x 4');
    assert.equal(ring.geometry.attributes.position.count, 256, 'OT and RAIN rings: 2 x (16 segments + 16 glow quads) x 4');
    assert.equal(trianglesOf(lights), 762);
    assert.equal(lights.geometry.attributes.color.array.byteLength, 12800, 'the light upload: 800 RGBA vertices, ~12 KB per state change');
    for (const mesh of [lights, ring]) {
        assert.equal(mesh.parent, display.object, `${mesh.name} turns with the wheel`);
        assert.equal(mesh.material, materials.get('emissive'), `${mesh.name} uses the unlit emissive kind`);
        assert.equal(mesh.material.vertexColors, true, 'the emissive kind must read vertex colours');
        const colors = mesh.geometry.attributes.color;
        assert.equal(colors.itemSize, 4, 'RGBA vertex colours: glows fade by alpha');
        assert.equal(colors.usage, THREE.DynamicDrawUsage);
        assert.ok(colors.array.byteLength <= 16384, `${mesh.name}: a whole-buffer upload stays small`);
        assert.ok(mesh.geometry.index, 'indexed: an LED recolour touches 25 vertices, not 72');
        assert.equal(mesh.frustumCulled, false);
    }

    // Placement against contract K3 and the wheel's tray.
    assert.ok(strip.bottom >= 0.105 && strip.top <= 0.125, 'the LED housing stays in the K3 band');
    for (let i = 0; i < led.count; i++) {
        const x = ledX(i);
        assert.ok(Math.abs(x) + led.width / 2 + led.glow <= strip.halfWidth, `LED ${i} glow stays on its housing`);
    }
    assert.ok(led.y - led.height / 2 - led.glow >= strip.bottom && led.y + led.height / 2 + led.glow <= strip.top);
    assert.ok(strip.bottom > housing.top, 'the shift lights clear the display housing');

    // Flag LEDs (FIA C8.11) on the housing's 14 mm side bezels, clear of the
    // opening, of its rounded corners and of each other.
    assert.equal(flags.y.length, 3);
    assert.ok(flags.x - flags.radius >= opening.halfWidth, 'the flag lenses stay off the screen opening');
    assert.ok(flags.x + flags.radius <= housing.halfWidth, 'and on the housing');
    for (const y of flags.y) {
        assert.ok(y + flags.radius <= housing.top - housing.radius && y - flags.radius >= housing.bottom + housing.radius,
            `flag at y ${y} clears the housing's rounded corners`);
    }
    for (let row = 1; row < flags.y.length; row++) {
        assert.ok(flags.y[row - 1] - flags.y[row] > 2 * flags.radius, 'the flag lenses do not touch');
    }
    assert.ok(flags.z >= housing.frontZ, 'the flag lenses sit on the housing front');
    near(flags.y[1], DISPLAY_SCREEN.y, 1e-9, 'the middle pair is level with the screen centre');

    // Each ring sits in its button's well: between the cap and the bezel
    // lip, its glow on the lip, below the cap's top.
    for (const [light, button, label] of [[overtake, WHEEL.overtakeButton, 'OT'], [rain, WHEEL.rainButton, 'RAIN']]) {
        assert.deepEqual([light.x, light.y], [button.x, button.y], `the ${label} ring is centred on its button`);
        assert.ok(light.inner > button.capR, `the ${label} ring clears the cap`);
        assert.ok(light.outer <= button.lipR, `the ${label} ring stays inside the bezel lip`);
        assert.ok(light.glow > light.outer && light.glow <= button.bezelR, `the ${label} glow lies on the bezel`);
        assert.ok(light.z >= button.wellZ && light.z < button.capTopZ, `the ${label} ring sits in the well, under the cap top`);
        assert.equal(light.segments, 16);
    }
    near(overtake.outer - overtake.inner, 0.0024, 1e-9, 'the OT ring is 2.4 mm wide');

    const inGlow = (light, x, y) => Math.hypot(x - light.x, y - light.y) <= light.glow + 1e-6;
    // A cap disc with its glow band, over the cap: the only light-mesh part allowed over a ring's button.
    const onCap = (button, x, y) => Math.hypot(x - button.x, y - button.y)
        <= button.capRadius * FACE_LIGHTS.capShare + FACE_LIGHTS.halo + 1e-6;
    const ringButtons = COCKPIT_LAYOUT.buttons.filter(button => [overtake, rain].some(light => light.x === button.x && light.y === button.y));
    assert.equal(ringButtons.length, 2, 'the OT and RAIN rings circle two layout buttons');
    for (const mesh of [lights, ring]) {
        const positions = mesh.geometry.attributes.position;
        for (let i = 0; i < positions.count; i++) {
            const x = positions.getX(i);
            const y = positions.getY(i);
            assert.ok(Math.abs(x) <= WHEEL.face.halfWidth && y <= WHEEL.face.top && y >= WHEEL.face.bottom,
                'lights stay on the wheel face');
            const overRing = inGlow(overtake, x, y) || inGlow(rain, x, y);
            if (mesh === ring) {
                assert.ok(overRing, 'the ring mesh holds exactly the button rings');
            } else if (overRing) {
                assert.ok(ringButtons.some(button => onCap(button, x, y)),
                    'over the OT or RAIN button the light mesh holds only that cap\'s backlight disc');
            }
        }
    }

    // Empty, partial and hostile telemetry never throws or writes NaN.
    for (const telemetry of [undefined, null, {}, 5, { rpm: 'fast', gear: {}, overtake: 7, delta: Number.NaN, night: -3 },
        { rpm: Number.POSITIVE_INFINITY, speedKph: -40, overtake: { charge: Number.NaN, active: 'yes' }, upshiftRpm: -1 },
        { bloom: 'yes', hdr: 1, overtake: false, launch: 'yes' }, { ers: 5 }, { ers: { power: 'full', soc: {} } },
        { ers: { power: Number.POSITIVE_INFINITY, soc: Number.NEGATIVE_INFINITY } }, { ers: false }]) {
        display.update(telemetry, FRAME);
        display.update(telemetry, Number.NaN);
        display.update(telemetry);
    }
    for (const mesh of [lights, ring]) {
        assert.ok(mesh.geometry.attributes.color.array.every(Number.isFinite), 'finite colours whatever the telemetry');
    }
    assert.ok(screen.material.color.r > 0 && Number.isFinite(screen.material.color.r));
    assert.ok(maxChannel(display) <= 1, "a truthy non-boolean bloom is not the composer's flag");
    assert.deepEqual(litFlags(display), [], "a truthy non-boolean launch is not the start procedure");
    // Only an object is overtake state: anything else is a dark ring.
    for (const value of [7, false, 'ready', Number.NaN, true]) {
        display.update({ overtake: { charge: 1 } }, FRAME);
        display.update({ overtake: value }, FRAME);
        assert.ok(ringSegments(display).every(segment => segment < 0.03), `overtake ${String(value)}: a dark ring`);
    }

    // Unlit: dark glass lenses, no glow, nothing lit at idle.
    display.update({ rpm: 4000 }, FRAME);
    assert.deepEqual(litLeds(display), []);
    for (let i = 0; i < led.count; i++) {
        const [red, green, blue, alpha] = ledCore(display, i);
        const value = luma(red, green, blue);
        assert.ok(value > 0.006 && value < 0.03, `unlit LED ${i} reads as dark glass (${value})`);
        assert.equal(alpha, 1);
    }
    // The flag lenses too, each tinted with its own colour: red, yellow, blue.
    for (let row = 0; row < flags.y.length; row++) {
        for (const side of [-1, 1]) {
            const [red, green, blue, alpha] = flagCore(display, row, side);
            const value = luma(red, green, blue);
            assert.ok(value > 0.006 && value < 0.03, `unlit flag ${row}/${side} reads as dark glass (${value})`);
            assert.equal(alpha, 1);
            const tint = [red > green && red > blue, red > green && green > blue, blue > red && blue > green][row];
            assert.ok(tint, `unlit flag row ${row} keeps a hint of its hue`);
        }
    }

    // Uploads: only a changed state uploads, only its own mesh, and always the
    // whole (small) attribute: three's ranged path re-allocates its range
    // list and a sort comparator on every upload.
    const lightColors = lights.geometry.attributes.color;
    const ringColors = ring.geometry.attributes.color;
    const lightVersion = lightColors.version;
    const ringVersion = ringColors.version;
    display.update({ rpm: 4000 }, FRAME);
    assert.equal(lightColors.version, lightVersion, 'an unchanged state uploads nothing');
    assert.equal(ringColors.version, ringVersion);
    display.update({ rpm: AUTO_UPSHIFT - 1700, upshiftRpm: AUTO_UPSHIFT }, FRAME);
    assert.equal(lightColors.version, lightVersion + 1, 'one LED lighting marks the light buffer once');
    assert.equal(ringColors.version, ringVersion, 'an LED change leaves the ring buffer alone');
    display.update({ rpm: AUTO_UPSHIFT - 1700, upshiftRpm: AUTO_UPSHIFT, overtake: { charge: 1, active: true } }, FRAME);
    assert.equal(lightColors.version, lightVersion + 1, 'an overtake change leaves the LED buffer alone');
    assert.equal(ringColors.version, ringVersion + 1);
    display.update({ rpm: AUTO_UPSHIFT - 1700, upshiftRpm: AUTO_UPSHIFT, overtake: { charge: 1, active: true }, launch: true }, 0);
    assert.equal(lightColors.version, lightVersion + 2, 'the launch marks the light buffer once');
    assert.equal(ringColors.version, ringVersion + 1, 'and leaves the ring buffer alone');
    materials.setLightRig({ wet: 1 });
    display.update({ rpm: AUTO_UPSHIFT - 1700, upshiftRpm: AUTO_UPSHIFT, overtake: { charge: 1, active: true }, launch: true }, 0);
    assert.equal(ringColors.version, ringVersion + 2, 'rain marks the ring buffer once');
    assert.equal(lightColors.version, lightVersion + 2, 'and leaves the light buffer alone');
    display.update({ rpm: AUTO_UPSHIFT - 1700, upshiftRpm: AUTO_UPSHIFT, overtake: { charge: 1, active: true }, launch: true }, 0);
    assert.deepEqual([lightColors.version, ringColors.version], [lightVersion + 2, ringVersion + 2], 'a steady grid uploads nothing');
    assert.equal(lightColors.updateRanges.length, 0, 'whole-buffer uploads, no update ranges');
    assert.equal(ringColors.updateRanges.length, 0);

    display.dispose();
    materials.dispose();
}

// ---------------------------------------------------------------- shift lights and palettes
{
    const display = createCockpitDisplay();
    const expected = ['green', 'green', 'green', 'green', 'green', 'red', 'red', 'red', 'red', 'red',
        'blue', 'blue', 'blue', 'blue', 'blue'];

    // No flags (a Game that forgot them) and lightweightAa (tone-mapped, no
    // bloom pass): the plain palette, saturated and never above 1, so nothing
    // clips per channel or turns pastel without a halo.
    for (const path of [{}, LIGHTWEIGHT_AA]) {
        display.update({ rpm: AUTO_UPSHIFT, upshiftRpm: AUTO_UPSHIFT, overtake: { charge: 1, active: true }, launch: true, ...path }, FRAME);
        assert.ok(maxChannel(display) <= 1, `no bloom pass (${JSON.stringify(path)}): every colour stays <= 1`);
        for (let i = 0; i < led.count; i++) {
            const core = ledCore(display, i).slice(0, 3);
            assert.equal(dominantOf(core), expected[i], `LED ${i} is ${expected[i]}`);
            near(Math.max(...core), 1, 1e-6, 'lit LEDs are fully saturated at 1');
        }
        near(Math.max(...flagCore(display, 0, 1).slice(0, 3)), 1, 1e-6, 'a lit flag LED is saturated at 1');
    }

    // Composer: fills exactly with the pure rule as the revs sweep up.
    for (let rpm = 4000; rpm <= AUTO_UPSHIFT; rpm += 37) {
        display.update({ rpm, upshiftRpm: AUTO_UPSHIFT, ...COMPOSER }, FRAME);
        assert.equal(litLeds(display).length, shiftLightCount(rpm, AUTO_UPSHIFT), `LED count at ${rpm} rpm`);
    }
    // Automatic at and past the upshift: a steady full bar, no flash.
    for (let frame = 0; frame < 40; frame++) {
        display.update({ rpm: AUTO_UPSHIFT, upshiftRpm: AUTO_UPSHIFT, ...COMPOSER }, FRAME);
        assert.equal(litLeds(display).length, SHIFT_LIGHT_COUNT, 'the automatic box shows a full, steady bar');
    }
    // Hues and bloom levels: green, red, blue groups at the same luminance.
    for (let i = 0; i < led.count; i++) {
        const [red, green, blue] = ledCore(display, i);
        assert.equal(dominantOf([red, green, blue]), expected[i], `LED ${i} is ${expected[i]}`);
        near(luma(red, green, blue), 1.6, 0.02, `LED ${i} bloom-path luminance`);
        assert.ok(luma(red, green, blue) > BLOOM_THRESHOLD, 'every hue blooms equally on the composer path');
    }
    assert.ok(ledCore(display, 5)[0] > 5, 'red needs ~x5.5 to reach the bloom threshold');
    // The lens rim is still above the threshold; its glow band fades to zero.
    const lights = lightsOf(display);
    const rim = colorAt(lights, vertexAt(lights, ledX(0) + led.width / 2, led.y + led.height / 2 - led.chamfer, led.z));
    assert.ok(luma(...rim.slice(0, 3)) > BLOOM_THRESHOLD);

    // Manual above the shift point: all fifteen flash blue at 8 Hz.
    const states = [];
    for (let frame = 0; frame < 48; frame++) {
        display.update({ rpm: SHIFT_RPM + 100, upshiftRpm: SHIFT_RPM, manual: true, ...COMPOSER }, FRAME);
        const lit = litLeds(display);
        assert.ok(lit.length === 0 || lit.length === SHIFT_LIGHT_COUNT, 'a flash is all or nothing');
        if (lit.length) {
            for (let i = 0; i < led.count; i++) {
                const [red, green, blue] = ledCore(display, i);
                assert.ok(blue > red && blue > green, 'the flash is blue');
            }
        }
        states.push(lit.length > 0);
    }
    assert.equal(states[0], true, 'a flash starts lit, so the cue is never late');
    const toggles = states.filter((on, frame) => frame > 0 && on !== states[frame - 1]).length;
    assert.ok(toggles >= 11 && toggles <= 14, `0.8 s at 8 Hz toggles 12-13 times (${toggles})`);
    const firstOff = states.indexOf(false);
    assert.ok(firstOff >= 3 && firstOff <= 5, `each phase lasts ~1/16 s (${firstOff} frames)`);
    // The limiter flashes too; leaving it restores the count.
    display.update({ rpm: 9000, limiter: true, ...COMPOSER }, FRAME);
    display.update({ rpm: 9000, limiter: false, ...COMPOSER }, FRAME);
    assert.equal(litLeds(display).length, 0);
    display.update({ rpm: 9000, limiter: true, ...COMPOSER }, FRAME);
    assert.equal(litLeds(display).length, SHIFT_LIGHT_COUNT, 'a new limiter flash starts lit');

    // Losing the bloom pass (Auto sheds effects) swaps every lit colour back.
    display.update({ rpm: AUTO_UPSHIFT, upshiftRpm: AUTO_UPSHIFT, overtake: { charge: 1, active: true }, ...COMPOSER }, FRAME);
    assert.ok(maxChannel(display) > 1);
    display.update({ rpm: AUTO_UPSHIFT, upshiftRpm: AUTO_UPSHIFT, overtake: { charge: 1, active: true }, ...LIGHTWEIGHT_AA }, FRAME);
    assert.ok(maxChannel(display) <= 1, 'the fallback path clamps every colour to 1 at once');
    assert.equal(litLeds(display).length, SHIFT_LIGHT_COUNT);
    display.update({ rpm: AUTO_UPSHIFT, upshiftRpm: AUTO_UPSHIFT, ...COMPOSER }, FRAME);
    near(luma(...ledCore(display, 0).slice(0, 3)), 1.6, 0.02, 'the bloom pass back restores the levels');
    display.dispose();
}

// ---------------------------------------------------------------- flag LEDs
{
    const display = createCockpitDisplay();
    const lightColors = lightsOf(display).geometry.attributes.color;
    display.update({ rpm: 9000, ...COMPOSER }, FRAME);
    assert.deepEqual(litFlags(display), [], 'dark away from the grid');

    // On the grid: the top pair glows steady red, blooming like the shift lights.
    display.update({ rpm: 9000, launch: true, ...COMPOSER }, FRAME);
    assert.deepEqual(litFlags(display), [[0, -1], [0, 1]], 'only the top pair is lit on the launch grid');
    for (const side of [-1, 1]) {
        const core = flagCore(display, 0, side).slice(0, 3);
        assert.equal(dominantOf(core), 'red', 'the launch pair is red');
        near(luma(...core), 1.6, 0.02, 'it blooms at the shift lights\' level');
    }
    const lit = lightColors.version;
    for (let frame = 0; frame < 60; frame++) {
        display.update({ rpm: 9000 + frame * 20, launch: true, ...COMPOSER }, FRAME);
        assert.deepEqual(litFlags(display), [[0, -1], [0, 1]], 'steady through the countdown, never flashing');
    }
    assert.ok(lightColors.version - lit <= 15, 'only the revving shift lights re-upload during the countdown');
    // Lights out, go: the pair is off in the same frame.
    display.update({ rpm: 9000, launch: false, ...COMPOSER }, FRAME);
    assert.deepEqual(litFlags(display), [], 'off at go');
    // Yellow and blue carry race meanings (hazard, blue flag): never lit.
    for (const telemetry of [{ overtake: { charge: 1, active: true } }, { limiter: true, rpm: 12000 }, { night: 1 }, { delta: 0.5 }]) {
        display.update({ ...telemetry, ...COMPOSER }, FRAME);
        assert.deepEqual(litFlags(display), [], `no flag LED for ${JSON.stringify(telemetry)}`);
    }
    display.dispose();
}

// ---------------------------------------------------------------- low power
{
    const display = createCockpitDisplay({ lowPower: true });
    const telemetryAt = (rpm, active) => ({
        rpm, upshiftRpm: SHIFT_RPM, manual: true, overtake: { charge: 1, active }, launch: active, ...COMPOSER,
    });
    for (let frame = 0; frame < 60; frame++) {
        display.update(telemetryAt(SHIFT_RPM - 300 + frame * 20, frame % 2 === 0), FRAME);
        assert.ok(maxChannel(display) <= 1, 'lowPower never writes HDR colours, whatever the flags');
    }
    display.update({ rpm: AUTO_UPSHIFT, upshiftRpm: AUTO_UPSHIFT }, FRAME);
    for (let i = 0; i < led.count; i++) {
        near(Math.max(...ledCore(display, i).slice(0, 3)), 1, 1e-6, 'lit LEDs are fully saturated at 1');
    }
    // lowPower drops the RAIN ring (spec §8), whatever the panel tier: the OT
    // ring alone, 522 triangles, plus the face lights' 306.
    const ring = ringOf(display);
    assert.equal(ring.geometry.attributes.position.count, 128, 'lowPower: no RAIN ring');
    const meshes = [];
    display.object.traverse(node => { if (node.isMesh) meshes.push(node); });
    assert.equal(meshes.reduce((sum, mesh) => sum + trianglesOf(mesh), 0), 828, 'lowPower display triangles');
    const positions = ring.geometry.attributes.position;
    for (let i = 0; i < positions.count; i++) {
        assert.ok(Math.hypot(positions.getX(i) - overtake.x, positions.getY(i) - overtake.y) <= overtake.glow + 1e-6);
    }
    display.dispose();
    // The tier never decides it: a full-power phone keeps the ring.
    for (const [tierLowPower, panelTier, count] of [[false, 'compact', 256], [true, 'wide', 128], [true, 'compact', 128]]) {
        const tiered = createCockpitDisplay({ lowPower: tierLowPower, panelTier });
        assert.equal(ringOf(tiered).geometry.attributes.position.count, count,
            `${tierLowPower ? 'lowPower' : 'desktop'} ${panelTier}: the RAIN ring follows lowPower, not the tier`);
        tiered.dispose();
    }
}

// ---------------------------------------------------------------- overtake ring
{
    const display = createCockpitDisplay();
    const colors = ringOf(display).geometry.attributes.color;
    display.update({ overtake: null, ...COMPOSER }, FRAME);
    assert.ok(ringSegments(display).every(value => value < 0.03), 'no overtake energy: a dark ring');

    display.update({ overtake: { charge: 1, active: false }, ...COMPOSER }, FRAME);
    const ready = ringSegments(display);
    assert.ok(ready.every(value => value > 0.3 && value < BLOOM_THRESHOLD), 'ready: a steady ring below bloom');
    const steady = colors.version;
    for (let frame = 0; frame < 30; frame++) display.update({ overtake: { charge: 1, active: false }, ...COMPOSER }, FRAME);
    assert.equal(colors.version, steady, 'a steady state uploads nothing');

    display.update({ overtake: { charge: 0.5, active: false }, ...COMPOSER }, FRAME);
    const half = ringSegments(display);
    assert.deepEqual(half.map(value => value > 0.3), [...Array(16)].map((_, segment) => segment < 8),
        'half charge lights the first half of the arc, clockwise from 12 o\'clock');
    display.update({ overtake: { charge: 0.53, active: false }, ...COMPOSER }, FRAME);
    const partial = ringSegments(display)[8];
    assert.ok(partial > 0.02 && partial < ready[0], 'the last segment dims with its share of the charge');
    display.update({ overtake: { available: false, charge: 0.8, active: false }, ...COMPOSER }, FRAME);
    assert.ok(ringSegments(display).every(value => value < 0.03), 'explicitly unavailable: dark');
    display.update({ overtake: { active: true }, ...COMPOSER }, FRAME);
    assert.ok(ringSegments(display).every(value => value > BLOOM_THRESHOLD), 'active without a charge value: full arc');

    // Active: the lit arc pulses, starting at its peak, always above bloom.
    const pulseOf = path => {
        display.update({ overtake: null, ...path }, FRAME);
        const pulse = [];
        for (let frame = 0; frame < 60; frame++) {
            display.update({ overtake: { charge: 0.5, active: true }, ...path }, FRAME);
            const segments = ringSegments(display);
            assert.ok(segments.slice(8).every(value => value < 0.03), 'the spent half stays dark while deploying');
            pulse.push(segments[0]);
        }
        return pulse;
    };
    const pulse = pulseOf(COMPOSER);
    near(pulse[0], Math.max(...pulse), 1e-6, 'activation reads at once: the pulse starts at its peak');
    near(Math.max(...pulse), 2, 0.05, 'pulse peak');
    assert.ok(Math.min(...pulse) >= 1.2, 'the ring keeps blooming through the pulse (no hard on/off)');
    assert.ok(Math.max(...pulse) - Math.min(...pulse) > 0.5, 'the pulse is visible');
    // Without a bloom pass the pulse lives below 1 and still reads.
    const plainPulse = pulseOf(LIGHTWEIGHT_AA);
    assert.ok(maxChannel(display) <= 1);
    assert.ok(Math.max(...plainPulse) - Math.min(...plainPulse) > 0.2, 'the plain pulse is visible too');
    // The overtake ring never lights the RAIN ring, and the reverse.
    assert.ok(ringSegments(display, rain).every(value => value < 0.03), 'the RAIN ring stays dark in the dry');
    display.dispose();
}

// ---------------------------------------------------------------- RAIN ring
{
    const materials = createCockpitMaterials();
    const display = createCockpitDisplay({ materials });
    const colors = ringOf(display).geometry.attributes.color;
    const litAt = (wet, path) => {
        materials.setLightRig({ wet, exposure: 1 });
        display.update({ overtake: null, ...path }, FRAME);
        return ringSegments(display, rain).every(value => value > 0.1);
    };
    for (const wet of [0, 0.2, 0.3, Number.NaN, 'wet', undefined]) {
        assert.equal(litAt(wet, COMPOSER), false, `dry rig (wet ${String(wet)}): the RAIN ring is dark glass`);
        assert.ok(ringSegments(display, rain).every(value => value > 0.004 && value < 0.03));
    }
    for (const path of [COMPOSER, LIGHTWEIGHT_AA, {}]) {
        assert.equal(litAt(1, path), true, `wet rig (${JSON.stringify(path)}): the RAIN ring lights`);
        const color = rainColor(display);
        assert.equal(dominantOf(color), 'blue', 'a blue ring');
        assert.ok(luma(...color) < BLOOM_THRESHOLD, 'steady, below bloom like the OT ring when ready');
        assert.ok(ringSegments(display).every(value => value < 0.03), 'the OT ring is not lit by the rain');
    }
    assert.ok(maxChannel(display) <= 1);
    assert.equal(litAt(0.31, COMPOSER), true, 'lit just above 0.3');
    const steady = colors.version;
    for (let frame = 0; frame < 20; frame++) display.update({ ...COMPOSER }, FRAME);
    assert.equal(colors.version, steady, 'a steady wet state uploads nothing');
    assert.equal(litAt(0, COMPOSER), false, 'dries out');
    display.dispose();
    materials.dispose();
}

// ---------------------------------------------------------------- night bleed and backlight gain
{
    const materials = createCockpitMaterials();
    const display = createCockpitDisplay({ materials });
    const lights = lightsOf(display);
    const corner = vertexAt(lights, DISPLAY_SCREEN.width / 2, DISPLAY_SCREEN.y + DISPLAY_SCREEN.height / 2, DISPLAY_SCREEN.z);
    display.update({ night: 0 }, FRAME);
    assert.deepEqual(colorAt(lights, corner), [0, 0, 0, 0], 'never milky by day: the bleed is fully off');
    display.update({ night: 1 }, FRAME);
    const [red, green, blue, alpha] = colorAt(lights, corner);
    near(alpha, 0.08, 1e-6, 'night bleed alpha');
    assert.ok(Math.max(red, green, blue) <= 1, 'the lowPower clamp leaves the bleed alone');
    assert.ok(blue > red, 'a cool backlight tint');
    // Composite through the emissive kind's alpha-over blend: light added
    // over a dark bezel, next to nothing hidden on a floodlit one.
    const over = destination => [red, green, blue].map(channel => channel * alpha + destination * (1 - alpha));
    const added = luma(...over(0.004)) - 0.004;
    assert.ok(added > 0.02 && added < 0.06, `the night bleed stays tiny (${added})`);
    for (const destination of [0.12, 0.5]) {
        assert.ok(over(destination).every(channel => channel >= destination * 0.92 - 1e-9),
            `a lit bezel (${destination}) loses at most 8% under the bleed`);
    }
    assert.ok(over(0.12).every(channel => channel >= 0.12), 'a floodlit bezel is not darkened or tinted down');
    // The spill follows the 16:9 screen and stays on the housing.
    const positions = lights.geometry.attributes.position;
    for (let i = 0; i < 16; i++) {
        assert.ok(Math.abs(positions.getX(i)) <= WHEEL.housing.halfWidth && positions.getY(i) >= WHEEL.housing.bottom
            && positions.getY(i) < strip.bottom, 'the bleed stays on the display housing');
    }
    materials.setLightRig({ night: 1, exposure: 1 });
    display.update({}, FRAME);
    near(colorAt(lights, corner)[3], 0.08, 1e-6, "the rig's night is the fallback");
    materials.setLightRig({ night: 0, tunnel: 1, exposure: 1 });
    display.update({}, FRAME);
    near(colorAt(lights, corner)[3], 0.04, 1e-6, 'a tunnel spills half the night bleed');

    // Backlight: exposure-compensated on tone-mapped paths (O10: 0.9/exposure^0.75,
    // floor 0.35), capped below bloom.
    const screen = screenOf(display);
    for (const [exposure, gain] of [[5, 0.35], [13.4, 3 / 13.4], [1, 0.9], [0.686, 0.9 / 0.686 ** 0.75], [0.43, 1.2], [1.16, 0.9 / 1.16 ** 0.75]]) {
        materials.setLightRig({ exposure });
        display.update({ hdr: true }, FRAME);
        near(screen.material.color.r, gain, 1e-6, `backlight gain at exposure ${exposure}`);
        assert.equal(screen.material.color.g, screen.material.color.r, 'a neutral gain');
    }
    // At night the screen dims to a quarter of its day gain, on every path.
    materials.setLightRig({ exposure: 1, night: 1 });
    display.update({ hdr: true }, FRAME);
    near(screen.material.color.r, 0.9 * 0.25, 1e-6, 'the night backlight is a quarter of the day gain');
    display.update({ hdr: false }, FRAME);
    near(screen.material.color.r, 0.25, 1e-6, 'and on the direct path too');
    materials.setLightRig({ exposure: 1 });
    display.update({ bloom: true }, FRAME);
    near(screen.material.color.r, 0.9, 1e-6, 'a bloom pass implies the tone-mapped composer target');
    materials.setLightRig({ exposure: 0.5 });
    display.update({}, FRAME);
    assert.equal(screen.material.color.r, 1, 'no exposure reaches an untonemapped direct-path screen');
    screen.material.toneMapped = true;
    display.update({ hdr: false }, FRAME);
    near(screen.material.color.r, 1.2, 1e-6, 'a tonemapped direct-path screen is compensated too');
    display.dispose();
    materials.dispose();
}

// ---------------------------------------------------------------- backlight under the camera AE (U-ATMOS, O10)
{
    assert.deepEqual({ ...BACKLIGHT }, { target: 0.9, exponent: 0.75, min: 0.35, max: 1.2, maxShown: 3, night: 0.25 }, 'plan v2 O10 plus the readability cap');
    assert.equal(BACKLIGHT.max, MAX_BACKLIGHT_GAIN, 'the bloom checks above use the real ceiling');
    // The law over the whole exposure range: 0.9/e^0.75 between the floor and
    // the ceiling, never rising with exposure; non-finite input is exposure 1.
    let previous = Infinity;
    for (let stops = -3; stops <= 5; stops += 0.25) {
        const exposure = 0.84 * 2 ** stops;
        const gain = backlightGain(exposure);
        near(gain, Math.min(Math.max(0.9 / exposure ** 0.75, 0.35), 1.2, 3 / exposure), 1e-12, `gain at ${stops} EV`);
        assert.ok(gain * exposure <= 3 + 1e-9, `the screen never shows above 3× (${stops} EV)`);
        assert.ok(gain <= previous + 1e-12, `the gain never rises with exposure (${stops} EV)`);
        previous = gain;
    }
    near(backlightGain(Number.NaN), 0.9, 1e-12, 'NaN reads as exposure 1');

    // The screen as a viewer reads it: ink under the cover glass, times the
    // gain and the exposure, through Neutral, in WCAG relative luminance.
    // The field is the tone-mapped path's lifted ink (TONE_MAPPED_INK), whose
    // formula is copied here: the lifted dark is the brighter, harder case.
    const VEIL_LEVEL = 8;
    const VEIL_ALPHA = 0.06;
    const underGlass = hex => hexChannels(hex).map(level => srgbToLinear((level * (1 - VEIL_ALPHA) + VEIL_LEVEL * VEIL_ALPHA) / 255));
    const lifted = (hex) => {
        const veil = VEIL_LEVEL * VEIL_ALPHA;
        const shown = underGlass(hex);
        const floor = Math.min(...shown);
        const exposedFloor = Math.sqrt(floor / 6.25);
        return `#${shown.map((value) => {
            const level = (linearToSrgb((value - floor + exposedFloor) / BACKLIGHT.target) * 255 - veil) / (1 - VEIL_ALPHA);
            return Math.round(Math.min(Math.max(level, 0), 255)).toString(16).padStart(2, '0');
        }).join('')}`;
    };
    const displayed = (hex, gain, exposure) => {
        const mapped = neutralToneMap(underGlass(hex), gain * exposure).map(value => Math.min(Math.max(value, 0), 1));
        return luma(...mapped);
    };
    const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const oldLaw = exposure => Math.min(Math.max(0.9 / Math.min(Math.max(exposure, 0.05), 8), 0.8), 1.2);
    const lines = [];
    for (const base of [0.588, 0.69, 0.86, 1.0, 1.43]) {
        for (const stops of [0, 1, 2, 3, 4]) {
            const exposure = base * 2 ** stops;
            const gain = backlightGain(exposure);
            for (const field of ['#2a2a2a', '#1b1b1b']) {
                const ratio = contrast(displayed('#eef1f5', gain, exposure), displayed(lifted(field), gain, exposure));
                assert.ok(ratio >= 4.5, `text on ${field} at base ${base} +${stops} EV: ${ratio.toFixed(2)}:1`);
                if (field === '#2a2a2a' && (stops === 0 || stops === 4)) {
                    lines.push(`${base}+${stops}EV ${ratio.toFixed(1)}:1`);
                }
            }
            // The text stays under the bloom threshold in scene units, at any exposure.
            assert.ok(inkLuma('#eef1f5') * gain < BLOOM_THRESHOLD, `text blooms at base ${base} +${stops} EV`);
        }
    }
    // Why the law changed: the old 0.8 floor washed the digits into the field at +4 EV.
    const old = contrast(displayed('#eef1f5', oldLaw(0.86 * 16), 0.86 * 16), displayed(lifted('#2a2a2a'), oldLaw(0.86 * 16), 0.86 * 16));
    const now = contrast(displayed('#eef1f5', backlightGain(0.86 * 16), 0.86 * 16), displayed(lifted('#2a2a2a'), backlightGain(0.86 * 16), 0.86 * 16));
    assert.ok(now > old, `the O10 floor reads better than the old one at +4 EV (${now.toFixed(2)} vs ${old.toFixed(2)})`);
    // Night dimming stays on top of the law.
    const materials = createCockpitMaterials();
    const display = createCockpitDisplay({ materials });
    const screen = screenOf(display);
    for (const exposure of [0.69, 0.69 * 16]) {
        materials.setLightRig({ exposure, night: 1 });
        display.update({ hdr: true }, FRAME);
        near(screen.material.color.r, backlightGain(exposure) * BACKLIGHT.night, 1e-6, `night dimming at exposure ${exposure}`);
    }
    display.dispose();
    materials.dispose();
    console.log(`  backlight O10: text/field contrast ${lines.join(', ')}; old law at +4 EV ${old.toFixed(2)}:1, O10 ${now.toFixed(2)}:1`);
}

// ---------------------------------------------------------------- canvas screen
const contexts = [];
const fontRequests = [];
let resolveFonts;
globalThis.document = {
    createElement: () => {
        const context = recordingContext();
        contexts.push(context);
        return { width: 0, height: 0, getContext: () => context };
    },
    fonts: {
        load: (font, text) => {
            fontRequests.push({ font, text });
            return new Promise(resolve => { resolveFonts = resolve; });
        },
    },
};
try {
    for (const lowPower of [false, true]) {
        const display = createCockpitDisplay({ lowPower });
        const context = contexts.at(-1);
        const map = screenOf(display).material.map;
        const { width, height } = map.image;
        assert.deepEqual([width, height], lowPower ? [256, 144] : [512, 288]);
        assert.ok(width <= (lowPower ? 512 : 1024), 'canvas width budget');
        near(width / height, DISPLAY_SCREEN.width / DISPLAY_SCREEN.height, 0.005, 'texel aspect matches the screen plane');
        assert.equal(map.generateMipmaps, true);
        assert.equal(map.minFilter, THREE.LinearMipmapLinearFilter);
        assert.ok(context.ops.some(op => op.op === 'rect'), 'the screen is painted before the first frame');
        display.dispose();
    }
    // The face is served in unicode-range subsets: ask for the glyphs drawn.
    const [{ font: probeFont, text: probeText }] = fontRequests;
    assert.match(probeFont, /"Exo 2"/);
    for (const sample of ['СТАРТ', 'Обиколка', '0123456789', '+', '−', '.', ':', 'РАДИО', 'ЖЪЛТ', 'СИН', 'ФЛАГ', 'НЕВАЛИДНА',
        'OT', 'BOOST', 'S1', 'S2', 'S3']) {
        assert.ok(probeText?.includes(sample), `the font load covers '${sample}' (Cyrillic and minus subsets)`);
    }

    // Both layouts (wheel spec §4.2), on both canvas resolutions.
    for (const [tier, spec] of Object.entries(SPEC_LAYOUTS)) {
        for (const lowPower of [false, true]) {
            const label = `${tier}${lowPower ? ' lowPower' : ''}`;
            const display = createCockpitDisplay({ panelTier: tier, lowPower });
            const context = contexts.at(-1);
            const map = screenOf(display).material.map;
            assert.deepEqual([map.image.width, map.image.height], lowPower ? [256, 144] : [512, 288],
                `${label}: the tier never changes the canvas, lowPower only halves it`);
            const paint = (telemetry, dt = 1) => {
                context.ops.length = 0;
                display.update(telemetry, dt);
            };

            // Fields: delta row, MGU-K bar, gear panel, speed, SOC bar.
            paint({ speedKph: 287, gear: 4, delta: 0.5, ers: { power: 0.5, soc: 0.6 } }, 0.25);
            const [deltaField, track, gearField] = fillsOf(context);
            assert.deepEqual(boxOf(deltaField), spec.delta, `${label}: delta panel`);
            assert.deepEqual(boxOf(track), spec.mguK, `${label}: MGU-K bar`);
            assert.deepEqual(boxOf(gearField), spec.gear, `${label}: gear panel`);
            const [gear, speed, info] = textFields(context);
            assert.deepEqual([gear, speed, info].map(field => fontSize(field[0].font)), [spec.gearSize, spec.speedSize, spec.infoSize],
                `${label}: gear, speed and info sizes`);
            assert.equal(gear[0].x, spec.gearCentreX, `${label}: gear centre`);
            assert.ok(gear[0].x - 0.6 * spec.gearSize / 2 >= spec.gear[0] && gear[0].x + 0.6 * spec.gearSize / 2 <= spec.gear[0] + spec.gear[2],
                `${label}: the gear glyph stays in its panel`);
            near(speed.at(-1).x + 0.6 * spec.speedSize / 2, spec.speedRight, 1, `${label}: speed right edge`);
            assert.ok(speed[0].x - 0.6 * spec.speedSize / 2 > spec.gear[0] + spec.gear[2], `${label}: speed clears the gear panel`);
            const speedTop = speed[0].y - 0.7 * spec.speedSize;
            const gearTop = gear[0].y - 0.7 * spec.gearSize;
            near(speedTop, gearTop, 1, `${label}: the speed's cap top is level with the gear's`);
            assert.ok(speed[0].y <= spec.speedBaseline, `${label}: speed baseline <= ${spec.speedBaseline}`);
            assert.ok(speed[0].y < spec.soc[1], `${label}: the speed clears the SOC bar`);
            assert.ok(speedTop > spec.mguK[1] + spec.mguK[3], `${label}: the speed clears the MGU-K bar`);
            assert.ok(gear[0].y <= spec.gear[1] + spec.gear[3], `${label}: the gear sits in its panel`);
            assert.ok(info.every(op => op.y <= spec.delta[1] + spec.delta[3] && op.y - 0.7 * spec.infoSize >= spec.delta[1]),
                `${label}: the delta fits its row`);

            // SOC: ten segments across the bar, filled left to right.
            const segments = context.ops.filter(op => op.op === 'rect' && op.y === spec.soc[1]);
            assert.equal(segments.length, 10, `${label}: ten SOC segments`);
            assert.equal(segments[0].x, spec.soc[0]);
            assert.equal(segments.at(-1).x + segments.at(-1).width, spec.soc[0] + spec.soc[2], `${label}: the SOC bar spans its field`);
            assert.ok(segments.every(op => op.height === spec.soc[3] && op.width === segments[0].width));
            assert.deepEqual(segments.map(op => op.style === INKS.soc), [...Array(10)].map((_, k) => k < 6), `${label}: 60% lights six`);

            // MGU-K: deploy grows right from the centre, harvest left, a zero tick always.
            const barRects = style => rectsOf(context, style).filter(op => op.y === spec.mguK[1] && op.height === spec.mguK[3]);
            const [deploy] = barRects(INKS.deploy);
            assert.equal(deploy.x, spec.centreX, `${label}: deploy starts at the centre`);
            const half = spec.centreX - spec.mguK[0];
            assert.equal(deploy.width, Math.round(half / 2), `${label}: half deploy fills half the right side`);
            const [tick] = barRects(INKS.zeroTick);
            assert.equal(tick.width, lowPower ? 4 : 2, `${label}: the zero tick is 2 px, never under 2 texels`);
            near(tick.x + tick.width / 2, spec.centreX, 1e-9, `${label}: the tick marks the centre`);
            assert.equal(tick.clip, null, `${label}: the track's clip ends with the fill`);
            assert.equal(gearField.clip, null, `${label}: the gear panel is never clipped`);
            paint({ speedKph: 287, gear: 4, delta: 0.5, ers: { power: 1, soc: 0.6 } }, 0.25);
            const [fullDeploy] = barRects(INKS.deploy);
            assert.equal(fullDeploy.width, half, `${label}: full deploy fills the right half`);
            // The fill reaches the track's rounded end: clipped to the track, it keeps the round.
            assert.deepEqual(fullDeploy.clip, spec.mguK, `${label}: deploy is clipped to the rounded track`);
            paint({ speedKph: 200, gear: 3, ers: { power: -1, soc: 0.6 } }, 0.25);
            const [harvest] = barRects(INKS.harvest);
            assert.deepEqual([harvest.x, harvest.width], [spec.mguK[0], half], `${label}: full harvest fills the left half`);
            assert.deepEqual(harvest.clip, spec.mguK, `${label}: harvest is clipped to the rounded track`);
            assert.equal(barRects(INKS.deploy).length, 0, 'never both at once');

            // Launch row across the full width.
            paint({ speedKph: 0, gear: 1, launch: true, ers: { power: 0, soc: 1 } }, 0.25);
            assert.deepEqual(boxOf(fillsOf(context)[0]), spec.info, `${label}: info row`);
            assert.equal(glyphs(textFields(context)[2]), 'СТАРТ');
            display.dispose();
        }
        // A layout stays inside the canvas and its rows never overlap.
        const bottom = box => box[1] + box[3];
        assert.ok(spec.info[0] >= 6 && spec.info[0] + spec.info[2] <= 512 - 6 && spec.info[1] >= 6, `${tier}: canvas margins`);
        assert.ok(bottom(spec.info) < spec.mguK[1] && bottom(spec.mguK) < spec.gear[1], `${tier}: rows stack without overlap`);
        assert.ok(bottom(spec.gear) <= 288 - 6 && bottom(spec.soc) <= 288 - 6, `${tier}: bottom margin`);
        assert.ok(spec.soc[0] > spec.gear[0] + spec.gear[2] && spec.soc[0] + spec.soc[2] <= 512 - 6, `${tier}: SOC bar right of the gear`);
    }
    {
        // An unknown tier is the wide layout.
        const display = createCockpitDisplay({ panelTier: 'tablet' });
        const context = contexts.at(-1);
        context.ops.length = 0;
        display.update({ speedKph: 100, gear: 2 }, 1);
        assert.equal(fontSize(textFields(context)[0][0].font), SPEC_LAYOUTS.wide.gearSize);
        display.dispose();
    }

    const display = createCockpitDisplay();
    const context = contexts.at(-1);
    const map = screenOf(display).material.map;
    const paint = (telemetry, dt = 1) => {
        context.ops.length = 0;
        const version = map.version;
        display.update(telemetry, dt);
        return map.version > version;
    };

    assert.ok(paint({ speedKph: 127.4, gear: 3 }), 'the first frame paints at once');
    let [gear, speed, info] = textFields(context);
    assert.equal(glyphs(gear), '3');
    assert.equal(glyphs(speed), '127');
    assert.equal(info, undefined, 'no info row without data');
    const gaps = speed.slice(1).map((op, k) => op.x - speed[k].x);
    assert.ok(gaps.every(gap => Math.abs(gap - gaps[0]) <= 1), 'tabular digits: fixed cells (whole-pixel positions)');
    assert.ok(speed.at(-1).x > gear[0].x, 'speed sits right of the gear');
    assert.ok(Number.isInteger(speed[0].y) && Number.isInteger(gear[0].y), 'baselines on whole pixels');
    assert.equal(rectsOf(context).length, 2, 'no energy store in the telemetry: no bars, only the LCD and the veil');
    assert.equal(fillsOf(context).length, 1, 'and no MGU-K track: only the gear panel');

    paint({ speedKph: 7, gear: 3 });
    assert.equal(glyphs(textFields(context)[1]), '7');
    paint({ speedKph: 1234, gear: 3 });
    assert.equal(glyphs(textFields(context)[1]), '999');
    paint({ speedKph: 88, gear: 0 });
    [gear] = textFields(context);
    assert.equal(glyphs(gear), 'R', 'gear zero is reverse in the drivetrain');
    assert.equal(gear[0].style, '#ffb020', 'R and N stand out in amber');
    paint({ speedKph: 88 });
    assert.equal(glyphs(textFields(context)[0]), 'N');
    paint({ speedKph: 88, gear: 11 });
    assert.equal(glyphs(textFields(context)[0]), '8');

    // Info row: delta in hundredths with the HUD's rule (format.js formatGap,
    // Index.vue liveDelta): side and colour from the raw value, always signed,
    // '+' at zero, red only above zero.
    const green = '#35f07c';
    const red = '#ff4b3e';
    // Each case differs from the one before, so every one repaints.
    const deltaCases = [
        [-0.234, '−0.23', green], [1.237, '+1.24', red], [0.004, '+0.00', red], [-0.004, '−0.00', green],
        [0, '+0.00', green], [-12.3449, '−12.34', green], [-0, '+0.00', green], [150, '+99.99', red],
    ];
    for (const [delta, text, style] of deltaCases) {
        const label = Object.is(delta, -0) ? '-0' : String(delta);
        assert.ok(paint({ speedKph: 88, gear: 4, delta }), `delta ${label} repaints`);
        info = textFields(context)[2];
        assert.equal(glyphs(info), text, `delta ${label}`);
        assert.ok(info.every(op => op.style === style), `delta ${label} colour`);
        const advances = info.map(op => op.x);
        assert.ok(advances.every((x, k) => k === 0 || x > advances[k - 1]), 'delta glyphs run left to right');
        assert.ok(info[0].x - 0.3 * 44 >= SPEC_LAYOUTS.wide.delta[0] && info.at(-1).x + 0.3 * 44 <= 500,
            `delta ${label} stays in its panel`);
    }
    assert.ok(paint({ speedKph: 88, gear: 4, delta: 0.004 }), 'crossing zero within a hundredth still repaints');
    paint({ speedKph: 88, gear: 4, lapLabel: 'Обиколка 2/3' });
    assert.equal(glyphs(textFields(context)[2]), 'Обиколка 2/3', 'race: the lap label');
    paint({ speedKph: 88, gear: 4, lapLabel: 'Обиколка 2/3', delta: 0.5, launch: true });
    assert.equal(glyphs(textFields(context)[2]), 'СТАРТ', 'the launch owns the info row');
    paint({ speedKph: 88, gear: 4, lapLabel: '', delta: null });
    assert.equal(textFields(context).length, 2, 'an empty lap label shows nothing');

    // Legibility and bloom rules over every layout drawn so far and a few more.
    context.ops.length = 0;
    for (const telemetry of [
        { speedKph: 312, gear: 8, delta: -0.5, ers: { power: 0.8, soc: 0.9 } },
        { speedKph: 45, gear: 1, lapLabel: 'Обиколка 1/3', ers: { power: -0.6, soc: 0.1 } },
        { speedKph: 0, gear: 0, launch: true, ers: { power: 0, soc: 0 } }, { speedKph: 250, gear: 7, delta: 0.3, hdr: true },
    ]) display.update(telemetry, 1);
    const ops = context.ops;
    assert.ok(ops.every(op => op.op !== 'stroke' && op.op !== 'shadowBlur' && op.op !== 'gradient'),
        'no strokes, no canvas blur, no painted gradients');
    const ticks = ops.filter(op => op.op === 'rect' && op.style === INKS.zeroTick);
    assert.ok(ticks.length > 0 && ticks.every(op => op.width === 2 && op.height === SPEC_LAYOUTS.wide.mguK[3]),
        'the MGU-K zero tick: 2 px across the bar');
    assert.ok(ops.filter(op => op.op === 'rect' && op.style !== INKS.zeroTick).every(op => op.width >= 6 && op.height >= 6),
        'no other rule thinner than 6 px');
    for (const op of ops.filter(op => op.op === 'text')) {
        assert.ok(fontSize(op.font) >= SPEC_LAYOUTS.wide.infoSize,
            `${op.text}: text under ${SPEC_LAYOUTS.wide.infoSize} canvas px would not read on the wheel`);
        assert.ok(inkLuma(op.style) * MAX_BACKLIGHT_GAIN < BLOOM_THRESHOLD,
            `${op.text} in ${op.style} would bloom at the maximum backlight gain`);
    }
    for (const style of new Set(ops.filter(op => op.op === 'rect' && op.style.startsWith('#')).map(op => op.style))) {
        assert.ok(inkLuma(style) * MAX_BACKLIGHT_GAIN < BLOOM_THRESHOLD, `bar ink ${style} would bloom at the maximum backlight gain`);
    }
    for (const style of [INKS.deploy, INKS.harvest, INKS.soc, INKS.caution]) {
        assert.ok(ops.some(op => op.op === 'rect' && op.style === style), `${style} is drawn`);
    }
    assert.ok(ops.some(op => op.op === 'rect' && op.style === '#2a2a2a' && op.y === SPEC_LAYOUTS.wide.soc[1]),
        'an empty SOC segment is a dark field');

    // Tone-mapped path: Neutral's toe squares near-black, so the dark inks
    // are lifted to land where the direct path shows them.
    const veilOp = ops.filter(op => op.op === 'rect').at(-1);
    const [veilLevel, , , veilAlpha] = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(veilOp.style).slice(1).map(Number);
    const underVeil = hex => hexChannels(hex).map(level => srgbToLinear((level * (1 - veilAlpha) + veilLevel * veilAlpha) / 255));
    const toBytes = linear => linear.map(value => Math.round(linearToSrgb(Math.max(value, 0)) * 255));
    const darkInks = () => {
        const fills = fillsOf(context).map(op => op.style);
        const emptySegments = rectsOf(context).filter(op => op.y === SPEC_LAYOUTS.wide.soc[1] && !Object.values(INKS).includes(op.style));
        return [context.ops.find(op => op.op === 'rect').style, ...fills, ...emptySegments.map(op => op.style)];
    };
    const brightInks = () => [...textFields(context).flat(), ...rectsOf(context).filter(op => Object.values(INKS).includes(op.style))]
        .map(op => op.style);
    const screen = screenOf(display);
    for (const row of [{ delta: 0.5 }, { delta: -0.5 }, { launch: true }, { lapLabel: 'Обиколка 1/3' }]) {
        // A steady energy store (power 0, never moving), so only the path flips.
        const telemetry = { speedKph: 150, gear: 5, ers: { power: 0, soc: 0.5 }, ...row };
        paint({ ...telemetry, hdr: false }, 1);
        const direct = darkInks();
        const directBright = brightInks();
        assert.equal(paint({ ...telemetry, hdr: true }, 0.01), false, 'a path flip waits for the 10 Hz throttle');
        assert.equal(paint({ ...telemetry, hdr: true }, 0.1), true, 'a path flip repaints the unchanged screen');
        const lifted = darkInks();
        assert.deepEqual(brightInks(), directBright, 'bright inks (text, bars) sit above the toe');
        const exposure = screen.material.color.r;
        near(exposure, 0.9, 1e-6, 'nominal backlight on the neutral rig');
        assert.equal(lifted.length, direct.length);
        assert.ok(direct.length >= 8, 'LCD, info and gear fields, MGU-K track and empty SOC segments are all checked');
        for (let k = 0; k < direct.length; k++) {
            const shown = toBytes(underVeil(direct[k]));
            const mapped = toBytes(neutralToneMap(underVeil(lifted[k]), exposure));
            const crushed = toBytes(neutralToneMap(underVeil(direct[k]), exposure));
            mapped.forEach((level, c) => assert.ok(Math.abs(level - shown[c]) <= 2,
                `${direct[k]} -> ${lifted[k]} shows ${mapped} on the composer, ${shown} direct`));
            assert.ok(shown.some((level, c) => level - crushed[c] >= 5), `${direct[k]} would be crushed uncompensated`);
        }
    }
    near(toBytes(neutralToneMap(underVeil(darkInks()[0]), 0.9))[0], 26, 2,
        'the LCD black shows ~26/255 (0.01 linear) on the composer');
    paint({ speedKph: 150, gear: 6, hdr: false }, 1);
    assert.equal(darkInks()[0], '#1b1b1b', 'the direct path paints the plain inks again');

    // Throttle: at most 10 Hz, only on change, and a new gear at once.
    paint({ speedKph: 100, gear: 5 }, 1);
    assert.equal(paint({ speedKph: 101, gear: 5 }, 0.04), false, 'no upload before the 10 Hz interval');
    assert.equal(paint({ speedKph: 102, gear: 5 }, 0.06), true, 'paint once the interval has passed');
    assert.equal(glyphs(textFields(context)[1]), '102', 'the newest value, not a stale queued one');
    assert.equal(paint({ speedKph: 102, gear: 5 }, 1), false, 'unchanged values do not upload');
    paint({ speedKph: 103, gear: 5 }, 1);
    assert.equal(paint({ speedKph: 103, gear: 6 }, 0.01), true, 'a gear change paints the same frame');
    assert.equal(paint({ speedKph: 104, gear: 6, delta: 0.1 }, 0.05), false, 'other fields wait for the interval');
    assert.equal(paint({ speedKph: 104, gear: 6, delta: 0.1 }, 0.05), true);

    // Energy store: bars appear with their field, change within the throttle,
    // settle and go quiet, and vanish with it.
    assert.equal(paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { soc: 0.2 } }, 0.05), false, 'a new bar waits for the interval');
    assert.equal(paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { soc: 0.2 } }, 0.05), true);
    const socSegments = () => rectsOf(context).filter(op => op.y === SPEC_LAYOUTS.wide.soc[1]);
    assert.deepEqual(socSegments().map(op => op.style), [INKS.caution, INKS.caution, ...Array(8).fill('#2a2a2a')],
        'a low SOC (<= 20%) is amber');
    assert.equal(rectsOf(context, INKS.zeroTick).length, 0, 'soc alone: no MGU-K bar');
    for (const [soc, lit, style] of [[0.25, 3, INKS.soc], [1, 10, INKS.soc], [0, 0, INKS.soc], [1.7, 10, INKS.soc], [0.04, 0, INKS.soc]]) {
        paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { soc } }, 0.1);
        const segments = socSegments();
        assert.equal(segments.length, 10);
        assert.equal(segments.filter(op => op.style !== '#2a2a2a').length, lit, `soc ${soc} lights ${lit}`);
        assert.ok(segments.slice(0, lit).every(op => op.style === style));
    }
    assert.equal(paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { soc: 0.04 } }, 1), false, 'a steady SOC does not upload');
    paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { power: 0, soc: Number.NaN } }, 1);
    assert.equal(socSegments().length, 0, 'a non-finite SOC hides its bar');
    assert.deepEqual(rectsOf(context, INKS.zeroTick).length, 1, 'idle power: the zero tick alone');
    assert.equal(rectsOf(context).filter(op => op.style === INKS.deploy || op.style === INKS.harvest).length, 0, 'idle: no fill');
    // The power is shown as given (the producer smooths it), in 40 steps a
    // side: the smallest fill is still 6 px, a change below one step does
    // not repaint, and the throttle holds a change back to 10 Hz.
    const deployWidth = () => rectsOf(context, INKS.deploy)[0]?.width ?? 0;
    const harvestWidth = () => rectsOf(context, INKS.harvest)[0]?.width ?? 0;
    assert.equal(paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { power: 0.3 } }, 0.05), false, 'a power change waits for the interval');
    assert.equal(paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { power: 0.3 } }, 0.05), true);
    assert.equal(deployWidth(), Math.round(12 * 244 / 40), '30% deploy: 12 of 40 steps');
    assert.equal(paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { power: 0.305 } }, 1), false, 'under one step: no upload');
    let previousWidth = 0;
    for (let step = 1; step <= 40; step++) {
        paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { power: step / 40 } }, 0.1);
        const width = deployWidth();
        assert.ok(width >= 6 && width > previousWidth, `deploy step ${step} is ${width} px`);
        previousWidth = width;
    }
    assert.equal(previousWidth, 244, 'full deploy fills the right half');
    paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { power: 7 } }, 1);
    assert.equal(paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { power: 7 } }, 1), false, 'out of range clamps to full');
    paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { power: -1 / 40 } }, 1);
    assert.deepEqual([harvestWidth(), deployWidth()], [6, 0], 'one harvest step: 6 px left of the centre');
    paint({ speedKph: 104, gear: 6, delta: 0.1, ers: { power: -0.004 } }, 1);
    assert.deepEqual([harvestWidth(), deployWidth()], [0, 0], 'a whisper of power reads as idle');
    paint({ speedKph: 104, gear: 6, delta: 0.1, ers: null }, 1);
    assert.equal(rectsOf(context).length, 2, 'no ers: both bars go');

    // Web font arrives late: re-measure and repaint once, within the throttle.
    const measured = context.measured;
    resolveFonts([]);
    await delay(0);
    assert.equal(paint({ speedKph: 104, gear: 6, delta: 0.1 }, 0.05), false);
    assert.equal(paint({ speedKph: 104, gear: 6, delta: 0.1 }, 0.05), true, 'the loaded face repaints the screen');
    assert.ok(context.measured > measured, 'glyph metrics are re-measured for the loaded face');
    assert.equal(paint({ speedKph: 104, gear: 6, delta: 0.1 }, 1), false);

    // Disposal frees every GPU resource exactly once.
    const lights = lightsOf(display);
    const ring = ringOf(display);
    const owned = [screen.geometry, lights.geometry, ring.geometry, map];
    const disposals = new Map(owned.map(resource => [resource, 0]));
    for (const resource of owned) resource.addEventListener('dispose', () => disposals.set(resource, disposals.get(resource) + 1));
    const parent = new THREE.Group();
    parent.add(display.object);
    display.dispose();
    display.dispose();
    assert.ok([...disposals.values()].every(count => count === 1), 'geometries and texture disposed once');
    assert.equal(display.object.parent, null);
    assert.equal(display.object.children.length, 0);
    const lateVersions = [map.version, lights.geometry.attributes.color.version, ring.geometry.attributes.color.version];
    display.update({ speedKph: 200, gear: 7, rpm: 12000, upshiftRpm: AUTO_UPSHIFT, overtake: { active: true }, night: 1, launch: true,
        ers: { power: 1, soc: 1 } }, 1);
    assert.deepEqual([map.version, lights.geometry.attributes.color.version, ring.geometry.attributes.color.version],
        lateVersions, 'a disposed display ignores late frames');
} finally {
    delete globalThis.document;
}

// ---------------------------------------------------------------- living cockpit: timing colours (format.js)
{
    const cases = [
        [null, 90000, 95000, 'none'], [undefined, 90000, 95000, 'none'], [Number.NaN, 90000, 95000, 'none'],
        ['89000', 90000, 95000, 'none'],
        [89000, null, null, 'purple'], [89000, undefined, 95000, 'purple'], [89000, Number.NaN, 95000, 'purple'],
        // Faster than the record is purple even against a stale, faster personal best.
        [89999, 90000, 85000, 'purple'],
        // Equal to the record is no new record; equal to the personal best is green (the HUD's <=).
        [90000, 90000, 95000, 'green'], [92000, 90000, null, 'green'], [92000, 90000, Number.NaN, 'green'],
        [92000, 90000, 92000, 'green'], [92001, 90000, 92000, 'yellow'], [0, 1, 1, 'purple'],
    ];
    for (const [ms, record, personal, expected] of cases) {
        assert.equal(timingState(ms, record, personal), expected, `timingState(${ms}, ${record}, ${personal})`);
        assert.equal(timingStateCode(ms, record, personal), TIMING_STATE_CODE[expected], `timingStateCode(${ms}, ${record}, ${personal})`);
    }
    assert.deepEqual({ ...TIMING_STATE_CODE },
        { none: LAP_STATE.NONE, purple: LAP_STATE.PURPLE, green: LAP_STATE.GREEN, yellow: LAP_STATE.YELLOW },
        'the numeric twin speaks cockpitEvents LAP_STATE');
}

// ---------------------------------------------------------------- living cockpit: helpers
/** Game's cockpit telemetry with the living fields (plan v2 §6 row 2), one fixed shape. */
const LIVING_FRAME = Object.freeze({
    speedKph: 180, gear: 5, rpm: 9000, upshiftRpm: AUTO_UPSHIFT, manual: false, limiter: false, launch: false,
    night: 0, bloom: false, hdr: false, overtake: null, lapLabel: null, delta: null, ers: null,
    time: 10, speedMs: 50, throttle: 1, brake: 0, shiftEta: -1, launchLit: 0, radio: 0,
    flagYellow: 0, flagBlue: 0, flagOnset: 0, attackBehind: 0, replay: false, reducedMotion: false,
});

/**
 * A display driven the way cockpit.js drives it: the real cockpitActions
 * first, then the display with its outputs, on Game's effectTime. `fire`
 * latches an event into the next step's frame, as Game's #step does.
 */
function livingRig(options = {}) {
    const display = createCockpitDisplay(options);
    const events = createCockpitEvents();
    const driver = createCockpitActions({ lowPower: options.lowPower === true, layout: COCKPIT_LAYOUT });
    const frame = { ...LIVING_FRAME, events };
    const step = (dt = FRAME) => {
        frame.time += dt;
        driver.update(frame, dt, null, 0);
        display.update(frame, dt, driver.outputs);
    };
    const fire = (name, fields, dt = FRAME) => {
        Object.assign(events[name], fields, { seq: events[name].seq + 1, time: frame.time + dt });
    };
    return { display, events, frame, step, fire, actions: driver.outputs };
}

const isBlue = ([red, green, blue]) => blue > red && blue > green;
/** Whether every LED is lit blue: the shift-point flash (or its steady form). */
const stripFlashing = display => {
    const lit = litLeds(display);
    return lit.length === SHIFT_LIGHT_COUNT && lit.every(index => isBlue(ledCore(display, index)));
};
const rowLit = (display, row) => {
    const lit = litFlags(display);
    const count = lit.filter(([litRow]) => litRow === row).length;
    assert.ok(count === 0 || count === 2, 'a flag row lights on both sides alike (plan X22)');
    return count === 2;
};
const CAP_TOPS = COCKPIT_LAYOUT.buttons.map(button => [button.x, button.y, button.capTopZ + FACE_LIGHTS.lift]);
const capCore = (display, index) => colorAt(lightsOf(display), vertexAt(lightsOf(display), ...CAP_TOPS[index]));
/** The light a cap disc adds: its brightest channel times its alpha (a face light blends in by alpha). */
const capLight = (display, index) => {
    const [red, green, blue, alpha] = capCore(display, index);
    return Math.max(red, green, blue) * alpha;
};
const RADIO_CAP = COCKPIT_LAYOUT.buttons.findIndex(button => button.role === 'radio');
const OT_CAP = COCKPIT_LAYOUT.buttons.findIndex(button => button.role === 'overtake');
const POINTER_Z = COCKPIT_LAYOUT.rotaries[0].pointerZ + FACE_LIGHTS.pointer.lift;
/** The pointer glow quads' vertices, per rotary: [index, ...] nearest each knob. */
const pointerVertices = display => {
    const positions = lightsOf(display).geometry.attributes.position;
    const quads = COCKPIT_LAYOUT.rotaries.map(() => []);
    for (let i = 0; i < positions.count; i++) {
        if (Math.abs(positions.getZ(i) - POINTER_Z) > 1e-6) continue;
        const x = positions.getX(i);
        const nearest = COCKPIT_LAYOUT.rotaries.reduce((best, rotary, r) => (Math.abs(rotary.x - x) < Math.abs(COCKPIT_LAYOUT.rotaries[best].x - x) ? r : best), 0);
        quads[nearest].push(i);
    }
    return quads;
};
/** A pointer glow's direction from its knob centre, degrees (90 = straight up, the rest detent). */
const pointerAngle = (display, r) => {
    const positions = lightsOf(display).geometry.attributes.position;
    const quad = pointerVertices(display)[r];
    assert.equal(quad.length, 4, 'one glow quad per rotary');
    const rotary = COCKPIT_LAYOUT.rotaries[r];
    const cx = quad.reduce((sum, i) => sum + positions.getX(i), 0) / 4 - rotary.x;
    const cy = quad.reduce((sum, i) => sum + positions.getY(i), 0) / 4 - rotary.y;
    return Math.atan2(cy, cx) * 180 / Math.PI;
};

// ---------------------------------------------------------------- living cockpit: faceLightAt, contract, drift
{
    const display = createCockpitDisplay();
    const positions = lightsOf(display).geometry.attributes.position;
    // Bleed 16, strip 9, LEDs 375, flag lenses 78: the instrument; the rest are face lights.
    const instrument = 16 + 9 + 15 * 25 + 6 * 13;
    for (let i = 0; i < positions.count; i++) {
        const point = { x: positions.getX(i), y: positions.getY(i) };
        assert.equal(faceLightAt(point), i >= instrument,
            `light vertex ${i} (${point.x.toFixed(4)}, ${point.y.toFixed(4)}): faceLightAt tells face lights from the instrument`);
    }
    for (const [x, y] of [[0, DISPLAY_SCREEN.y], [DISPLAY_SCREEN.width / 2, DISPLAY_SCREEN.y + DISPLAY_SCREEN.height / 2]]) {
        assert.equal(faceLightAt({ x, y }), false, 'the screen is instrument');
    }
    assert.equal(faceLightAt(null), false);
    assert.equal(NIGHT_CAP_BACKLIGHT, true, 'owner decision D5 (plan X32): night cap backlight on');
    display.dispose();

    // The pointer glows mirror cockpitWheel.js's pointers and knob rules; read
    // from its source (the wheel keeps them private). Change both together.
    const wheelSource = readFileSync(new URL('../../resources/js/game/cockpitWheel.js', import.meta.url), 'utf8');
    const rotary = /const ROTARY = Object\.freeze\(\{([\s\S]*?)\}\);/.exec(wheelSource)?.[1] ?? '';
    const number = (source, key) => Number(new RegExp(`\\b${key}: (-?[\\d.]+)`).exec(source)?.[1]);
    assert.equal(number(rotary, 'pointerOffset'), FACE_LIGHTS.pointer.offset, 'ROTARY.pointerOffset');
    assert.equal(number(rotary, 'pointerLength'), FACE_LIGHTS.pointer.length, 'ROTARY.pointerLength');
    assert.equal(number(rotary, 'sweep'), FACE_LIGHTS.pointer.sweep, 'ROTARY.sweep');
    assert.ok(COCKPIT_LAYOUT.rotaries.every(entry => entry.pointerZ === number(rotary, 'pointerZ')), 'ROTARY.pointerZ');
    assert.deepEqual([...wheelSource.matchAll(/pointerWidth: ([\d.]+)/g)].map(match => Number(match[1])), [...FACE_LIGHTS.pointer.width],
        'the pointer widths per tier (desktop, lowPower)');
    assert.equal(Number(/const CLICK_TIME = ([\d.]+);/.exec(wheelSource)?.[1]), FACE_LIGHTS.pointer.clickTime, 'CLICK_TIME');
    assert.equal(Number(/const WET_MODE = ([\d.]+);/.exec(wheelSource)?.[1]), 0.3, 'WET_MODE: the display turns MODE above 0.3 too');
    assert.match(wheelSource, /wet > WET_MODE \? -2 : 0/, 'the wheel turns MODE two detents back in the wet');
    assert.match(wheelSource, /frame\.manual === true \? 1 : 0/, 'and STRAT one detent for the manual box');
}

// ---------------------------------------------------------------- living cockpit: LEDs
{
    // B: the downshift echo as the actions hand it over (the box before W7
    // makes one, cockpit-actions-selftest): max(actual, echo), five green and
    // one red at its peak.
    const display = createCockpitDisplay();
    const actions = createActionOutputs(COCKPIT_LAYOUT.buttons.length);
    const frame = { ...LIVING_FRAME, events: createCockpitEvents(), gear: 4 };
    const echoed = (echo, rpm = 9000) => {
        actions.led.echo = echo;
        frame.rpm = rpm;
        display.update(frame, FRAME, actions);
        return litLeds(display);
    };
    assert.deepEqual([0, 6, 4, 0].map(echo => echoed(echo).length), [0, 6, 4, 0], 'the echo lights its LEDs over 9000 rpm');
    assert.deepEqual(echoed(6).map(index => dominantOf(ledCore(display, index))), ['green', 'green', 'green', 'green', 'green', 'red'],
        'the echo peak: five green, one red');
    for (const echo of [0, 3, 6, 2]) {
        assert.equal(echoed(echo, AUTO_UPSHIFT - 900).length, shiftLightCount(AUTO_UPSHIFT - 900, AUTO_UPSHIFT), 'on top of real revs it takes no LED away');
    }
    display.dispose();
}
{
    // W7.5: braking steps the box down every 0.13-0.35 s and each blip flicks
    // the first LEDs on. After a downshift an LED that went dark rests 0.35 s,
    // so none lights more than three times in any second; with the flashes off
    // none lights at all. An upshift ends it: from there the revs show at once.
    const REST = 0.35;
    const blip = age => (age < 0.1 ? 10550 : 9700);
    for (const hz of [30, 60, 144]) {
        const dt = 1 / hz;
        for (const gap of [0.1334, 0.2, 0.3, 0.4]) {
            for (const reducedMotion of [false, true]) {
                const label = `${hz} Hz, a downshift every ${gap} s${reducedMotion ? ', flashes off' : ''}`;
                const rig = livingRig();
                Object.assign(rig.frame, { gear: 8, rpm: 9700, throttle: 0, reducedMotion });
                rig.step(dt);
                const lit = new Array(SHIFT_LIGHT_COUNT).fill(false);
                const darkAt = new Array(SHIFT_LIGHT_COUNT).fill(-1);
                const litAt = Array.from({ length: SHIFT_LIGHT_COUNT }, () => []);
                let flicks = 0;
                for (let k = 1; k * dt < 7 * gap; k++) {
                    const t = k * dt;
                    rig.frame.gear = 8 - Math.min(7, Math.floor(t / gap));
                    rig.frame.rpm = t < gap ? 9700 : blip(t % gap);
                    rig.step(dt);
                    const now = litLeds(rig.display);
                    for (let i = 0; i < SHIFT_LIGHT_COUNT; i++) {
                        const on = now.includes(i);
                        if (on && !lit[i]) {
                            flicks++;
                            assert.ok(darkAt[i] < 0 || t - darkAt[i] >= REST - 1e-9, `${label}: LED ${i} was dark for ${(t - darkAt[i]).toFixed(3)} s only`);
                            litAt[i].push(t);
                            assert.ok(litAt[i].filter(at => at > t - 1).length <= 3, `${label}: LED ${i} lit more than three times in a second`);
                        }
                        if (!on && lit[i]) darkAt[i] = t;
                        lit[i] = on;
                    }
                }
                if (reducedMotion) assert.equal(flicks, 0, `${label}: braking lights no LED`);
                else assert.ok(flicks > 0, `${label}: the blips are seen`);
                rig.display.dispose();
            }
        }
    }
    for (const reducedMotion of [false, true]) {
        const rig = livingRig();
        const show = (gear, rpm) => {
            Object.assign(rig.frame, { gear, rpm, reducedMotion });
            rig.step();
            return litLeds(rig.display).length;
        };
        const full = rpm => shiftLightCount(rpm, AUTO_UPSHIFT);
        assert.equal(show(4, 11000), full(11000), 'the revs before any downshift');
        assert.equal(show(4, 10300), full(10300));
        assert.equal(show(4, 11000), full(11000), 'no downshift yet: an LED relights at once');
        show(3, 9000);
        assert.equal(show(3, 11000), 0, 'after the downshift the dark LEDs rest');
        for (let k = 0; k < 22; k++) show(3, 11000);
        assert.equal(show(3, 11000), full(11000), '0.35 s later they follow the revs again');
        assert.equal(show(4, 9000), 0, 'an upshift');
        assert.equal(show(4, 10500), full(10500), 'and the revs of the new gear show at once');
        assert.equal(show(4, 10300), full(10300));
        assert.equal(show(4, 10600), full(10600), 'however often they move');
        // A flash is no rev count: the rest never delays or cuts it.
        show(3, 9000);
        rig.frame.manual = true;
        rig.frame.upshiftRpm = SHIFT_RPM;
        assert.equal(show(3, SHIFT_RPM + 100), SHIFT_LIGHT_COUNT, 'the manual box\'s shift point lights the strip within the rest');
        assert.ok(stripFlashing(rig.display));
        rig.display.dispose();
    }
    // Without the actions the display keeps its plain rev count.
    const bare = createCockpitDisplay();
    const counts = [[5, 11000], [4, 9000], [4, 11000]].map(([gear, rpm]) => {
        bare.update({ gear, rpm, upshiftRpm: AUTO_UPSHIFT }, FRAME);
        return litLeds(bare).length;
    });
    assert.deepEqual(counts, [11000, 9000, 11000].map(rpm => shiftLightCount(rpm, AUTO_UPSHIFT)));
    bare.dispose();
}
{
    // D: the automatic box's shift-point flash leads the gear digit at 30
    // and 60 Hz, first gear included; steady under reduced motion. The real
    // drivetrain ramps at 1 g (first gear ~5 470 rpm/s, the hardest case).
    for (const hz of [30, 60]) {
        for (const reducedMotion of [false, true]) {
            const label = `${hz} Hz${reducedMotion ? ', reduced motion' : ''}`;
            const dt = 1 / hz;
            const rig = livingRig();
            const train = createDrivetrain(false);
            const accel = 10;
            let speed = 1;
            Object.assign(rig.frame, { upshiftRpm: UPSHIFT, throttle: 1, reducedMotion, manual: false });
            const history = [];
            for (let k = 0; k < hz * 12 && train.gear < 8; k++) {
                speed += accel * dt;
                updateDrivetrain(train, speed, 1, dt);
                if (train.shifted !== 0) rig.fire('shift', { dir: train.shifted, fromGear: train.gear - train.shifted, load: 1 }, dt);
                Object.assign(rig.frame, {
                    rpm: train.visualRpm, gear: train.gear, speedMs: speed, speedKph: speed * 3.6, shiftEta: shiftEta(train, speed, accel),
                });
                rig.step(dt);
                history.push({ gear: train.gear, flash: stripFlashing(rig.display) });
            }
            const shifts = history.map((entry, k) => (k > 0 && entry.gear > history[k - 1].gear ? k : -1)).filter(k => k > 0);
            assert.equal(shifts.length, 7, `${label}: seven upshifts`);
            for (const k of shifts) {
                const lead = history.slice(Math.max(0, k - Math.ceil(0.15 * hz)), k);
                assert.ok(lead.some(entry => entry.flash),
                    `${label}: the flash is lit before the gear digit turns ${history[k].gear} (lead ${lead.map(entry => (entry.flash ? 1 : 0)).join('')})`);
                if (reducedMotion) {
                    const first = lead.findIndex(entry => entry.flash);
                    assert.ok(lead.slice(first).every(entry => entry.flash), `${label}: a steady strip, never blinking`);
                }
            }
            if (!reducedMotion) {
                // 8 Hz: a dark phase of 1/16 s, then lit again.
                assert.ok(history.some((entry, k) => k > 0 && history[k - 1].flash && !entry.flash
                    && history.slice(k, k + Math.ceil(hz / 16) + 1).some(next => next.flash)), `${label}: it flashes (8 Hz) without reduced motion`);
            }
            rig.display.dispose();
        }
    }
    // Spec D: under reduced motion the manual box's shift point and the
    // limiter are a steady bar too, with and without the living actions,
    // at 30/60/144 Hz (they toggled the whole strip at 8 Hz before).
    for (const hz of [30, 60, 144]) {
        for (const living of [false, true]) {
            for (const [name, fields] of [['manual at the shift point', { manual: true, rpm: SHIFT_RPM, upshiftRpm: SHIFT_RPM, limiter: false }],
                ['limiter', { manual: false, rpm: 12000, limiter: true }]]) {
                for (const reducedMotion of [true, false]) {
                    const label = `${hz} Hz, ${living ? 'living' : 'bare'}, ${name}${reducedMotion ? ', reduced motion' : ''}`;
                    const rig = living ? livingRig() : null;
                    const display = rig ? rig.display : createCockpitDisplay();
                    const frame = rig ? rig.frame : { speedKph: 180, gear: 7, ...COMPOSER };
                    Object.assign(frame, fields, { reducedMotion, throttle: 1, shiftEta: -1 });
                    let changes = 0;
                    let previous = null;
                    let lit = 0;
                    for (let k = 0; k < 2 * hz; k++) {
                        if (rig) rig.step(1 / hz);
                        else display.update(frame, 1 / hz);
                        const state = litLeds(display).join(',');
                        if (previous !== null && state !== previous) changes++;
                        previous = state;
                        if (stripFlashing(display)) lit++;
                    }
                    if (reducedMotion) {
                        assert.equal(changes, 0, `${label}: a steady strip (${changes} changes in 2 s)`);
                        assert.equal(lit, 2 * hz, `${label}: all blue, lit throughout`);
                    } else {
                        assert.ok(changes >= 20, `${label}: it still flashes without reduced motion (${changes} changes in 2 s)`);
                    }
                    display.dispose();
                }
            }
        }
    }
    // A lift at 14 lit cancels it; no flash without an upshift coming.
    const rig = livingRig();
    const train = createDrivetrain(false);
    let speed = 30;
    Object.assign(rig.frame, { upshiftRpm: UPSHIFT, throttle: 1 });
    let lifted = false;
    let flashesAfterLift = 0;
    for (let k = 0; k < 600; k++) {
        const accel = lifted ? -4 : 3;
        speed += accel * FRAME;
        updateDrivetrain(train, speed, lifted ? 0 : 1, FRAME);
        Object.assign(rig.frame, { rpm: train.visualRpm, gear: train.gear, speedMs: speed, throttle: lifted ? 0 : 1,
            shiftEta: lifted ? -1 : shiftEta(train, speed, accel) });
        if (!lifted && shiftLightCount(train.visualRpm, UPSHIFT) === 14) {
            lifted = true;
            rig.frame.throttle = 0;
            rig.frame.shiftEta = -1;
        }
        rig.step();
        if (lifted && stripFlashing(rig.display)) flashesAfterLift++;
        if (lifted && k > 400) break;
    }
    assert.ok(lifted, 'the ramp reached 14 lit');
    assert.equal(flashesAfterLift, 0, 'a lift at 14 lit cancels the flash');
    Object.assign(rig.frame, { rpm: 11450, throttle: 1, shiftEta: -1 });
    assert.equal(shiftLightCount(11450, UPSHIFT), 14);
    for (let k = 0; k < 60; k++) {
        rig.step();
        assert.ok(!stripFlashing(rig.display), 'no flash at a steady 14 lit without an upshift due');
    }
    // The manual box keeps the display's own flash, exactly as without actions.
    Object.assign(rig.frame, { rpm: SHIFT_RPM + 100, upshiftRpm: SHIFT_RPM, manual: true });
    const states = [];
    for (let k = 0; k < 48; k++) {
        rig.step();
        const lit = litLeds(rig.display).length;
        assert.ok(lit === 0 || lit === SHIFT_LIGHT_COUNT, 'the manual flash is all or nothing');
        states.push(lit > 0);
    }
    assert.equal(states[0], true, 'a manual flash starts lit');
    const toggles = states.filter((on, k) => k > 0 && on !== states[k - 1]).length;
    assert.ok(toggles >= 11 && toggles <= 14, `the manual flash still runs at 8 Hz (${toggles} toggles)`);
    rig.display.dispose();
}
{
    // Step 6 r2: „Без мигащи ефекти" steadies the strip exactly as prefers-reduced-motion does (it
    // left the D flash, the manual shift point and the limiter toggling at 8 Hz). Game.js needs
    // WebGL, so its side is pinned at the source: one writer of the frame's flag, in
    // #applyFlickerSafe ahead of its early return, which setReducedMotion and setFlickerSafe run.
    const game = readFileSync(new URL('../../resources/js/game/Game.js', import.meta.url), 'utf8');
    const body = (signature) => {
        const start = game.indexOf(`\n    ${signature} {`);
        assert.ok(start >= 0, `Game.js: ${signature}`);
        return game.slice(start, game.indexOf('\n    }\n', start));
    };
    assert.equal((game.match(/cockpitTelemetry\.reducedMotion\s*=/g) ?? []).length, 1, 'one writer of the strip\'s steady flag');
    const apply = body('#applyFlickerSafe()');
    const write = apply.indexOf('this.cockpitTelemetry.reducedMotion = this.reducedMotion || this.flickerSafeSetting === true;');
    assert.ok(write >= 0 && write < apply.indexOf('if (flickerSafe === this.flickerSafe)'), 'written before the early return');
    for (const signature of ['setReducedMotion(reduced)', 'setFlickerSafe(value)']) {
        assert.match(body(signature), /this\.#applyFlickerSafe\(\);/, `${signature} reaches it`);
    }
    // The flag per setting (OS reduced motion, the page's flicker-safe), then what it does to the
    // automatic box's D flash, the manual shift point and the limiter: no dark frame when steady.
    const steadyFor = (reducedMotion, flickerSafeSetting) => reducedMotion || flickerSafeSetting === true;
    for (const [reducedMotion, setting, expected] of [[false, true, true], [true, null, true], [true, false, true], [false, null, false], [false, false, false]]) {
        const steady = steadyFor(reducedMotion, setting);
        assert.equal(steady, expected, `reduced motion ${reducedMotion}, flicker-safe ${setting}`);
        for (const fields of [{ manual: true, rpm: SHIFT_RPM + 100, upshiftRpm: SHIFT_RPM, limiter: false }, { manual: false, rpm: 12000, limiter: true }]) {
            const rig = livingRig();
            Object.assign(rig.frame, fields, { reducedMotion: steady, throttle: 1, shiftEta: -1 });
            let dark = 0;
            for (let k = 0; k < 120; k++) {
                rig.step();
                if (litLeds(rig.display).length === 0) dark++;
            }
            assert.equal(dark === 0, steady, `flicker-safe ${setting}, ${fields.limiter ? 'limiter' : 'manual'}: ${dark} dark frames`);
            rig.display.dispose();
        }
    }
    // The D flash of the automatic box: an upshift due with the strip full.
    const rig = livingRig();
    Object.assign(rig.frame, { manual: false, limiter: false, rpm: 11850, upshiftRpm: UPSHIFT, throttle: 1, shiftEta: 0.05, reducedMotion: steadyFor(false, true) });
    for (let k = 0; k < 60; k++) {
        rig.step();
        assert.ok(litLeds(rig.display).length > 0, 'flicker-safe: the D flash is the steady bar');
    }
    rig.display.dispose();
    console.log('  flicker-safe = reduced-motion shift lights (Game.js #applyFlickerSafe; D flash, manual, limiter steady)');
}
{
    // L: the grid's LED fill, centre out, (rpm - 9000) / 2000: green up to
    // the target window's top, blue above; never a flash.
    const rig = livingRig();
    Object.assign(rig.frame, { launch: true, speedKph: 0, speedMs: 0, gear: 1 });
    const litAt = rpm => {
        rig.frame.rpm = rpm;
        rig.step();
        return litLeds(rig.display);
    };
    assert.deepEqual(litAt(8800), [], 'below 9000 nothing');
    assert.deepEqual(litAt(10000), [4, 5, 6, 7, 8, 9, 10], 'half the span lights the middle seven');
    assert.ok(litAt(10000).every(index => dominantOf(ledCore(rig.display, index)) === 'green'), 'green below the window top');
    const nearTop = litAt(10850);
    assert.equal(nearTop.length, 13, 'in the window: thirteen');
    assert.ok(nearTop.every(index => dominantOf(ledCore(rig.display, index)) === 'green'), 'green in the window');
    const over = litAt(11200);
    assert.equal(over.length, SHIFT_LIGHT_COUNT, 'past the span all fifteen');
    assert.ok(over.every(index => isBlue(ledCore(rig.display, index))), 'blue above the window');
    // The whole countdown (Game's grid revs): always a centred block that
    // only follows the revs, never all off while revving.
    for (let k = 0; k < 300; k++) {
        const elapsed = k / 60;
        const lit = Math.min(5, Math.floor(elapsed / 0.85) + 1);
        const wave = 0.6 * Math.sin(elapsed * 5.3) + 0.4 * Math.sin(elapsed * 1.9 + 1);
        const leds = litAt(8800 + lit * 350 + wave * 1100);
        assert.ok(leds.every((index, n) => n === 0 || index === leds[n - 1] + 1), 'a contiguous block');
        if (leds.length) near(leds[0] + leds.at(-1), 14, 0, 'centred on the middle LED');
    }
    // Lights out: back to the rev count at once.
    rig.frame.launch = false;
    rig.frame.rpm = AUTO_UPSHIFT - 1700;
    rig.fire('launch', { phase: LAUNCH_PHASE.GO }, FRAME);
    rig.step();
    assert.deepEqual(litLeds(rig.display), [0], 'lights out: the rev count again');
    rig.display.dispose();
}
{
    // D: the automatic box's flash starts lit whenever it starts, even
    // straight after a flash that ended in its dark phase.
    const display = createCockpitDisplay();
    const actions = createActionOutputs(COCKPIT_LAYOUT.buttons.length);
    const frame = { ...LIVING_FRAME, events: createCockpitEvents(), rpm: AUTO_UPSHIFT - 100 };
    const show = mode => {
        actions.led.mode = mode;
        display.update(frame, FRAME, actions);
        return stripFlashing(display);
    };
    assert.equal(show(LED_MODE.REV), false, 'the rev count is not the flash');
    const run = [LED_MODE.FLASH, LED_MODE.FLASH, LED_MODE.FLASH, LED_MODE.FLASH, LED_MODE.FLASH].map(show);
    assert.deepEqual(run, [true, true, true, true, false], `the first flash frame is lit, dark after 1/16 s (${run})`);
    assert.equal(show(LED_MODE.REV), false);
    assert.equal(show(LED_MODE.FLASH), true, 'a new flash after one in its dark phase starts lit again');
    display.dispose();
}
{
    // Actions that are not ActionOutputs never throw or write NaN.
    const display = createCockpitDisplay();
    for (const actions of [{}, { led: 5, flags: 'x', display: 7, buttons: 'on' }, { led: { mode: 'flash', echo: {}, launchFill: Number.NaN },
        flags: { yellow: 'yes', blue: Number.NaN, blinkOn: undefined }, display: { chips: 7, pill: 99, infoMode: 'lap', launchRpm50: -3 },
        buttons: [Number.NaN, -1, 5, Number.POSITIVE_INFINITY] }]) {
        display.update({ ...LIVING_FRAME, events: 'none', time: Number.NaN }, FRAME, actions);
        display.update({ ...LIVING_FRAME, events: createCockpitEvents() }, Number.NaN, actions);
    }
    for (const mesh of [lightsOf(display), ringOf(display)]) {
        assert.ok(mesh.geometry.attributes.color.array.every(Number.isFinite), 'finite colours whatever the actions');
    }
    assert.ok(lightsOf(display).geometry.attributes.position.array.every(Number.isFinite), 'finite positions');
    display.dispose();
}

// ---------------------------------------------------------------- living cockpit: flag rows (X22)
{
    for (const hz of [30, 60, 144]) {
        const dt = 1 / hz;
        for (const [flag, row] of [['flagYellow', 1], ['flagBlue', 2]]) {
            const rig = livingRig();
            for (let k = 0; k < hz / 2; k++) rig.step(dt);
            assert.ok(!rowLit(rig.display, row), 'dark before the flag');
            rig.frame[flag] = 1;
            rig.frame.flagOnset++;
            const samples = [];
            for (let k = 0; k < 2.5 * hz; k++) {
                rig.step(dt);
                samples.push(rowLit(rig.display, row));
            }
            const label = `${flag} at ${hz} Hz`;
            assert.equal(samples[0], true, `${label}: the onset starts lit`);
            const offs = samples.filter((on, k) => k > 0 && !on && samples[k - 1]).length;
            assert.equal(offs, 3, `${label}: three blinks, then steady (${samples.map(on => (on ? 1 : 0)).join('')})`);
            const settled = Math.ceil((1.5 + dt) * hz);
            assert.ok(samples.slice(settled).every(Boolean), `${label}: steady after 1.5 s`);
            // Each dark phase is a quarter second: 2 Hz, under the 3 Hz photosensitivity floor.
            let run = 0;
            const darkRuns = [];
            for (const on of samples) {
                if (!on) run++;
                else if (run > 0) {
                    darkRuns.push(run);
                    run = 0;
                }
            }
            assert.ok(darkRuns.every(length => Math.abs(length * dt - 0.25) <= dt + 1e-9), `${label}: 0.25 s dark phases (${darkRuns})`);
            assert.ok(!rowLit(rig.display, 3 - row), `${label}: only its own row`);
            // Off in replay.
            rig.frame.replay = true;
            rig.step(dt);
            assert.ok(!rowLit(rig.display, row), `${label}: dark in the replay`);
            rig.display.dispose();
        }
    }
    // The red row is the grid, as before; yellow and blue are never lit by it.
    const rig = livingRig();
    rig.frame.launch = true;
    rig.step();
    assert.deepEqual(litFlags(rig.display).map(([row]) => row), [0, 0], 'the grid: the red pair only');
    rig.frame.launch = false;
    rig.step();
    assert.deepEqual(litFlags(rig.display), [], 'lights out: dark');
    rig.display.dispose();

    // Spec J: only the new onset blinks. A blue flag inside a steady yellow
    // zone restarts the actions' one blink clock; the yellow row stays lit.
    for (const hz of [30, 60, 144]) {
        const dt = 1 / hz;
        const both = livingRig();
        for (let k = 0; k < hz / 2; k++) both.step(dt);
        Object.assign(both.frame, { flagYellow: 1, flagOnset: both.frame.flagOnset + 1 });
        for (let k = 0; k < 2 * hz; k++) both.step(dt);
        assert.ok(rowLit(both.display, 1), `${hz} Hz: the yellow zone is steady`);
        Object.assign(both.frame, { flagBlue: 1, flagOnset: both.frame.flagOnset + 1 });
        const yellow = [];
        const blue = [];
        for (let k = 0; k < 2 * hz; k++) {
            both.step(dt);
            yellow.push(rowLit(both.display, 1));
            blue.push(rowLit(both.display, 2));
        }
        assert.ok(yellow.every(Boolean), `${hz} Hz: a blue onset leaves the steady yellow row lit (${yellow.map(on => (on ? 1 : 0)).join('')})`);
        const offs = blue.filter((on, k) => k > 0 && !on && blue[k - 1]).length;
        assert.ok(blue[0] && offs === 3, `${hz} Hz: the blue onset blinks three times (${blue.map(on => (on ? 1 : 0)).join('')})`);
        both.display.dispose();
    }

    // The display's own replay gate, whatever the actions say.
    const display = createCockpitDisplay();
    const actions = createActionOutputs(COCKPIT_LAYOUT.buttons.length);
    Object.assign(actions.flags, { red: 0, yellow: 1, blue: 1, blinkOn: 1 });
    display.update({ ...LIVING_FRAME, events: createCockpitEvents(), replay: false }, FRAME, actions);
    assert.deepEqual(litFlags(display).map(([row]) => row), [1, 1, 2, 2], 'yellow and blue rows lit');
    display.update({ ...LIVING_FRAME, events: createCockpitEvents(), replay: true }, FRAME, actions);
    assert.deepEqual(litFlags(display), [], 'the replay: dark, even if the actions light them');
    display.dispose();
}

// ---------------------------------------------------------------- living cockpit: cap backlight, RADIO glow, pointer glows
{
    const materials = createCockpitMaterials();
    const rig = livingRig({ materials });
    const lights = lightsOf(rig.display);
    const colors = lights.geometry.attributes.color;
    const faceSlice = () => Array.from(colors.array.subarray(478 * 4));
    materials.setLightRig({ night: 0, tunnel: 0, exposure: 1, wet: 0 });
    for (let k = 0; k < 5; k++) rig.step();
    assert.ok(faceSlice().every(value => value === 0), 'by day every cap disc and pointer glow is exactly 0');
    // Night: each cap in its own hue at 0.18 (the plain path's brightest channel).
    rig.frame.night = 1;
    rig.step();
    const linearHue = hex => [16, 8, 0].map(shift => srgbToLinear(((hex >> shift) & 255) / 255));
    COCKPIT_LAYOUT.buttons.forEach((button, index) => {
        const [red, green, blue, alpha] = capCore(rig.display, index);
        near(alpha, 1, 1e-6, `${button.id}: full night, full disc`);
        near(Math.max(red, green, blue), 0.18, 1e-6, `${button.id}: plain-path level`);
        const hue = linearHue(PALETTE.wheel[button.hue]);
        const peak = Math.max(...hue);
        [red, green, blue].forEach((channel, c) => near(channel / 0.18, hue[c] / peak, 1e-3, `${button.id}: keeps its cap's hue`));
    });
    assert.ok(Math.max(...faceSlice()) <= 1, 'the plain path never clips a channel');
    // The bloom path: equal luminance across hues, under the 1.08 threshold.
    rig.frame.bloom = true;
    rig.step();
    COCKPIT_LAYOUT.buttons.forEach((button, index) => {
        const value = luma(...capCore(rig.display, index).slice(0, 3));
        near(value, 0.22, 0.22 * 0.02, `${button.id}: bloom-path luminance`);
        assert.ok(value < BLOOM_THRESHOLD);
    });
    rig.frame.bloom = false;
    // A tunnel lights them at half its level (the bleed's blend); dusk fades in by alpha.
    rig.frame.night = 0;
    materials.setLightRig({ night: 0, tunnel: 1, exposure: 1, wet: 0 });
    rig.step();
    near(capCore(rig.display, 0)[3], 0.5, 1e-6, 'a tunnel: half the backlight');
    // The pointers glow white at 0.25 by night.
    rig.frame.night = 1;
    rig.step();
    for (const quad of pointerVertices(rig.display)) {
        for (const vertex of quad) {
            const [red, green, blue, alpha] = colorAt(lights, vertex);
            assert.deepEqual([red, green, blue].map(value => Math.round(value * 1e6) / 1e6), [0.25, 0.25, 0.25], 'white pointer glow');
            near(alpha, 1, 1e-6, 'at full night');
        }
    }
    // A functional light overrides the backlight: the OT deploy flashes its
    // cap to 1 for 80 ms, then 0.7 while deploying (cockpitActions).
    rig.frame.overtake = { available: true, active: true, charge: 0.8 };
    rig.fire('ot', { kind: OT_KIND.OT });
    rig.step();
    near(capLight(rig.display, OT_CAP), 1, 1e-6, 'OT deploy: the cap at 1');
    for (let k = 0; k < 8; k++) rig.step();
    near(capLight(rig.display, OT_CAP), 0.7, 1e-6, 'deploying: 0.7');
    rig.frame.overtake = null;
    rig.step();
    near(capLight(rig.display, OT_CAP), 0.18, 1e-6, 'energy spent: back to the night backlight');
    // By day a dim functional light is its full colour blended in by its
    // level, never an opaque dim disc: that painted the sunlit OT cap 8-25%
    // darker in a GPU daylight render (the lit cap shows through instead).
    rig.frame.night = 0;
    materials.setLightRig({ night: 0, tunnel: 0, exposure: 1, wet: 0 });
    rig.frame.overtake = { available: true, active: false, charge: 0.8 };
    rig.step();
    const [otRed, otGreen, otBlue, otAlpha] = capCore(rig.display, OT_CAP);
    near(Math.max(otRed, otGreen, otBlue), 1, 1e-6, 'OT armed by day: the full colour');
    near(otAlpha, 0.35, 1e-6, "OT armed by day: blended in at the actions' 0.35");
    rig.frame.overtake = null;
    // Without actions the caps are dark whatever the night (the screen before the living cockpit).
    rig.display.update({ ...rig.frame }, FRAME);
    assert.ok(faceSlice().every(value => value === 0), 'no actions: no face lights');
    rig.display.dispose();
    materials.dispose();
}
{
    // H: the RADIO cap breathes between 0.6 and 1.0 at 1.5 Hz while team
    // radio plays, peak first, at every frame rate.
    for (const hz of [30, 60, 144]) {
        const dt = 1 / hz;
        const rig = livingRig();
        for (let k = 0; k < 10; k++) rig.step(dt);
        near(capCore(rig.display, RADIO_CAP)[3], 0, 0, 'no radio by day: dark');
        rig.frame.radio = 1;
        const levels = [];
        for (let k = 0; k < 2 * hz; k++) {
            rig.step(dt);
            levels.push(capLight(rig.display, RADIO_CAP));
        }
        const label = `RADIO glow at ${hz} Hz`;
        near(levels[0], 1, 1e-6, `${label}: peak first`);
        assert.ok(Math.min(...levels) >= 0.6 - 1e-6 && Math.max(...levels) <= 1 + 1e-6,
            `${label}: within 0.6-1.0 (${Math.min(...levels).toFixed(3)}..${Math.max(...levels).toFixed(3)})`);
        const rises = levels.map((level, k) => (k > 0 && level >= 0.8 && levels[k - 1] < 0.8 ? k * dt : -1)).filter(time => time >= 0);
        assert.ok(rises.length >= 2, `${label}: it breathes`);
        const periods = rises.slice(1).map((time, n) => time - rises[n]);
        assert.ok(periods.every(period => Math.abs(period - 2 / 3) <= dt + 1e-9), `${label}: a 0.67 s period (${periods.map(p => p.toFixed(3))})`);
        rig.frame.radio = 0;
        rig.step(dt);
        near(capCore(rig.display, RADIO_CAP)[3], 0, 0, `${label}: radio over, dark again by day`);
        rig.display.dispose();
    }
}
{
    // The pointer glows turn with their knobs: STRAT one detent (27°) for
    // the manual box, MODE two back (54°) in the wet, over the wheel's 50 ms click.
    const materials = createCockpitMaterials();
    const rig = livingRig({ materials });
    materials.setLightRig({ night: 1, exposure: 1, wet: 0 });
    rig.step();
    const rest = [0, 1, 2].map(r => pointerAngle(rig.display, r));
    rest.forEach(angle => near(angle, 90, 1e-3, 'every pointer rests straight up'));
    const positions = lightsOf(rig.display).geometry.attributes.position;
    const version = positions.version;
    rig.step();
    assert.equal(positions.version, version, 'resting knobs upload no positions');
    rig.frame.manual = true;
    materials.setLightRig({ night: 1, exposure: 1, wet: 1 });
    rig.step();
    const midStrat = pointerAngle(rig.display, 0);
    assert.ok(midStrat < 90 && midStrat > 63, `mid-click STRAT turns part-way (${midStrat.toFixed(1)}°)`);
    for (let k = 0; k < 3; k++) rig.step();
    near(pointerAngle(rig.display, 0), 90 - 27, 1e-3, 'STRAT one detent clockwise for the manual box');
    near(pointerAngle(rig.display, 1), 90, 1e-3, 'MULTI never turns');
    near(pointerAngle(rig.display, 2), 90 + 54, 1e-3, 'MODE two detents back in the wet');
    const turned = positions.version;
    for (let k = 0; k < 10; k++) rig.step();
    assert.equal(positions.version, turned, 'a finished click uploads nothing more');
    rig.display.dispose();
    materials.dispose();
}

// ---------------------------------------------------------------- living cockpit: the screen
{
    const recorded = [];
    globalThis.document = {
        createElement: () => {
            const context = recordingContext();
            recorded.push(context);
            return { width: 0, height: 0, getContext: () => context };
        },
    };
    try {
        const canvasRig = (options = {}) => {
            const rig = livingRig(options);
            const context = recorded.at(-1);
            const map = screenOf(rig.display).material.map;
            // The ops of the latest redraw: a frame that draws nothing keeps them.
            let last = { ops: [] };
            const paint = (dt = FRAME) => {
                context.ops.length = 0;
                const version = map.version;
                rig.step(dt);
                const drew = map.version > version;
                if (drew) last = { ops: context.ops.slice() };
                return drew;
            };
            return { ...rig, context, map, paint, view: () => last };
        };
        const textAt = (context, size) => context.ops.filter(op => op.op === 'text' && fontSize(op.font) === size);
        const inBox = (op, [x, y, width, height]) => op.x >= x - 1e-9 && op.y >= y - 1e-9
            && op.x + op.width <= x + width + 1e-9 && op.y + op.height <= y + height + 1e-9;

        // Layout on both tiers and canvas resolutions: the status band sits
        // right of the gear panel and above the speed digits' cap top, with
        // the fake metrics (0.7 em) and with Exo 2's real 0.71 em.
        for (const [tier, spec] of Object.entries(SPEC_LAYOUTS)) {
            const band = spec.band;
            const bandBottom = band[1] + band[3];
            assert.ok(band[0] > spec.gear[0] + spec.gear[2] && band[0] + band[2] <= 512 - 6, `${tier}: the band beside the gear panel`);
            assert.ok(bandBottom < spec.speedBaseline - EXO2.digitHeight * spec.speedSize,
                `${tier}: Exo 2's speed cap top (${(spec.speedBaseline - EXO2.digitHeight * spec.speedSize).toFixed(1)}) clears the band (${bandBottom})`);
            for (const lowPower of [false, true]) {
                const label = `${tier}${lowPower ? ' lowPower' : ''}`;
                const rig = canvasRig({ panelTier: tier, lowPower });
                Object.assign(rig.frame, { speedKph: 288, gear: 7, radio: 1, ers: { power: 0.4, soc: 0.6 } });
                rig.fire('sector', { index: 0, ms: 27123, deltaMs: -45, state: LAP_STATE.PURPLE });
                rig.paint();
                rig.paint(0.2);
                const bandFills = fillsOf(rig.view()).filter(op => op.y >= band[1] - 1e-9 && op.x >= band[0] - 1e-9 && op.y < bandBottom);
                assert.ok(bandFills.length >= 4, `${label}: three chips and the pill`);
                assert.ok(bandFills.every(op => inBox(op, band)), `${label}: every chip and pill stays in the band`);
                const speed = textAt(rig.view(), spec.speedSize);
                assert.equal(glyphs(speed), '288', `${label}: the speed`);
                const capTop = speed[0].y - 0.7 * spec.speedSize;
                assert.ok(Math.max(...bandFills.map(op => op.y + op.height)) < capTop,
                    `${label}: the band never overlaps the speed's cap top (${capTop})`);
                assert.equal(speed[0].y, spec.speedBaseline, `${label}: the speed on its living baseline`);
                assert.ok(speed.every(op => op.align === 'center'), `${label}: after the left-aligned РАДИО the digits are centred in their cells again`);
                assert.ok((capTop - bandBottom) * (lowPower ? 0.5 : 1) >= 2, `${label}: at least two texels between them`);
                assert.ok(speed[0].y < spec.soc[1], `${label}: the speed clears the SOC bar`);
                const bandTexts = textAt(rig.view(), spec.bandSize);
                assert.equal(glyphs(bandTexts), '123РАДИО', `${label}: chip digits and the pill's word`);
                // The launch page: five digits at rpmSize fill the speed field and
                // clear the rev bar (after the split's 2.5 s card, which outranks СТАРТ).
                for (let k = 0; k < 13; k++) rig.paint(0.2);
                Object.assign(rig.frame, { launch: true, radio: 0, rpm: 10537, speedKph: 0, gear: 1 });
                rig.fire('launch', { phase: LAUNCH_PHASE.ARMED });
                rig.paint(0.2);
                const rpm = textAt(rig.view(), spec.rpmSize);
                assert.equal(glyphs(rpm), '10550', `${label}: the revs to 50 rpm`);
                const gaps = rpm.slice(1).map((op, k) => op.x - rpm[k].x);
                assert.ok(gaps.every(gap => Math.abs(gap - gaps[0]) <= 1), `${label}: the revs in fixed cells`);
                near(rpm.at(-1).x + 0.6 * spec.rpmSize / 2, spec.speedRight, 1, `${label}: right-aligned like the speed`);
                assert.ok(rpm[0].x - 0.6 * spec.rpmSize / 2 > spec.gear[0] + spec.gear[2], `${label}: clears the gear panel (fake metrics)`);
                assert.ok(spec.speedRight - 5 * EXO2.digit * spec.rpmSize > spec.gear[0] + spec.gear[2] + 4,
                    `${label}: five Exo 2 digits clear the gear panel`);
                const revParts = fillsOf(rig.view()).filter(op => op.y < bandBottom && op.y >= band[1] - 6 && op.x >= band[0] - 6);
                assert.equal(revParts.length, 2, `${label}: the rev bar's track and its window frame`);
                const frameBottom = Math.max(...revParts.map(op => op.y + op.height));
                assert.ok(frameBottom < rpm[0].y - 0.7 * spec.rpmSize && frameBottom < rpm[0].y - EXO2.digitHeight * spec.rpmSize,
                    `${label}: the rev bar clears the revs' cap top`);
                assert.ok(!textAt(rig.view(), spec.speedSize).length, `${label}: the revs replace the speed`);
                assert.equal(glyphs(textAt(rig.view(), spec.infoSize)), 'СТАРТ', `${label}: СТАРТ on the grid`);
                rig.display.dispose();
            }
        }

        // The lap card at 30, 60 and 144 Hz: drawn in the frame of the
        // event, bright for 0.25 s, 3.0 s in all (±1 frame), at most four redraws.
        for (const hz of [30, 60, 144]) {
            const dt = 1 / hz;
            const rig = canvasRig();
            Object.assign(rig.frame, { delta: -0.3 });
            for (let k = 0; k < hz; k++) rig.paint(dt);
            assert.equal(rig.paint(dt), false, 'a steady screen does not redraw');
            rig.fire('lap', { ms: 83456, valid: 1, untimed: 0, lapNo: 2, state: LAP_STATE.PURPLE, s1: 28000, s2: 27000, s3: 28456 }, dt);
            const eventTime = rig.frame.time + dt;
            let start = -1;
            let dark = -1;
            let end = -1;
            let redraws = 0;
            for (let k = 0; k < 3.4 * hz; k++) {
                if (!rig.paint(dt)) continue;
                redraws++;
                const text = glyphs(textAt(rig.view(), 44));
                const field = fillsOf(rig.view())[0];
                if (text === '1:23.456') {
                    if (start < 0) {
                        start = rig.frame.time;
                        assert.deepEqual([field.style, textAt(rig.view(), 44)[0].style], ['#e879f9', '#2a0f33'],
                            `${hz} Hz: a purple lap opens bright, with dark digits`);
                        assert.deepEqual(boxOf(field), SPEC_LAYOUTS.wide.info, 'the card spans the info row');
                    } else if (dark < 0 && field.style === '#2a0f33') {
                        dark = rig.frame.time;
                        assert.ok(textAt(rig.view(), 44).every(op => op.style === '#e879f9'), 'then bright digits on the dark field');
                    }
                } else if (start >= 0 && end < 0) {
                    end = rig.frame.time;
                    assert.equal(text, '−0.30', `${hz} Hz: the delta returns`);
                }
            }
            near(start, eventTime, 1e-9, `${hz} Hz: drawn in the frame of the event`);
            near(dark - start, 0.25, dt + 1e-9, `${hz} Hz: bright for 0.25 s`);
            near(end - start, 3, dt + 1e-9, `${hz} Hz: the card lasts 3.0 s`);
            assert.ok(redraws <= 4, `${hz} Hz: ${redraws} redraws for one card`);
            rig.display.dispose();
        }

        // A busy screen (the speed repaints it at 10 Hz): a card still lands
        // in its event's frame and turns dark on time, never held by the throttle.
        {
            const rig = canvasRig();
            const busy = () => {
                rig.frame.speedKph = rig.frame.speedKph >= 250 ? 150 : rig.frame.speedKph + 1;
                return rig.paint();
            };
            for (let k = 0; k < 60; k++) busy();
            while (!busy());
            rig.fire('lap', { ms: 75001, valid: 1, untimed: 0, state: LAP_STATE.GREEN });
            assert.ok(busy(), 'one frame after a speed redraw, the card still paints at once');
            assert.equal(glyphs(textAt(rig.view(), 44)), '1:15.001');
            const opened = rig.frame.time;
            let darkAt = -1;
            for (let k = 0; k < 30 && darkAt < 0; k++) {
                const odd = (rig.actions.display.infoKey & 1) === 1;
                const drew = busy();
                if ((rig.actions.display.infoKey & 1) === 1 && !odd) {
                    assert.ok(drew, 'the dark field paints in the frame its key turns');
                    assert.equal(fillsOf(rig.view())[0].style, '#10281b');
                    darkAt = rig.frame.time;
                }
            }
            near(darkAt - opened, 0.25, FRAME + 1e-9, 'dark after 0.25 s on a busy screen');
            rig.display.dispose();
        }

        // Cards: invalid, the out-lap label, splits with and without a best, flags and priorities.
        {
            const rig = canvasRig();
            const info = () => glyphs(textAt(rig.view(), 44));
            const settle = seconds => {
                for (let k = 0; k < seconds * 60; k++) rig.paint();
            };
            settle(0.5);
            rig.fire('lap', { ms: 91234, valid: 0, untimed: 0, state: LAP_STATE.INVALID });
            rig.paint();
            assert.equal(info(), 'НЕВАЛИДНА', 'an invalid lap');
            settle(0.3);
            rig.paint(0.2);
            assert.deepEqual([fillsOf(rig.view())[0].style, textAt(rig.view(), 44)[0].style], ['#2a2a2a', '#aeb4bb'], 'in grey');
            settle(3);
            Object.assign(rig.frame, { lapLabel: 'Обиколка 2/3', delta: 0.4 });
            rig.fire('lap', { ms: -1, valid: 1, untimed: 1, lapNo: 1, state: LAP_STATE.NONE });
            rig.paint();
            assert.equal(info(), 'Обиколка 2/3', 'the untimed lap shows the race lap');
            settle(2.1);
            rig.paint(0.2);
            assert.equal(info(), '+0.40', 'then the delta again');
            rig.fire('sector', { index: 0, ms: 28123, deltaMs: -123, state: LAP_STATE.GREEN });
            rig.paint();
            assert.equal(info(), 'S1−0.123', 'a split against a best');
            assert.deepEqual([fillsOf(rig.view())[0].style, textAt(rig.view(), 44)[0].style], ['#10281b', '#34d399'], 'green on green');
            rig.fire('sector', { index: 1, ms: 31456, deltaMs: Number.NaN, state: LAP_STATE.PURPLE });
            rig.paint();
            assert.equal(info(), 'S231.456', 'without a best: the absolute time');
            rig.fire('sector', { index: 2, ms: 27000, deltaMs: 0, state: LAP_STATE.YELLOW });
            rig.paint();
            assert.equal(info(), 'S3+0.000', "the HUD's sign at zero");
            rig.fire('sector', { index: 0, ms: 27000, deltaMs: 12345, state: LAP_STATE.YELLOW });
            rig.paint();
            assert.equal(info(), 'S1+12.345', 'two whole digits');
            const cells = textAt(rig.view(), 44).map(op => op.x);
            assert.ok(cells.every((x, k) => k === 0 || x > cells[k - 1]), 'split glyphs left to right');
            settle(2.6);
            // A flag onset: its card for 2 s; a lap in the same frame wins.
            Object.assign(rig.frame, { flagYellow: 1, flagOnset: rig.frame.flagOnset + 1 });
            rig.paint();
            assert.equal(info(), 'ЖЪЛТ ФЛАГ', 'a yellow flag onset');
            assert.deepEqual([fillsOf(rig.view())[0].style, textAt(rig.view(), 44)[0].style], ['#2e2608', '#fbbf24'], 'yellow on its field');
            settle(2.1);
            rig.paint(0.2);
            assert.equal(info(), '+0.40', 'after 2 s the delta returns');
            Object.assign(rig.frame, { flagYellow: 0, flagBlue: 1, flagOnset: rig.frame.flagOnset + 1 });
            rig.fire('lap', { ms: 83000, valid: 1, untimed: 0, state: LAP_STATE.GREEN });
            rig.paint();
            assert.equal(info(), '1:23.000', 'the lap card outranks a flag onset');
            settle(3.1);
            rig.paint(0.2);
            assert.notEqual(info(), 'СИН ФЛАГ', 'a flag onset hidden under the lap card has passed');
            Object.assign(rig.frame, { flagOnset: rig.frame.flagOnset + 1 });
            rig.paint();
            assert.equal(info(), 'СИН ФЛАГ', 'a blue flag onset');
            assert.deepEqual([fillsOf(rig.view())[0].style, textAt(rig.view(), 44)[0].style], ['#0b1a33', '#4aa3ff'], 'blue on its field');
            rig.display.dispose();
        }

        // Sector chips hold the lap's states (D3), and clear after its card.
        {
            const rig = canvasRig();
            const chipFills = () => fillsOf(rig.view()).filter(op => op.y === 95 && op.height === 44).map(op => op.style);
            const chipInks = () => textAt(rig.view(), 36).map(op => op.style);
            rig.paint(0.2);
            assert.deepEqual(chipFills(), ['#2a2a2a', '#2a2a2a', '#2a2a2a'], 'no sectors yet: three dark chips');
            assert.deepEqual(chipInks(), ['#8a8f96', '#8a8f96', '#8a8f96'], 'labelled 1/2/3 in grey');
            rig.fire('sector', { index: 0, ms: 28000, deltaMs: -300, state: LAP_STATE.PURPLE });
            rig.paint(0.2);
            rig.fire('sector', { index: 1, ms: 30000, deltaMs: 100, state: LAP_STATE.GREEN });
            rig.paint(0.2);
            rig.fire('sector', { index: 2, ms: 27000, deltaMs: 400, state: LAP_STATE.YELLOW });
            rig.fire('lap', { ms: 85000, valid: 1, untimed: 0, state: LAP_STATE.GREEN });
            rig.paint(0.2);
            assert.deepEqual(chipFills(), ['#e879f9', '#34d399', '#fbbf24'], 'purple, green, yellow');
            assert.deepEqual(chipInks(), ['#2a0f33', '#10281b', '#2e2608'], 'dark digits on the bright chips');
            for (let k = 0; k < 20; k++) rig.paint(0.2);
            assert.deepEqual(chipFills(), ['#2a2a2a', '#2a2a2a', '#2a2a2a'], 'after the lap card the chips clear for the new lap');
            rig.display.dispose();
        }

        // The pill: OT/BOOST deploying > РАДИО > OT armed.
        {
            const rig = canvasRig();
            const pill = () => fillsOf(rig.view()).find(op => op.x === 320 && op.y === 86);
            const segments = () => rectsOf(rig.view()).filter(op => op.y === 86 + 62 - 7 - 6 && op.height === 6);
            rig.frame.overtake = { available: true, active: false, charge: 0.6 };
            rig.paint(0.2);
            assert.equal(pill().style, '#10281b', 'armed: a dim green pill');
            assert.deepEqual(textAt(rig.view(), 36).slice(3).map(op => [op.text, op.style]), [['OT', '#34d399']]);
            assert.deepEqual(segments().map(op => op.style), ['#34d399', '#34d399', '#34d399', '#2a2a2a', '#2a2a2a'], 'three of five charged');
            rig.frame.radio = 1;
            rig.paint(0.2);
            assert.equal(pill().style, '#0f2a1a', 'team radio outranks an armed OT');
            assert.deepEqual(textAt(rig.view(), 36).slice(3).map(op => [op.text, op.style]), [['РАДИО', '#eef1f5']]);
            const headset = fillsOf(rig.view()).filter(op => op.style === '#eef1f5' && op.x >= 320 && op.x + op.width <= 500 && op.width <= 26);
            assert.ok(headset.length >= 4, `the headset glyph is drawn as filled paths (${headset.length})`);
            assert.equal(segments().length, 0, 'no charge bar on the radio pill');
            rig.frame.overtake = { available: true, active: true, charge: 0.4 };
            rig.fire('ot', { kind: OT_KIND.OT });
            rig.paint(0.2);
            assert.equal(pill().style, '#34d399', 'deploying outranks the radio: a bright pill');
            assert.deepEqual(textAt(rig.view(), 36).slice(3).map(op => [op.text, op.style]), [['OT', '#10281b']]);
            assert.deepEqual(segments().map(op => op.style), ['#10281b', '#10281b'], 'two of five left, dark on bright');
            rig.frame.overtake = { available: true, active: false, charge: 0.4 };
            rig.paint(0.2);
            rig.frame.overtake = { available: true, active: true, charge: 0.4 };
            rig.fire('ot', { kind: OT_KIND.BOOST });
            rig.paint(0.2);
            assert.deepEqual(textAt(rig.view(), 36).slice(3).map(op => op.text), ['BOOST'], 'a re-deployment is BOOST');
            rig.display.dispose();
        }

        // The launch page: rev bar, RPM page, clutch bar; back at clutch 0 or 1.5 s after lights out.
        for (const drive of [true, false]) {
            const rig = canvasRig();
            const soc = SPEC_LAYOUTS.wide.soc;
            Object.assign(rig.frame, { launch: true, rpm: 10550, speedKph: 0, speedMs: 0, gear: 1, ers: { power: 0, soc: 0.5 } });
            rig.fire('launch', { phase: LAUNCH_PHASE.ARMED });
            for (let k = 0; k < 30; k++) rig.paint();
            rig.fire('launch', { phase: LAUNCH_PHASE.BITE });
            for (let k = 0; k < 30; k++) rig.paint();
            rig.paint(0.2);
            const revFill = rectsOf(rig.view()).find(op => op.y === 104 && op.height === 26);
            assert.equal(revFill.style, '#34d399', 'in the target window the fill is green');
            assert.equal(revFill.width, Math.round((10550 - 8000) / 4000 * 316), 'the fill to the revs');
            const frame = fillsOf(rig.view()).find(op => op.style === '#34d399' && op.height === 26 + 8);
            assert.deepEqual([frame.x, frame.x + frame.width], [184 + Math.round(2200 / 4000 * 316) - 4, 184 + Math.round(2900 / 4000 * 316) + 4],
                'the 10.2-10.9k window framed in green');
            const clutch = rectsOf(rig.view()).filter(op => op.y === soc[1] && op.height === soc[3]);
            const [track, fill, bite] = clutch;
            assert.deepEqual(boxOf(track), soc, 'the clutch bar takes the SOC row');
            assert.equal(fill.width, soc[2], 'on the grid the other hand holds the clutch fully open');
            assert.deepEqual([bite.x, bite.width, bite.style], [soc[0] + Math.round(0.45 * soc[2]) - 3, 6, '#ffb020'], 'the bite marker at 45%');
            rig.frame.rpm = 11200;
            rig.paint(0.2);
            assert.equal(rectsOf(rig.view()).find(op => op.y === 104 && op.height === 26).style, '#eef1f5', 'above the window: white, never red');
            // Lights out.
            Object.assign(rig.frame, { launch: false, rpm: 10800 });
            rig.fire('launch', { phase: LAUNCH_PHASE.GO });
            let back = -1;
            let biteChecked = false;
            const out = rig.frame.time + FRAME;
            for (let k = 0; k < 150; k++) {
                if (drive) {
                    rig.frame.speedMs = Math.min(20, (k + 1) * FRAME * 9);
                    rig.frame.speedKph = rig.frame.speedMs * 3.6;
                }
                rig.paint();
                if (back < 0 && textAt(rig.view(), 112).length) back = rig.frame.time - out;
                if (!drive && !biteChecked && rig.frame.time - out > 0.3) {
                    // The other hand let go in 70 ms: the clutch sits at the bite.
                    const bar = rectsOf(rig.view()).filter(op => op.y === soc[1] && op.height === soc[3]);
                    near(bar[1].width / soc[2], 0.45, 0.026, 'lights out, standing: the clutch at the bite');
                    biteChecked = true;
                }
            }
            assert.ok(drive || biteChecked, 'the bite was seen');
            if (drive) {
                assert.ok(back > 0.8 && back < 1.05, `driving off, the page returns as the clutch reaches 0 (${back.toFixed(2)} s)`);
            } else {
                near(back, 1.5, 0.1 + FRAME, 'standing, the page returns 1.5 s after lights out');
            }
            rig.display.dispose();
        }

        // Legibility and bloom over the living screen, and the tone-mapped dark fields.
        {
            const rig = canvasRig();
            const ops = [];
            const collect = () => ops.push(...rig.view().ops);
            Object.assign(rig.frame, { ers: { power: 0.5, soc: 0.3 }, overtake: { available: true, active: false, charge: 1 } });
            rig.paint(0.2);
            collect();
            rig.fire('sector', { index: 0, ms: 28000, deltaMs: -10, state: LAP_STATE.PURPLE });
            rig.paint(0.2);
            collect();
            rig.fire('lap', { ms: 81000, valid: 1, untimed: 0, state: LAP_STATE.YELLOW });
            rig.paint();
            collect();
            rig.paint(0.3);
            collect();
            Object.assign(rig.frame, { launch: true, rpm: 10300, overtake: null });
            rig.fire('launch', { phase: LAUNCH_PHASE.ARMED });
            rig.paint(0.2);
            collect();
            assert.ok(ops.every(op => op.op !== 'stroke' && op.op !== 'shadowBlur' && op.op !== 'gradient'), 'no strokes, blur or gradients');
            for (const op of ops.filter(entry => entry.op === 'text')) {
                assert.ok(fontSize(op.font) >= 36, `${op.text}: at least 36 canvas px`);
                assert.ok(inkLuma(op.style) * MAX_BACKLIGHT_GAIN < BLOOM_THRESHOLD, `${op.text} in ${op.style} would bloom`);
            }
            for (const style of new Set(ops.filter(op => (op.op === 'rect' || op.op === 'fill') && op.style.startsWith('#')).map(op => op.style))) {
                assert.ok(inkLuma(style) * MAX_BACKLIGHT_GAIN < BLOOM_THRESHOLD, `field ${style} would bloom at the maximum backlight gain`);
            }
            rig.display.dispose();
            // Every new dark field is lifted for Neutral's toe like the old ones.
            const veil = 8 * 0.06;
            const underVeil = hex => hexChannels(hex).map(level => srgbToLinear((level * (1 - 0.06) + veil) / 255));
            const toBytes = linear => linear.map(value => Math.round(linearToSrgb(Math.max(value, 0)) * 255));
            const lifted = canvasRig();
            Object.assign(lifted.frame, { hdr: true });
            lifted.paint(0.2);
            lifted.fire('lap', { ms: 81000, valid: 1, untimed: 0, state: LAP_STATE.PURPLE });
            lifted.paint();
            lifted.paint(0.3);
            const liftedField = fillsOf(lifted.view())[0].style;
            assert.notEqual(liftedField, '#2a0f33', 'the tone-mapped path paints a lifted purple field');
            const exposure = screenOf(lifted.display).material.color.r;
            const shown = toBytes(underVeil('#2a0f33'));
            const mapped = toBytes(neutralToneMap(underVeil(liftedField), exposure));
            mapped.forEach((level, c) => assert.ok(Math.abs(level - shown[c]) <= 2, `#2a0f33 -> ${liftedField}: ${mapped} vs ${shown}`));
            lifted.display.dispose();
        }
    } finally {
        delete globalThis.document;
    }
}

// ---------------------------------------------------------------- living cockpit: phone legibility (X15)
{
    // The compact info text's cap height in CSS px on an 812x375 phone in
    // 'close' framing, projected from the cockpit as camera.js poses it.
    const cockpit = createCockpit({ lowPower: true, panelTier: 'compact' });
    const { group } = cockpit;
    const screen = group.getObjectByName('cockpit-telemetry');
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), CHASE_TUNING.onboardPitch);
    const eyeInGroup = new THREE.Vector3(-ONBOARD_EYE.side, ONBOARD_EYE.lift, -ONBOARD_EYE.forward);
    const vertex = new THREE.Vector3();
    const screenCss = fovH => {
        const { width, height } = PHONE_LEGIBILITY;
        const aspect = width / height;
        const fovV = onboardVerticalFov(fovH, aspect, false);
        const camera = new THREE.PerspectiveCamera(fovV, aspect, 0.045, 100);
        camera.add(group);
        group.quaternion.copy(tilt);
        group.position.copy(eyeInGroup).negate().applyQuaternion(tilt);
        cockpit.update({ aspect, fov: fovV, hasModel: true, framing: 'close' }, 0);
        camera.updateMatrixWorld(true);
        const positions = screen.geometry.attributes.position;
        let top = -Infinity;
        let bottom = Infinity;
        for (let i = 0; i < positions.count; i++) {
            vertex.fromBufferAttribute(positions, i).applyMatrix4(screen.matrixWorld).project(camera);
            top = Math.max(top, vertex.y);
            bottom = Math.min(bottom, vertex.y);
        }
        camera.remove(group);
        return (top - bottom) / 2 * height;
    };
    if (PHONE_LEGIBILITY.liveScreenAt90 === null) {
        near(screenCss(90), PHONE_LEGIBILITY.projectedScreenAt90, 0.1,
            'PROVISIONAL, no live P26 measurement yet: the projection at 90° is its own car-wave-4 output');
        console.log(`  X15 PROVISIONAL: the 90° screen (${screenCss(90).toFixed(1)} CSS px) is not yet checked against the live P26 build`);
    } else {
        near(screenCss(90), PHONE_LEGIBILITY.liveScreenAt90, 1.5, 'the projection matches the live build at 90°');
    }
    const compact = SPEC_LAYOUTS.compact;
    for (const fovH of PHONE_LEGIBILITY.fovs) {
        const css = screenCss(fovH);
        for (const em of [EXO2.digitHeight, 0.72]) {
            const cap = css * em * compact.infoSize / 288;
            assert.ok(cap >= PHONE_LEGIBILITY.minCapCss, `X15: at ${fovH}° the compact info cap is ${cap.toFixed(2)} CSS px (screen ${css.toFixed(1)} px)`);
        }
    }
    cockpit.dispose();
}

// ---------------------------------------------------------------- allocation-free frames
// Measured in a child process on TurboFan, the tier a 60 Hz loop settles in
// within seconds: V8's baseline and Maglev tiers box doubles by themselves
// while warming up, which says nothing about the code. A deliberate
// one-object-per-frame leak runs as a control, so a pass proves the probe
// would have seen real garbage. Uploads are whole-buffer (no update ranges),
// so three adds no per-upload garbage the probe could miss. 'living' drives
// every state of the actions path (cards, band, launch page, LED modes,
// flags, caps, pointer glows) from hand-written action outputs, so only this
// module's code is measured.
// TurboFan compiles on the main thread here (--no-concurrent-recompilation):
// a frame costs ~2 µs, so a background compile starved by a busy machine
// would leave tens of thousands of frames unoptimised and turn the result
// into a measure of CPU load. Synchronous, the tier-up happens at the same
// frame on every run.
{
    const probe = mode => {
        const child = spawnSync(process.execPath,
            ['--no-maglev', '--no-concurrent-recompilation', '--expose-gc', fileURLToPath(import.meta.url), ALLOCATION_PROBE, mode],
            { encoding: 'utf8' });
        assert.equal(child.status, 0, `allocation probe (${mode}) failed:\n${child.stderr}`);
        return JSON.parse(child.stdout);
    };
    const clean = probe('clean');
    const leak = probe('leak');
    const living = probe('living');
    assert.ok(leak.median >= 24, `the probe sees one small object per frame (${leak.median.toFixed(1)} B/frame)`);
    assert.ok(clean.median < 8, `display frames allocate ${clean.median.toFixed(1)} B/frame (median of 12 chunks)`);
    assert.ok(living.median < 8, `living display frames allocate ${living.median.toFixed(1)} B/frame (median of 12 chunks)`);
}

/**
 * Child side of the allocation check: drives every state of the display with
 * precomputed telemetry and reports young-generation growth per frame, in
 * chunks short enough that no scavenge can hide garbage.
 *
 * @param {'clean'|'leak'|'living'} mode
 */
async function allocationProbe(mode) {
    const leak = mode === 'leak';
    const young = () => v8.getHeapSpaceStatistics().find(space => space.space_name === 'new_space').space_used_size;
    const quiet = {
        font: '', fillStyle: '', textAlign: '', textBaseline: '',
        save() {}, restore() {}, scale() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {},
        closePath() {}, clip() {}, fill() {}, fillRect() {}, fillText() {},
        measureText: () => ({ width: 40, actualBoundingBoxAscent: 50 }),
    };
    globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => quiet }) };
    const materials = createCockpitMaterials();
    const display = createCockpitDisplay({ materials });
    delete globalThis.document;
    const rig = { night: 0.4, tunnel: 0.5, exposure: 0.8, wet: 0 };
    materials.setLightRig(rig);
    const overtakeState = { available: true, active: true, charge: 0.5 };
    const ersState = { power: 0.5, soc: 0.5 };
    const events = createCockpitEvents();
    const actions = mode === 'living' ? createActionOutputs(COCKPIT_LAYOUT.buttons.length) : null;
    const telemetry = {
        speedKph: 0.5, gear: 1, rpm: 4000.5, upshiftRpm: 11900, manual: false, limiter: false,
        overtake: overtakeState, ers: ersState, lapLabel: 'Обиколка 1/3', delta: 0.25, launch: false, night: 0.25,
        bloom: true, hdr: true, events, time: 0.5, replay: false,
    };
    // Telemetry tracks are precomputed, so the loop itself does no arithmetic.
    const period = 1200;
    const track = fill => Float64Array.from({ length: period }, (_, frame) => fill(frame));
    const rpm = track(frame => 4000.5 + (frame % 600) * 13.7);
    const speed = track(frame => 80.25 + (frame % 900) * 0.31);
    const delta = track(frame => ((frame % 400) - 200) * 0.0137);
    const night = track(frame => (frame % 700) / 700);
    const charge = track(frame => 1 - (frame % 800) / 800);
    const tunnel = track(frame => (frame % 300) / 300);
    const exposure = track(frame => 0.6 + (frame % 250) * 0.002);
    const power = track(frame => Math.sin(frame / 37) * 1.1);
    const soc = track(frame => (frame % 500) / 480);
    const fill = track(frame => (frame % 130) / 110);
    const level = track(frame => (frame % 90) / 80);
    const lapMs = track(frame => 81234.5 + frame * 7.25);
    const sectorMs = track(frame => 27078.25 + frame * 2.5);
    const splitDelta = track(frame => (frame % 3 === 0 ? Number.NaN : (frame - 600) * 1.37));
    // The living path's card, band and launch-page drawing runs a few frames
    // per 1200-frame cycle, so TurboFan reaches it only after ~26-29k frames:
    // the warm-up covers that, and every measured chunk sees optimised code.
    const warmUp = mode === 'living' ? 60000 : 20000;
    const chunks = 12;
    const chunkFrames = 3000;
    // Game's clock over the whole run (warm-up, two discarded chunks and the
    // measured ones), so it only ever runs forwards.
    const clock = Float64Array.from({ length: warmUp + (chunks + 3) * chunkFrames }, (_, frame) => 0.5 + frame / 60);
    const modes = Int32Array.from({ length: period }, (_, frame) => (frame < 100 ? INFO_MODE.START
        : frame < 200 ? INFO_MODE.DEFAULT : frame < 380 ? INFO_MODE.LAP : frame < 500 ? INFO_MODE.FLAG_YELLOW
            : frame < 560 ? INFO_MODE.OUT_LAP : frame < 700 ? INFO_MODE.SECTOR : frame < 760 ? INFO_MODE.FLAG_BLUE : INFO_MODE.DEFAULT));
    const ledModes = Int32Array.from({ length: period }, (_, frame) => (frame < 100 ? LED_MODE.LAUNCH
        : frame < 160 ? LED_MODE.FLASH : frame < 200 ? LED_MODE.STEADY : LED_MODE.REV));
    const sink = [null];
    let cycles = 0;
    let frames = 0;
    const run = count => {
        for (let frame = 0; frame < count; frame++) {
            const k = frame % period;
            if (k === 0) cycles++;
            telemetry.rpm = rpm[k];
            telemetry.speedKph = speed[k];
            telemetry.delta = delta[k];
            telemetry.night = night[k];
            telemetry.gear = 1 + ((frame / 97) | 0) % 8;
            telemetry.manual = k > 900;
            telemetry.launch = k < 20;
            telemetry.overtake = k < 1100 ? overtakeState : null;
            telemetry.ers = k < 1000 ? ersState : null;
            overtakeState.active = k < 700;
            overtakeState.charge = charge[k];
            ersState.power = power[k];
            ersState.soc = soc[k];
            rig.tunnel = tunnel[k];
            rig.exposure = exposure[k];
            rig.wet = k > 600 ? 1 : 0;
            if (leak) sink[0] = { frame };
            if (actions !== null) {
                // The events and the actions change the way cockpitActions changes them.
                telemetry.time = clock[frames % clock.length];
                telemetry.replay = k >= 1100 && k < 1150;
                const infoMode = modes[k];
                const display = actions.display;
                display.infoMode = infoMode;
                display.infoKey = infoMode === INFO_MODE.LAP ? cycles * 2 + (k >= 215 ? 1 : 0) : infoMode === INFO_MODE.DEFAULT ? 0 : cycles;
                events.lap.ms = lapMs[k];
                events.lap.state = k % 5;
                events.lap.valid = k % 7 === 0 ? 0 : 1;
                events.sector.index = k % 3;
                events.sector.ms = sectorMs[k];
                events.sector.deltaMs = splitDelta[k];
                events.sector.state = (k >> 2) % 5;
                display.chips[0] = ((k / 100) | 0) % 5;
                display.chips[1] = ((k / 70) | 0) % 5;
                display.chips[2] = ((k / 50) | 0) % 5;
                display.pill = ((k / 120) | 0) % 5;
                display.otCharge5 = ((k / 40) | 0) % 6;
                display.radio = k >= 700 && k < 900 ? 1 : 0;
                display.launchRpm50 = k < 130 ? 180 + (k % 60) : 0;
                display.clutch20 = k < 130 ? 20 - ((k / 7) | 0) : 0;
                const led = actions.led;
                led.mode = ledModes[k];
                led.echo = k % 50 < 7 ? k % 50 : 0;
                led.launchFill = fill[k];
                const flags = actions.flags;
                flags.red = k < 100 ? 1 : 0;
                flags.yellow = k >= 300 && k < 500 ? 1 : 0;
                flags.blue = k >= 450 && k < 650 ? 1 : 0;
                flags.blinkOn = k >= 300 && k < 345 ? ((k / 8) | 0) % 2 : 1;
                actions.buttons[5] = k >= 800 && k < 900 ? level[k] : 0;
                actions.buttons[1] = k < 50 ? 1 : 0;
            }
            frames++;
            display.update(telemetry, 1 / 60, actions);
        }
    };
    run(warmUp);
    const chunk = count => {
        globalThis.gc();
        const before = young();
        run(count);
        return young() - before;
    };
    // The warm-up ran `run` as one long on-stack-replaced loop; called from
    // here it tiers up again as a whole function, and until then this
    // harness's own loop boxes doubles (~160 B/frame even in 'clean'). Two
    // discarded chunks cover that, so the measured ones see only the display.
    chunk(chunkFrames);
    chunk(chunkFrames);
    const overhead = chunk(0);
    const measured = Array.from({ length: chunks }, () => (chunk(chunkFrames) - overhead) / chunkFrames);
    const perFrame = measured.slice().sort((a, b) => a - b);
    display.dispose();
    materials.dispose();
    process.stdout.write(JSON.stringify({ median: perFrame[chunks >> 1], min: perFrame[0], max: perFrame[chunks - 1], chunks: measured }));
}

console.log('Cockpit display: shift lights, flag LEDs, overtake and rain rings, night bleed, both 16:9 layouts, MGU-K and SOC bars, '
    + 'tone-mapped inks, throttle, no allocations and disposal pass; living cockpit: timingState, cards, chips, pills, launch page, '
    + 'echo, shift-point flash, launch fill, flag rows, cap backlight, RADIO glow, pointer glows and X15 pass.');
