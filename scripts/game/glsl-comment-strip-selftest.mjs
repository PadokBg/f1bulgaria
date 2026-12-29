/**
 * The build-time GLSL comment and indentation stripper (glsl-comment-strip.mjs,
 * used by vite.config.js for the client and SSR builds):
 *   - the rules on hand-made literals: `//` and block comments go, an
 *     interpolation inside a comment keeps the comment, a backslash in a `//`
 *     comment keeps it, a continuation line keeps the line after it and its
 *     indentation, indentation goes at every other line start, spacing next
 *     to an interpolation or the literal's ends stays, CR LF reads as LF,
 *     escapes and interpolations pass byte for byte, untagged literals and
 *     code outside the literals are untouched;
 *   - every `/* glsl *\/` literal of resources/js/game: the GLSL tokens equal
 *     the original's with its comments removed by an independent rule, both
 *     on the raw text and on the cooked text the compiler receives (JS and
 *     GLSL continuations joined), the interpolations are the same text in the
 *     same order, no line keeps indentation unless a backslash joins it to
 *     the line before, stripping twice changes nothing, and the stripped
 *     module still parses as JavaScript (node --check);
 *   - no static string of any game module (any quote style) that occurs in
 *     tagged GLSL before stripping is missing after it (splice anchors must
 *     anchor on code, never on comments or indentation); a GLSL line the
 *     module assembles itself (pushed or joined) only keeps its text; the
 *     plugin's build hooks fail a build that loses one;
 *   - vite.config.js installs the plugin.
 *
 * The GPU side (every stripped program still links) is the real client build
 * played in the browser; the selftests and perf-capture build their own
 * harness without vite.config.js, so they run the unstripped text.
 *
 *   node scripts/game/glsl-comment-strip-selftest.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseAst } from 'rollup/parseAst';

import { glslCommentStrip, lostAnchors, scanTemplate, staticStrings, stripTaggedGlsl, taggedSegments } from './glsl-comment-strip.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const GAME_DIR = join(ROOT, 'resources', 'js', 'game');

let checks = 0;
const check = (name, test) => {
    try {
        test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
    console.log(`✓ ${name}`);
};

const strip = (code) => stripTaggedGlsl(code).code;

check('`//` and block comments go, so does indentation; newlines and code stay', () => {
    const source = 'const s = /* glsl */ `\n    uniform float uA; // the gain\n    // a whole line\n    float f(float x) { return x /* inline */ * 2.0; }\n    /* a block\n       over lines */\n    void main() {}\n`;';
    assert.equal(strip(source), 'const s = /* glsl */ `\nuniform float uA;\nfloat f(float x) { return x   * 2.0; }\nvoid main() {}\n`;');
});

check('a `//` comment that runs into an interpolation stays whole (its indentation goes)', () => {
    const source = 'const s = /* glsl */ `\n    // off: ${VALUE} too\n    float a;\n`;';
    assert.equal(strip(source), 'const s = /* glsl */ `\n// off: ${VALUE} too\nfloat a;\n`;');
});

check('a block comment across an interpolation stays; the next one goes', () => {
    const source = 'const s = /* glsl */ `/* x ${A} y */ float a; /* z */ float b;`;';
    assert.equal(strip(source), 'const s = /* glsl */ `/* x ${A} y */ float a;   float b;`;');
});

check('the rest of a kept comment after its interpolation opens nothing new', () => {
    // GLSL: the line comment runs to the newline, so `/* c` is comment text and
    // the next line is code; the block comment ends at the first `*/`.
    const line = 'const s = /* glsl */ `\n    // a ${X} b /* c\n    float y; */ float z; // gone\n`;';
    assert.equal(strip(line), 'const s = /* glsl */ `\n// a ${X} b /* c\nfloat y; */ float z;\n`;');
    const block = 'const s = /* glsl */ `/* a ${X} b // c */ float y; /* gone */`;';
    assert.equal(strip(block), 'const s = /* glsl */ `/* a ${X} b // c */ float y;  `;');
});

check('a backslash in a `//` comment keeps it (a continuation would extend it), and the joined line its indentation', () => {
    const source = 'const s = /* glsl */ `\n    float a; // note \\\n    float b;\n`;';
    assert.equal(strip(source), 'const s = /* glsl */ `\nfloat a; // note \\\n    float b;\n`;');
});

check('the line after a continuation stays, even when it empties', () => {
    const source = 'const s = /* glsl */ `\n    #define A(x) x \\\\\n    // gone\n    + 1.0\n`;';
    assert.equal(strip(source), 'const s = /* glsl */ `\n#define A(x) x \\\\\n\n+ 1.0\n`;');
});

check('indentation goes at line starts; a line joined by a GLSL or a JS continuation keeps it', () => {
    // `x\\` + newline in the source is a GLSL continuation (the cooked text
    // keeps one `\`), `float\` + newline a JS one (the cooked text joins the
    // lines): either way the joined line's spaces keep `float` and `a` apart.
    const source = 'const s = /* glsl */ `\n    #define B(x) x\\\\\n        + 1.0\n    float\\\n    a;\n\t\tvec3 c;\n`;';
    const stripped = strip(source);
    assert.equal(stripped, 'const s = /* glsl */ `\n#define B(x) x\\\\\n        + 1.0\nfloat\\\n    a;\nvec3 c;\n`;');
    // What the shader compiler receives: the cooked string.
    const cooked = new Function(`return ${stripped.slice(stripped.indexOf('`'), stripped.lastIndexOf('`') + 1)};`)();
    assert.equal(cooked, '\n#define B(x) x\\\n        + 1.0\nfloat    a;\nvec3 c;\n');
});

check('spacing next to an interpolation and at the literal\'s own ends stays', () => {
    // The first piece continues what stands before it on its line (`'x' + `
    // here), the last piece runs into `${…}` or the closing backtick.
    const source = 'const s = \'x\' + /* glsl */ `  float a;\n    float ${NAME}  = 1.0;\n        ${CHUNK}\n\tvec3 c; `;';
    assert.equal(strip(source), 'const s = \'x\' + /* glsl */ `  float a;\nfloat ${NAME}  = 1.0;\n${CHUNK}\nvec3 c; `;');
});

check('CR LF endings inside a literal read as LF; the code outside keeps its own', () => {
    const source = 'const s = /* glsl */ `\r\n    float a; // c\r\n\r\n    float b;\r\n`;\r\nconst t = 1;\r\n';
    assert.equal(strip(source), 'const s = /* glsl */ `\nfloat a;\nfloat b;\n`;\r\nconst t = 1;\r\n');
});

check('escapes, nested templates and braces inside interpolations pass byte for byte', () => {
    const source = 'const s = /* glsl */ `\\` // c\n${f({ a: `x // not glsl ${"}"}` })} /* k */ \\${not} end`;';
    assert.equal(strip(source), 'const s = /* glsl */ `\\`\n${f({ a: `x // not glsl ${"}"}` })}   \\${not} end`;');
});

check('untagged literals, other comments and the code outside are untouched', () => {
    const source = '// head\nconst url = `https://padok.bg // x`;\nconst css = /* css */ `a { b: c } /* d */`;\n/* glsl */ const n = 1;\n';
    assert.equal(strip(source), source);
});

check('scanTemplate reports the text segments around interpolations', () => {
    const code = '`a${b}c${`d${e}`}f`';
    const segments = [];
    const end = scanTemplate(code, 0, (from, to, interp) => segments.push([code.slice(from, to), interp]));
    assert.equal(end, code.length);
    assert.deepEqual(segments, [['a', true], ['c', true], ['f', false]]);
});

/**
 * Cooked GLSL tokens of a literal body with `${…}` replaced by a marker, after
 * an independent comment removal (regex, comments never span interpolations).
 *
 * @param {string} body
 * @returns {string[]}
 */
function tokens(body) {
    return body
        .replace(/\$\{[^}]*\}/g, ' @I@ ')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\/\/[^\n]*/g, '')
        .split(/\s+/)
        .filter(Boolean);
}

/**
 * Every tagged literal of a module: [body, interpolations].
 *
 * @param {string} code
 * @returns {Array<{body: string, interps: string[]}>}
 */
function literals(code) {
    const found = [];
    let from = code.indexOf('/* glsl */');
    while (from !== -1) {
        let tick = from + '/* glsl */'.length;
        while (/\s/.test(code[tick])) {
            tick++;
        }
        if (code[tick] !== '`') {
            from = code.indexOf('/* glsl */', tick);
            continue;
        }
        const pieces = [];
        const end = scanTemplate(code, tick, (a, b) => pieces.push([a, b]));
        const interps = [];
        for (let i = 0; i + 1 < pieces.length; i++) {
            interps.push(code.slice(pieces[i][1], pieces[i + 1][0]));
        }
        found.push({ body: code.slice(tick + 1, end - 1), interps });
        from = code.indexOf('/* glsl */', end);
    }
    return found;
}

const modules = readdirSync(GAME_DIR).filter((name) => name.endsWith('.js'));
let literalCount = 0;
let removed = 0;
const stripped = new Map();
for (const name of modules) {
    const code = readFileSync(join(GAME_DIR, name), 'utf8');
    const result = stripTaggedGlsl(code);
    if (result.literals > 0) {
        stripped.set(name, { before: code, after: result.code });
        literalCount += result.literals;
        removed += result.removed;
    }
}

check(`every tagged literal keeps its GLSL tokens and interpolations (${literalCount} literals in ${stripped.size} modules)`, () => {
    // A broken scan finds far fewer: 100 before car wave 4, 87 after it (the
    // car.glb patches in carModel.js went; carPaint.js has the P26's 14).
    assert.ok(literalCount >= 80, `only ${literalCount} tagged literals found`);
    for (const [name, { before, after }] of stripped) {
        const a = literals(before);
        const b = literals(after);
        assert.equal(b.length, a.length, `${name}: literal count`);
        for (let i = 0; i < a.length; i++) {
            assert.deepEqual(b[i].interps, a[i].interps, `${name} literal ${i}: interpolations`);
            const hasInterpComment = /\/\/[^\n]*\$\{|\/\*(?:(?!\*\/)[\s\S])*\$\{/.test(a[i].body);
            if (!hasInterpComment) {
                assert.deepEqual(tokens(b[i].body), tokens(a[i].body), `${name} literal ${i}: GLSL tokens`);
            }
            assert.ok(b[i].body.length <= a[i].body.length, `${name} literal ${i} grew`);
        }
        // Outside the literals nothing changes: the JS around them is identical.
        const outside = (code) => literals(code).reduce((rest, lit) => rest.replace(lit.body, ''), code);
        assert.equal(outside(after), outside(before), `${name}: code outside the literals changed`);
    }
});

/**
 * What the tagged literals of a module hand the shader compiler, as tokens
 * per literal: the cooked text (the parser has applied escapes and JS line
 * continuations) with `${…}` as a marker, GLSL `\` continuations joined, then
 * comments removed. Two tokens glued by a lost space show up here even when
 * a JS continuation hides them from the raw-text check above.
 *
 * @param {string} code
 * @returns {string[][]}
 */
function cookedTokens(code) {
    const found = [];
    const visit = (node) => {
        if (node === null || typeof node !== 'object') {
            return;
        }
        if (Array.isArray(node)) {
            node.forEach(visit);
            return;
        }
        if (node.type === 'TemplateLiteral' && code.slice(0, node.start).trimEnd().endsWith('/* glsl */')) {
            found.push(node.quasis.map((quasi) => quasi.value.cooked).join(' @I@ ')
                .replace(/\\\n/g, '')
                .replace(/\/\*[\s\S]*?\*\//g, ' ')
                .replace(/\/\/[^\n]*/g, '')
                .split(/\s+/)
                .filter(Boolean));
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

check('what the compiler receives keeps its tokens: cooked text, continuations joined', () => {
    for (const [name, { before, after }] of stripped) {
        const a = cookedTokens(before);
        const b = cookedTokens(after);
        assert.equal(b.length, a.length, `${name}: literal count`);
        for (let i = 0; i < a.length; i++) {
            assert.deepEqual(b[i], a[i], `${name} literal ${i}: cooked GLSL tokens`);
        }
    }
});

check('no line of tagged GLSL keeps indentation or a CR, except one joined to the line before by a backslash', () => {
    const indented = [];
    for (const [name, { after }] of stripped) {
        let from = after.indexOf('/* glsl */');
        while (from !== -1) {
            let tick = from + '/* glsl */'.length;
            while (/\s/.test(after[tick])) {
                tick++;
            }
            if (after[tick] !== '`') {
                from = after.indexOf('/* glsl */', tick);
                continue;
            }
            const end = scanTemplate(after, tick, (segmentFrom, segmentTo) => {
                const lines = after.slice(segmentFrom, segmentTo).split('\n');
                for (let index = 1; index < lines.length; index++) {
                    if (lines[index].includes('\r') || (/^[ \t]/.test(lines[index]) && !lines[index - 1].endsWith('\\'))) {
                        indented.push(`${name}: ${JSON.stringify(lines[index].slice(0, 60))}`);
                    }
                }
            });
            from = after.indexOf('/* glsl */', end);
        }
    }
    assert.deepEqual(indented, []);
});

check('stripping is idempotent: a stripped module strips to itself', () => {
    for (const [name, { after }] of stripped) {
        assert.equal(stripTaggedGlsl(after).code, after, name);
    }
});

/** A comment anchor, an indented anchor and two assembled GLSL lines (no anchors). */
const ANCHOR_CONTROL = [
    'const s = /* glsl */ `',
    '    float a;',
    '    // kind 1: the spark',
    '    float b;',
    '`;',
    'const comment = "// kind 1: the spark";',
    'const indented = "    float b;";',
    "const assembled = ['    float a;', '}'].join('\\n');",
    "const concatenated = '#include <x>\\n' + '    float b;';",
].join('\n');

/**
 * lostAnchors' input for a set of modules: their tagged segments before and
 * after stripping, and every module's static strings.
 *
 * @param {Map<string, {before: string, after: string}>} pairs stripped modules
 * @param {Array<{name: string, code: string}>} sources every module's original source
 * @returns {{anchors: number, lost: string[]}}
 */
function anchorsOf(pairs, sources) {
    const before = [];
    const after = [];
    for (const { before: code, after: strippedCode } of pairs.values()) {
        before.push(...taggedSegments(code));
        after.push(...taggedSegments(strippedCode));
    }
    const strings = sources.flatMap(({ name, code }) => staticStrings(code).map((entry) => ({ module: name, ...entry })));

    return lostAnchors({ before, after, strings });
}

check('every string a game module could anchor on in tagged GLSL is still there after stripping (all quote styles, across modules)', () => {
    // A module that patches GLSL by string anchors (particles.js splice, the
    // cockpit's U2 shadow injection, any module patching another's shader)
    // must anchor on code: the client build has no comments, no empty lines,
    // no trailing spaces and no indentation in tagged GLSL.
    const sources = modules.map((name) => ({ name, code: stripped.get(name)?.before ?? readFileSync(join(GAME_DIR, name), 'utf8') }));
    const { anchors, lost } = anchorsOf(stripped, sources);
    assert.ok(anchors >= 10, `only ${anchors} strings found in tagged GLSL: the scan is broken`);
    assert.deepEqual(lost, [], 'strings found in the GLSL only before stripping (anchor on code, never on comments or indentation)');
    console.log(`    ${anchors} code-like strings of the game modules occur in tagged GLSL; none is lost`);

    // The controls: the anchor particles.js had before the INT fix (a
    // comment) and an indented anchor are caught; an assembled line that
    // repeats a tagged line with its indentation (joined or concatenated) is
    // not an anchor.
    const pairs = new Map([['control.js', { before: ANCHOR_CONTROL, after: stripTaggedGlsl(ANCHOR_CONTROL).code }]]);
    const result = anchorsOf(pairs, [{ name: 'control.js', code: ANCHOR_CONTROL }]);
    assert.equal(result.anchors, 4, 'control: the comment, the indented anchor and the two assembled lines are found before');
    assert.deepEqual(result.lost, ['control.js: "// kind 1: the spark"', 'control.js: "    float b;"'], 'control: the comment and the indented anchor are lost after');
});

check('the plugin fails a build whose stripping loses an anchor, across modules, and passes one that anchors on code', () => {
    // The hooks as Rollup calls them: buildStart, transform and moduleParsed
    // per module, buildEnd. A lost anchor quietly disables a shader feature
    // at run time (same program count), so it has to stop the build.
    const run = (files) => {
        const plugin = glslCommentStrip();
        const context = {
            error(message) {
                throw new Error(typeof message === 'string' ? message : message.message);
            },
        };
        plugin.buildStart.call(context);
        for (const [id, code] of files) {
            const result = plugin.transform.call(context, code, id);
            plugin.moduleParsed.call(context, { id, code: result?.code ?? code });
        }
        plugin.buildEnd.call(context);
    };
    const shader = 'C:/padok/resources/js/game/shader.js';
    const patcher = '/srv/padok/resources/js/game/patcher.js';
    const outside = '/srv/padok/resources/js/Pages/Other.js';
    const glsl = 'export const FRAGMENT = /* glsl */ `\n    // the coat\n    float coat = 1.0;\n`;\n';
    assert.throws(
        () => run([[shader, glsl], [patcher, "export const AT = ['fragment', '    float coat = 1.0;'];\n"]]),
        (error) => error.message.includes('1 string anchor(s)') && error.message.includes('resources/js/game/patcher.js: "    float coat = 1.0;"'),
        'an indented anchor in another game module',
    );
    assert.throws(() => run([[shader, glsl], [patcher, "export const AT = '// the coat';\n"]]), /resources\/js\/game\/patcher\.js: "\/\/ the coat"/, 'a comment anchor');
    assert.doesNotThrow(() => run([[shader, glsl], [patcher, "export const AT = ['fragment', 'float coat = 1.0;'];\n"]]), 'an anchor on code');
    // Only the game modules are stripped and read for anchors.
    assert.doesNotThrow(() => run([[shader, glsl], [outside, "export const AT = '    float coat = 1.0;';\n"]]), 'a module outside resources/js/game');
    const windows = (id) => id.replaceAll('/', '\\');
    assert.throws(() => run([[windows(shader), glsl], [windows(patcher), "const at = '    float coat = 1.0;';\n"]]), /resources\/js\/game\/patcher\.js/, 'Windows ids');
});

check(`the stripped modules still parse (${(removed / 1024).toFixed(1)} KB of comments and indentation removed)`, () => {
    // 34 708 characters on 19.10.2026: 15 429 of comments, empty lines and
    // trailing spaces, 19 279 of indentation and CRs (step 7, W0.1).
    assert.ok(removed > 25000, `only ${removed} B removed`);
    const dir = mkdtempSync(join(tmpdir(), 'padok-glsl-strip-'));
    try {
        for (const [name, { after }] of stripped) {
            const file = join(dir, name.replace(/\.js$/, '.mjs'));
            writeFileSync(file, after);
            const run = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
            assert.equal(run.status, 0, `${name}: ${run.stderr}`);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

check('vite.config.js installs the plugin', () => {
    const config = readFileSync(join(ROOT, 'vite.config.js'), 'utf8');
    assert.match(config, /import \{ glslCommentStrip \} from '\.\/scripts\/game\/glsl-comment-strip\.mjs';/);
    assert.match(config, /plugins: \[(?:\s*\/\/[^\n]*)*\s*glslCommentStrip\(\),/);
});

console.log(`СЕЛФТЕСТ ОК: GLSL comment strip, ${checks} checks.`);
