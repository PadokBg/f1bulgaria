/**
 * Build-time stripping of comments and indentation inside GLSL template
 * literals.
 *
 * The game's shaders carry their documentation as GLSL comments and are
 * indented with the JavaScript around them, and the minifier keeps
 * template-literal text verbatim, so every comment line and every indent
 * ships inside the lazy Game chunk (GamePageTest caps its size). Only
 * literals tagged `/* glsl *\/` are touched: the tag is the author's statement
 * that the text is GLSL, so `//` can never be part of a URL or a CSS value.
 *
 * Conservative by construction (a comment that cannot be removed safely stays):
 * - a `//` comment is removed up to its newline; one that runs into a `${…}`
 *   interpolation (the interpolated text would be commented out in GLSL) or
 *   holds a backslash (a line continuation would extend it) stays;
 * - a block comment that closes inside the same text segment becomes one space;
 *   one that spans an interpolation stays, and so does the rest of a kept
 *   comment after the interpolation;
 * - trailing spaces go, and lines left empty go unless the line before ends in a
 *   backslash (a preprocessor continuation would then swallow the next line);
 * - indentation goes at the start of a line, except on a line joined to the
 *   one before by a backslash (its spaces may separate two tokens); spacing
 *   next to an interpolation or the literal's own ends stays;
 * - CR LF line endings become LF (a template literal reads them so anyway);
 * - escapes (`\x`) are copied as they are, interpolations byte for byte.
 *
 * Code that splices shader text by string anchors (the cockpit's U2 shadow
 * injection, particles.js) finds nothing when its anchor carries a comment or
 * indentation the build removed, and the game then quietly runs without that
 * feature (a console.warn, same program count). So the plugin fails the build
 * when a static string of a game module occurs in tagged GLSL before
 * stripping and no longer after it (see lostAnchors).
 *
 * vite.config.js applies it to the builds of resources/js/game/**;
 * glsl-comment-strip-selftest.mjs pins the rules on every tagged literal.
 */

import { parseAst } from 'rollup/parseAst';

const TAG = '/* glsl */';

/**
 * Strip comments and indentation from one text segment of a template literal
 * (the raw source between the backtick or `}` and the next `${` or backtick).
 *
 * `state.mode` carries a comment that was kept open across an interpolation
 * into the next segment ('line' up to its newline, 'block' up to its `*\/`):
 * that text is still comment in GLSL, so nothing in it may be read as a new
 * comment (a `/*` inside a kept `//` comment opens nothing).
 *
 * @param {string} source
 * @param {boolean} endsAtInterpolation the segment is followed by `${`
 * @param {{mode: 'code'|'line'|'block'}} [state]
 * @returns {string}
 */
export function stripSegment(source, endsAtInterpolation, state = { mode: 'code' }) {
    // A template literal reads CR LF (and a lone CR) as LF, in its cooked and
    // raw text alike, so a module saved with CRLF endings gets the same rules.
    const raw = source.replace(/\r\n?/g, '\n');
    let out = '';
    let i = 0;
    if (state.mode === 'line') {
        const end = raw.indexOf('\n');
        const stop = end === -1 ? raw.length : end;
        out += raw.slice(0, stop);
        i = stop;
        state.mode = end === -1 ? 'line' : 'code';
    } else if (state.mode === 'block') {
        const end = raw.indexOf('*/');
        const stop = end === -1 ? raw.length : end + 2;
        out += raw.slice(0, stop);
        i = stop;
        state.mode = end === -1 ? 'block' : 'code';
    }
    while (i < raw.length) {
        const ch = raw[i];
        if (ch === '\\') {
            out += raw.slice(i, i + 2);
            i += 2;
            continue;
        }
        if (ch === '/' && raw[i + 1] === '/') {
            const end = raw.indexOf('\n', i);
            const stop = end === -1 ? raw.length : end;
            // Kept whole: a comment that runs into `${…}` (GLSL comments the
            // interpolated text out too) or holds a backslash (a JS or GLSL
            // line continuation would extend it).
            if (end === -1 ? endsAtInterpolation : raw.slice(i, stop).includes('\\')) {
                out += raw.slice(i, stop);
                if (end === -1) {
                    state.mode = 'line';
                }
            }
            i = stop;
            continue;
        }
        if (ch === '/' && raw[i + 1] === '*') {
            const end = raw.indexOf('*/', i + 2);
            if (end === -1) {
                // Spans an interpolation (or is unterminated): keep it whole.
                out += raw.slice(i);
                state.mode = 'block';
                i = raw.length;
                continue;
            }
            out += ' ';
            i = end + 2;
            continue;
        }
        out += ch;
        i += 1;
    }

    return tidyLines(out);
}

/**
 * Trailing spaces and indentation off; lines left empty dropped.
 *
 * - The first piece continues whatever stands before the segment on its line
 *   (the backtick, an interpolation, or text a `+` puts in front of the
 *   literal), so its leading spaces stay and it is never dropped. Every later
 *   piece starts a line, where GLSL ignores indentation.
 * - The last piece borders the next `${` or the closing backtick, so its
 *   trailing spaces stay (`float ${name}`).
 * - A line after one that ends in a backslash keeps its indentation and is
 *   never dropped, even when empty: a GLSL `\\` continuation or a JS line
 *   continuation joins it to that line, so its spaces separate tokens and its
 *   end ends a macro. Trailing spaces stay after a backslash: `\ ` is an
 *   escaped space, and without it the backslash would join the next line.
 *
 * @param {string} text
 * @returns {string}
 */
function tidyLines(text) {
    const lines = text.split('\n');
    const kept = [];
    for (let index = 0; index < lines.length; index++) {
        const first = index === 0;
        const last = index === lines.length - 1;
        const previous = kept.length > 0 ? kept[kept.length - 1] : '';
        const continued = !first && previous.endsWith('\\');
        let line = last ? lines[index] : lines[index].replace(/(?<!\\)[ \t]+$/, '');
        if (!first && !last && line.trim() === '' && !continued) {
            continue;
        }
        if (!first && !continued) {
            line = line.replace(/^[ \t]+/, '');
        }
        kept.push(line);
    }

    return kept.join('\n');
}

/**
 * Index just past the template literal that opens at `start` (a backtick),
 * walking interpolations with their nested strings, templates and braces.
 * Calls `onSegment(from, to, endsAtInterpolation)` for every text segment.
 *
 * @param {string} code
 * @param {number} start
 * @param {(from: number, to: number, endsAtInterpolation: boolean) => void} [onSegment]
 * @returns {number}
 */
export function scanTemplate(code, start, onSegment = () => {}) {
    let i = start + 1;
    let segment = i;
    while (i < code.length) {
        const ch = code[i];
        if (ch === '\\') {
            i += 2;
            continue;
        }
        if (ch === '`') {
            onSegment(segment, i, false);
            return i + 1;
        }
        if (ch === '$' && code[i + 1] === '{') {
            onSegment(segment, i, true);
            i = scanExpression(code, i + 2);
            segment = i;
            continue;
        }
        i += 1;
    }
    throw new Error(`unterminated template literal at offset ${start}`);
}

/**
 * Index just past the `}` that closes an interpolation opened before `start`.
 *
 * @param {string} code
 * @param {number} start
 * @returns {number}
 */
function scanExpression(code, start) {
    let depth = 1;
    let i = start;
    while (i < code.length) {
        const ch = code[i];
        if (ch === '`') {
            i = scanTemplate(code, i);
            continue;
        }
        if (ch === '\'' || ch === '"') {
            i += 1;
            while (i < code.length && code[i] !== ch) {
                i += code[i] === '\\' ? 2 : 1;
            }
            i += 1;
            continue;
        }
        if (ch === '{') {
            depth += 1;
        } else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
                return i + 1;
            }
        }
        i += 1;
    }
    throw new Error(`unterminated interpolation at offset ${start}`);
}

/**
 * Strip the comments and indentation of every `/* glsl *\/`-tagged template
 * literal in a module's source. Everything outside those literals is
 * returned unchanged.
 *
 * @param {string} code
 * @returns {{code: string, literals: number, removed: number}}
 */
export function stripTaggedGlsl(code) {
    let out = '';
    let cursor = 0;
    let literals = 0;
    let from = code.indexOf(TAG);
    while (from !== -1) {
        let tick = from + TAG.length;
        while (tick < code.length && /\s/.test(code[tick])) {
            tick += 1;
        }
        if (code[tick] !== '`') {
            from = code.indexOf(TAG, from + TAG.length);
            continue;
        }
        out += code.slice(cursor, tick + 1);
        let last = tick + 1;
        const state = { mode: 'code' };
        const end = scanTemplate(code, tick, (segmentFrom, segmentTo, endsAtInterpolation) => {
            // Interpolations between segments go through byte for byte.
            out += code.slice(last, segmentFrom);
            out += stripSegment(code.slice(segmentFrom, segmentTo), endsAtInterpolation, state);
            last = segmentTo;
        });
        out += code.slice(last, end);
        cursor = end;
        literals += 1;
        from = code.indexOf(TAG, end);
    }
    out += code.slice(cursor);

    return { code: out, literals, removed: code.length - out.length };
}

/**
 * Whether the template literal starting at `start` (its backtick) is tagged:
 * only whitespace between it and a preceding `/* glsl *\/`.
 *
 * @param {string} code
 * @param {number} start
 * @returns {boolean}
 */
function isTaggedAt(code, start) {
    let i = start;
    while (i > 0 && /\s/.test(code[i - 1])) {
        i -= 1;
    }

    return i >= TAG.length && code.slice(i - TAG.length, i) === TAG;
}

/**
 * The raw text segments (between the backtick or `}` and the next `${` or
 * backtick) of every `/* glsl *\/`-tagged literal of a module.
 *
 * @param {string} code
 * @returns {string[]}
 */
export function taggedSegments(code) {
    const segments = [];
    let from = code.indexOf(TAG);
    while (from !== -1) {
        let tick = from + TAG.length;
        while (tick < code.length && /\s/.test(code[tick])) {
            tick += 1;
        }
        if (code[tick] !== '`') {
            from = code.indexOf(TAG, from + TAG.length);
            continue;
        }
        const end = scanTemplate(code, tick, (segmentFrom, segmentTo) => {
            segments.push(code.slice(segmentFrom, segmentTo));
        });
        from = code.indexOf(TAG, end);
    }

    return segments;
}

/**
 * Every static string of a module (a string literal, or a template literal
 * with no interpolation that is not itself tagged GLSL), from rollup's
 * parser, so quotes inside comments, regexes and GLSL never pass for one.
 *
 * `line` marks a GLSL line the module assembles itself: an argument of
 * `.push(…)`, an element of an array literal that is `.join(…)`ed (the
 * surfaceShader/trackWear patches) or an operand of a `+` concatenation (the
 * decor.js flag ripple). Such a string is shader text, not an anchor, and may
 * repeat a tagged line with that line's indentation.
 *
 * @param {string} code
 * @returns {Array<{value: string, line: boolean}>}
 */
export function staticStrings(code) {
    const found = [];
    const isAssembledLine = (parent, grandparent, node) => {
        if (parent?.type === 'BinaryExpression' && parent.operator === '+') {
            return true;
        }
        if (parent?.type === 'CallExpression' && parent.arguments.includes(node)) {
            return parent.callee.type === 'MemberExpression' && parent.callee.property?.name === 'push';
        }

        return parent?.type === 'ArrayExpression'
            && grandparent?.type === 'MemberExpression'
            && grandparent.object === parent
            && grandparent.property?.name === 'join';
    };
    const visit = (node, parent = null, grandparent = null) => {
        if (node === null || typeof node !== 'object') {
            return;
        }
        if (Array.isArray(node)) {
            node.forEach((child) => visit(child, parent, grandparent));
            return;
        }
        if (node.type === 'Literal' && typeof node.value === 'string') {
            found.push({ value: node.value, line: isAssembledLine(parent, grandparent, node) });
        } else if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && !isTaggedAt(code, node.start)) {
            found.push({ value: node.quasis[0].value.cooked, line: isAssembledLine(parent, grandparent, node) });
        }
        for (const key of Object.keys(node)) {
            if (key !== 'type' && typeof node[key] === 'object') {
                visit(node[key], node, parent);
            }
        }
    };
    visit(parseAst(code));

    return found;
}

/**
 * The strings a build would break as splice anchors: static strings of the
 * game modules that occur in tagged GLSL before stripping but not after it.
 *
 * Only code-like strings count (GLSL punctuation, a comment marker, or more
 * than one word): single words ('three', 'front') only collide with comment
 * prose. An assembled GLSL line (see staticStrings) only has to keep its
 * text without the indentation.
 *
 * @param {{before: string[], after: string[], strings: Array<{module: string, value: string, line: boolean}>}} input
 *   the tagged segments of every module before and after stripping, and the
 *   static strings of every module
 * @returns {{anchors: number, lost: string[]}} how many strings occur in the
 *   GLSL before stripping, and `module: "string"` for each one lost after it
 */
export function lostAnchors({ before, after, strings }) {
    // One haystack per side; NUL never occurs in a module's strings or GLSL.
    const beforeText = before.join('\u0000');
    const afterText = after.join('\u0000');
    let anchors = 0;
    const lost = [];
    for (const { module, value: text, line } of strings) {
        const fragment = /[;(){}=#]|\/\/|\/\*/.test(text) || (text.length >= 8 && /\S\s+\S/.test(text));
        if (!fragment || text.includes('\u0000') || !beforeText.includes(text)) {
            continue;
        }
        anchors += 1;
        if (!afterText.includes(line ? text.trimStart() : text)) {
            lost.push(`${module}: ${JSON.stringify(text.slice(0, 70))}`);
        }
    }

    return { anchors, lost };
}

/**
 * Vite plugin: strip GLSL comments and indentation from the game modules of
 * a build, and fail the build when that breaks a string anchor.
 *
 * @param {{include?: RegExp}} [options]
 * @returns {import('vite').Plugin}
 */
export function glslCommentStrip({ include = /[\\/]resources[\\/]js[\\/]game[\\/][^?]*\.js$/ } = {}) {
    /** @type {Map<string, {before: string[], after: string[]}>} */
    let segments = new Map();
    /** @type {Map<string, Array<{value: string, line: boolean}>>} */
    let strings = new Map();
    const moduleName = (id) => id.replaceAll('\\', '/').replace(/^.*\/(resources\/js\/game\/)/, '$1');

    return {
        name: 'padok-glsl-comment-strip',
        apply: 'build',
        buildStart() {
            segments = new Map();
            strings = new Map();
        },
        transform(code, id) {
            if (!include.test(id) || !code.includes(TAG)) {
                return null;
            }
            const result = stripTaggedGlsl(code);
            if (result.literals > 0) {
                segments.set(id, { before: taggedSegments(code), after: taggedSegments(result.code) });
            }

            return result.removed > 0 ? { code: result.code, map: null } : null;
        },
        moduleParsed(info) {
            // Every game module, tagged or not: an anchor may live in a
            // module that patches another module's shader. Stripping only
            // touches tagged literals, so the parsed (stripped) module has
            // the same static strings as its source. (Parsed here rather than
            // through info.ast, a lazy getter that re-parses and may keep
            // the tree cached for the rest of the build.)
            if (include.test(info.id) && typeof info.code === 'string') {
                strings.set(info.id, staticStrings(info.code));
            }
        },
        buildEnd(error) {
            if (error) {
                return;
            }
            const before = [];
            const after = [];
            for (const pair of segments.values()) {
                before.push(...pair.before);
                after.push(...pair.after);
            }
            const all = [];
            for (const [id, list] of strings) {
                for (const entry of list) {
                    all.push({ module: moduleName(id), ...entry });
                }
            }
            const { lost } = lostAnchors({ before, after, strings: all });
            if (lost.length > 0) {
                this.error([
                    `${lost.length} string anchor(s) match tagged GLSL only before the build strips its comments and indentation,`,
                    'so the code that splices shader text on them would find nothing and the game would quietly run without it:',
                    ...lost.map((entry) => `  ${entry}`),
                    'Anchor on code: drop the comment text or the leading indentation from the anchor',
                    '(scripts/game/glsl-comment-strip.mjs; node scripts/game/glsl-comment-strip-selftest.mjs checks the tree).',
                ].join('\n'));
            }
        },
    };
}
