/**
 * Step 7 W5.2 and W5.7: the desktop room split. roomStatic.js stays in the
 * Game chunk with what phones and a desktop without its room run;
 * roomDesktop.js is the lazy room (the composer with its passes and their
 * per-frame feed, the CSM runtime, the lightweight AA and the photographed
 * sky with its decoded-HDRI cache). CPU only, no browser.
 *
 *   node scripts/game/room-split-selftest.mjs [--build=<dir>] [--base-build=<dir>] [--base=<dir>] [--print-pins]
 *
 * --build (or GAME_BUILD_DIR): the manifest checks on a client build (the
 *   room is one lazy chunk of the Game chunk; phones get no new import);
 *   --base-build adds the comparison with a build from before the split.
 * --base: a folder with the four modules as they were before the split
 *   (postfx.js, csm.js, lightweightAa.js, nightLights.js); their exports and
 *   shader strings are compared file by file. --print-pins prints the pinned
 *   tables below as computed from --base.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as THREE from 'three';
import { parseAst } from 'rollup/parseAst';

import { staticStrings, taggedSegments } from './glsl-comment-strip.mjs';
import * as csm from '../../resources/js/game/csm.js';
import * as postfx from '../../resources/js/game/postfx.js';
import { weatherGrade } from '../../resources/js/game/atmosphere.js';
import { CHASE_TUNING } from '../../resources/js/game/camera.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { HELMET_APERTURE, createLensExposure } from '../../resources/js/game/lensFlare.js';
import { createOnboardPostView } from '../../resources/js/game/onboardPostView.js';
import { resolveRenderTier } from '../../resources/js/game/renderTier.js';
import * as roomStatic from '../../resources/js/game/roomStatic.js';
import * as room from '../../resources/js/game/roomDesktop.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GAME_DIR = join(ROOT, 'resources', 'js', 'game');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

const options = { build: process.env.GAME_BUILD_DIR ?? null, baseBuild: null, base: null, printPins: false };
for (const arg of process.argv.slice(2)) {
    const match = /^--(build|base-build|base|print-pins)(?:=(.+))?$/.exec(arg);
    assert.ok(match, `unknown argument ${arg}`);
    const key = match[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    options[key] = match[2] === undefined ? true : resolve(match[2]);
}

let checks = 0;
async function check(name, test) {
    await test();
    checks++;
    console.log(`✓ ${name}`);
}

/** The four modules the room took over (W5 base, 21.12.2026). */
const OWNED = ['postfx.js', 'csm.js', 'lightweightAa.js', 'nightLights.js'];
/** Every module of the split; roomStatic.js and roomDesktop.js are new. */
const ROOM_MODULES = [...OWNED, 'roomStatic.js', 'roomDesktop.js'];

// ── Pins (the W5 base of 21.12.2026, printed with --base --print-pins) ──

/**
 * Every export of the four modules before the split, with its arity for a
 * function or class (`fn.length`), -1 for a value and 'reexport' for one
 * the module re-exported then. All stay importable from the same file with
 * the same arity: a re-export counts.
 */
const BASE_EXPORTS = {
    'postfx.js': {
        bindGradeInputs: 1, bloomTextureOf: 1, chassisVelocity: 3, compileGradePrograms: 2, createGradePass: 0,
        createLensGhostPass: 1, createOnboardCarMask: 0, DEFOCUS_FLOOR_ANGLE: -1, DEFOCUS_FLOOR_ANGLE_MASK: -1,
        DEFOCUS_MAX_PX: -1, FAR_SPRITE_DEPTH_GAP: -1, FLARE: -1, GRADE_DEFAULTS: -1, GRADE_ONBOARD: -1,
        GRADE_SHADER: -1, gradeFor: 1, HAZE_AHEAD: -1, HAZE_SLOTS: -1, LENS_COST: -1, LENS_SOURCE: -1,
        ONBOARD_CAR_BOX: -1, ONBOARD_CAR_MASK: -1, ONBOARD_UNMASKED_SPEED: -1, preserveSceneAlpha: 1,
        PROGRAM_SETTLE_MS: -1, RIGID_MAX: -1, RIGID_REACH: -1, RIVAL_HAZE: -1, setGrade: 1, setGradeFlickerSafe: 2,
        SHUTTER: -1, SPARK_RIGID_ALPHA: -1, SPRAY_GLOWS: -1, SPRAY_TAU_SAMPLES: -1, SPRAY_VEIL: -1, SUN_METER: -1,
        sunOnScreen: 3, updateGradeView: 2, VISOR_DIRT_SIZE: 'reexport', VISOR_GRADE: -1, VISOR_TINT_GOLD: -1,
        VISOR_TINT_SMOKE: -1, visorDirtData: 'reexport', visorDirtSplats: 'reexport', WATER_TEXTURE: -1,
        WATER_UPLOAD: -1, waterTextureWidth: 1, writeOnboardGrade: 1,
    },
    'csm.js': {
        CASCADE_BIAS: -1, cascadeBiasFor: 2, createCascadedShadows: 0, createRacingCsmFragment: 0,
        createRacingCsmPars: 0, CSM_SEAM_LINEAR: -1, csmSeamMargin: 1, RACING_CSM_DEFAULT: -1, RACING_CSM_SPLITS: -1,
        RacingCSM: 0,
    },
    'lightweightAa.js': {
        createLightweightAa: 1,
    },
    'nightLights.js': {
        applyNightSheen: 1, createNightLights: 4, isNightCircuit: 1, NIGHT_SHEEN: -1,
    },
};

/**
 * Shader text of the room's modules: count and digest of the sorted SHA-1s (see shaderStrings). The text from before the split, and since
 * step 7 W7 the clamp on the drop blur (postfx.js lensDefocusLod); with the real wood the six pieces of its finer
 * speed blur (postfx.js fineSpeedBlur; the grade's own text is untouched). After a change on purpose: --print-pins --base=resources/js/game.
 */
const SHADER_PIN = { count: 101, digest: '60a293204703f5a30ad4ad4a314ec77683d33421' };

// ── Source helpers ──────────────────────────────────────────────────────

const sha1 = (text) => createHash('sha1').update(text, 'utf8').digest('hex');

/** Block comments and whole-line comments out: prose names modules and functions too. */
const withoutComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');

/** `fn.length` of a declared function: the parameters before the first default or rest. */
function arityOf(params) {
    const first = params.findIndex((param) => param.type === 'AssignmentPattern' || param.type === 'RestElement');
    return first === -1 ? params.length : first;
}

/**
 * Export name → arity (functions and classes; a class takes its
 * constructor's) or -1 (values), read from the source; a re-export from
 * another module is marked 'reexport' (its arity is checked on the live
 * module instead).
 *
 * @param {string} code
 * @returns {Map<string, number|'reexport'>}
 */
function exportSignatures(code) {
    const exports = new Map();
    const declared = new Map();
    const ast = parseAst(code);
    for (const node of ast.body) {
        const declaration = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
        if (declaration?.type === 'FunctionDeclaration') {
            declared.set(declaration.id.name, arityOf(declaration.params));
        } else if (declaration?.type === 'ClassDeclaration') {
            const constructor = declaration.body.body.find((member) => member.kind === 'constructor');
            declared.set(declaration.id.name, constructor ? arityOf(constructor.value.params) : 0);
        } else if (declaration?.type === 'VariableDeclaration') {
            for (const variable of declaration.declarations) {
                if (variable.id.type === 'Identifier') {
                    const init = variable.init;
                    const fn = init && (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression');
                    declared.set(variable.id.name, fn ? arityOf(init.params) : -1);
                }
            }
        } else if (declaration?.type === 'ImportDeclaration') {
            for (const specifier of declaration.specifiers) {
                declared.set(specifier.local.name, 'import');
            }
        }
    }
    for (const node of ast.body) {
        if (node.type !== 'ExportNamedDeclaration') {
            assert.notEqual(node.type, 'ExportAllDeclaration', 'export * is not expected in the room modules');
            continue;
        }
        if (node.declaration) {
            const ids = node.declaration.type === 'VariableDeclaration'
                ? node.declaration.declarations.map((variable) => variable.id.name)
                : [node.declaration.id.name];
            for (const id of ids) {
                exports.set(id, declared.get(id));
            }
        }
        for (const specifier of node.specifiers) {
            const local = specifier.local.name ?? specifier.local.value;
            const exported = specifier.exported.name ?? specifier.exported.value;
            const known = declared.get(local);
            exports.set(exported, node.source || known === 'import' || known === undefined ? 'reexport' : known);
        }
    }
    return exports;
}

/**
 * The module's static import specifiers (side-effect imports included).
 *
 * @param {string} code
 * @returns {string[]}
 */
function staticImports(code) {
    return parseAst(code).body
        .filter((node) => node.type === 'ImportDeclaration'
            || ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source))
        .map((node) => node.source.value);
}

/**
 * The module's `import()` specifiers, from the AST (comments and JSDoc types
 * name modules too); null for a computed one.
 *
 * @param {string} code
 * @returns {Array<string|null>}
 */
function dynamicImports(code) {
    const found = [];
    const visit = (node) => {
        if (node === null || typeof node !== 'object') {
            return;
        }
        if (Array.isArray(node)) {
            node.forEach(visit);
            return;
        }
        if (node.type === 'ImportExpression') {
            found.push(node.source.type === 'Literal' ? node.source.value : null);
        }
        for (const key of Object.keys(node)) {
            if (key !== 'type' && typeof node[key] === 'object') {
                visit(node[key]);
            }
        }
    };
    visit(parseAst(code));
    return found;
}

/**
 * Shader text of a module: every segment of a `/* glsl *\/` literal, every
 * GLSL line a module assembles (push/join/concatenation, glsl-comment-strip
 * staticStrings) and every other static string that reads as GLSL (a
 * directive, gl_*, a declaration, or a statement ending in `;`, `{` or `}`,
 * as the patch anchors csm.js and nightLights.js replace in three's chunks).
 *
 * @param {string} code
 * @returns {string[]}
 */
const GLSL_LIKE = /\bgl_\w|#\s*(?:include|define|undef|ifdef|ifndef|if|elif|else|endif)\b|\bvoid\s+main\b|\b(?:uniform|varying|attribute|in|out)\s+(?:highp\s+|mediump\s+|lowp\s+)?(?:float|int|bool|vec[234]|mat[234]|sampler2D|samplerCube)\b|\b(?:float|int|vec[234]|mat[34])\s+\w+\s*[=;(,)]|\btexture(?:2D|Cube)?\s*\(|[;{}]\s*$/m;
function shaderStrings(code) {
    return [
        ...taggedSegments(code),
        ...staticStrings(code).filter((string) => string.line || GLSL_LIKE.test(string.value)).map((string) => string.value),
    ];
}

const digestOf = (strings) => sha1(strings.map(sha1).sort().join('\n'));

// ── Pin generation (--print-pins) ────────────────────────────────────────

if (options.printPins) {
    assert.ok(options.base, '--print-pins needs --base=<dir> with the four base modules');
    const exportsPin = {};
    const shader = [];
    for (const file of OWNED) {
        const code = readFileSync(join(options.base, file), 'utf8');
        exportsPin[file] = Object.fromEntries([...exportSignatures(code)].sort(([a], [b]) => a.localeCompare(b)));
        shader.push(...shaderStrings(code));
    }
    console.log(`BASE_EXPORTS = ${JSON.stringify(exportsPin)}`);
    console.log(`SHADER_PIN = ${JSON.stringify({ count: shader.length, digest: digestOf(shader) })}`);
    process.exit(0);
}

// ── (a) Exports ──────────────────────────────────────────────────────────

const ROOM_STATIC_EXPORTS = [
    'PassBase', 'ROOM_FALLBACK_DETAIL', 'ROOM_TIMEOUT_MS', 'chassisVelocity', 'clampRoomFallbackQuality',
    'createCascadedShadows', 'createInertShadowController', 'createRoomLoader', 'createVisorDirtTexture',
    'loadRoomDesktop', 'normalizeShadowQuality', 'roomDesktopOutcome', 'setGradeFlickerSafe', 'startRoomDesktop',
];
const ROOM_DESKTOP_EXPORTS = [
    'EffectComposer', 'compileGradePrograms', 'createCascadedShadows', 'createDesktopComposer', 'createHdriCache',
    'createLightweightAa', 'installUltraGtao', 'loadHdri', 'setWeatherGrade', 'setupHdri', 'syncClouds', 'updatePostFx',
];
/** roomDesktop.js's static imports: the room's whole boundary (presentation code only, no sim module). */
const ROOM_DESKTOP_IMPORTS = [
    './atmosphere.js', './camera.js', './csm.js', './haloOccluders.js', './lensFlare.js', './lightweightAa.js',
    './onboardPostView.js', './postfx.js', './roomStatic.js', './tvShutter.js', 'three',
    'three/addons/loaders/HDRLoader.js', 'three/addons/postprocessing/EffectComposer.js',
    'three/addons/postprocessing/OutputPass.js', 'three/addons/postprocessing/RenderPass.js',
    'three/addons/postprocessing/UnrealBloomPass.js',
];

const LIVE = {
    'postfx.js': postfx,
    'csm.js': csm,
    'lightweightAa.js': await import(pathToFileURL(join(GAME_DIR, 'lightweightAa.js')).href),
    'nightLights.js': await import(pathToFileURL(join(GAME_DIR, 'nightLights.js')).href),
};

await check('(a) roomStatic.js and roomDesktop.js export exactly their sets', () => {
    assert.deepEqual(Object.keys(roomStatic).sort(), [...ROOM_STATIC_EXPORTS].sort());
    assert.deepEqual(Object.keys(room).sort(), [...ROOM_DESKTOP_EXPORTS].sort());
});

await check('(a) the four modules keep every export they had before the split: same name, same arity (a re-export counts)', () => {
    assert.ok(BASE_EXPORTS['postfx.js'], 'BASE_EXPORTS is not pinned (run with --base=<dir> --print-pins)');
    for (const file of OWNED) {
        const live = LIVE[file];
        for (const [name, arity] of Object.entries(BASE_EXPORTS[file])) {
            assert.ok(name in live, `${file} no longer exports ${name}`);
            const value = live[name];
            if (arity === -1) {
                assert.notEqual(typeof value, 'function', `${file} ${name} was a value`);
            } else if (arity !== 'reexport') {
                assert.equal(typeof value, 'function', `${file} ${name} was a function or class`);
                assert.equal(value.length, arity, `${file} ${name}: arity ${value.length}, was ${arity}`);
            }
        }
    }
    if (options.base) {
        for (const file of OWNED) {
            const base = exportSignatures(readFileSync(join(options.base, file), 'utf8'));
            assert.deepEqual(Object.fromEntries([...base].sort(([a], [b]) => a.localeCompare(b))), BASE_EXPORTS[file],
                `${file}: the pinned exports differ from --base's`);
        }
    }
});

await check('(a) the room imports only its own modules, and exports the EffectComposer the Ultra chunk extends (the room stays its chunk\'s facade)', async () => {
    assert.deepEqual([...new Set(staticImports(read('resources/js/game/roomDesktop.js')))].sort(), ROOM_DESKTOP_IMPORTS);
    const { EffectComposer } = await import('three/addons/postprocessing/EffectComposer.js');
    const { PadokComposer } = await import(pathToFileURL(join(GAME_DIR, 'padokComposer.js')).href);
    assert.equal(room.EffectComposer, EffectComposer);
    assert.equal(Object.getPrototypeOf(PadokComposer), room.EffectComposer, 'padokComposer.js extends the room\'s EffectComposer');
});

await check('(a) csm.js keeps the two texts render-tier-selftest reads', () => {
    const source = read('resources/js/game/csm.js');
    assert.ok(source.includes('const QUALITY_PROFILES = Object.freeze({'));
    assert.ok(source.includes('function normalizeQualityName(quality)'));
});

// ── (b) What roomStatic.js pulls into the Game chunk ─────────────────────

await check('(b) roomStatic.js reaches none of the room\'s modules statically, except the Pass.js anchor', () => {
    const forbidden = (specifier) => /(?:^|\/)(?:postfx|csm|lightweightAa|roomDesktop)\.js$/.test(specifier)
        || /^three\/(?:addons|examples\/jsm)\/(?:loaders\/HDRLoader|csm\/|postprocessing\/)/.test(specifier);
    const seen = new Set();
    const queue = ['roomStatic.js'];
    while (queue.length > 0) {
        const file = queue.shift();
        if (seen.has(file)) {
            continue;
        }
        seen.add(file);
        for (const specifier of staticImports(readFileSync(join(GAME_DIR, file), 'utf8'))) {
            if (specifier === 'three/addons/postprocessing/Pass.js' && file === 'roomStatic.js') {
                continue;
            }
            assert.ok(!forbidden(specifier), `${file} imports ${specifier}: it would pull the room into the Game chunk`);
            if (specifier.startsWith('./')) {
                queue.push(specifier.slice(2));
            }
        }
    }
    assert.ok(seen.has('visorDirt.js'), 'the visorDirt.js anchor');
    const own = staticImports(read('resources/js/game/roomStatic.js'));
    assert.deepEqual(own.sort(), ['./visorDirt.js', 'three', 'three/addons/postprocessing/Pass.js']);
    assert.deepEqual(dynamicImports(read('resources/js/game/roomStatic.js')), ['./roomDesktop.js'],
        'the room is roomStatic.js\'s only dynamic import');
});

await check('(b) the anchors are used bindings, not pass-through re-exports (Rollup keeps only those in the Game chunk)', async () => {
    const pass = read('resources/js/game/postfx.js');
    assert.match(pass, /^import \{ PassBase as Pass, createVisorDirtTexture \} from '\.\/roomStatic\.js';$/m);
    assert.ok(!/from 'three\/addons\/postprocessing\/Pass\.js'/.test(pass), 'postfx.js takes Pass through the anchor');
    assert.equal(roomStatic.PassBase, (await import('three/addons/postprocessing/Pass.js')).Pass);
    assert.match(read('resources/js/game/roomStatic.js'), /^export const PassBase = Pass;$/m);
    assert.ok(postfx.createGradePass({ onboard: true }).dirtTexture?.name === 'padok-visor-dirt', 'the grade\'s dirt comes from roomStatic.js');
});

// ── (c) Shader text ──────────────────────────────────────────────────────

await check('(c) every GLSL literal and patch string of the room\'s modules is the one before the split (count and digest)', () => {
    assert.ok(SHADER_PIN.digest, 'SHADER_PIN is not pinned (run with --base=<dir> --print-pins)');
    const strings = ROOM_MODULES.flatMap((file) => shaderStrings(readFileSync(join(GAME_DIR, file), 'utf8')));
    assert.equal(strings.length, SHADER_PIN.count, 'shader strings: count');
    assert.equal(digestOf(strings), SHADER_PIN.digest, 'shader strings: a GLSL literal or patch anchor changed. W5.2 moves code only');
    if (options.base) {
        for (const file of OWNED) {
            const before = shaderStrings(readFileSync(join(options.base, file), 'utf8')).map(sha1).sort();
            const after = shaderStrings(readFileSync(join(GAME_DIR, file), 'utf8')).map(sha1).sort();
            assert.deepEqual(after, before, `${file}: its own shader strings changed`);
        }
        for (const file of ['roomStatic.js', 'roomDesktop.js']) {
            assert.deepEqual(shaderStrings(readFileSync(join(GAME_DIR, file), 'utf8')), [], `${file} holds no shader text`);
        }
    }
});

// ── (d) The inert controller ─────────────────────────────────────────────

const QUALITIES = [
    undefined, 'auto', 'low', 'medium', 'high', 'ultra', 'balanced', 'not-a-profile', 'ULTRA', false, null, 7,
    { csmQuality: 'medium' }, { preset: 'High' }, { shadows: 'low' }, { level: 'nope' }, {}, 'constructor', 'toString',
];
const describeQuality = (quality) => (typeof quality === 'object' && quality !== null ? JSON.stringify(quality) : String(quality));

function assertInert(controller, quality, label) {
    assert.ok(Object.isFrozen(controller), `${label}: frozen`);
    assert.deepEqual(Object.keys(controller), [
        'active', 'cascades', 'lights', 'primaryLight', 'quality', 'error', 'update', 'setQuality', 'relinked',
        'refreshMaterials', 'invalidate', 'describe', 'dispose',
    ], `${label}: keys`);
    assert.equal(controller.active, false);
    assert.equal(controller.cascades, 0);
    assert.ok(Array.isArray(controller.lights) && controller.lights.length === 0 && Object.isFrozen(controller.lights));
    assert.equal(controller.primaryLight, null);
    assert.equal(controller.error, null);
    assert.equal(controller.relinked, true);
    assert.equal(controller.setQuality('ultra'), controller, `${label}: setQuality is a no-op`);
    for (const method of ['update', 'refreshMaterials', 'invalidate', 'dispose']) {
        assert.equal(controller[method](), undefined, `${label}: ${method}`);
    }
    assert.deepEqual(controller.describe(), {
        racing: false, bias: 'legacy', stagger: false, cascades: 0, splits: [], maxFar: 0, mapSize: 0,
        mapSizes: [], boxes: [], texels: [], depthBias: [], depthBiasMetres: [], normalBias: [], sheetBiasMetres: [],
    });
    assert.equal(controller.quality, quality, `${label}: quality`);
}

await check('(d) the inert controller equals csm.js\'s lowPower controller for every quality, and the two normalizers agree', () => {
    for (const quality of QUALITIES) {
        const label = describeQuality(quality);
        const fromCsm = csm.createCascadedShadows({ lowPower: true, quality });
        const fromStatic = roomStatic.createCascadedShadows({ lowPower: true, quality });
        const withoutRoom = roomStatic.createCascadedShadows({ lowPower: false, room: null, quality });
        assertInert(fromCsm, fromCsm.quality, `csm ${label}`);
        assertInert(fromStatic, fromCsm.quality, `roomStatic lowPower ${label}`);
        assertInert(withoutRoom, fromCsm.quality, `roomStatic without a room ${label}`);
        // csm.js's default parameter: only undefined becomes 'auto'.
        assert.equal(roomStatic.normalizeShadowQuality(quality === undefined ? 'auto' : quality), fromCsm.quality, `normalizers: ${label}`);
    }
    // csm.js's own default is 'auto', like the dispatcher's.
    assert.equal(roomStatic.createCascadedShadows().quality, csm.createCascadedShadows({ lowPower: true }).quality);
    // The profile names: csm.js QUALITY_PROFILES, as render-tier-selftest reads them.
    const profiles = /const QUALITY_PROFILES = Object\.freeze\(\{([\s\S]*?)\n\}\);/.exec(read('resources/js/game/csm.js'))[1];
    for (const name of [...profiles.matchAll(/^\s{4}(\w+): Object\.freeze\(\{/gm)].map((m) => m[1])) {
        assert.equal(roomStatic.normalizeShadowQuality(name), name);
        assert.equal(roomStatic.normalizeShadowQuality(name.toUpperCase()), name);
    }
});

await check('(d) one inert implementation: csm.js imports it from roomStatic.js', () => {
    const source = read('resources/js/game/csm.js');
    assert.match(source, /^import \{ createInertShadowController \} from '\.\/roomStatic\.js';$/m);
    assert.match(source, /if \(lowPower\) \{\s*return createInertShadowController\(normalizeQualityName\(quality\)\);\s*\}/);
    assert.ok(!/function createInertController\(/.test(source));
});

// ── (e) The helpers phones run ──────────────────────────────────────────

await check('(e) postfx.js chassisVelocity and setGradeFlickerSafe are roomStatic.js\'s, with the same results', () => {
    assert.equal(postfx.chassisVelocity, roomStatic.chassisVelocity);
    assert.equal(postfx.setGradeFlickerSafe, roomStatic.setGradeFlickerSafe);
    const matrix = new THREE.Matrix4().compose(
        new THREE.Vector3(12, -3, 40),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0.08, 1.1, -0.05)),
        new THREE.Vector3(1.7, 1.7, 1.7),
    );
    const forward = new THREE.Vector3().setFromMatrixColumn(matrix, 2).normalize();
    const lateral = new THREE.Vector3().setFromMatrixColumn(matrix, 0).normalize();
    for (const [vForward, vLateral] of [[70, -4], [0, 0], [-3, 2.5], [88.5, undefined]]) {
        const target = new THREE.Vector3(9, 9, 9);
        const result = roomStatic.chassisVelocity(target, matrix, vForward, vLateral);
        const expected = forward.clone().multiplyScalar(vForward).addScaledVector(lateral, vLateral ?? 0);
        assert.equal(result, target, 'written in place');
        assert.ok(result.distanceTo(expected) < 1e-9, `${vForward}, ${vLateral}`);
    }
    const pass = {};
    roomStatic.setGradeFlickerSafe(pass, true);
    assert.equal(pass.flickerSafe, true);
    roomStatic.setGradeFlickerSafe(pass, 'yes');
    assert.equal(pass.flickerSafe, false, 'only true turns it on');
    roomStatic.setGradeFlickerSafe(null, true);
    roomStatic.setGradeFlickerSafe(undefined, true);
});

// ── (f) The loader and tier L without a room ─────────────────────────────

function fakeTimers() {
    const timers = new Map();
    let next = 1;
    return {
        setTimer: (callback, ms) => {
            const id = next++;
            timers.set(id, { callback, ms });
            return id;
        },
        clearTimer: (id) => timers.delete(id),
        fire() {
            for (const [id, { callback }] of [...timers]) {
                timers.delete(id);
                callback();
            }
        },
        get pending() {
            return timers.size;
        },
    };
}

const tick = () => new Promise((resolveTick) => setImmediate(resolveTick));

function loaderWith(importer, timers = fakeTimers()) {
    const warnings = [];
    const loader = roomStatic.createRoomLoader({
        importer,
        timeoutMs: 10000,
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
        warn: (message) => warnings.push(message),
    });
    return { loader, timers, warnings };
}

await check('(f) the settle never rejects: null with the room, \'load\' on a failed import, \'timeout\' after the timeout', async () => {
    const module = { name: 'room' };
    let calls = 0;
    const ok = loaderWith(() => {
        calls++;
        return Promise.resolve(module);
    });
    assert.deepEqual(ok.loader.outcome(), { room: null, fallback: 'pending' }, 'nothing started yet: pending (and it starts)');
    assert.equal(await ok.loader.start(), null);
    assert.equal(calls, 1, 'one import');
    assert.deepEqual(ok.loader.outcome(), { room: module, fallback: null });
    assert.equal(await ok.loader.start(), null, 'memoized');
    assert.equal(await ok.loader.load(), module);
    assert.equal(calls, 1, 'still one import');
    assert.equal(ok.timers.pending, 0, 'the timeout is cleared');
    assert.deepEqual(ok.warnings, []);

    const failure = new TypeError('Failed to fetch dynamically imported module');
    const failed = loaderWith(() => Promise.reject(failure));
    assert.equal(await failed.loader.start(), 'load');
    assert.deepEqual(failed.loader.outcome(), { room: null, fallback: 'load' });
    await assert.rejects(failed.loader.load(), failure, 'a failed import stays failed for the page');
    assert.equal(failed.warnings.length, 1, 'one warning');

    const thrown = loaderWith(() => {
        throw failure;
    });
    assert.equal(await thrown.loader.start(), 'load', 'an importer that throws counts as a failed import');

    let arrive;
    const late = loaderWith(() => new Promise((resolveImport) => {
        arrive = resolveImport;
    }));
    const settled = late.loader.start();
    await tick();
    assert.deepEqual(late.loader.outcome(), { room: null, fallback: 'pending' }, 'not awaited: pending');
    late.timers.fire();
    assert.equal(await settled, 'timeout');
    assert.deepEqual(late.loader.outcome(), { room: null, fallback: 'timeout' });
    arrive(module);
    await tick();
    assert.deepEqual(late.loader.outcome(), { room: module, fallback: null }, 'a late room serves the next Game');
    assert.equal(late.warnings.length, 1);
});

await check('(f) lowPower never imports the room; a desktop that finds no import started starts one', async () => {
    let calls = 0;
    const { loader } = loaderWith(() => {
        calls++;
        return Promise.resolve({});
    });
    assert.equal(await loader.start({ lowPower: true }), null, 'phones resolve at once');
    assert.deepEqual(loader.outcome({ lowPower: true }), { room: null, fallback: null });
    assert.equal(loader.status, 'skipped');
    assert.equal(calls, 0, 'no import on lowPower');
    assert.deepEqual(loader.outcome(), { room: null, fallback: 'pending' });
    assert.equal(calls, 1);
    await tick();
    assert.equal(loader.status, 'ready');
});

await check('(f) the page loader imports roomDesktop.js itself, once', async () => {
    const [first, second] = [roomStatic.loadRoomDesktop(), roomStatic.loadRoomDesktop()];
    assert.equal(first, second);
    assert.equal(await first, room, 'the room module');
    assert.equal(await roomStatic.startRoomDesktop(), null);
    assert.deepEqual(roomStatic.roomDesktopOutcome(), { room, fallback: null });
    assert.deepEqual(roomStatic.roomDesktopOutcome({ lowPower: true }), { room: null, fallback: null });
    assert.equal(roomStatic.ROOM_TIMEOUT_MS, 10000);
});

// Game.js's clamps and Index.vue's presets, read as render-tier-selftest reads them.
function block(source, header) {
    const start = source.indexOf(header);
    assert.ok(start >= 0, `"${header}" not found`);
    let depth = 0;
    for (let i = source.indexOf('{', start + header.length - 1); i < source.length; i++) {
        if (source[i] === '{') {
            depth++;
        } else if (source[i] === '}' && --depth === 0) {
            return source.slice(start, i + 1);
        }
    }
    throw new Error(`unbalanced: ${header}`);
}
const GAME = read('resources/js/game/Game.js');
const INDEX = read('resources/js/Pages/Game/Index.vue');
/** Whether INT's W5.2 wiring is in this Game.js. */
const ROOM_WIRED = /from '\.\/roomStatic\.js'/.test(GAME);
const clampAdaptiveQuality = new Function(`${block(GAME, 'function clampAdaptiveQuality(quality, stage)')}\nreturn clampAdaptiveQuality;`)();
const objectLiteral = (text) => JSON.parse(text.replace(/(\w+):/g, '"$1":').replace(/'/g, '"'));
const PRESETS = Object.fromEntries([...block(INDEX, 'const QUALITY_PRESETS = {').matchAll(/^\s{4}(\w+): (\{[^}]*\}),/gm)]
    .map((m) => [m[1], objectLiteral(m[2])]));
const SAFE_GRAPHICS = objectLiteral(/const SAFE_GRAPHICS = (\{[^}]*\});/.exec(INDEX)[1]);
/** Game constructor defaults on a desktop (Game.js `this.quality = {…}`). */
const desktopQuality = (patch) => ({
    adaptive: true, postFx: true, motionBlur: true, shadows: 'high', csmQuality: 'auto', ao: false, particles: 1, dpr: 1, ...patch,
});

await check('(f) without its room a desktop runs tier L from Auto, Low, Medium, High and Ultra: clampAdaptiveQuality\'s stage 2', () => {
    assert.deepEqual(Object.keys(PRESETS).sort(), ['high', 'low', 'medium', 'ultra']);
    const starts = { auto: desktopQuality({}), ...Object.fromEntries(Object.entries(PRESETS).map(([name, preset]) => [name, desktopQuality(preset)])) };
    for (const [name, start] of Object.entries(starts)) {
        const quality = { ...start };
        roomStatic.clampRoomFallbackQuality(quality);
        assert.equal(resolveRenderTier({ lowPower: false, quality, autoStage: 0 }).tier, 'L', name);
        assert.equal(resolveRenderTier({ lowPower: false, quality, autoStage: 0, csmBuilt: true }).csm, null, `${name}: no CSM profile`);
        const stage2 = { ...start, adaptive: true };
        clampAdaptiveQuality(stage2, 2);
        for (const key of ['postFx', 'motionBlur', 'shadows', 'csmQuality', 'ao', 'particles']) {
            assert.equal(quality[key], stage2[key], `${name}: ${key} as at Auto stage 2`);
        }
        const again = { ...quality };
        roomStatic.clampRoomFallbackQuality(again);
        assert.deepEqual(again, quality, `${name}: idempotent (setQuality re-applies it)`);
    }
    const rescue = desktopQuality(SAFE_GRAPHICS);
    roomStatic.clampRoomFallbackQuality(rescue);
    assert.equal(resolveRenderTier({ lowPower: false, quality: rescue }).tier, 'R', 'the rescue look stays R');
});

await check('(f) the dispatcher: the inert controller without a room, the room\'s runtime with one', () => {
    const calls = [];
    const runtime = { active: true };
    const fakeRoom = { createCascadedShadows: (settings) => (calls.push(settings), runtime) };
    const quality = { csmQuality: 'high' };
    const camera = {};
    assert.equal(roomStatic.createCascadedShadows({ room: fakeRoom, lowPower: false, quality, camera, shadowProxy: null }), runtime);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].quality, quality, 'the same quality object');
    assert.equal(calls[0].camera, camera);
    assert.equal(calls[0].lowPower, false);
    assert.ok(!('room' in calls[0]), 'the room is not passed on');
    assert.equal(roomStatic.createCascadedShadows({ room: fakeRoom, lowPower: true, quality }).active, false, 'lowPower: inert even with a room');
    assert.equal(calls.length, 1);
});

// ── (g) The beacon codes ─────────────────────────────────────────────────

await check('(g) the fallback codes are valid failure-beacon details for chunk_load_failed / none', () => {
    const details = Object.values(roomStatic.ROOM_FALLBACK_DETAIL);
    assert.deepEqual(Object.keys(roomStatic.ROOM_FALLBACK_DETAIL), ['load', 'timeout', 'pending']);
    assert.deepEqual(details, ['room', 'room_timeout', 'room_pending']);
    const requestFile = join(ROOT, 'app/Http/Requests/StoreGameFailureRequest.php');
    const modelFile = join(ROOT, 'app/Models/GameFailure.php');
    let rule = { max: 64, pattern: /^[a-z0-9_:-]+$/ };
    if (existsSync(requestFile)) {
        // The whole line: the rule's own regex holds a `]`.
        const detail = /'detail' => \[(.*)\],\s*$/m.exec(readFileSync(requestFile, 'utf8'))?.[1];
        assert.ok(detail, 'StoreGameFailureRequest: the detail rule');
        rule = {
            max: Number(/'max:(\d+)'/.exec(detail)[1]),
            pattern: new RegExp(/'regex:\/(.*)\/'/.exec(detail)[1]),
        };
    }
    for (const code of details) {
        assert.ok(code.length <= Math.min(rule.max, 64) && rule.pattern.test(code) && /^[a-z0-9_:-]+$/.test(code), code);
    }
    if (existsSync(modelFile)) {
        const model = readFileSync(modelFile, 'utf8');
        const phpList = (name) => [...(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`).exec(model)?.[1] ?? '').matchAll(/'([a-z0-9_]+)'/g)]
            .map((match) => match[1]);
        assert.ok(phpList('REASONS').includes('chunk_load_failed'));
        assert.ok(phpList('RECOVERIES').includes('none'));
    } else {
        console.log('       app/Models/GameFailure.php is not in this tree: the reason and recovery are checked where it is');
    }
});

// ── (h) The decoded-HDRI cache (W5.7) ────────────────────────────────────

await check('(h) the HDRI cache: one decode per URL with its ?v=, shared, retried after a failure, kept across dispose()', async () => {
    const decodes = [];
    let failNext = false;
    const loadHdri = room.createHdriCache((url) => {
        decodes.push(url);
        if (failNext) {
            failNext = false;
            return Promise.reject(new Error('404'));
        }
        const texture = new THREE.DataTexture(new Uint16Array(4 * 4 * 2), 4, 2, THREE.RGBAFormat, THREE.HalfFloatType);
        texture.name = url;
        return new Promise((resolveDecode) => setImmediate(() => resolveDecode(texture)));
    });
    const sky = '/game-hdri/sky_2k.hdr?v=462a3cc6';
    const [a, b] = await Promise.all([loadHdri(sky), loadHdri(sky)]);
    assert.equal(a, b, 'concurrent calls share one decode');
    assert.equal(decodes.length, 1);
    a.dispose();
    assert.equal(await loadHdri(sky), a, 'dispose() frees the GPU copy only: the same texture, no new decode');
    assert.equal(decodes.length, 1);
    const otherVersion = await loadHdri('/game-hdri/sky_2k.hdr?v=00000000');
    assert.notEqual(otherVersion, a, 'another ?v= is another file');
    assert.equal(decodes.length, 2);

    const overcast = '/game-hdri/sky_overcast_2k.hdr?v=312b1b04';
    failNext = true;
    await assert.rejects(loadHdri(overcast), /404/);
    const retried = await loadHdri(overcast);
    assert.equal(retried.name, overcast, 'a failed decode is dropped: the next start retries');
    assert.equal(decodes.length, 4);
    assert.equal(await loadHdri(overcast), retried);

    const thrown = room.createHdriCache(() => {
        throw new Error('sync');
    });
    await assert.rejects(thrown('/x.hdr'), /sync/, 'a decoder that throws rejects');
});

await check('(h) nobody but Game.js asks for a sky, with HDRI_V\'s versioned URLs only (that bounds the cache: nothing is evicted)', () => {
    const versions = /const HDRI_V = (\{[^}]*\});/.exec(GAME);
    assert.ok(versions, 'Game.js: const HDRI_V');
    assert.ok(Object.keys(objectLiteral(versions[1])).length <= 2, 'two 2k skies at most (≈ 16.8 MB of CPU memory each)');
    const calls = [];
    for (const file of readdirSync(GAME_DIR).filter((name) => name.endsWith('.js'))) {
        for (const match of withoutComments(readFileSync(join(GAME_DIR, file), 'utf8')).matchAll(/(?<!function )\b(loadHdri|setupHdri|createHdriCache)\(\s*([^)]*)/g)) {
            calls.push([file, match[1], match[2].replace(/\s+/g, ' ').trim()]);
        }
    }
    assert.deepEqual(calls.filter(([file]) => file === 'roomDesktop.js').map(([, name, args]) => `${name}(${args}`),
        ['createHdriCache((url', 'loadHdri(url'], 'the room decodes only the URL it is given');
    const others = calls.filter(([file]) => file !== 'roomDesktop.js');
    if (ROOM_WIRED) {
        // Step 7 W5.3: the download starts with the sky; the photograph goes in once the rest is built.
        assert.deepEqual(others, [['Game.js', 'loadHdri', 'hdriUrl'], ['Game.js', 'setupHdri', 'this, hdriName, hdriUrl, wet, (']], `one URL, two calls: ${JSON.stringify(others)}`);
        assert.ok(GAME.includes('const hdriUrl = `/game-hdri/${hdriName}.hdr?v=${HDRI_V[hdriName]}`;'), 'the versioned URL');
    } else {
        assert.deepEqual(others, [], 'no caller before the wiring');
    }
    assert.ok(!/loadHdri|setupHdri/.test(INDEX), 'never the page');
});

/** A width × height RGBE file with flat scanlines, which HDRLoader takes when the first two bytes are not the run-length mark. */
function rgbeFile(width, height, pixel) {
    const header = Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`, 'latin1');
    const body = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            body.set(pixel(x, y), (y * width + x) * 4);
        }
    }
    return Buffer.concat([header, body]);
}

/** What PMREMGenerator asks of a renderer: the state it saves and restores, and draws that only report. */
function pmremRendererStub(onDraw) {
    return {
        autoClear: true,
        toneMapping: THREE.NoToneMapping,
        xr: { enabled: false },
        state: { buffers: { depth: { getReversed: () => false } } },
        getRenderTarget: () => null,
        getActiveCubeFace: () => 0,
        getActiveMipmapLevel: () => 0,
        getClearColor: (target) => target,
        getClearAlpha: () => 1,
        setClearColor() {},
        setRenderTarget() {},
        setViewport() {},
        clear() {},
        clearDepth() {},
        compile() {},
        render: onDraw,
    };
}

await check('(h) setupHdri: the sky, its IBL and both rotations in one step; the Game owns the texture before its first upload; the cars re-pointed before it resolves; late, missing and slow skies never hold the start', async () => {
    // The photographed sun is column 40.
    const file = rgbeFile(64, 32, (x) => (x === 40 ? [255, 255, 255, 140] : [20, 20, 20, 128]));
    const saved = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout };
    const hadProgressEvent = 'ProgressEvent' in globalThis;
    const requests = [];
    globalThis.ProgressEvent ??= class ProgressEvent extends Event {};
    globalThis.fetch = async (request) => {
        requests.push(request.url);
        return request.url.includes('missing') ? new Response('', { status: 404 }) : new Response(file, { status: 200 });
    };
    const skyGame = (fields = {}) => {
        const log = [];
        const game = {
            log, started: false, disposed: false, skyWet: false, hdrBackground: null, circuit: { atmosphere: { hdriSunAzimuth: 90 } },
            sunDir: new THREE.Vector3(1, 0.5, 0).normalize(),
            scene: new THREE.Scene(),
            envRT: { dispose: () => log.push('old IBL disposed') },
            atmosphere: { sampleSky: ({ hdr }) => log.push(`fog sampled from ${hdr === game.hdrBackground ? 'the sky' : 'something else'}`) },
            ...fields,
        };
        game.renderer = pmremRendererStub(() => {
            if (log.at(-1) !== 'draw') {
                assert.ok(game.hdrBackground?.isDataTexture, 'a throw during the upload must not leave the renderer on a texture the page keeps');
                log.push('draw');
            }
        });
        return game;
    };
    const url = (name) => `https://padok.test/game-hdri/${name}.hdr?v=1`;
    try {
        const game = skyGame();
        await room.setupHdri(game, 'sky_2k', url('sky_2k'), false,
            () => game.log.push(`cars on ${game.scene.environment === game.envRT.texture ? 'the new IBL' : 'an old one'}`));
        assert.deepEqual(game.log, ['draw', 'old IBL disposed', 'cars on the new IBL', 'fog sampled from the sky']);
        const sky = game.hdrBackground;
        assert.equal(game.scene.background, sky);
        assert.equal(sky.mapping, THREE.EquirectangularReflectionMapping);
        assert.equal(sky.type, THREE.HalfFloatType);
        assert.equal(game.scene.environment, game.envRT.texture);
        assert.equal(game.scene.environmentIntensity, 0.5);
        assert.equal(game.scene.backgroundBlurriness, 0);
        assert.ok(Math.abs(game.scene.environmentRotation.y) < 1e-12, 'azimuth 90° is x = 1, z = 0, where the light already stands');
        assert.equal(game.scene.backgroundRotation.y, game.scene.environmentRotation.y);

        // The page's second Game: the same texture without a request, and its own IBL.
        const next = skyGame({ circuit: { atmosphere: {} } });
        await room.setupHdri(next, 'sky_2k', url('sky_2k'), false, () => {});
        assert.equal(next.hdrBackground, sky, 'one decode per page');
        assert.notEqual(next.envRT, game.envRT);
        assert.equal(requests.length, 1);
        assert.ok(Math.abs(next.scene.environmentRotation.y - ((40.5 / 64 - 0.5) * Math.PI * 2)) < 1e-12, 'no catalogued azimuth: the brightest column');

        for (const [label, fields] of [['started', { started: true }], ['disposed', { disposed: true }], ['the weather changed', { skyWet: true }]]) {
            const late = skyGame(fields);
            let released = 0;
            const onDispose = () => released++;
            sky.addEventListener('dispose', onDispose);
            await room.setupHdri(late, 'sky_2k', url('sky_2k'), false, () => late.log.push('cars'));
            sky.removeEventListener('dispose', onDispose);
            assert.deepEqual([late.log, late.hdrBackground, released], [[], null, 1], `${label}: nothing applied, dispose() for the GPU side only`);
        }

        const missing = skyGame();
        await room.setupHdri(missing, 'missing', url('missing'), false, () => missing.log.push('cars'));
        assert.deepEqual([missing.log, missing.hdrBackground], [[], null], 'no file: the procedural sky stays');

        // A slow link: the start goes on after 6 s; a sky that lands before КАРАЙ still goes in.
        const timers = [];
        globalThis.setTimeout = (callback, ms) => timers.push({ callback, ms });
        let land = null;
        globalThis.fetch = () => new Promise((resolveFetch) => {
            land = () => resolveFetch(new Response(file, { status: 200 }));
        });
        const slow = skyGame();
        let resolved = false;
        const waiting = room.setupHdri(slow, 'slow', url('slow'), false, () => {}).then(() => {
            resolved = true;
        });
        assert.deepEqual(timers.map(({ ms }) => ms), [6000]);
        await tick();
        assert.equal(resolved, false);
        timers[0].callback();
        await waiting;
        assert.equal(slow.hdrBackground, null);
        globalThis.setTimeout = saved.setTimeout;
        land();
        for (let i = 0; i < 200 && slow.hdrBackground === null; i++) {
            await tick();
        }
        assert.ok(slow.hdrBackground?.isDataTexture && slow.log.includes('draw'), 'applied late, before the start');
    } finally {
        Object.assign(globalThis, saved);
        if (!hadProgressEvent) {
            delete globalThis.ProgressEvent;
        }
    }
});

await check('(h) loadHdri decodes with HDRLoader\'s defaults (HalfFloatType), as Game did', async () => {
    const { HDRLoader } = await import('three/addons/loaders/HDRLoader.js');
    assert.equal(new HDRLoader().type, THREE.HalfFloatType);
    assert.match(read('resources/js/game/roomDesktop.js'), /createHdriCache\(\(url\) => new HDRLoader\(\)\.loadAsync\(url\)\)/);
    assert.equal(typeof room.loadHdri, 'function');
});

// ── (k) The composer: createDesktopComposer, setWeatherGrade, installUltraGtao ──

function rendererStub(maxSamples = 8, pixelRatio = 1.5) {
    return {
        capabilities: { maxSamples },
        toneMappingExposure: 0.857,
        getPixelRatio: () => pixelRatio,
        getSize: (target) => target.set(64, 36),
        getRenderTarget: () => null,
        setRenderTarget() {},
    };
}

const BLOOM = { strength: 0.16, nightStrength: 0.3, radius: 0.28, threshold: 1.08 };

/** The Game fields createDesktopComposer reads, as Game's constructor leaves them before #setupComposer. */
function composerGame({
    width = 640, height = 360, renderer = rendererStub(), night = false, wet = 0, visualsV2 = true, cockpitAllowed = true,
    onboardStyle = 'broadcast', flickerSafe = false, parts = null, ...fields
} = {}) {
    const circuit = circuitFor('monza');
    return {
        canvas: { clientWidth: width, clientHeight: height },
        renderer,
        scene: new THREE.Scene(),
        camera: new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200),
        circuit: { ...circuit, atmosphere: { ...circuit.atmosphere, night } },
        atmosphere: { weather: () => wet },
        carRig: { parts },
        gradeLift: new THREE.Vector3(9, 9, 9),
        gradeWetStep: -1,
        composer: null, composerTarget: null, composerGeneration: 1, bloomPass: null, gradePass: null,
        onboardCarMask: null, lensGhostPass: null, gtaoPass: null, disposed: false, quality: { ao: true },
        visualsV2, cockpitAllowed, onboardStyle, flickerSafe,
        ...fields,
    };
}

/** A uniform's value as data: numbers, booleans, vectors and arrays, a texture by its name. */
function uniformData(value) {
    if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
        return value ?? null;
    }
    if (value.isVector2 || value.isVector3 || value.isVector4 || value.isColor || value.isMatrix3 || value.isMatrix4) {
        return value.toArray();
    }
    if (ArrayBuffer.isView(value) || Array.isArray(value)) {
        return Array.from(value);
    }
    return value.isTexture ? `texture ${value.name}` : undefined;
}

/** What makes a ShaderMaterial's program (its sources and defines) and the state it draws with. */
const programOf = (material) => (material === null ? null : {
    name: material.name, defines: { ...material.defines }, vertexShader: material.vertexShader, fragmentShader: material.fragmentShader,
    glslVersion: material.glslVersion, depthTest: material.depthTest, depthWrite: material.depthWrite, toneMapped: material.toneMapped,
    blending: material.blending, transparent: material.transparent, uniforms: Object.keys(material.uniforms),
});

const GRADE_MATERIALS = ['chaseMaterial', 'onboardMaterial', 'onboardWetMaterial', 'broadcastMaterial', 'broadcastWetMaterial'];

/**
 * A grade the factory built against one built here from the same facts: its
 * options, its programs (the five materials, the lens visibility pass and the
 * lens source: defines and shader text) and every uniform's value.
 */
function assertSameGrade(pass, reference, bound, label) {
    assert.equal(pass.chaseLens, reference.chaseLens, `${label}: chaseLens (the chase program's veil)`);
    assert.equal(pass.carAhead, reference.carAhead, `${label}: carAhead (the onboard programs' car-ahead stages)`);
    assert.equal(pass.preferredVariant, reference.preferredVariant, `${label}: the style that links first`);
    for (const name of GRADE_MATERIALS) {
        assert.deepEqual(programOf(pass[name]), programOf(reference[name]), `${label}: ${name}`);
    }
    for (const name of ['lensVis', 'lensSource']) {
        assert.deepEqual(programOf(pass[name]?.material ?? null), programOf(reference[name]?.material ?? null), `${label}: ${name}`);
    }
    assert.deepEqual(Object.keys(pass.uniforms), Object.keys(reference.uniforms), `${label}: the uniforms`);
    let compared = 0;
    for (const [name, uniform] of Object.entries(reference.uniforms)) {
        if (!bound.includes(name)) {
            const data = uniformData(uniform.value);
            assert.notEqual(data, undefined, `${label}: ${name} can be compared`);
            assert.deepEqual(uniformData(pass.uniforms[name].value), data, `${label}: grade ${name}`);
            compared++;
        }
    }
    assert.ok(compared >= 30, `${label}: ${compared} grade uniforms compared`);
}

await check('(k) createDesktopComposer: the targets, the pass order, the bloom, the grade\'s options, programs and uniforms, the mask, the ghosts, flicker-safe; setWeatherGrade steps the live grade', () => {
    assert.ok(Object.keys(postfx.gradeFor(circuitFor('monza'))).length > 0, 'a circuit with a grade of its own');
    const parts = { halo: new THREE.Mesh(new THREE.BoxGeometry()), haloPillar: new THREE.Mesh(new THREE.BoxGeometry()) };
    for (const [label, fields, saturationScale, wetStep] of [
        ['visuals v2, a dry day', { flickerSafe: true, parts }, 1, 0],
        ['visuals v2, wet 0.4, the pilot', { wet: 0.4, onboardStyle: 'pilot', parts }, 1, 6],
        ['visuals off, night: no weather in the grade', { visualsV2: false, night: true, wet: 0.4, parts }, 1, 0],
        ['no cockpit, visuals off, 300 × 200, saturation 0.9', { width: 300, height: 200, cockpitAllowed: false, visualsV2: false, renderer: rendererStub(1, 1) }, 0.9, 0],
        ['no cockpit, visuals v2, 200 × 300, saturation 1.065', { width: 200, height: 300, cockpitAllowed: false, renderer: rendererStub(4, 2) }, 1.065, 0],
    ]) {
        const game = composerGame(fields);
        const { canvas, renderer, visualsV2, cockpitAllowed } = game;
        room.createDesktopComposer(game, BLOOM, saturationScale);
        const { composer, composerTarget: target, bloomPass, gradePass, onboardCarMask, lensGhostPass } = game;
        assert.equal(composer.renderTarget2, target, label);
        assert.equal(composer.readBuffer, target, label);
        assert.equal(target.samples, Math.min(4, renderer.capabilities.maxSamples), `${label}: MSAA never above the context's maxSamples`);
        assert.equal(target.texture.type, THREE.HalfFloatType);
        assert.ok(target.depthTexture?.isDepthTexture);
        assert.equal(composer.renderTarget1.texture.type, THREE.HalfFloatType);
        assert.equal(composer.renderTarget1.samples, 0, 'the ping-pong target carries no MSAA');
        assert.deepEqual([target.width, target.height], [canvas.clientWidth * renderer.getPixelRatio(), canvas.clientHeight * renderer.getPixelRatio()], `${label}: physical pixels after setSize`);
        const expected = [
            ['RenderPass', null],
            ['UnrealBloomPass', bloomPass],
            [onboardCarMask.pass.constructor.name, onboardCarMask.pass],
            [gradePass.constructor.name, gradePass],
            ...(visualsV2 ? [[lensGhostPass.constructor.name, lensGhostPass]] : []),
            ['OutputPass', null],
        ];
        assert.deepEqual(composer.passes.map((pass) => pass.constructor.name), expected.map(([name]) => name), label);
        expected.forEach(([, pass], index) => pass && assert.equal(composer.passes[index], pass));
        assert.equal(composer.passes[0].scene, game.scene);
        assert.equal(composer.passes[0].camera, game.camera);
        const strength = game.circuit.atmosphere.night ? BLOOM.nightStrength : BLOOM.strength;
        assert.deepEqual([bloomPass.strength, bloomPass.radius, bloomPass.threshold], [strength, BLOOM.radius, BLOOM.threshold], `${label}: the bloom at the circuit's base`);
        assert.equal(bloomPass.blendMaterial.blendSrcAlpha, THREE.ZeroFactor, 'preserveSceneAlpha ran on the bloom');
        assert.equal(game.gradeWetStep, wetStep, `${label}: the weather's step`);
        const reference = postfx.createGradePass({
            grade: wetStep > 0 ? weatherGrade(postfx.gradeFor(game.circuit), wetStep / 16) : postfx.gradeFor(game.circuit),
            saturationScale,
            aspect: canvas.clientWidth / canvas.clientHeight,
            onboard: cockpitAllowed,
            style: game.onboardStyle,
            lensVeil: visualsV2,
            carAhead: visualsV2,
        });
        const bound = ['tDepth', 'tBloom', 'tCarMask'];
        assertSameGrade(gradePass, reference, bound, label);
        assert.equal(gradePass.uniforms.tDepth.value, target.depthTexture, 'the grade reads the scene depth');
        assert.equal(gradePass.uniforms.tBloom.value, postfx.bloomTextureOf(bloomPass), 'and this composer\'s bloom');
        assert.equal(gradePass.uniforms.tCarMask.value, onboardCarMask.texture, 'and the halo mask');
        assert.equal(gradePass.flickerSafe, game.flickerSafe, label);
        assert.deepEqual(game.gradeLift.toArray(), reference.uniforms.uLift.value.toArray(), `${label}: the lift the atmosphere scales`);
        assert.equal(gradePass.dirtTexture?.name ?? null, cockpitAllowed ? 'padok-visor-dirt' : null, 'the visor dirt only with a cockpit');
        assert.equal(onboardCarMask.meshes[0].userData.source, fields.parts?.halo ?? null, 'the mask marks the player\'s halo');
        assert.equal(onboardCarMask.meshes[1].userData.source, fields.parts?.haloPillar ?? null);
        assert.equal(lensGhostPass === null, !visualsV2);
        if (visualsV2) {
            assert.deepEqual(programOf(lensGhostPass.material), programOf(postfx.createLensGhostPass(reference).material), `${label}: the ghosts' program`);
        }

        game.gradeWetStep = 11;
        room.setWeatherGrade(game, saturationScale);
        postfx.setGrade(reference, weatherGrade(postfx.gradeFor(game.circuit), 11 / 16), saturationScale);
        assertSameGrade(gradePass, reference, bound, `${label}, then the weather at 11/16`);
        assert.deepEqual(game.gradeLift.toArray(), reference.uniforms.uLift.value.toArray());
    }
    const empty = composerGame({ width: 0, height: 0 });
    room.createDesktopComposer(empty, BLOOM, 1);
    assert.deepEqual([empty.composerTarget.width, empty.gradePass.uniforms.uAspect.value], [1.5, 1], 'a canvas without a size yet counts as 1 × 1');
});

await check('(k) installUltraGtao: the GTAO before bloom with the three rotating targets, nothing on a composer that is gone; its chunk is imported from the room', async () => {
    assert.deepEqual(dynamicImports(read('resources/js/game/roomDesktop.js')), ['./ultraPostfx.js', './skyClouds.js'], 'Rollup then keeps EffectComposer in the room');
    const built = () => {
        const game = composerGame();
        room.createDesktopComposer(game, BLOOM, 1);
        return game;
    };
    const game = built();
    const before = [...game.composer.passes];
    await room.installUltraGtao(game);
    assert.ok(game.gtaoPass !== null && !before.includes(game.gtaoPass));
    assert.deepEqual(game.composer.passes, [before[0], game.gtaoPass, ...before.slice(1)], 'after the scene, before bloom');
    const { PadokComposer } = await import(pathToFileURL(join(GAME_DIR, 'padokComposer.js')).href);
    assert.ok(game.composer instanceof PadokComposer, 'three rotating targets');
    for (const [label, change] of [
        ['disposed', (late) => { late.disposed = true; }],
        ['a newer composer', (late) => { late.composerGeneration++; }],
        ['another composer object', (late) => { late.composer = null; }],
        ['AO off meanwhile', (late) => { late.quality.ao = false; }],
    ]) {
        const late = built();
        const { passes } = late.composer;
        const count = passes.length;
        const pending = room.installUltraGtao(late);
        change(late);
        await pending;
        assert.deepEqual([late.gtaoPass, passes.length], [null, count], label);
    }
});

// ── (l) The grade's frame: updatePostFx ─────────────────────────────────

/** The Game fields the per-frame feed reads on top of the composer's, as the constructor and a frame leave them. */
function frameGame(fields = {}) {
    const game = composerGame({ quality: { motionBlur: true, shadows: 'high', ao: false }, ...fields });
    const halo = new THREE.Group();
    halo.visible = false;
    game.camera.add(halo);
    const log = [];
    Object.assign(game, {
        log, halo,
        autoQualityStage: 0, reducedMotion: false, weather: 'dry', cockpitTunnel: 0, lensFlareEnabled: true, shadeProbe: null,
        replay: null, replayView: 'chase', tvDirector: { active: false, onCar: false, cutSerial: 3, car: null },
        sim: { state: { vForward: 70, vLateral: -2 } },
        chaseCamera: { cut: 4, jolt: 0.5, distance: 120, speed: 70 },
        carRig: { parts: null, root: new THREE.Group(), body: new THREE.Group(), descriptors: null },
        atmosphere: {
            weather: () => 0, night: false, weatherLit: true, look: { preset: 'golden' },
            setVeil: (value) => log.push(`veil ${value}`),
            scaleGradeForTunnel: (uniforms, lift) => log.push(`lift ${uniforms === game.gradePass.uniforms && lift === game.gradeLift}`),
            cloudTransmittanceInto: (direction, out, index) => {
                out[index] = 0.5;
            },
        },
        hemisphere: { intensity: 0.4, color: new THREE.Color(0.5, 0.6, 0.8) },
        sun: { color: new THREE.Color(1, 0.9, 0.7) },
        sunDir: new THREE.Vector3(0.2, 0.3, -1).normalize(),
        lightingSnap: { fogColor: new THREE.Color(0.3, 0.4, 0.5) },
        raceLife: { veil: 0.25 }, visor: null, sprayVeilInGrade: false,
        _screenPoint: new THREE.Vector3(), _eyeVelocity: new THREE.Vector3(), _veilColor: new THREE.Color(0, 0, 0),
        _postView: createOnboardPostView(), _postSettings: {}, _lens: createLensExposure(),
        _lensInput: { profile: 'onboard', sunDirView: new THREE.Vector3(), frame: { fovV: 60, aspect: 16 / 9, pitch: 0 }, penumbraDeg: HELMET_APERTURE.penumbraDegV2 },
        _lensEye: new Float64Array(3), _lensSun: new Float64Array(3), _lensCloud: new Float64Array(1),
        _lensGroupInverse: new THREE.Matrix4(), _lensScratch: new THREE.Vector3(),
        ...fields,
    });
    game._gradeView = {
        jello: new Float32Array(4), flare: { strength: 9, veil: 9 }, defocusPx: 0, cockpitMatrix: halo.matrixWorld,
        sunUv: new THREE.Vector2(0.5, 0.5), sunColor: game.sun.color, veilColor: game._veilColor, lens: game._lens,
        visor: null, rasterizeWater: null, sprayTau: null, styleGrade: null, rigidCars: null, hazeSlots: null,
    };
    room.createDesktopComposer(game, BLOOM, 1);
    return game;
}

/** One frame as Game #updatePostFx runs it: its tier-H gate into the view, then the room. */
function frame(game, { dt = 1 / 60, speedRatio = 0.5, focus = new THREE.Vector3(1, 0.5, -20) } = {}) {
    game._gradeView.defocusPx = game.quality.shadows === 'high' && game.autoQualityStage === 0 ? 1 : 0;
    game.log.length = 0;
    room.updatePostFx(game, dt, speedRatio, focus, 0.25);
    return { view: game._gradeView, u: game.gradePass.uniforms };
}

await check('(l) updatePostFx, chase: the blur eased by the speed and centred on the car, damped by reduced motion, off without motion blur; no onboard finish', () => {
    const game = frameGame();
    game.gradePass.uniforms.uTime.value = 999.99;
    game.gradePass.uniforms.uFrame.value = 4095;
    const { view, u } = frame(game, { speedRatio: 0.25 });
    const eased = THREE.MathUtils.smootherstep(0.25, 0, 1);
    assert.equal(u.uSpeed.value, eased);
    assert.ok(Math.abs(u.uTime.value - ((999.99 + 1 / 60) % 1000)) < 1e-9 && u.uFrame.value === 0, 'the noise clock and the dither frame wrap');
    const p = new THREE.Vector3(1, 0.5, -20).project(game.camera);
    assert.deepEqual(u.uCenter.value.toArray(), [(p.x + 1) / 2, (p.y + 1) / 2]);
    assert.deepEqual([view.onboard, view.variant, view.defocusPx, view.dirt, view.shutter, view.brow, view.tint, view.haze, view.lensTaps, view.velocity],
        [false, 'onboard', 0, 0, 0, 0, 0, 1, 4, null], 'no defocus outside the cockpit, whatever the gate');
    assert.equal(view.cut, 7, 'the chase camera\'s cuts and the TV director\'s');
    assert.equal(view.sprayColor, game.lightingSnap.fogColor);
    assert.equal(view.ground, game.carRig.root.matrixWorld);
    assert.equal(view.carBody, game.carRig.body.matrixWorld);
    assert.deepEqual(game.log, ['lift true'], 'the atmosphere scales the lift every frame; no veil hand-over');
    assert.equal(game._lens.profile, 'chase', 'visuals v2: the chase veil');
    game.reducedMotion = true;
    assert.equal(frame(game, { speedRatio: 0.25 }).u.uSpeed.value, eased * 0.25, 'prefers-reduced-motion keeps the share it is given');
    game.reducedMotion = false;
    assert.equal(frame(game, { speedRatio: 0 }).u.uSpeed.value, 0, 'parked');
    u.uCenter.value.set(0.1, 0.2);
    frame(game, { focus: null });
    // Past the far plane: off the projection (|z| > 1), as a focus behind the camera is.
    frame(game, { focus: new THREE.Vector3(0, 0, -5000) });
    assert.deepEqual(u.uCenter.value.toArray(), [0.1, 0.2], 'no focus, or one outside the frustum\'s depth, keeps the centre');
    frame(game, { focus: new THREE.Vector3(500, 0, -20) });
    assert.equal(u.uCenter.value.x, 1.5, 'clamped');
    game.quality.motionBlur = false;
    assert.equal(frame(game).u.uSpeed.value, 0, 'motion blur off');
    game.lensFlareEnabled = false;
    frame(game);
    assert.equal(game._lens.active, false, '„Отблясъци от слънцето“ off');
});

await check('(l) updatePostFx, onboard: the style\'s finish, the pilot\'s defocus behind Game\'s gate, the bloom\'s scale and back, the visor, the replay\'s car', () => {
    const game = frameGame({ onboardStyle: 'pilot' });
    game.halo.visible = true;
    let { view, u } = frame(game);
    assert.deepEqual([view.onboard, view.variant, view.defocusPx, view.pitch, view.brow], [true, 'onboard', 6, CHASE_TUNING.onboardPitch, 0]);
    assert.deepEqual([u.uDefocusPx.value, u.uOnboard.value], [6, 1]);
    assert.equal(view.velocity, game._eyeVelocity);
    assert.deepEqual(view.velocity.toArray(), [-2, 0, 70], 'the chassis\' own velocity');
    assert.ok(Math.abs(game._veilColor.r - 0.5 * 0.4 * 0.25) < 1e-12, 'the visor\'s veil: a quarter of the sky\'s light');
    assert.equal(game._lens.active, false, 'the pilot\'s style has no lens');
    assert.equal(u.uSpeed.value, 0.5, 'the car is masked: the blur at full strength');
    for (const change of [{ autoQualityStage: 1 }, { quality: { motionBlur: true, shadows: 'low', ao: false } }]) {
        const lower = frameGame({ onboardStyle: 'pilot', ...change });
        lower.halo.visible = true;
        assert.equal(frame(lower).view.defocusPx, 0, `${JSON.stringify(change)}: Game's gate is closed`);
    }

    game.onboardStyle = 'broadcast';
    game.visor = { output: { enabled: true, tint: 0.4, dust: 0, bugs: 0, grime: 0, peel: -1, peelFilm: null } };
    game._gradeView.visor = game.visor.output;
    ({ view, u } = frame(game));
    assert.deepEqual([view.variant, view.defocusPx, view.visorOn, view.tint], ['broadcast', 0, true, 0.4]);
    assert.ok(view.shutter > 0 && view.jello[0] > 0, 'the broadcast shutter and the jello');
    assert.ok(game._postView.bloomScale > 1);
    assert.equal(game.bloomPass.strength, BLOOM.strength * game._postView.bloomScale);
    assert.equal(game._lens.profile, 'onboard');
    game.replay = {};
    game.tvDirector = { active: true, onCar: true, cutSerial: 5, car: { vForward: 30 } };
    assert.deepEqual(frame(game).view.velocity.toArray(), [0, 0, 30], 'the replay\'s car');
    game.halo.visible = false;
    game.replayView = 'tv';
    frame(game);
    assert.equal(game.bloomPass.strength, BLOOM.strength, 'back at the circuit\'s base, to the bit');
    assert.equal(game._lens.profile, 'tv');
});

await check('(l) updatePostFx: one spray veil a frame: the fog\'s stands down while the grade draws it and returns on the frame it stops', () => {
    const game = frameGame();
    game.halo.visible = true;
    game._gradeView.sprayTau = new Float32Array(16).fill(0.2);
    frame(game);
    assert.ok(game.gradePass.sprayLive && game.sprayVeilInGrade);
    assert.deepEqual(game.log, ['lift true', 'veil 0']);
    game._gradeView.sprayTau.fill(0);
    frame(game);
    assert.deepEqual([game.log, game.sprayVeilInGrade], [['lift true', 'veil 0.25'], false], 'raceLife\'s own value');
    frame(game);
    assert.deepEqual(game.log, ['lift true']);
});

await check('(l) the room\'s contract with Game: every field it reads is one Game.js assigns, and Game\'s TV stand-in answers what it asks the director', () => {
    const source = withoutComments(read('resources/js/game/roomDesktop.js'));
    const names = new Set([...source.matchAll(/\bgame\??\.([A-Za-z_$][\w$]*)/g)].map((match) => match[1]));
    for (const match of source.matchAll(/const \{([^}]*)\} = game;/g)) {
        match[1].split(',').map((part) => part.split(':')[0].trim()).filter(Boolean).forEach((name) => names.add(name));
    }
    assert.ok(names.size >= 50, `${names.size} fields`);
    assert.deepEqual([...names].filter((name) => !new RegExp(`\\bthis\\.${name.replaceAll('$', '\\$')} = `).test(GAME)), [], 'fields Game.js never assigns');
    const standIn = block(GAME, 'const TV_DIRECTOR_STANDIN = Object.freeze({');
    const asked = new Set([...source.matchAll(/\btvDirector\??\.(\w+)/g)].map((match) => match[1]));
    assert.ok(asked.size >= 3);
    for (const name of asked) {
        // `car` is read only while the director is active; the stand-in never is.
        assert.match(standIn, new RegExp(`\\n {4}${name}[:(]`), `Game's stand-in for the TV director has ${name}`);
    }
});

// ── (i) Game.js's wiring (INT's patch) ───────────────────────────────────

/**
 * Members of Game.js's class, cut from its text (the signature line to the closing brace at the class's indent) and
 * compiled as a class of their own with the private names made plain: Game's own code, run on stubs.
 */
function gameMembers(signatures, scope) {
    const lines = GAME.replaceAll('\r\n', '\n').split('\n');
    const members = signatures.map((signature) => {
        const at = lines.indexOf(`    ${signature}`);
        assert.ok(at >= 0 && lines.indexOf(`    ${signature}`, at + 1) < 0, `Game.js has one member "${signature}"`);
        return lines.slice(at, lines.indexOf('    }', at) + 1).join('\n').replace(/#([A-Za-z_$][\w$]*)/g, '_$1');
    });
    return new Function(...Object.keys(scope), `'use strict';\nreturn class {\n${members.join('\n\n')}\n};`)(...Object.values(scope));
}

if (!ROOM_WIRED) {
    console.log('- (i) skipped: Game.js does not use the room yet (before INT\'s W5.2 wiring)');
} else {
    await check('(i) Game.js: no static room import, `export const roomReady`, the pinned texts kept, nothing of the room asked for without one', () => {
        for (const specifier of staticImports(GAME)) {
            assert.ok(!/^\.\/(?:postfx|csm|lightweightAa|roomDesktop)\.js$/.test(specifier)
                && !/^three\/(?:addons|examples\/jsm)\/(?:loaders\/HDRLoader|csm\/|postprocessing\/)/.test(specifier),
            `Game.js imports ${specifier} statically: it would pull the room back into the Game chunk`);
        }
        assert.match(GAME, /^export const roomReady = startRoomDesktop\(\{ lowPower: isLowPowerDevice\(\) \}\);$/m);
        assert.ok(!dynamicImports(GAME).includes('./ultraPostfx.js'), 'the Ultra chunk is imported from the room');
        assert.match(GAME, /this\.cascadedShadows = this\.quality\.shadows === 'off' \? null : createCascadedShadows\(\{\s*room: this\.room,/);
        const setupComposer = block(GAME, '#setupComposer() {');
        assert.equal(/if \(([^)]*postFx[^)]*)\)/.exec(setupComposer)[1], 'this.lowPower || this.quality.postFx === false',
            'render-tier-selftest reads the first postFx gate of #setupComposer');
        assert.match(setupComposer, /if \(this\.quality\.ao === true\) \{\s*this\.composerReady = this\.room\.installUltraGtao\(this\);\s*\}/);
        assert.match(setupComposer, /&& this\.room !== null\) \{\s*this\.lightweightAa = this\.room\.createLightweightAa\(this\.renderer\);/, 'no lightweight AA without the room');
        assert.match(GAME, /if \(hdriName === null \|\| this\.room === null\) \{\s*return Promise\.resolve\(\);/, 'no photograph without the room');
    });

    await check('(i) the tier-L clamp: after the learnt stage\'s and before the renderer; again in setQuality, after both of its clamps', () => {
        const inOrder = (text, steps, label) => {
            let at = 0;
            for (const step of steps) {
                const next = text.indexOf(step, at);
                assert.ok(next >= 0, `${label}: "${step}" is missing or out of order`);
                at = next + step.length;
            }
        };
        const clamp = ['if (this.room === null) {', 'clampRoomFallbackQuality('];
        // The parameter list has braces of its own: from the body's first line.
        inOrder(GAME.slice(GAME.indexOf('\n        this.canvas = canvas;\n'), GAME.indexOf('\n        this.constructed = true;\n')), [
            'roomDesktopOutcome({ lowPower: this.lowPower })', 'clampLowPowerQuality(this.quality);',
            'clampAdaptiveQuality(this.quality, this.autoQualityStage);', ...clamp, 'new THREE.WebGLRenderer(',
            'this.renderTier = resolveRenderTier(', 'this.#setupEnvironment();', 'this.#setupComposer();',
        ], 'the constructor');
        const setQuality = GAME.slice(GAME.indexOf('\n    setQuality(partial = {}) {\n'));
        inOrder(setQuality.slice(0, setQuality.indexOf('\n    }\n')), [
            'Object.assign(this.quality, partial);', 'clampAdaptiveQuality(quality, this.autoQualityStage);', 'clampLowPowerQuality(quality);',
            ...clamp, 'let shadowStructureChanged = ', 'const composerChanged = ', 'const tier = resolveRenderTier(',
        ], 'setQuality');
    });

    await check('(i) a session without its room never writes the device\'s quality memory and reports no stage; one with its room does both', () => {
        const Governed = gameMembers(['#governResolution(rawDt) {'], {
            advanceQualityGovernor: () => ({ stageChanged: true, stageDeferred: false, scaleChanged: true }),
        });
        for (const [roomFallback, learns] of [[null, 1], ['load', 0], ['timeout', 0], ['pending', 0]]) {
            const calls = { setQuality: 0, scale: 0, saved: 0, notified: 0 };
            const game = Object.assign(new Governed(), {
                roomFallback, resolutionPinned: false, lockedCadenceMs: 0, governorOptions: {}, quality: { adaptive: true }, lowPower: false,
                launch: null, replay: null, qualityMemoryDirty: true, autoQualityLearned: 2, autoQualityStage: 1, onQualityStage() {},
                setQuality: () => calls.setQuality++,
                qualityMemory: { save: () => calls.saved++ },
                _applyRenderScale: () => calls.scale++,
                _notify: () => calls.notified++,
            });
            game._governResolution(1 / 60);
            assert.deepEqual(calls, { setQuality: 1, scale: 1, saved: learns, notified: learns }, `roomFallback ${roomFallback}`);
        }
    });

    await check('(i) Game #updatePostFx: the visor steps on every tier; the room only where there is a grade, with the tier-H gate and Game\'s reduced-motion share', () => {
        const share = Number(/const REDUCED_MOTION_SCALE = ([\d.]+);/.exec(GAME)[1]);
        const Framed = gameMembers(['#updatePostFx(dt, speedRatio, focus) {'], { REDUCED_MOTION_SCALE: share });
        for (const [label, fields, gate] of [
            ['High', { quality: { shadows: 'high' }, autoQualityStage: 0 }, 1],
            ['Auto stage 1', { quality: { shadows: 'high' }, autoQualityStage: 1 }, 0],
            ['Medium', { quality: { shadows: 'low' }, autoQualityStage: 0 }, 0],
        ]) {
            const calls = [];
            const focus = {};
            const game = Object.assign(new Framed(), {
                ...fields, gradePass: {}, _gradeView: { defocusPx: 7 }, _updateVisor: (dt) => calls.push(['visor', dt]),
            });
            game.room = { updatePostFx: (...args) => calls.push(['room', args[0] === game, game._gradeView.defocusPx, ...args.slice(1)]) };
            game._updatePostFx(0.016, 0.5, focus);
            assert.deepEqual(calls, [['visor', 0.016], ['room', true, gate, 0.016, 0.5, focus, share]], label);
            calls.length = 0;
            Object.assign(game, { gradePass: null, room: null });
            game._updatePostFx(0.016, 0.5, focus);
            assert.deepEqual(calls, [['visor', 0.016]], `${label}, no composer (phones, tiers L and R)`);
        }
    });

    await check('(i) the page, once it is wired: roomReady comes before `new Game`, and a fallback is reported with the beacon\'s codes', () => {
        const page = withoutComments(INDEX);
        const ready = page.search(/\broomReady\b/);
        if (ready < 0) {
            console.log('       Index.vue does not wait for roomReady yet (PAGE\'s wiring): every desktop start would run at tier L');
            return;
        }
        assert.ok(ready < page.indexOf('= new Game('), 'settled before the Game is built');
        assert.match(page, /\broomFallback\b/, 'the fallback is reported');
        for (const code of page.match(/'room(?:_[a-z]+)?'/g) ?? []) {
            assert.ok(Object.values(roomStatic.ROOM_FALLBACK_DETAIL).includes(code.slice(1, -1)), code);
        }
    });
}

// ── (j) The build (--build or GAME_BUILD_DIR) ────────────────────────────

const PHONE_PATH = ['cockpitChunk', 'cockpitShadeProbe', 'carFinish', 'raceLife', 'carLinks', 'trackside', 'trackDressing']
    .map((name) => `resources/js/game/${name}.js`);
const ROOM_KEY = 'resources/js/game/roomDesktop.js';
const stem = (key) => key.replace(/-[\w-]{8}\.js$/, '');

function manifestOf(dir) {
    const file = [join(dir, 'manifest.json'), join(dir, '.vite', 'manifest.json')].find((path) => existsSync(path));
    assert.ok(file, `no manifest in ${dir}`);
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    const games = (manifest['resources/js/Pages/Game/Index.vue']?.dynamicImports ?? []).filter((key) => /^_Game-[\w-]+\.js$/.test(key));
    assert.equal(games.length, 1, 'one Game chunk');
    return { manifest, gameKey: games[0] };
}

if (options.build) {
    await check('(j) the build: the room is one lazy chunk of the Game chunk, phones import nothing new, no shared Pass/visorDirt/EffectComposer chunk', () => {
        const { manifest, gameKey } = manifestOf(options.build);
        const game = manifest[gameKey];
        const allowed = (key) => key === gameKey || key === 'resources/js/app.js' || key.startsWith('_game-');
        assert.ok((game.dynamicImports ?? []).includes(ROOM_KEY), 'Game imports the room lazily');
        assert.ok(!(game.imports ?? []).includes(ROOM_KEY), 'never statically');
        assert.ok((game.imports ?? []).every(allowed), `Game imports ${game.imports}`);
        for (const key of PHONE_PATH) {
            assert.ok(manifest[key], `${key} is in the build`);
            const extra = (manifest[key].imports ?? []).filter((imported) => !allowed(imported));
            assert.deepEqual(extra, [], `${key} imports ${extra}: a phone request before ready`);
        }
        const roomChunk = manifest[ROOM_KEY];
        assert.ok(roomChunk, 'the room chunk');
        const roomExtra = (roomChunk.imports ?? []).filter((imported) => !allowed(imported));
        assert.deepEqual(roomExtra, [], `the room imports ${roomExtra}`);
        assert.deepEqual(Object.keys(manifest).filter((key) => /^_(?:Pass|visorDirt|EffectComposer|ShaderPass)-/.test(key)), []);
        assert.ok((roomChunk.dynamicImports ?? []).includes('resources/js/game/ultraPostfx.js'), 'the room imports the Ultra chunk');
        const ultra = manifest['resources/js/game/ultraPostfx.js'];
        assert.ok((ultra.imports ?? []).every((key) => allowed(key) || key === ROOM_KEY), `ultraPostfx imports ${ultra.imports}`);
        if (options.baseBuild) {
            const base = manifestOf(options.baseBuild);
            const before = new Set(base.manifest[base.gameKey].dynamicImports ?? []);
            const after = new Set(game.dynamicImports ?? []);
            assert.deepEqual([...after].filter((key) => !before.has(key)), [ROOM_KEY], 'Game gains the room, nothing else');
            assert.deepEqual([...before].filter((key) => !after.has(key)), ['resources/js/game/ultraPostfx.js'],
                'Game loses only the Ultra chunk, now the room\'s');
            for (const key of PHONE_PATH) {
                assert.deepEqual((manifest[key].imports ?? []).map(stem).sort(), (base.manifest[key].imports ?? []).map(stem).sort(), key);
            }
        }
    });
}

console.log(`\nRoom split: ${checks} checks passed.`);
