/**
 * The living cockpit's W0 contracts (plan v2 §4): the pure modules every
 * package codes against. Shapes, tables and validators, plus the drift guard
 * that holds cockpitLayout.js to what cockpitWheel.js and cockpitDisplay.js
 * build and carDescriptors.js to the shipped P26 contract.
 *
 *   node scripts/game/living-contracts-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHASE_TUNING } from '../../resources/js/game/camera.js';
import { CAMERA_PROFILES } from '../../resources/js/game/cameraModel.js';
import { CAR_AXLES_DEFAULT } from '../../resources/js/game/car.js';
import * as carDescriptorsModule from '../../resources/js/game/carDescriptors.js';
import {
    DESCRIPTOR_CONTRACT, DESCRIPTOR_SOURCES, HAZE_OFFSET, LAMP_HALF_SIZE, LAMP_ID, LOD_REF_FOV_V, PADOK_LODS_DEFAULT, PROCEDURAL_BOUNDS,
    PROCEDURAL_COOLING_POINT, PROCEDURAL_LAMPS, RIM_RADIUS_RATIO, SINGLE_LOD, TREAD_RATIO, WHEEL_KEYS,
    padokDescriptors, pillarFromTubes, proceduralDescriptors, validateDescriptors,
} from '../../resources/js/game/carDescriptors.js';
import { PADOK_CAR_CONTRACT } from '../../resources/js/game/carContract.generated.js';
import {
    DIGIT, FLAG, LAP_STATE, LAUNCH_PHASE, LED_MODE, OT_KIND, PADDLE, createActionOutputs, createCockpitEvents,
} from '../../resources/js/game/cockpitEvents.js';
import { DESIGN_EYE_BODY, DESIGN_EYE_OFFSET, HALO_COLUMN_MODES } from '../../resources/js/game/cockpitFraming.js';
import { COCKPIT_LAYOUT, THUMB_REACH, thumbReachOf, validateLayout } from '../../resources/js/game/cockpitLayout.js';
import { DISPLAY_LIGHTS, DISPLAY_SCREEN } from '../../resources/js/game/cockpitDisplay.js';
import { OVERTAKE_BUTTON, PANEL_BOUNDS, WHEEL_BODY } from '../../resources/js/game/cockpitWheel.js';
import { HALO_TUBES, HELMET_OCCLUDER } from '../../resources/js/game/haloOccluders.js';
import {
    NEUTRAL_HEAD_PROFILE, ONBOARD_STYLES, ONBOARD_STYLE_MODES, defaultOnboardStyle, effectiveOnboardStyle, isOnboardStyle,
} from '../../resources/js/game/onboardStyle.js';
import {
    TEAR_OFF, TEAR_OFF_EXIT, TEAR_OFF_HAND, TEAR_OFF_PHASES, TEAR_OFF_STACK, createGesture, tearOffPhase,
} from '../../resources/js/game/visorTimeline.js';
import { P26_BOUNDS, P26_LAMP_CENTROIDS, P26_LAMP_HALF_SIZES } from './fixtures/p26-measured.mjs';

const GAME = new URL('../../resources/js/game/', import.meta.url);
const source = file => readFileSync(new URL(file, GAME), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const close = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;
const isDeepFrozen = value => value === null || typeof value !== 'object'
    || (Object.isFrozen(value) && Object.values(value).every(isDeepFrozen));
/** [x, y, z] from an {x, y, z} object or an array (the framing constants come in either form). */
const xyz = v => (Array.isArray(v) ? [v[0], v[1], v[2]] : [v.x, v.y, v.z]);
/** A haloOccluders / extras piece as the plain object carDescriptors copies it to. */
const plainPiece = piece => ({
    name: piece.name, a: [...piece.a], b: [...piece.b], radius: piece.radius, across: [...(piece.across ?? [0, 0, 0])], mirror: piece.mirror === true,
});
/** A lods table as plain data (frozen arrays copied, prose keys dropped). */
const plainLods = lods => ({
    metric: lods.metric, refFovV: lods.refFovV, desktop: [...lods.desktop], phone: [...lods.phone], phoneSubject: [...lods.phoneSubject], hysteresis: lods.hysteresis,
});

/**
 * The P26 lamp entries (fixtures/p26-measured.mjs, held to the GLB by
 * car-descriptors-selftest) in both forms padokDescriptors accepts: bare
 * centroids, and for the right amber light the {position, halfSize} entry
 * carModel's template hands car.js (a measured half size wins over the
 * kind's). The rain light's centroid sits 0.01 mm off x 0 (quantization).
 */
const P26_LAMP_ENTRIES = Object.freeze({
    ...P26_LAMP_CENTROIDS,
    5: Object.freeze({ position: P26_LAMP_CENTROIDS[5], halfSize: P26_LAMP_HALF_SIZES[5] }),
});

/**
 * The text of one top-level `const NAME = …;` statement, comments stripped:
 * how the drift guard reads the wheel's private tables without exporting
 * them (cockpitWheel.js stays untouched). Parsed with regexes, never
 * evaluated; a reformatted table fails loudly here.
 */
function constBlock(text, name) {
    const start = text.indexOf(`const ${name} =`);
    assert.ok(start >= 0, `const ${name} is in the source`);
    let depth = 0;
    let quote = null;
    let out = '';
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (quote) {
            out += c;
            if (c === '\\') out += text[++i];
            else if (c === quote) quote = null;
            continue;
        }
        if (c === '/' && text[i + 1] === '/') {
            i = text.indexOf('\n', i) - 1;
            continue;
        }
        if (c === '/' && text[i + 1] === '*') {
            i = text.indexOf('*/', i) + 1;
            continue;
        }
        out += c;
        if (c === '\'' || c === '"' || c === '`') quote = c;
        else if ('([{'.includes(c)) depth++;
        else if (')]}'.includes(c)) depth--;
        else if (c === ';' && depth === 0) return out;
    }
    assert.fail(`const ${name} ends`);
}

/** Every match of `pattern` (global) in `text`, as arrays of captured groups. */
function capture(text, pattern, what) {
    const matches = [...text.matchAll(pattern)].map(match => match.slice(1));
    assert.ok(matches.length > 0, `${what}: the source still has this shape`);
    return matches;
}

/** Every number literal in `text`. */
const numbersIn = text => capture(text, /(-?\d+(?:\.\d+)?)/g, 'numbers').map(([value]) => Number(value));

// ── cockpitLayout.js ───────────────────────────────────────────────────────
{
    assert.deepEqual(validateLayout(COCKPIT_LAYOUT), [], 'PDK-26 is a valid layout');
    assert.ok(isDeepFrozen(COCKPIT_LAYOUT) && isDeepFrozen(THUMB_REACH), 'the layout and the reach are deep-frozen');
    assert.equal(COCKPIT_LAYOUT.version, 1);
    assert.equal(COCKPIT_LAYOUT.name, 'PDK-26');
    assert.ok(!/^\s*import\s/m.test(source('cockpitLayout.js')), 'cockpitLayout.js imports nothing');

    // Drift guard: the exported wheel and display constants.
    assert.equal(COCKPIT_LAYOUT.faceZ, WHEEL_BODY.frontZ, 'faceZ = WHEEL_BODY.frontZ');
    assert.deepEqual({ ...COCKPIT_LAYOUT.panel }, { ...PANEL_BOUNDS }, 'panel = PANEL_BOUNDS');
    assert.deepEqual({ ...COCKPIT_LAYOUT.screen }, { ...DISPLAY_SCREEN }, 'screen = DISPLAY_SCREEN');
    assert.deepEqual(clone(COCKPIT_LAYOUT.overtakeRing), clone(DISPLAY_LIGHTS.overtake), 'overtakeRing = DISPLAY_LIGHTS.overtake');
    assert.deepEqual(clone(COCKPIT_LAYOUT.rainRing), clone(DISPLAY_LIGHTS.rain), 'rainRing = DISPLAY_LIGHTS.rain');
    const { led, ...strip } = clone(COCKPIT_LAYOUT.shiftStrip);
    assert.deepEqual(strip, clone(DISPLAY_LIGHTS.strip), 'shiftStrip = DISPLAY_LIGHTS.strip');
    assert.deepEqual(led, clone(DISPLAY_LIGHTS.led), 'shiftStrip.led = DISPLAY_LIGHTS.led');
    const flags = COCKPIT_LAYOUT.flagLeds;
    assert.equal(flags.x, DISPLAY_LIGHTS.flags.x);
    assert.equal(flags.z, DISPLAY_LIGHTS.flags.z);
    assert.equal(flags.radius, DISPLAY_LIGHTS.flags.radius);
    assert.deepEqual([...flags.ys], [...DISPLAY_LIGHTS.flags.y], 'flag lens rows = DISPLAY_LIGHTS.flags.y');
    assert.equal(flags.perSide, DISPLAY_LIGHTS.flags.y.length);
    assert.deepEqual([...flags.rows], ['red', 'yellow', 'blue'], 'red, yellow, blue from the top (the display\'s FLAG_HUES)');

    // Drift guard: the wheel's private tables, read from its source.
    const wheelSource = source('cockpitWheel.js');
    const resolve = token => (token.startsWith('OVERTAKE_BUTTON.') ? OVERTAKE_BUTTON[token.slice(16)] : Number(token));
    const kinds = Object.fromEntries(capture(constBlock(wheelSource, 'BUTTON_KINDS'), /(\w+): Object\.freeze\(\{([\s\S]*?)\}\)/g, 'BUTTON_KINDS')
        .map(([kind, body]) => {
            const top = numbersIn(body.match(/top: \[([\s\S]*?)\]\],/)[1]);
            return [kind, {
                cap: resolve(body.match(/\bcap: ([\w.]+)/)[1]),
                capTopZ: top[top.length - 1],
                bezel: Number((body.match(/guard: \[\[([\d.]+)/) ?? body.match(/outer: ([\d.]+)/))[1]),
            }];
        }));
    assert.deepEqual(Object.keys(kinds), ['std', 'hero', 'guarded']);
    const buttons = capture(constBlock(wheelSource, 'BUTTONS'), /button\(([-\w.]+), ([-\w.]+), '(\w+)', '(\w+)', '([^']+)'/g, 'BUTTONS')
        .map(([x, y, kind, color, legend]) => ({ x: resolve(x), y: resolve(y), kind, color, legend }));
    assert.equal(COCKPIT_LAYOUT.buttons.length, buttons.length, 'one layout button per wheel button');
    for (const built of buttons) {
        const entry = COCKPIT_LAYOUT.buttons.find(candidate => candidate.label === built.legend);
        assert.ok(entry, `${built.legend} is in the layout`);
        const kind = kinds[built.kind];
        const expected = {
            kind: built.kind, x: built.x, y: built.y, hue: built.color, capRadius: kind.cap, capTopZ: kind.capTopZ, bezel: kind.bezel,
        };
        for (const [key, value] of Object.entries(expected)) assert.equal(entry[key], value, `${entry.id} ${key}`);
    }
    const rotary = constBlock(wheelSource, 'ROTARY');
    const rotaryY = Number(rotary.match(/\by: ([-\d.]+)/)[1]);
    const knobRadius = Number(rotary.match(/knobRadius: ([\d.]+)/)[1]);
    const pointerZ = Number(rotary.match(/pointerZ: ([\d.]+)/)[1]);
    const rotaries = capture(constBlock(wheelSource, 'ROTARIES'), /x: ([-\d.]+), knob: '\w+', pointer: '\w+', detents: (\d+)/g, 'ROTARIES');
    assert.equal(COCKPIT_LAYOUT.rotaries.length, rotaries.length);
    COCKPIT_LAYOUT.rotaries.forEach((entry, index) => {
        assert.equal(entry.x, Number(rotaries[index][0]), `${entry.id} x`);
        assert.equal(entry.detents, Number(rotaries[index][1]), `${entry.id} detents`);
        assert.equal(entry.y, rotaryY, `${entry.id} y`);
        assert.equal(entry.knobRadius, knobRadius, `${entry.id} knob`);
        assert.equal(entry.pointerZ, pointerZ, `${entry.id} pointer`);
    });
    // STRAT (the first) follows the gearbox mode, MODE (the third) the weather.
    assert.match(wheelSource, /const clicks = \[0, 2\]\.map\(/);
    assert.match(wheelSource, /const strategy = clicks\[0\];/);
    assert.deepEqual(COCKPIT_LAYOUT.rotaries.map(entry => entry.bound), ['manual', null, 'wet']);
    const rockerY = Number(constBlock(wheelSource, 'ROCKER').match(/\by: ([-\d.]+)/)[1]);
    const rockers = capture(constBlock(wheelSource, 'ROCKERS'), /x: ([-\d.]+), legend/g, 'ROCKERS');
    assert.deepEqual(COCKPIT_LAYOUT.rockers.map(({ x, y }) => [x, y]), rockers.map(([x]) => [Number(x), rockerY]), 'rockers');
    const rollerY = Number(constBlock(wheelSource, 'ROLLER').match(/\by: ([-\d.]+)/)[1]);
    const rollers = capture(constBlock(wheelSource, 'ROLLERS'), /\[([-\d.]+), 'roller\w+'\]/g, 'ROLLERS');
    assert.deepEqual(COCKPIT_LAYOUT.rollers.map(({ x, y }) => [x, y]), rollers.map(([x]) => [Number(x), rollerY]), 'rollers');
    const blade = numbersIn(constBlock(wheelSource, 'SHIFT_BLADE'));
    const upshift = COCKPIT_LAYOUT.paddles.upshift;
    assert.deepEqual(clone(upshift.blade), [0, 2, 4, 6].map(index => [blade[index], blade[index + 1]]), 'the upshift blade = SHIFT_BLADE');
    const tipEnds = capture(constBlock(wheelSource, 'SHIFT_TIP'), /\['[MLQ]', ([^\]]+)\]/g, 'SHIFT_TIP').map(([args]) => numbersIn(args).at(-2));
    assert.equal(upshift.tipX, Math.max(...tipEnds), 'tipX = the red tip\'s outboard end');
    assert.equal(upshift.z, numbersIn(constBlock(wheelSource, 'SHIFT_PADDLE_Z'))[0], 'z = SHIFT_PADDLE_Z');
    assert.equal(upshift.travelZ, Number(constBlock(wheelSource, 'PULL').match(/travel: ([\d.]+)/)[1]), 'travelZ = PULL.travel');
    assert.equal(COCKPIT_LAYOUT.paddles.downshift.mirrorOf, 'upshift');
    assert.equal(COCKPIT_LAYOUT.paddles.clutchLeft, null, 'PDK-26 builds no clutch paddles');
    assert.equal(COCKPIT_LAYOUT.paddles.clutchRight, null);
    const housing = constBlock(wheelSource, 'HOUSING').match(/width: ([\d.]+), height: ([\d.]+), radius: [\d.]+, y: ([\d.]+)/).slice(1).map(Number);
    assert.deepEqual({ ...COCKPIT_LAYOUT.housing }, { width: housing[0], height: housing[1], y: housing[2] }, 'housing = HOUSING');
    const ot = COCKPIT_LAYOUT.buttons.find(entry => entry.role === 'overtake');
    assert.ok(ot.x === OVERTAKE_BUTTON.x && ot.y === OVERTAKE_BUTTON.y && ot.capRadius === OVERTAKE_BUTTON.capRadius, 'OT = OVERTAKE_BUTTON');

    // Thumbs: OT and BOOST are leans (out of reach), and spec F0.1's
    // recommended OT at (0.157, 0.020) would be a 24.8° press.
    for (const entry of COCKPIT_LAYOUT.buttons) assert.equal(entry.thumb, null, `${entry.id}: no thumb press on PDK-26`);
    assert.deepEqual(COCKPIT_LAYOUT.buttons.filter(entry => entry.lean).map(entry => [entry.label, entry.lean]), [['BOOST', 'left'], ['OT', 'right']]);
    for (const entry of COCKPIT_LAYOUT.buttons.filter(item => item.lean)) {
        const reach = thumbReachOf(entry, entry.lean);
        assert.ok(!reach.inReach && reach.distance > 0.09, `${entry.label}: ${(reach.distance * 1000).toFixed(1)} mm from the ${entry.lean} thumb pivot`);
    }
    const recommended = thumbReachOf({ x: 0.157, y: 0.020, capTopZ: 0.043 }, 'right');
    assert.ok(recommended.inReach && Math.abs(recommended.swingDeg - 24.8) < 0.1, `the spec's recommended OT is a ${recommended.swingDeg.toFixed(1)}° press`);
    assert.deepEqual(thumbReachOf({ x: -0.157, y: 0.020, capTopZ: 0.043 }, 'left'), recommended, 'the left thumb mirrors the right');

    // validateLayout reports what it should.
    const broken = mutate => {
        const layout = clone(COCKPIT_LAYOUT);
        mutate(layout);
        return validateLayout(layout);
    };
    const reports = (problems, pattern, what) => assert.ok(problems.some(problem => pattern.test(problem)), `${what}: ${JSON.stringify(problems)}`);
    reports(broken(layout => { layout.buttons[1].id = 'L1'; }), /L1: duplicate id/, 'a duplicate id');
    reports(broken(layout => { layout.rollers[0].id = 'K2'; }), /K2: duplicate id/, 'an id shared across kinds');
    reports(broken(layout => { layout.buttons[0].y = 0.052; }), /L1 and L2: bezels overlap/, 'overlapping bezels');
    reports(broken(layout => { layout.buttons[8].x = -0.06; layout.buttons[8].y = -0.06; }), /A1 and K1: bezels overlap/, 'a bezel over a knob');
    reports(broken(layout => { layout.rockers[0].x = -0.2; }), /RK-L: centre .* outside the panel/, 'a control off the panel');
    reports(broken(layout => { Object.assign(layout.buttons[5], { x: 0.157, y: 0.020 }); }), /R2: inside the right thumb's reach/, 'a lean within reach');
    reports(broken(layout => { layout.buttons[5].thumb = 'right'; }), /R2: a right thumb cannot reach it/, 'a press out of reach');
    reports(broken(layout => { layout.flagLeds.x = 0.099; }), /flagLeds: x 0.099/, 'lenses over the housing edge');
    reports(broken(layout => { layout.flagLeds.x = 0.087; }), /flagLeds: x 0.087/, 'lenses over the screen');
    const clutch = (x, extra = {}) => ({ side: x < 0 ? 'left' : 'right', hinge: [x, -0.02, -0.03], axis: [0, 1, 0], maxAngle: 0.35, lever: 0.1, ...extra });
    assert.deepEqual(broken(layout => { layout.paddles.clutchLeft = clutch(-0.2); layout.paddles.clutchRight = clutch(0.2); }), [], 'a C9.2 clutch pair passes');
    reports(broken(layout => { layout.paddles.clutchRight = clutch(0.2); }), /mirror pair/, 'a lone clutch paddle');
    reports(broken(layout => { layout.paddles.clutchLeft = clutch(-0.2); layout.paddles.clutchRight = clutch(0.19); }), /not a mirror pair/, 'an unmirrored pair');
    reports(broken(layout => { layout.paddles.clutchLeft = clutch(-0.2, { lever: 0.3 }); layout.paddles.clutchRight = clutch(0.2, { lever: 0.3 }); }),
        /clutchLeft: 105.0 mm of finger travel/, 'too much finger travel');
    const nearBlade = { hinge: [0.2, 0.03, -0.03] };
    reports(broken(layout => { layout.paddles.clutchLeft = clutch(-0.2, { hinge: [-0.2, 0.03, -0.03] }); layout.paddles.clutchRight = clutch(0.2, nearBlade); }),
        /clutchRight: .* from the gear paddle and no stop/, 'a clutch beside the gear paddle');
    assert.deepEqual(broken(layout => {
        layout.paddles.clutchLeft = clutch(-0.2, { hinge: [-0.2, 0.03, -0.03], stop: true });
        layout.paddles.clutchRight = clutch(0.2, { ...nearBlade, stop: true });
    }), [], 'a stop makes the gap legal');
    assert.deepEqual(validateLayout(null), ['layout: not an object']);
}

// ── cockpitEvents.js ───────────────────────────────────────────────────────
{
    const events = createCockpitEvents();
    assert.notEqual(createCockpitEvents(), events, 'a fresh record per call');
    assert.deepEqual(Object.keys(events), ['generation', 'shift', 'lap', 'sector', 'launch', 'ot']);
    const numbers = (value, path) => {
        for (const [key, field] of Object.entries(value)) {
            if (typeof field === 'object') numbers(field, `${path}.${key}`);
            else assert.equal(typeof field, 'number', `${path}.${key} is a number`);
        }
    };
    numbers(events, 'events');
    for (const key of ['shift', 'lap', 'sector', 'launch', 'ot']) {
        assert.equal(events[key].seq, 0, `${key}.seq starts at 0`);
        assert.equal(events[key].time, -1, `${key}.time is -1 (none)`);
    }
    assert.deepEqual(Object.keys(events.lap), ['seq', 'time', 'ms', 'valid', 'untimed', 'lapNo', 'state', 's1', 's2', 's3']);

    const count = COCKPIT_LAYOUT.buttons.length;
    const actions = createActionOutputs(count);
    assert.ok(actions.paddle instanceof Float32Array && actions.paddle.length === 2, 'paddle[2]: left down, right up');
    assert.ok(actions.digits instanceof Float32Array && actions.digits.length === 6);
    assert.ok(actions.thumb instanceof Float32Array && actions.thumb.length === 4);
    assert.ok(actions.thumbTarget instanceof Int8Array && [...actions.thumbTarget].every(value => value === -1), 'no thumb target at rest');
    assert.ok(actions.buttons instanceof Float32Array && actions.buttons.length === count, 'one light level per layout button');
    assert.ok(actions.display.chips instanceof Int8Array && actions.display.chips.length === 3);
    assert.deepEqual(Object.keys(actions.flags), ['red', 'yellow', 'blue', 'blinkOn'], 'flag rows, both sides alike (X22)');
    numbers(actions.led, 'led');
    numbers(actions.flags, 'flags');
    assert.equal(createActionOutputs(-1).buttons.length, 0, 'a bad count gives no button lights');
    assert.equal(createActionOutputs(undefined).buttons.length, 0);

    assert.deepEqual(LAP_STATE, { NONE: 0, PURPLE: 1, GREEN: 2, YELLOW: 3, INVALID: 4 });
    assert.deepEqual(LAUNCH_PHASE, { ARMED: 1, BITE: 2, GO: 3 });
    assert.deepEqual(OT_KIND, { ARMED: 1, OT: 2, BOOST: 3 });
    assert.deepEqual(FLAG, { OFF: 0, YELLOW: 1, BLUE: 2 });
    assert.deepEqual(LED_MODE, { REV: 0, FLASH: 1, LAUNCH: 2, STEADY: 3 });
    assert.equal(PADDLE.LEFT, 0);
    assert.equal(PADDLE.RIGHT, 1);
    assert.deepEqual(Object.values(DIGIT), [0, 1, 2, 3, 4, 5]);
    for (const table of [LAP_STATE, LAUNCH_PHASE, OT_KIND, FLAG, LED_MODE, DIGIT, PADDLE]) assert.ok(Object.isFrozen(table));
    assert.ok(!/^\s*import\s/m.test(source('cockpitEvents.js')), 'cockpitEvents.js imports nothing');
}

// ── onboardStyle.js ────────────────────────────────────────────────────────
{
    assert.deepEqual([...ONBOARD_STYLE_MODES], ['broadcast', 'pilot']);
    assert.deepEqual(Object.keys(ONBOARD_STYLES), [...ONBOARD_STYLE_MODES]);
    assert.ok(isDeepFrozen(ONBOARD_STYLES) && isDeepFrozen(NEUTRAL_HEAD_PROFILE) && Object.isFrozen(ONBOARD_STYLE_MODES));
    assert.ok(Object.values(NEUTRAL_HEAD_PROFILE).every(gain => gain === 1));
    for (const mode of ONBOARD_STYLE_MODES) {
        const style = ONBOARD_STYLES[mode];
        assert.deepEqual(Object.keys(style.head), Object.keys(NEUTRAL_HEAD_PROFILE), `${mode}: the head profile has every gain`);
        assert.ok(HALO_COLUMN_MODES.includes(style.haloColumn), `${mode}: a real halo mode`);
        assert.ok(style.exposure === 'camera' || style.exposure === 'eye');
        assert.ok(CAMERA_PROFILES[style.cameraProfile], `${mode}: ${style.cameraProfile} is a cameraModel profile`);
        assert.ok(style.visor > 0 && style.visor <= 1 && style.rigBlend > 0 && style.rigBlend < 1 && style.kick > 0);
    }
    // Camera-modes spec §0, verbatim, plus the brow (X8/D12).
    const { broadcast, pilot } = ONBOARD_STYLES;
    assert.deepEqual([broadcast.haloColumn, broadcast.rigBlend, broadcast.kick, broadcast.exposure, broadcast.visor, broadcast.brow], ['shown', 0.18, 1.25, 'camera', 0.67, 0.2]);
    assert.deepEqual([pilot.haloColumn, pilot.rigBlend, pilot.kick, pilot.exposure, pilot.visor, pilot.brow], ['ghost', 0.30, 0.7, 'eye', 0.45, 0]);
    assert.deepEqual({ ...broadcast.head }, { gMove: 1, gTilt: 1, buzzMove: 1.3, buzzTilt: 1.3, windMove: 1.25, windTilt: 1.25, wallow: 1.1 });
    assert.deepEqual({ ...pilot.head }, { gMove: 1, gTilt: 0.5, buzzMove: 0.85, buzzTilt: 0.35, windMove: 0.8, windTilt: 0.4, wallow: 0.8 });
    assert.deepEqual({ ...broadcast.post }, {
        variant: 'broadcast', defocus: false, dirt: 0.25, bloomDay: 1.35, bloomNight: 1.15, shutterDay: 1 / 400, shutterDark: 1 / 100, jello: true, flare: true,
    });
    assert.deepEqual({ ...pilot.post }, {
        variant: 'onboard', defocus: true, dirt: 0.15, bloomDay: 1, bloomNight: 1, shutterDay: 0, shutterDark: 0, jello: false, flare: false,
    });
    assert.equal(broadcast.cameraProfile, 'onboard-broadcast');
    assert.equal(pilot.cameraProfile, 'onboard-pilot');
    // Owner D7: phones and reduced motion get the pilot view.
    assert.equal(defaultOnboardStyle(false, false), 'broadcast');
    assert.equal(defaultOnboardStyle(true, false), 'pilot');
    assert.equal(defaultOnboardStyle(false, true), 'pilot');
    assert.equal(defaultOnboardStyle(true, true), 'pilot');
    assert.equal(defaultOnboardStyle(1, 'yes'), 'broadcast', 'only a real true switches');
    assert.ok(isOnboardStyle('pilot') && isOnboardStyle('broadcast') && !isOnboardStyle('tv') && !isOnboardStyle(null));
    assert.equal(effectiveOnboardStyle(null, false, false), 'broadcast', 'null follows the device');
    assert.equal(effectiveOnboardStyle(null, true, false), 'pilot');
    assert.equal(effectiveOnboardStyle('broadcast', true, true), 'broadcast', 'a chosen style beats the device');
    assert.equal(effectiveOnboardStyle('tv', false, true), 'pilot', 'garbage falls back to the device default');
    // Index.vue imports it: it must not pull three.js (or the camera) into the page chunk.
    assert.ok(!/^\s*import\s/m.test(source('onboardStyle.js')), 'onboardStyle.js imports nothing');
    // The styles' FOVs are CHASE_TUNING literals (plan §4.3, §4.7; L1).
    const { onboardFovMin, onboardFovH, onboardFovPilot, onboardFovMax } = CHASE_TUNING;
    assert.deepEqual([onboardFovMin, onboardFovH, onboardFovPilot, onboardFovMax], [70, 75, 90, 105], 'D17: broadcast 75°, pilot 90°, slider 70..105');
}

// ── visorTimeline.js ───────────────────────────────────────────────────────
{
    const table = [TEAR_OFF.release, TEAR_OFF.reach, TEAR_OFF.grab, TEAR_OFF.pull, TEAR_OFF.return, TEAR_OFF.peelEnd, TEAR_OFF.tuck, TEAR_OFF.regrip, TEAR_OFF.total];
    assert.deepEqual(table, [0, 0.14, 0.34, 0.44, 0.56, 0.60, 0.76, 0.88, 1.12], 'visor spec F4 phase table');
    assert.equal(TEAR_OFF.peelStart, TEAR_OFF.pull, 'PEEL_START and TUG fire as the pull starts');
    assert.ok(TEAR_OFF.tossRelease > TEAR_OFF.return && TEAR_OFF.tossRelease < TEAR_OFF.tuck, 'a toss lets go during the return');
    assert.ok(TEAR_OFF.abortRegrip > 0 && TEAR_OFF.lateAbortRegrip > 0);
    assert.ok(Object.isFrozen(TEAR_OFF) && isDeepFrozen(TEAR_OFF_PHASES));
    assert.equal(TEAR_OFF_PHASES[0].start, 0);
    assert.equal(TEAR_OFF_PHASES[TEAR_OFF_PHASES.length - 1].end, TEAR_OFF.total);
    for (let i = 1; i < TEAR_OFF_PHASES.length; i++) {
        assert.equal(TEAR_OFF_PHASES[i].start, TEAR_OFF_PHASES[i - 1].end, `${TEAR_OFF_PHASES[i].name} follows ${TEAR_OFF_PHASES[i - 1].name}`);
        assert.ok(TEAR_OFF_PHASES[i].end > TEAR_OFF_PHASES[i].start);
    }
    for (const [t, name] of [[0, 'release'], [0.139, 'release'], [0.14, 'reach'], [0.28, 'reach'], [0.4, 'grab'], [0.44, 'pull'], [0.6, 'return'], [0.8, 'tuck'], [1.1, 'regrip']]) {
        assert.equal(TEAR_OFF_PHASES[tearOffPhase(t)].name, name, `t ${t}: ${name}`);
    }
    for (const t of [-0.01, TEAR_OFF.total, 5, NaN, undefined]) assert.equal(tearOffPhase(t), -1, `t ${t}: outside the gesture`);
    assert.equal(TEAR_OFF_HAND, 'left');
    assert.equal(TEAR_OFF_STACK, 6);
    assert.equal(TEAR_OFF_EXIT, 'tuck', 'owner D11: the film is tucked');
    const gesture = createGesture();
    assert.deepEqual(gesture, { active: false, t: 0, aborting: false, abortT: 0, exit: 'tuck', filmDirt: 0, hand: 'left' });
    assert.notEqual(createGesture(), gesture, 'a fresh gesture per call');
    assert.ok(!Object.isFrozen(gesture), 'the visor writes it');
    assert.ok(!/^\s*import\s/m.test(source('visorTimeline.js')), 'visorTimeline.js imports nothing');
}

// ── carDescriptors.js ──────────────────────────────────────────────────────
{
    // No three.js: only the two leaf framing modules. One profile: the P26
    // car or the procedural stand-in; nothing of car.glb is left (plan W4-2, §6).
    const text = source('carDescriptors.js');
    const imports = [...text.matchAll(/^import .* from '([^']+)';$/gm)].map(match => match[1]);
    assert.deepEqual(imports, ['./cockpitFraming.js', './haloOccluders.js'], 'carDescriptors.js imports only leaf constants');
    assert.equal(DESCRIPTOR_CONTRACT, 1);
    assert.deepEqual([...WHEEL_KEYS], ['fl', 'fr', 'rl', 'rr']);
    assert.deepEqual([...DESCRIPTOR_SOURCES], ['procedural', 'padok'], 'the P26 car or the procedural stand-in');
    for (const name of ['legacyDescriptors', 'proceduralLamps', 'LEGACY_GLB_LAMPS', 'LEGACY_GLB_EXHAUST', 'LEGACY_GLB_BOUNDS', 'LEGACY_COOLING_POINT', 'LEGACY_LODS']) {
        assert.ok(!(name in carDescriptorsModule), `carDescriptors.js no longer exports ${name}`);
    }
    assert.ok(!/legacy-glb|car\.glb|LEGACY_/.test(text), 'no car.glb source, table or wording');
    // F-1: a spread of a frozen table is a generic (PACKED_ELEMENTS) array, which turns every Matrix4 generic once
    // three's Vector3.fromArray has seen it; car-life-selftest checks the element kinds in V8 itself.
    assert.ok(!/\[\.\.\./.test(text), 'carDescriptors.js spreads no array: every vector is a fresh literal');
    assert.ok(!/HAZE_LOCAL|car\.glb/.test(source('carEffects.js')), 'carEffects reads the exhaust and the haze from the descriptors (every rig carries them)');

    // The drift guard against the shipped „Падок P26" (carContract.generated.js = the GLB's extras.padok).
    const C = PADOK_CAR_CONTRACT;
    assert.deepEqual({ rain: LAMP_ID.RAIN, endplate: [LAMP_ID.ENDPLATE_LEFT, LAMP_ID.ENDPLATE_RIGHT], mirror: [LAMP_ID.MIRROR_LEFT, LAMP_ID.MIRROR_RIGHT] },
        { rain: C.lights.rain.id, endplate: [...C.lights.endplate.ids], mirror: [...C.lights.mirror.ids] }, 'LAMP_ID = extras.lights');
    const contractLods = plainLods(C.lods);
    assert.deepEqual(plainLods(PADOK_LODS_DEFAULT), contractLods, 'PADOK_LODS_DEFAULT = extras.lods (phoneSubject included, E26)');
    assert.deepEqual(contractLods.phoneSubject, [15, 60], 'E26: the phone TV subject is LOD0 under 15 m');
    assert.equal(LOD_REF_FOV_V, C.lods.refFovV);

    const p26 = padokDescriptors(C, P26_LAMP_ENTRIES, { bounds: P26_BOUNDS });
    assert.deepEqual(validateDescriptors(p26), [], 'the P26 descriptors are valid');
    assert.equal(p26.source, 'padok');
    for (const key of WHEEL_KEYS) {
        const wheel = C.wheels[key];
        assert.deepEqual(p26.wheels[key], { hub: [...wheel.hub], radius: wheel.radius, width: wheel.width, tread: wheel.tread, rimRadius: wheel.rimRadius }, `wheels.${key} = extras.wheels.${key}`);
    }
    assert.deepEqual(p26.lamps.map(({ kind, id, side }) => [kind, id, side]),
        [['rain', LAMP_ID.RAIN, 0], ['endplate', 2, 1], ['endplate', 3, -1], ['mirror', LAMP_ID.MIRROR_LEFT, 1], ['mirror', LAMP_ID.MIRROR_RIGHT, -1]],
        'RIS on the centreline (the measured 0.01 mm off x 0 is quantization), endplates and amber mirror lights L / R');
    assert.deepEqual(p26.lamps.map(entry => entry.axis), [[0, 0, -1], [0, 0, -1], [0, 0, -1], [1, 0, 0], [-1, 0, 0]], 'rear lenses face back, amber faces outboard');
    assert.deepEqual(p26.lamps[4].halfSize, [...P26_LAMP_HALF_SIZES[5]], 'a measured half size wins');
    assert.deepEqual(p26.lamps[0].halfSize, [...LAMP_HALF_SIZE.rain], 'a bare centroid takes the kind\'s lit area');
    assert.deepEqual(p26.exhaust.position, [...C.anchors.exhaust.pos], 'exhaust = anchors.exhaust.pos');
    const dir = C.anchors.exhaust.dir;
    const dirLength = Math.hypot(dir[0], dir[1], dir[2]);
    p26.exhaust.direction.forEach((value, index) => assert.ok(close(value, dir[index] / dirLength), 'the exhaust direction is anchors.exhaust.dir, normalised'));
    p26.hazePoint.forEach((value, index) => assert.ok(close(value, p26.exhaust.position[index] + HAZE_OFFSET.along * p26.exhaust.direction[index] + (index === 1 ? HAZE_OFFSET.up : 0)), 'the haze point follows the anchor'));
    assert.deepEqual(p26.coolingPoint, [...C.anchors.cooling.pos], 'E29: the cooling plume starts at anchors.cooling.pos');
    assert.deepEqual(p26.eye.design, [...C.eye.design]);
    assert.deepEqual(p26.halo.helmet, { anchor: [...C.eye.helmetAnchor], radii: [...C.eye.helmetRadii], eyeOffset: [...C.eye.designEyeOffset] }, 'helmet = extras.eye');
    assert.deepEqual(p26.halo.tubes, { full: C.halo.tubes.full.map(plainPiece), low: C.halo.tubes.low.map(plainPiece) }, 'halo = extras.halo.tubes (7 / 4 pieces)');
    const lower = C.halo.tubes.full.find(piece => piece.name === 'pillarLower');
    const upper = C.halo.tubes.full.find(piece => piece.name === 'pillarUpper');
    assert.deepEqual(p26.haloPillar, {
        foot: [...(lower.a[1] <= lower.b[1] ? lower.a : lower.b)],
        top: [...(upper.a[1] >= upper.b[1] ? upper.a : upper.b)],
        radius: lower.radius + Math.abs(lower.across[0]),
    }, 'the pillar from pillarLower / pillarUpper');
    assert.deepEqual(p26.bounds, { min: [...P26_BOUNDS.min], max: [...P26_BOUNDS.max] }, 'the measured LOD0 bounds');
    assert.deepEqual(p26.lods, contractLods, 'lods = extras.lods');
    assert.equal(p26.tyreMaterials, null, 'car.js fills the runtime handles');
    p26.wheels.fl.hub[0] = 9;
    p26.lamps[0].halfSize[0] = 9;
    assert.equal(C.wheels.fl.hub[0], 0.6538, 'descriptors are copies: a consumer cannot edit the contract');
    assert.equal(LAMP_HALF_SIZE.rain[0], 0.03, 'nor the lamp tables');

    // The procedural stand-in: its own wheels, lamps, exhaust, box and cooling point, one LOD level; the eye and
    // halo are the boot values (cockpitFraming / haloOccluders).
    const procedural = proceduralDescriptors({ axles: CAR_AXLES_DEFAULT, tyreWidth: { front: 0.3, rear: 0.42 } });
    assert.deepEqual(validateDescriptors(procedural), [], 'the procedural descriptors are valid');
    assert.equal(procedural.source, 'procedural');
    assert.deepEqual(procedural.wheels.fl.hub, [CAR_AXLES_DEFAULT.front.x, CAR_AXLES_DEFAULT.front.y, CAR_AXLES_DEFAULT.front.z], 'fl is the driver\'s left: +X');
    assert.deepEqual(procedural.wheels.rr.hub, [-CAR_AXLES_DEFAULT.rear.x, CAR_AXLES_DEFAULT.rear.y, CAR_AXLES_DEFAULT.rear.z]);
    assert.ok(close(procedural.wheels.fr.tread, TREAD_RATIO * 0.3) && close(procedural.wheels.rl.rimRadius, RIM_RADIUS_RATIO * CAR_AXLES_DEFAULT.rear.radius));
    assert.deepEqual(procedural.lamps.map(entry => entry.position), PROCEDURAL_LAMPS.map(entry => [...entry.position]));
    assert.ok(procedural.lamps.every(entry => entry.kind !== 'mirror'), 'no amber on the stand-in');
    assert.ok(close(procedural.hazePoint[2], CAR_AXLES_DEFAULT.rear.z - 0.6 - HAZE_OFFSET.along), 'the stand-in exhaust sits behind its rear axle');
    assert.deepEqual(procedural.coolingPoint, [...PROCEDURAL_COOLING_POINT]);
    assert.deepEqual(procedural.bounds, { min: [...PROCEDURAL_BOUNDS.min], max: [...PROCEDURAL_BOUNDS.max] });
    assert.deepEqual(procedural.lods, plainLods(SINGLE_LOD), 'one level');
    assert.deepEqual(procedural.eye.design, xyz(DESIGN_EYE_BODY), 'the boot design eye');
    assert.deepEqual(procedural.halo.tubes, { full: HALO_TUBES.full.map(plainPiece), low: HALO_TUBES.low.map(plainPiece) }, 'the boot halo tubes');
    assert.deepEqual(procedural.halo.helmet, { anchor: xyz(HELMET_OCCLUDER.centre), radii: xyz(HELMET_OCCLUDER.radii), eyeOffset: xyz(DESIGN_EYE_OFFSET) }, 'the boot helmet');
    assert.deepEqual(procedural.haloPillar, pillarFromTubes(HALO_TUBES.full));
    procedural.lamps[0].position[0] = 9;
    assert.equal(PROCEDURAL_LAMPS[0].position[0], 0, 'descriptors are copies: a consumer cannot edit the tables');

    // The boot values are the P26 car's (cockpitFraming / haloOccluders read carBoot.generated.js): the stand-in
    // shares the P26 eye, helmet and halo, which the camera-space cockpit is fitted to.
    const near = (actual, expected, what) => actual.forEach((value, index) => assert.ok(close(value, expected[index], 1e-9), `${what}[${index}] ${value} vs ${expected[index]}`));
    near(procedural.eye.design, C.eye.design, 'boot eye = extras.eye.design');
    near(procedural.halo.helmet.anchor, C.eye.helmetAnchor, 'boot helmet centre = extras.eye.helmetAnchor');
    near(procedural.halo.helmet.radii, C.eye.helmetRadii, 'boot helmet radii = extras.eye.helmetRadii');
    near(procedural.halo.helmet.eyeOffset, C.eye.designEyeOffset, 'boot DESIGN_EYE_OFFSET = extras.eye.designEyeOffset');
    assert.deepEqual(procedural.halo.tubes, p26.halo.tubes, 'boot HALO_TUBES = extras.halo.tubes');

    // Inputs padokDescriptors accepts, and what it leaves to the validator.
    const asMap = new Map(Object.entries(P26_LAMP_ENTRIES).map(([id, entry]) => [Number(id), entry]));
    assert.deepEqual(padokDescriptors(C, asMap, { bounds: P26_BOUNDS }), padokDescriptors(C, P26_LAMP_ENTRIES, { bounds: P26_BOUNDS }), 'a Map of centroids reads the same');
    const typed = padokDescriptors(C, { ...P26_LAMP_ENTRIES, 2: Float32Array.from(P26_LAMP_CENTROIDS[2]) }, { bounds: P26_BOUNDS });
    assert.ok(Array.isArray(typed.lamps[1].position) && close(typed.lamps[1].position[1], Math.fround(P26_LAMP_CENTROIDS[2][1])), 'a typed-array centroid becomes a plain array');
    assert.equal(padokDescriptors({ ...C, contract: 2 }), null, 'another contract: no descriptors (the loader resolves no template, W4-2)');
    assert.equal(padokDescriptors(undefined), null);
    assert.ok(validateDescriptors(padokDescriptors(C, {})).some(problem => /no rain light/.test(problem)), 'missing lamps are reported, not invented');
    const { phoneSubject: _subject, ...preE26 } = C.lods;
    assert.deepEqual(padokDescriptors({ ...C, lods: preE26 }, P26_LAMP_ENTRIES).lods.phoneSubject, [...C.lods.phone], 'an export before E26 frames its TV subject on the phone table');
    assert.deepEqual(padokDescriptors({ ...C, lods: undefined }, P26_LAMP_ENTRIES).lods, plainLods(PADOK_LODS_DEFAULT), 'no lods: PADOK_LODS_DEFAULT');
    assert.equal(pillarFromTubes([]), null);
    const lowPillar = C.halo.tubes.low.find(piece => piece.name === 'pillar');
    assert.deepEqual(pillarFromTubes(C.halo.tubes.low).foot, [...(lowPillar.a[1] <= lowPillar.b[1] ? lowPillar.a : lowPillar.b)], 'the low set\'s single pillar piece works');

    // validateDescriptors reports what it should.
    const broken = mutate => {
        const d = clone(p26);
        mutate(d);
        return validateDescriptors(d);
    };
    const reports = (problems, pattern, what) => assert.ok(problems.some(problem => pattern.test(problem)), `${what}: ${JSON.stringify(problems)}`);
    reports(broken(d => { delete d.wheels.rr; }), /wheels\.rr: missing/, 'a missing wheel');
    reports(broken(d => { d.wheels.fl.hub[0] = -0.7; }), /wheels\.fl: hub x .* wrong side/, 'a wheel on the wrong side');
    reports(broken(d => { d.wheels.fl.rimRadius = 0.5; }), /rim at or beyond/, 'a rim outside its tyre');
    reports(broken(d => { d.lamps[1].axis = [0, 0, -2]; }), /axis is not a unit vector/, 'a scaled lamp axis');
    reports(broken(d => { d.lamps.splice(2, 1); }), /fewer than two endplate/, 'a missing endplate');
    reports(broken(d => { d.lamps[1].side = -1; }), /side -1 does not match/, 'a lamp on the wrong side');
    reports(broken(d => { d.hazePoint[2] -= 0.01; }), /hazePoint: does not follow/, 'a stray haze point');
    reports(broken(d => { d.haloPillar.top[1] = 0.1; }), /top is not above the foot/, 'an upside-down pillar');
    reports(broken(d => { d.eye.design = [0, NaN, 0]; }), /eye\.design/, 'a broken eye');
    reports(broken(d => { d.source = 'legacy-glb'; }), /source: unknown/, 'the retired car.glb source');
    reports(broken(d => { d.lods.phoneSubject = [60, 15]; }), /lods\.phoneSubject: not ascending/, 'a descending phone subject table');
    reports(broken(d => { delete d.lods.phoneSubject; }), /lods\.phoneSubject: not ascending/, 'a missing phone subject table');
    assert.deepEqual(validateDescriptors(null), ['descriptors: not an object']);
}

console.log('Living contracts: PDK-26 layout (drift-free, validator), cockpit events and action outputs, onboard styles (D7, D17), tear-off timeline, car descriptors (P26 contract drift guard, the procedural stand-in on the boot values) — OK.');
