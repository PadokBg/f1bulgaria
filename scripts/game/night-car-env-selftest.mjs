/**
 * The night picture the cars reflect (step 7 W7, item 11; nightCarEnv.js), without a GPU:
 * - who gets one: desktop Medium, High and Ultra; nothing on Low, without a map or on a lost
 *   context, and nothing is drawn then;
 * - one draw into a map of its own, of the scene's size, format and filters; the renderer's
 *   target and Game's shader-error handler are as they were, the material is gone; a shader
 *   that does not link frees the map and throws (carFinish.js keeps today's car);
 * - no new program: three's own WebGLPrograms (the installed source) gives every P26 material
 *   the same cache key with the picture as with the scene's map; a map of another size does not;
 * - the shader's own text, run here under GLSL ES 3.00's type rules and read back through
 *   three's own cube_uv_reflection_fragment: every texel looks where three finds it, the sky is
 *   untouched texel for texel, the six bars stand where BARS has them at every roughness, no
 *   brighter than their ceiling, a tenth of it on a smooth coat (the halo), none under the
 *   horizon, none on rubber; the light is no saturated red;
 * - calm: at twice the lab laps' fastest corner under two bars a second cross a point of the
 *   car, and one frame of it at 30 fps moves the light by under a third of the ceiling;
 * - with carFinish.js on real cars: the player and the rivals wear it, again after Game points
 *   them back at the sky, the sky while the finish is off; a hundred frames draw nothing; a
 *   second Game gets its own and outlives the first; a failed shader or a lost context leaves
 *   the sky on every car.
 * --gpu (headless Chromium, SwiftShader): the shader links; the bars and the sky are read back
 * from the map at every kind of level; a car paint compiles no second program for it and the
 * picture leaves none behind.
 *
 *   node scripts/game/night-car-env-selftest.mjs [--no-gpu|--gpu]
 */

import assert from 'node:assert/strict';
import * as THREE from 'three';
import { WebGLPrograms } from 'three/src/renderers/webgl/WebGLPrograms.js';

import { createLightingSnapshot } from '../../resources/js/game/atmosphere.js';
import { attachCarTemplate, buildCar, buildOpponentRigFromTemplate } from '../../resources/js/game/car.js';
import * as carFinish from '../../resources/js/game/carFinish.js';
import { buildNightCarEnv } from '../../resources/js/game/nightCarEnv.js';
import { loadShippedCarTemplate } from './lib/car-template.mjs';
import { runGpuHarness } from './lib/gpu-harness.mjs';

let checks = 0;
const check = async (name, test) => {
    await test();
    checks++;
    console.log(`✓ ${name}`);
};

// ── A reader for the shader's own text ────────────────────────────────────

const VECTORS = { vec2: 2, vec3: 3, vec4: 4, ivec2: 2 };
const FIELDS = { x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3 };

function preprocess(source, defined = new Set()) {
    const macros = new Map([...defined].map((name) => [name, '']));
    const open = [];
    const lines = [];
    for (const line of source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, '').split('\n')) {
        const [, directive, rest = ''] = /^\s*#\s*(\w+)\s*(.*)$/.exec(line) ?? [];
        const active = open.every(Boolean);
        if (directive === 'ifdef') {
            open.push(macros.has(rest.trim()));
        } else if (directive === 'ifndef') {
            open.push(!macros.has(rest.trim()));
        } else if (directive === 'else') {
            open.push(!open.pop());
        } else if (directive === 'endif') {
            open.pop();
        } else if (directive === 'define' && active) {
            const [, name, value] = /^(\w+)\s*(.*)$/.exec(rest);
            macros.set(name, value.trim());
        } else if (directive && active) {
            throw new Error(`GLSL: #${directive} is not read here`);
        } else if (active && !directive) {
            lines.push(line);
        }
    }
    let text = lines.join('\n');
    for (let again = true; again;) {
        again = false;
        text = text.replace(/\b[A-Za-z_]\w*\b/g, (word) => {
            if (!macros.has(word)) {
                return word;
            }
            again = true;
            return ` ${macros.get(word)} `;
        });
    }
    return text;
}

function tokens(text) {
    const out = [];
    const pattern = /\s*(?:(\d+\.\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+)|(\d+)|([A-Za-z_]\w*)|(\+\+|--|[-+*/<>=!]=|&&|\|\||[-+*/<>=!?:;,.(){}[\]]))/y;
    while (pattern.lastIndex < text.length) {
        const at = pattern.lastIndex;
        const match = pattern.exec(text);
        if (!match) {
            if (/^\s*$/.test(text.slice(at))) {
                break;
            }
            throw new Error(`GLSL: cannot read "${text.slice(at, at + 30).trim()}"`);
        }
        const [, float, int, word, sign] = match;
        out.push(float ? ['float', Number(float)] : int ? ['int', Number(int)] : word ? ['word', word] : ['sign', sign]);
    }
    return out;
}

/** Value = { type, value }: a number, a boolean, an array of numbers (vectors) or of values (arrays). */
const numberOf = (type) => (type === 'ivec2' ? 'int' : type in VECTORS ? 'float' : type);
const make = (type, value) => ({ type, value });
const wrong = (what) => {
    throw new Error(`GLSL: ${what}`);
};

/** a op b under GLSL ES 3.00's rules: no int turns into a float by itself. */
function arithmetic(a, b, op, name) {
    if (numberOf(a.type) !== numberOf(b.type) || !['int', 'float'].includes(numberOf(a.type))) {
        wrong(`${a.type} ${name} ${b.type}`);
    }
    const whole = numberOf(a.type) === 'int';
    const one = (p, q) => (whole ? Math.trunc(op(p, q)) : op(p, q));
    const wide = a.type in VECTORS ? a : b;
    if (!(wide.type in VECTORS)) {
        return make(a.type, one(a.value, b.value));
    }
    if (a.type in VECTORS && b.type in VECTORS && a.type !== b.type) {
        wrong(`${a.type} ${name} ${b.type}`);
    }
    return make(wide.type, wide.value.map((_, i) => one(a.type in VECTORS ? a.value[i] : a.value, b.type in VECTORS ? b.value[i] : b.value)));
}
const ARITHMETIC = { '+': (p, q) => p + q, '-': (p, q) => p - q, '*': (p, q) => p * q, '/': (p, q) => p / q };
const COMPARE = { '<': (p, q) => p < q, '>': (p, q) => p > q, '<=': (p, q) => p <= q, '>=': (p, q) => p >= q, '==': (p, q) => p === q, '!=': (p, q) => p !== q };

/** A built-in on floats, componentwise; the later arguments may be one float for all components. */
const each = (fn, arity) => (args, name) => {
    if (args.length !== arity || args.some(({ type }) => numberOf(type) !== 'float') || args.some(({ type }) => type !== args[0].type && type !== 'float')) {
        wrong(`${name}(${args.map(({ type }) => type)})`);
    }
    const [first] = args;
    return first.type === 'float' ? make('float', fn(...args.map(({ value }) => value)))
        : make(first.type, first.value.map((_, i) => fn(...args.map(({ type, value }) => (type === 'float' ? value : value[i])))));
};
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const vectors = (fn, count, result) => (args, name) => {
    if (args.length !== count || args.some(({ type }) => !(type in VECTORS) || type !== args[0].type)) {
        wrong(`${name}(${args.map(({ type }) => type)})`);
    }
    return make(result ?? args[0].type, fn(...args.map(({ value }) => value)));
};
const BUILT_IN = {
    floor: each(Math.floor, 1), ceil: each(Math.ceil, 1), fract: each((v) => v - Math.floor(v), 1), abs: each(Math.abs, 1), sqrt: each(Math.sqrt, 1), exp: each(Math.exp, 1),
    exp2: each((v) => 2 ** v, 1), log2: each(Math.log2, 1), sin: each(Math.sin, 1), cos: each(Math.cos, 1), tanh: each(Math.tanh, 1), asin: each(Math.asin, 1), acos: each(Math.acos, 1),
    min: each(Math.min, 2), max: each(Math.max, 2), pow: each((a, b) => a ** b, 2), mod: each((a, b) => a - b * Math.floor(a / b), 2),
    step: (args, name) => each((x, edge) => (x < edge ? 0 : 1), 2)([args[1], args[0]], name),
    clamp: each((v, lo, hi) => Math.min(Math.max(v, lo), hi), 3), mix: each((a, b, t) => a * (1 - t) + b * t, 3),
    atan: (args, name) => (args.length === 2 ? each(Math.atan2, 2) : each(Math.atan, 1))(args, name),
    dot: vectors(dot, 2, 'float'), length: vectors((v) => Math.hypot(...v), 1, 'float'), normalize: vectors((v) => v.map((c) => c / Math.hypot(...v)), 1),
    cross: vectors((a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], 2),
    textureSize: ([map]) => make('ivec2', [map.value.width, map.value.height]),
    texelFetch: ([map, at, level], name) => (at.type === 'ivec2' && level.type === 'int' ? make('vec4', map.value.texel(...at.value)) : wrong(`${name}(${at.type}, ${level.type})`)),
    texture2D: ([map, at], name) => (at.type === 'vec2' ? make('vec4', map.value.sample(...at.value)) : wrong(`${name}(${at.type})`)),
};

function construct(type, args) {
    if (!(type in VECTORS)) {
        const [{ value }] = args;
        return make(type, type === 'float' ? Number(value) : type === 'int' ? Math.trunc(Number(value)) : Boolean(value));
    }
    const flat = args.flatMap(({ value }) => value).map((v) => (type === 'ivec2' ? Math.trunc(v) : v));
    const size = VECTORS[type];
    if (args.length === 1 && !Array.isArray(args[0].value)) {
        return make(type, new Array(size).fill(flat[0]));
    }
    return flat.length === size || (args.length === 1 && flat.length > size) ? make(type, flat.slice(0, size)) : wrong(`${type} of ${flat.length} numbers`);
}

/**
 * Reads the text into its functions and globals. `run(name, globals, ...args)` calls one.
 */
function readShader(source, defined) {
    const list = tokens(preprocess(source, defined));
    let at = 0;
    const peek = (text) => list[at]?.[0] !== 'float' && list[at]?.[0] !== 'int' && list[at]?.[1] === text;
    const take = (text) => (peek(text) ? list[at++] : wrong(`"${text}" expected at "${list.slice(at, at + 6).map(([, v]) => v).join(' ')}"`));
    const skip = (text) => peek(text) && Boolean(list[at++]);
    const word = () => (list[at]?.[0] === 'word' ? list[at++][1] : wrong(`a name expected at "${list[at]?.[1]}"`));
    const TYPES = new Set(['float', 'int', 'bool', 'void', 'sampler2D', ...Object.keys(VECTORS)]);
    const isType = () => list[at]?.[0] === 'word' && (TYPES.has(list[at][1]) || ['const', 'highp', 'mediump', 'lowp'].includes(list[at][1]));
    const functions = new Map();

    const lookup = (env, name) => (name in env ? env[name] : wrong(`${name} is not declared`));
    const pick = (value, names) => {
        const parts = [...names].map((c) => value.value[FIELDS[c]] ?? wrong(`${value.type}.${names}`));
        return parts.length === 1 ? make(numberOf(value.type), parts[0]) : make(`vec${parts.length}`, parts);
    };

    function primary() {
        const [kind, value] = list[at] ?? wrong('the text ends early');
        if (kind === 'float' || kind === 'int') {
            at++;
            const constant = make(kind, value);
            return { get: () => constant };
        }
        if (skip('(')) {
            const inner = expression();
            take(')');
            return { get: inner.get };
        }
        const name = word();
        if (TYPES.has(name) && peek('[')) {
            take('[');
            const count = list[at++][1];
            take(']');
            const items = callArguments();
            return { get: (env) => {
                const values = items.map((item) => item.get(env));
                return values.length === count && values.every(({ type }) => type === name) ? make(`${name}[]`, values) : wrong(`${name}[${count}] of ${values.map(({ type }) => type)}`);
            } };
        }
        if (peek('(')) {
            const items = callArguments();
            if (TYPES.has(name)) {
                return { get: (env) => construct(name, items.map((item) => item.get(env))) };
            }
            return { get: (env) => {
                const values = items.map((item) => item.get(env));
                return functions.has(name) ? functions.get(name)(env, values) : (BUILT_IN[name] ?? wrong(`no function ${name}`))(values, name);
            } };
        }
        if (name === 'true' || name === 'false') {
            return { get: () => make('bool', name === 'true') };
        }
        return {
            get: (env) => lookup(env, name),
            set: (env, value) => {
                const target = lookup(env, name);
                if (target.constant || target.type !== value.type) {
                    wrong(`${value.type} into ${target.constant ? 'const ' : ''}${target.type} ${name}`);
                }
                target.value = Array.isArray(value.value) ? [...value.value] : value.value;
            },
        };
    }
    function callArguments() {
        const items = [];
        take('(');
        while (!peek(')')) {
            items.push(assignment());
            skip(',');
        }
        take(')');
        return items;
    }
    function postfix() {
        let node = primary();
        while (true) {
            const base = node;
            if (skip('.')) {
                const names = word();
                node = {
                    get: (env) => pick(base.get(env), names),
                    set: (env, value) => {
                        const whole = base.get(env);
                        const parts = names.length === 1 ? [value.value] : value.value;
                        if (parts.length !== names.length || numberOf(whole.type) !== numberOf(value.type)) {
                            wrong(`${value.type} into ${whole.type}.${names}`);
                        }
                        [...names].forEach((c, i) => {
                            whole.value[FIELDS[c]] = parts[i];
                        });
                    },
                };
            } else if (skip('[')) {
                const index = expression();
                take(']');
                node = { get: (env) => {
                    const whole = base.get(env);
                    const i = index.get(env);
                    const item = i.type === 'int' ? whole.value[i.value] : wrong(`[${i.type}]`);
                    return item === undefined ? wrong(`index ${i.value} of ${whole.value.length}`) : typeof item === 'number' ? make('float', item) : item;
                } };
            } else if (peek('++') || peek('--')) {
                const step = list[at++][1] === '++' ? 1 : -1;
                node = { get: (env) => {
                    const { type, value } = base.get(env);
                    base.set(env, make(type, value + step));
                    return make(type, value);
                } };
            } else {
                return node;
            }
        }
    }
    function unary() {
        if (skip('-')) {
            const node = unary();
            return { get: (env) => {
                const { type, value } = node.get(env);
                return make(type, Array.isArray(value) ? value.map((v) => -v) : -value);
            } };
        }
        if (skip('!')) {
            const node = unary();
            return { get: (env) => {
                const { type, value } = node.get(env);
                return type === 'bool' ? make('bool', !value) : wrong(`!${type}`);
            } };
        }
        if (skip('+')) {
            return unary();
        }
        return postfix();
    }
    const chain = (next, signs, join) => () => {
        let node = next();
        while (list[at]?.[0] === 'sign' && signs.includes(list[at][1])) {
            const sign = list[at++][1];
            const [left, right] = [node, next()];
            node = { get: (env) => join(sign, left, right, env) };
        }
        return node;
    };
    const math = (sign, left, right, env) => arithmetic(left.get(env), right.get(env), ARITHMETIC[sign], sign);
    const product = chain(unary, ['*', '/'], math);
    const sum = chain(product, ['+', '-'], math);
    const relation = chain(sum, ['<', '>', '<=', '>=', '==', '!='], (sign, left, right, env) => {
        const [a, b] = [left.get(env), right.get(env)];
        return a.type === b.type && !Array.isArray(a.value) ? make('bool', COMPARE[sign](a.value, b.value)) : wrong(`${a.type} ${sign} ${b.type}`);
    });
    const truth = (node, env) => {
        const { type, value } = node.get(env);
        return type === 'bool' ? value : wrong(`${type} where a bool belongs`);
    };
    const both = chain(relation, ['&&'], (_, left, right, env) => make('bool', truth(left, env) && truth(right, env)));
    const either = chain(both, ['||'], (_, left, right, env) => make('bool', truth(left, env) || truth(right, env)));
    function assignment() {
        const node = either();
        if (skip('?')) {
            const yes = assignment();
            take(':');
            const no = assignment();
            return { get: (env) => {
                // Both sides are typed, as a compiler types them.
                const [a, b] = [yes.get(env), no.get(env)];
                return a.type === b.type ? (truth(node, env) ? a : b) : wrong(`? ${a.type} : ${b.type}`);
            } };
        }
        for (const sign of ['=', '+=', '-=', '*=', '/=']) {
            if (skip(sign)) {
                const value = assignment();
                return { get: (env) => {
                    const next = sign === '=' ? value.get(env) : arithmetic(node.get(env), value.get(env), ARITHMETIC[sign[0]], sign);
                    (node.set ?? (() => wrong('not something to write to')))(env, next);
                    return next;
                } };
            }
        }
        return node;
    }
    const expression = assignment;

    /** `const vec4 A[2] = …, b;` after an optional qualifier; the statement form. */
    function declaration() {
        let constant = false;
        while (['const', 'highp', 'mediump', 'lowp'].includes(list[at][1])) {
            constant = list[at++][1] === 'const' || constant;
        }
        const type = word();
        const items = [];
        do {
            const name = word();
            let kind = type;
            if (skip('[')) {
                expression();
                take(']');
                kind = `${type}[]`;
            }
            items.push([name, kind, skip('=') ? assignment() : null]);
        } while (skip(','));
        take(';');
        return (env) => {
            for (const [name, kind, value] of items) {
                const got = value?.get(env) ?? make(kind, kind in VECTORS ? new Array(VECTORS[kind]).fill(0) : 0);
                if (got.type !== kind) {
                    wrong(`${got.type} into ${kind} ${name}`);
                }
                env[name] = { type: kind, value: Array.isArray(got.value) ? [...got.value] : got.value, constant };
            }
        };
    }
    function statement() {
        if (skip('{')) {
            const body = [];
            while (!skip('}')) {
                body.push(statement());
            }
            return (outer) => {
                const env = Object.create(outer);
                for (const run of body) {
                    const stop = run(env);
                    if (stop) {
                        return stop;
                    }
                }
                return undefined;
            };
        }
        if (skip('if')) {
            take('(');
            const test = expression();
            take(')');
            const yes = statement();
            const no = skip('else') ? statement() : null;
            return (env) => (truth(test, env) ? yes(env) : no?.(env));
        }
        if (skip('for')) {
            take('(');
            const first = skip(';') ? null : isType() ? declaration() : expressionStatement();
            const test = peek(';') ? null : expression();
            take(';');
            const step = peek(')') ? null : expression();
            take(')');
            const body = statement();
            return (outer) => {
                const env = Object.create(outer);
                first?.(env);
                for (let turns = 0; !test || truth(test, env); turns++) {
                    if (turns > 10000) {
                        wrong('a loop without an end');
                    }
                    const stop = body(env);
                    if (stop === 'break') {
                        break;
                    }
                    if (stop && stop !== 'continue') {
                        return stop;
                    }
                    step?.get(env);
                }
                return undefined;
            };
        }
        if (skip('return')) {
            const value = peek(';') ? null : expression();
            take(';');
            return (env) => ({ result: value?.get(env) ?? make('void', null) });
        }
        for (const jump of ['break', 'continue']) {
            if (skip(jump)) {
                take(';');
                return () => jump;
            }
        }
        return isType() ? declaration() : expressionStatement();
    }
    function expressionStatement() {
        const node = expression();
        take(';');
        return (env) => {
            node.get(env);
        };
    }

    const globals = [];
    const uniforms = [];
    while (at < list.length) {
        if (skip('uniform') || skip('varying')) {
            uniforms.push([list[at++][1], word()]);
            take(';');
            continue;
        }
        const start = at;
        while (['const', 'highp', 'mediump', 'lowp'].includes(list[at][1])) {
            at++;
        }
        const type = word();
        const name = word();
        if (!peek('(')) {
            at = start;
            globals.push(declaration());
            continue;
        }
        take('(');
        const parameters = [];
        while (!peek(')')) {
            while (['const', 'in', 'highp', 'mediump', 'lowp'].includes(list[at][1])) {
                at++;
            }
            const kind = word();
            if (kind !== 'void') {
                parameters.push([kind, word()]);
            }
            skip(',');
        }
        take(')');
        const body = statement();
        functions.set(name, (caller, values) => {
            const env = Object.create(caller.globals ?? caller);
            parameters.forEach(([kind, parameter], i) => {
                const value = values[i];
                if (value?.type !== kind) {
                    wrong(`${name}: ${value?.type} for ${kind} ${parameter}`);
                }
                env[parameter] = { type: kind, value: Array.isArray(value.value) ? [...value.value] : value.value };
            });
            const { result } = body(env) ?? { result: make('void', null) };
            return result.type === type ? result : wrong(`${name} gives ${result.type}, not ${type}`);
        });
    }
    return {
        uniforms,
        /** @param {Record<string, {type: string, value: unknown}>} given  Uniforms and gl_ inputs */
        run(name, given, ...values) {
            const env = Object.assign(Object.create(null), given);
            env.globals = env;
            globals.forEach((declare) => declare(env));
            const result = functions.get(name)(env, values);
            return { result, env };
        },
    };
}

// ── The scene's map, a renderer that only takes notes ─────────────────────

const FACE = 512;
/** The night sky's PMREM as Game holds it on desktop (three's PMREMGenerator _allocateTargets, _createRenderTarget). */
function sceneMap(face = FACE) {
    const target = new THREE.WebGLRenderTarget(3 * Math.max(face, 112), 4 * face, {
        magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, generateMipmaps: false, type: THREE.HalfFloatType, format: THREE.RGBAFormat,
        colorSpace: THREE.LinearSRGBColorSpace, depthBuffer: false,
    });
    target.texture.mapping = THREE.CubeUVReflectionMapping;
    return target;
}

/** @param {{links?: boolean, lost?: boolean}} [options] */
function noteRenderer({ links = true, lost = false } = {}) {
    const notes = [];
    let bound = null;
    const renderer = {
        debug: { onShaderError: () => notes.push('the game ends') },
        getContext: () => ({ isContextLost: () => lost }),
        getRenderTarget: () => bound,
        setRenderTarget(target) {
            bound = target;
        },
        render(mesh) {
            notes.push({ mesh, target: bound });
            if (!links) {
                renderer.debug.onShaderError();
            }
        },
    };
    return { renderer, notes };
}
/** What buildNightCarEnv reads of Game. */
const gameOf = (renderer, { tier = 'H', envRT = sceneMap() } = {}) => ({ renderer, envRT, renderTier: { tier }, scene: { environment: envRT?.texture ?? null, environmentRotation: new THREE.Euler() } });

await check('desktop Medium, High and Ultra get a picture; Low, no map and a lost context do not, and nothing is drawn for them', () => {
    for (const tier of ['M', 'H', 'U']) {
        assert.ok(buildNightCarEnv(gameOf(noteRenderer().renderer, { tier })), tier);
    }
    for (const [what, options, state] of [['Low', { tier: 'L' }, {}], ['no map', { envRT: null }, {}], ['a lost context', {}, { lost: true }]]) {
        const { renderer, notes } = noteRenderer(state);
        assert.equal(buildNightCarEnv(gameOf(renderer, options)), null, what);
        assert.deepEqual(notes, [], what);
    }
    // carFinish's own test hands it a Game without a renderer: today's car, no throw.
    assert.equal(buildNightCarEnv({ renderTier: { tier: 'H' } }), null);
});

const drawn = (() => {
    const { renderer, notes } = noteRenderer();
    const game = gameOf(renderer);
    const before = new THREE.WebGLRenderTarget(4, 4);
    renderer.setRenderTarget(before);
    const handler = renderer.debug.onShaderError;
    let released = 0;
    const dispose = THREE.ShaderMaterial.prototype.dispose;
    THREE.ShaderMaterial.prototype.dispose = function () {
        released++;
        dispose.call(this);
    };
    const picture = buildNightCarEnv(game);
    THREE.ShaderMaterial.prototype.dispose = dispose;
    return { game, renderer, notes, before, handler, released, picture, material: notes[0].mesh.material };
})();

await check('one draw, into a map of its own with the scene\'s size, format, filters and mapping; the target and Game\'s shader handler are as before, the material is released; dispose frees the map', () => {
    const { game, renderer, notes, before, handler, released, picture, material } = drawn;
    assert.equal(notes.length, 1);
    const { target } = notes[0];
    assert.equal(picture.texture, target.texture);
    assert.notEqual(target, game.envRT);
    assert.notEqual(picture.texture.source, game.envRT.texture.source, 'its own storage');
    for (const key of ['mapping', 'format', 'type', 'colorSpace', 'minFilter', 'magFilter', 'wrapS', 'wrapT', 'generateMipmaps', 'isRenderTargetTexture']) {
        assert.equal(picture.texture[key], game.envRT.texture[key], key);
    }
    assert.deepEqual([target.width, target.height, target.depthBuffer, target.samples, target.viewport.toArray()], [1536, 2048, false, 0, [0, 0, 1536, 2048]]);
    assert.equal(material.uniforms.tSky.value, game.envRT.texture, 'over the scene\'s sky');
    assert.equal(picture.rotation, game.scene.environmentRotation, 'turned as the scene\'s sky is');
    assert.equal(renderer.getRenderTarget(), before);
    assert.equal(renderer.debug.onShaderError, handler);
    assert.equal(released, 1);
    let freed = 0;
    target.addEventListener('dispose', () => freed++);
    picture.dispose();
    assert.equal(freed, 1);
});

await check('a shader that does not link: it throws, its map is freed, Game never hears of it and keeps its handler', () => {
    const { renderer, notes } = noteRenderer({ links: false });
    const handler = renderer.debug.onShaderError;
    const clone = THREE.WebGLRenderTarget.prototype.clone;
    let freed = 0;
    THREE.WebGLRenderTarget.prototype.clone = function () {
        const target = clone.call(this);
        target.addEventListener('dispose', () => freed++);
        return target;
    };
    assert.throws(() => buildNightCarEnv(gameOf(renderer)), /no program/);
    THREE.WebGLRenderTarget.prototype.clone = clone;
    assert.equal(freed, 1);
    assert.equal(notes.filter((note) => note === 'the game ends').length, 0);
    assert.equal(renderer.debug.onShaderError, handler);
    assert.equal(renderer.getRenderTarget(), null);
});

// ── The picture, through three's own lookup ───────────────────────────────

const [WIDTH, HEIGHT] = [3 * FACE, 4 * FACE];
const number = (value) => make('float', value);
const vector = (...value) => make(`vec${value.length}`, value);
const text = drawn.material.fragmentShader;
const shader = readShader(text);
/** The drawn map over a sky given by texel; every texel is worked out once. */
function drawnMap(sky, drawnBy = shader) {
    const known = new Map();
    const tSky = make('sampler2D', { width: WIDTH, height: HEIGHT, texel: sky });
    const texel = (x, y) => {
        const key = y * WIDTH + x;
        if (!known.has(key)) {
            known.set(key, drawnBy.run('main', { tSky, gl_FragCoord: vector(x + 0.5, y + 0.5, 0.5, 1), gl_FragColor: vector(0, 0, 0, 0) }).env.gl_FragColor.value);
        }
        return known.get(key);
    };
    // Linear filtering, as the map's.
    const sample = (u, v) => {
        const x = u * WIDTH - 0.5, y = v * HEIGHT - 0.5;
        const [i, j] = [Math.floor(x), Math.floor(y)];
        const [p, q] = [x - i, y - j];
        const row = (at) => texel(i, at).map((c, k) => c * (1 - p) + texel(i + 1, at)[k] * p);
        const upper = row(j + 1);
        return row(j).map((c, k) => c * (1 - q) + upper[k] * q);
    };
    return { texel, sample };
}
const lookup = readShader(`
#define ENVMAP_TYPE_CUBE_UV
#define CUBEUV_TEXEL_WIDTH ${1 / WIDTH}
#define CUBEUV_TEXEL_HEIGHT ${1 / HEIGHT}
#define CUBEUV_MAX_MIP ${Math.log2(FACE).toFixed(1)}
${THREE.ShaderChunk.cube_uv_reflection_fragment}`);
const mirrored = (map, direction, roughness) => lookup.run('textureCubeUV', {}, make('sampler2D', map), vector(...direction), number(roughness)).result.value;

const degrees = Math.PI / 180;
const towards = (azimuth, height) => [Math.cos(height * degrees) * Math.sin(azimuth * degrees), Math.sin(height * degrees), Math.cos(height * degrees) * Math.cos(azimuth * degrees)];
/** The bars by the book: degrees, radiance, and how the light rises and falls round the horizon under its flat top. */
const BARS = { count: 6, height: 27, softness: 2.5, mean: 1.2, swing: 1.9, light: 1.7, smooth: 0.1, colour: [1, 0.9, 0.74] };
/** The bars' light (before its colour) towards a direction on one of three's integer mip levels. */
function barsAt([x, y, z], mip) {
    const blur = blurOf(mip);
    const away = Math.sin(BARS.height * degrees) * y + Math.cos(BARS.height * degrees) * Math.hypot(x, z) - 1;
    const round = Math.max(BARS.mean + BARS.swing * Math.cos(BARS.count * Math.atan2(x, z)), 0);
    return Math.min(Math.exp(away / ((BARS.softness * degrees) ** 2 + blur ** 2)) * round * Math.max(1 - 4 * blur, 0), BARS.light) * (mip > 4 ? BARS.smooth : 1);
}
/** The blur (rad) of a level: its texel down to the 16 px faces, then three's own steps (EXTRA_LOD_SIGMA) to within 0.05. */
const blurOf = (mip) => (mip >= 4 ? 2 ** -mip : 0.1 * (4 - mip) + 0.03);
/** What a coat of this roughness mirrors: three mixes two levels. */
function coatAt(direction, roughness) {
    const mip = Math.max(-2, Math.min(Math.log2(FACE), lookup.run('roughnessToMip', {}, number(roughness)).result.value));
    const lower = Math.floor(mip);
    return barsAt(direction, lower) * (lower + 1 - mip) + barsAt(direction, lower + 1) * (mip - lower);
}
/** Directions spread evenly over the sphere. */
const sphere = (count) => Array.from({ length: count }, (_, i) => {
    const y = 1 - (2 * i + 1) / count;
    const r = Math.sqrt(1 - y * y);
    return [r * Math.sin(i * 2.399963), y, r * Math.cos(i * 2.399963)];
});

await check('the shader keeps GLSL ES 3.00\'s rules and names nothing by a reserved word', () => {
    const reserved = /^(flat|smooth|centroid|layout|half|fixed|sample|input|output|filter|common|partition|active|patch|resource|superp|short|long|double|unsigned|static|extern|inline|noinline|public|this|template|typedef|union|enum|class|goto|asm|cast|namespace|using|image\w+|[hd]vec\d|gl_\w+)$/;
    for (const [, name] of text.matchAll(/\b(?:float|int|bool|vec[234]|ivec2|sampler2D)\s+(\w+)/g)) {
        assert.doesNotMatch(name, reserved);
    }
    assert.deepEqual(shader.uniforms, [['sampler2D', 'tSky']]);
    // The reader does refuse what a driver refuses.
    for (const wrongText of ['void main() { float a = 1; }', 'void main() { float a = 2 * 0.5; }', 'void main() { vec3 a = vec2( 1.0 ); }', 'void main() { float a = b; }', 'void main() { if ( 1.0 ) discard; }']) {
        assert.throws(() => readShader(wrongText).run('main', {}), /GLSL/, wrongText);
    }
});

await check('every texel looks where three\'s own lookup finds it, on every face and level (the bars lie evenly, they would not tell a mirrored face)', () => {
    const towardsItself = text.replace(/gl_FragColor\.rgb \+= [^;]*;/, 'gl_FragColor.rgb = d;');
    assert.notEqual(towardsItself, text);
    const map = drawnMap(() => [0, 0, 0, 1], readShader(towardsItself));
    for (const roughness of [0, 0.0525, 0.1, 0.15, 0.2, 0.3, 0.45, 0.6, 0.8, 1]) {
        for (const direction of sphere(120)) {
            const got = mirrored(map, direction, roughness);
            assert.ok(Math.hypot(...direction.map((v, k) => v - got[k])) < 0.01, `${direction.map((v) => v.toFixed(3))} at ${roughness}: ${got.map((v) => v.toFixed(3))}`);
        }
    }
});

await check('three\'s own lookup finds every bar where the table puts it, at every roughness, and nothing else', () => {
    const map = drawnMap(() => [0, 0, 0, 1]);
    const middles = Array.from({ length: BARS.count }, (_, i) => towards((i * 360) / BARS.count, BARS.height));
    let worst = 0;
    let worstSharp = 0;
    for (const roughness of [0.0525, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.45, 0.6, 0.9, 1]) {
        for (const direction of [...sphere(160), ...middles]) {
            const expected = coatAt(direction, roughness);
            const got = mirrored(map, direction, roughness);
            BARS.colour.forEach((c, k) => {
                worst = Math.max(worst, Math.abs(got[k] - c * expected));
                worstSharp = roughness <= 0.15 ? Math.max(worstSharp, Math.abs(got[k] - c * expected)) : worstSharp;
            });
            if (direction[1] < -0.3 || roughness >= 0.6) {
                assert.ok(Math.max(...got.slice(0, 3)) < 0.005 * BARS.light, `${direction.map((v) => v.toFixed(2))} at ${roughness}: ${got}`);
            }
        }
    }
    assert.ok(worstSharp < 0.1 * BARS.smooth * BARS.light && worst < 0.12 * BARS.light, `${worstSharp.toFixed(4)} on a smooth coat, ${worst.toFixed(4)} on all (three filters faces of 16 px)`);
    // The red of the engine cover (coat 0.2 and rougher on screen) at the ceiling, the halo at a tenth of it, rubber none.
    for (const middle of middles) {
        assert.ok(coatAt(middle, 0.22) > 0.95 * BARS.light && coatAt(middle, 0.1) <= BARS.smooth * BARS.light + 1e-9 && coatAt(middle, 0.9) === 0);
    }
});

await check('the sky under it is the scene\'s, texel for texel on every level, and the bars add one warm white to it', () => {
    const sky = (x, y) => [x / 4096, y / 4096, ((x * 7 + y * 13) % 97) / 97, 1];
    const map = drawnMap(sky);
    let bright = 0;
    for (let i = 0; i < 4000; i++) {
        // Every level: half of the texels near the top, where the small ones are stacked.
        const y = i % 2 ? Math.floor((i * 0.61803) % 1 * HEIGHT) : HEIGHT - 1 - Math.floor(2 ** ((i / 4000) * 10));
        const x = Math.floor((i * 0.7548776) % 1 * WIDTH);
        const [r, g, b, a] = map.texel(x, y);
        const base = sky(x, y);
        const light = r - base[0];
        assert.ok(light > -1e-9 && light < BARS.light + 1e-6 && a === 1);
        assert.ok(Math.abs(g - base[1] - BARS.colour[1] * light) < 1e-6 && Math.abs(b - base[2] - BARS.colour[2] * light) < 1e-6);
        bright += light > 0.5 * BARS.smooth * BARS.light;
    }
    assert.ok(bright > 50);
    const [r, g, b] = BARS.colour;
    // The meter's own test for a saturated red is a share of 0.8 (lib/flash-meter.mjs).
    assert.ok(r / (r + g + b) < 0.45 && r - g - b < 0, 'a warm white, far from the meter\'s saturated red');
});

// ── No new program ────────────────────────────────────────────────────────

const template = await loadShippedCarTemplate();
/** A stand-in Game round real P26 rigs, a night on desktop (what carFinish.js and nightCarEnv.js read of it). */
function nightGame(renderer, { rivals = ['lazur'], tier = 'H' } = {}) {
    const envRT = sceneMap();
    const scene = { environment: envRT.texture, environmentRotation: new THREE.Euler() };
    const options = { lowPower: false, environment: scene.environment, environmentRotation: scene.environmentRotation };
    const carRig = buildCar();
    attachCarTemplate(carRig, template, options);
    return {
        renderer, envRT, scene, carRig, opponents: rivals.map((key) => ({ rig: buildOpponentRigFromTemplate(template, key, options) })),
        carEffects: {}, carTemplate: template, renderTier: { tier, paint: { detail: tier === 'M' ? 'basic' : 'full' } }, lowPower: false,
        lightingSnap: { ...createLightingSnapshot(), night: true, sunSpecular: 1, wet: 0 }, cockpitTunnel: 0, tunnelLit: false,
        camera: new THREE.PerspectiveCamera(), sun: { intensity: 1.6 }, cockpitLightRig: { cloudK: 1 }, atmosphere: { night: true }, disposed: false,
    };
}
const rigsOf = (game) => [game.carRig, ...game.opponents.map((opp) => opp.rig)];
/** Every material of a car that carries its own map (car.js setEnvironment). */
const mirrors = (rig) => [...new Set([...rig.paintMaterials, ...rig.wheelMaterials, ...rig.carMaterials.all, rig.haloGhost?.material])].filter((material) => material?.userData.ownEnv);
const wear = (game, texture, what) => rigsOf(game).forEach((rig, i) => mirrors(rig).forEach((material) => assert.equal(material.envMap, texture, `${what}: car ${i}, ${material.name}`)));
const disposeGame = (game) => rigsOf(game).forEach((rig) => rig.dispose());

await check('three\'s own cache key (WebGLPrograms, the installed source) is the same with the picture as with the scene\'s map for every P26 material; a map of another size changes it', async () => {
    const same = { get: (texture) => texture };
    const programs = new WebGLPrograms(
        { getRenderTarget: () => sceneMap(16), state: { buffers: { depth: { getReversed: () => false } } }, shadowMap: { enabled: true, type: THREE.PCFSoftShadowMap }, outputColorSpace: THREE.SRGBColorSpace, toneMapping: THREE.NeutralToneMapping },
        same, same, { has: () => true }, { precision: 'highp', getMaxPrecision: (precision) => precision, logarithmicDepthBuffer: false, vertexTextures: true }, {}, { numPlanes: 0, numIntersection: 0 },
    );
    const lights = { directional: [1, 1, 1, 1], point: [], spot: [1, 1, 1, 1], spotLightMap: [], rectArea: [], hemi: [1], directionalShadowMap: [1, 1, 1], pointShadowMap: [], spotShadowMap: [], numSpotLightShadowsWithMaps: 0, numLightProbes: 0 };
    const parametersOf = (material) => programs.getParameters(material, lights, [], new THREE.Scene(), new THREE.Mesh(template.geometries.lod0.body, material));
    const keys = (game) => rigsOf(game).flatMap(mirrors).map((material) => programs.getProgramCacheKey(parametersOf(material)));
    for (const tier of ['M', 'H']) {
        const game = nightGame(noteRenderer().renderer, { tier });
        carFinish.syncPlayerFinish(game, true);
        const { environment, environmentRotation } = game.scene;
        await carFinish.loading;
        const { texture } = game.carRig.environment;
        assert.notEqual(texture, environment, 'the picture is on');
        const withPicture = keys(game);
        rigsOf(game).forEach((rig) => rig.setEnvironment(environment, environmentRotation));
        const withSky = keys(game);
        assert.ok(withSky.length >= 10);
        assert.deepEqual(withPicture, withSky, tier);
        const paint = parametersOf(game.carRig.paintMaterials[0]);
        assert.deepEqual([paint.envMapMode, paint.envMapCubeUVHeight], [THREE.CubeUVReflectionMapping, 4 * FACE]);
        rigsOf(game).forEach((rig) => rig.setEnvironment(sceneMap(256).texture, environmentRotation));
        keys(game).forEach((key, i) => assert.notEqual(key, withSky[i], 'a smaller map is another program'));
        disposeGame(game);
    }
});

// ── Calm ──────────────────────────────────────────────────────────────────

await check('calm: at 110° a second, twice the lab laps\' fastest corner, a panel meets under two bars a second, and one frame of it at 30 fps moves the light by under a third of its ceiling', () => {
    const FASTEST = 110;
    assert.ok((BARS.count * FASTEST) / 360 < 2);
    let steepest = 0;
    for (const direction of sphere(4000).filter(([, y]) => y > 0)) {
        const azimuth = Math.atan2(direction[0], direction[2]) / degrees;
        const height = Math.asin(direction[1]) / degrees;
        steepest = Math.max(steepest, Math.abs(barsAt(towards(azimuth + FASTEST / 30, height), 4) - barsAt(direction, 4)));
    }
    assert.ok(steepest < BARS.light / 3, `${steepest.toFixed(2)} of ${BARS.light}`);
});

// ── On the cars, through carFinish.js ─────────────────────────────────────

const warnings = [];
const warn = console.warn;
console.warn = (...parts) => warnings.push(parts);

await check('on the cars: the player and every rival wear the picture, again after Game points them back at the sky and for a rival built later; the sky while the finish is off; a hundred frames draw nothing', async () => {
    const { renderer, notes } = noteRenderer();
    const game = nightGame(renderer, { rivals: ['lazur', 'pirin'] });
    const { environment, environmentRotation } = game.scene;
    carFinish.syncPlayerFinish(game, true);
    wear(game, environment, 'until it is drawn');
    await carFinish.loading;
    const { texture } = notes[0].target;
    wear(game, texture, 'drawn');
    rigsOf(game).forEach((rig) => rig.setEnvironment(environment, environmentRotation));
    carFinish.stepPlayerFinish(game);
    wear(game, texture, 'after Game pointed the cars at the sky');
    for (let i = 0; i < 100; i++) {
        carFinish.stepPlayerFinish(game);
    }
    assert.equal(notes.length, 1, 'one draw for the whole session');
    game.opponents.push({ rig: buildOpponentRigFromTemplate(template, 'dunav', { environment, environmentRotation }) });
    carFinish.syncRivalPaints(game);
    wear(game, texture, 'a rival built later');
    carFinish.syncPlayerFinish(game, false);
    wear(game, environment, 'the finish off');
    carFinish.syncPlayerFinish(game, true);
    wear(game, texture, 'and on again');
    disposeGame(game);
});

await check('a second start gets a picture of its own, and the first one\'s end does not reach it', async () => {
    const [first, second] = [noteRenderer(), noteRenderer()];
    const games = [nightGame(first.renderer), nightGame(second.renderer)];
    carFinish.syncPlayerFinish(games[0], true);
    await carFinish.loading;
    carFinish.syncPlayerFinish(games[1], true);
    await carFinish.loading;
    const [one, two] = [first.notes[0].target, second.notes[0].target];
    assert.notEqual(one, two);
    assert.equal(second.notes[0].mesh.material.uniforms.tSky.value, games[1].envRT.texture, 'over its own Game\'s sky');
    let freed = 0;
    two.addEventListener('dispose', () => freed++);
    one.dispose();
    disposeGame(games[0]);
    carFinish.stepPlayerFinish(games[1]);
    wear(games[1], two.texture, 'the second Game');
    assert.equal(freed, 0);
    disposeGame(games[1]);
});

await check('a shader that does not link leaves today\'s car and one warning, a lost context today\'s car and none', async () => {
    assert.deepEqual(warnings, []);
    for (const [state, expected] of [[{ links: false }, 1], [{ lost: true }, 1]]) {
        const { renderer, notes } = noteRenderer(state);
        const game = nightGame(renderer);
        carFinish.syncPlayerFinish(game, true);
        await carFinish.loading;
        carFinish.stepPlayerFinish(game);
        wear(game, game.scene.environment, JSON.stringify(state));
        assert.equal(notes.includes('the game ends'), false);
        assert.equal(warnings.length, expected);
        disposeGame(game);
    }
});
console.warn = warn;

console.log(`night-car-env: ${checks} checks.`);

// ── GPU: the shader on a real driver ──────────────────────────────────────

const expectations = [0.06, 0.12, 0.18, 0.24, 0.3, 0.5].flatMap((roughness) => sphere(24).filter(([, y]) => y > -0.3).map((direction) => [direction, roughness, coatAt(direction, roughness)]));

const { passed } = await runGpuHarness({
    name: 'night car env',
    minChecks: 4,
    module: `
import * as THREE from 'three';
import { buildNightCarEnv } from '/game/nightCarEnv.js';
import { finish, fail, record } from '/padok-harness.js';

try {
    const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas') });
    renderer.setSize(8, 8, false);
    let broken = 0;
    renderer.debug.onShaderError = () => broken++;
    // A dark sky with a gradient, through three's own generator at the game's desktop size.
    const cube = new THREE.WebGLCubeRenderTarget(512, { type: THREE.HalfFloatType });
    const sky = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false,
        vertexShader: 'varying vec3 v; void main() { v = position; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
        fragmentShader: 'varying vec3 v; void main() { vec3 d = normalize( v ); gl_FragColor = vec4( 0.05 + 0.04 * d, 1.0 ); }',
    }));
    const box = new THREE.Scene();
    box.add(sky);
    new THREE.CubeCamera(0.1, 10, cube).update(renderer, box);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envRT = pmrem.fromCubemap(cube.texture);
    pmrem.dispose();
    sky.material.dispose();

    // A car-like paint under the scene's map first: its program is the one the picture has to keep.
    const paint = new THREE.MeshPhysicalMaterial({ clearcoat: 1, envMap: envRT.texture });
    const car = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), paint);
    const scene = new THREE.Scene();
    scene.add(car);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 10);
    camera.position.z = 4;
    const screen = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType });
    const drawCar = () => {
        renderer.setRenderTarget(screen);
        renderer.render(scene, camera);
        renderer.setRenderTarget(null);
    };
    drawCar();
    const programs = renderer.info.programs.length;
    const picture = buildNightCarEnv({ renderer, envRT, scene: { environmentRotation: new THREE.Euler() }, renderTier: { tier: 'H' } });
    record('the shader links on this driver', picture !== null && broken === 0, broken + ' shader errors');
    record('the picture leaves no program behind', renderer.info.programs.length === programs, renderer.info.programs.length + ' of ' + programs);
    paint.envMap = picture.texture;
    drawCar();
    record('a car paint keeps its program under it', renderer.info.programs.length === programs, renderer.info.programs.length + ' of ' + programs);

    // Read back through three's lookup: one pixel a direction and roughness, the picture less the sky.
    const probe = new THREE.ShaderMaterial({
        uniforms: { envMap: { value: null }, d: { value: new THREE.Vector3() }, r: { value: 0 } },
        vertexShader: 'void main() { gl_Position = vec4( position, 1.0 ); }',
        fragmentShader: '#define ENVMAP_TYPE_CUBE_UV\\n#define CUBEUV_TEXEL_WIDTH ' + (1 / 1536) + '\\n#define CUBEUV_TEXEL_HEIGHT ' + (1 / 2048) + '\\n#define CUBEUV_MAX_MIP 9.0\\nuniform sampler2D envMap; uniform vec3 d; uniform float r;\\n#include <cube_uv_reflection_fragment>\\nvoid main() { gl_FragColor = textureCubeUV( envMap, d, r ); }',
        depthTest: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), probe);
    const pixel = new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType });
    const read = (map, direction, roughness) => {
        probe.uniforms.envMap.value = map;
        probe.uniforms.d.value.set(...direction);
        probe.uniforms.r.value = roughness;
        renderer.setRenderTarget(pixel);
        renderer.render(quad, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1));
        const out = new Float32Array(4);
        renderer.readRenderTargetPixels(pixel, 0, 0, 1, 1, out);
        renderer.setRenderTarget(null);
        return out;
    };
    const expected = ${JSON.stringify(expectations)};
    let worst = 0;
    for (const [direction, roughness, light] of expected) {
        const a = read(picture.texture, direction, roughness), b = read(envRT.texture, direction, roughness);
        ${JSON.stringify(BARS.colour)}.forEach((c, k) => { worst = Math.max(worst, Math.abs(a[k] - b[k] - c * light)); });
    }
    record('the bars stand on the sky as the CPU reading has them, at ' + expected.length + ' directions and roughnesses', worst < ${0.1 * BARS.light}, 'worst ' + worst.toFixed(4));
    picture.dispose();
} catch (error) {
    fail(error);
}
finish();
`,
});
if (passed > 0) {
    console.log(`night-car-env: ${passed} GPU checks.`);
}
