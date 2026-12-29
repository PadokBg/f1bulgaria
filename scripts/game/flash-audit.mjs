/**
 * QA-3 flash audit of the living cockpit (plan v2 §10, conflict X14): the
 * real game, in the style where every flashing source is strongest, run
 * through the photosensitivity rules of lib/flash-meter.mjs.
 *
 *   node scripts/game/flash-audit.mjs [--track=marina_bay] [--weather=wet] [...]
 *   node scripts/game/flash-audit.mjs --self-check
 *
 * The worst style (X14): a night circuit, wet, the broadcast onboard style
 * on the High preset (bloom, the T7 shutter), the visor film held at D = 1,
 * every car's rear lamps held in the FAST (super clipping) pattern
 * (raceLife.forcedLampState, visualsV2 on), and in each capture a yellow
 * flag onset and a team-radio call (the RADIO glow). Two captures:
 * - launch: from the fifth start light to 2.5 s after lights out, so the
 *   launch upshifts' LED flashes and the grid's rear lamps are in it;
 * - close: the first moment a rival is at most --close-gap metres ahead
 *   (centre to centre; 7.6 m is a 2 m gap between the cars) on lap 1,
 *   then --seconds of following it.
 *
 * Harness: scripts/game/perf-capture.mjs (production build of Game.js,
 * virtual clock, seeded Math.random, headless Chrome on this machine's GPU).
 * The autopilot drives the player through Game.touch (at full throttle from
 * lights out in the launch capture). After every rendered frame the canvas is
 * downscaled (--scale, 4 → 480×270 at 1080p) in the same task and fed to the
 * meter. Presentation state only is forced: the lamp pattern, the visor
 * film's dirt, the flag zones' yellow output and the radio light; the sim is
 * never written.
 *
 * Three sessions on the same seed: the worst style; a control (dry, the
 * visor effects off, the rear lamps hidden, no flag, no radio); and `bare`,
 * the control with the post chain off as well (quality.postFx false: no T7
 * shutter, T4 jello, T6 bloom or grade; INT R4 review: the control alone
 * kept those, so they were subtracted as "scene motion"). Neither the sim
 * nor the camera depends on any of it, so all three draw the same frames
 * (the path hash checks it); a pixel that flashes in `bare` flashes because
 * the scene moves (scenery streaming past, the head's motion, a collision)
 * or with the cockpit display, which every session draws.
 *
 * Verdict per capture: the concurrent-area readings of the worst session
 * (general and red) and the per-pixel readings of the pixels the worst
 * style adds over `bare` (general and red) are all under the limit. The
 * pixels it adds over the control alone (the visor, lamps, flag, radio and
 * wet, without the post) bracket that from below. The literal rule (the
 * worst session's raw per-pixel readings, scene motion included) is
 * reported with its own pass/fail, next to the floor `bare` sets: which of
 * the per-pixel and the area rule binds is the owner's call.
 *
 * Output: report.json; per capture and session a PNG of its last frame with
 * the pixels that flash more than 3 times a second marked (yellow: more than
 * 3 transitions, orange: more than 3 flashes, magenta: red flashes) and the
 * worst windows outlined; per capture a mask of the added pixels. Exit 1 when
 * a capture fails the verdict, or the game or the page fails.
 *
 * Options (defaults in brackets):
 *   --track=marina_bay  a night circuit        --weather=wet     dry | wet
 *   --style=broadcast   broadcast | pilot      --preset=high     perf-capture preset
 *   --opponents=5       rivals                 --fps=64          virtual frame rate (*)
 *   --seconds=3         close capture length   --close-gap=7.6   m, centre to centre
 *   --scale=4           analysis downscale     --size=1920x1080  viewport
 *   --lamps=fast        fast | double | single | none (the forced lamp state)
 *   --out=<dir>         [<tmp>/padok-flash-audit/<timestamp>]
 *   --no-control        the worst style only (no difference; the raw per-pixel verdict)
 *   --no-bare           no post-off session (the verdict then uses the control)
 *   --no-cache          rebuild the harness    --timeout=1200    seconds
 *
 * (*) A power-of-two rate keeps the page clock's frame time exact (15.625 ms),
 * so both sessions step the same ticks. At 60 Hz every frame carries exactly
 * two 1/120 s ticks, and float noise from the clock's base (which differs per
 * session) can flip one at lights out: the sessions then drive apart.
 */

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { ROOT, harnessEntrySource, parseArgs, resolvePreset, runHarness } from './perf-capture.mjs';
import { FLASH_RULES, createFlashMeter, maskReading } from './lib/flash-meter.mjs';

/** ersModel LAMP_STATE by name (the harness page cannot import Node-side constants). */
const LAMP_STATES = Object.freeze({ none: -1, single: 1, double: 2, fast: 3 });

/**
 * The page side (serialised into the harness entry).
 *
 * @param {object} runtime  perf-capture's browser runtime
 * @param {object} config
 * @param {{createFlashMeter: Function, driveAutopilot: Function, resetAutopilotDriver: Function}} modules
 */
async function flashScenario(runtime, config, modules) {
    const { createFlashMeter: makeMeter, driveAutopilot, resetAutopilotDriver } = modules;
    const out = { notes: [], captures: [] };
    const { game } = await runtime.startGame();
    const canvas = game.renderer.domElement;
    const gl = game.renderer.getContext();
    const width = Math.max(16, Math.round(gl.drawingBufferWidth / config.scale));
    const height = Math.max(9, Math.round(gl.drawingBufferHeight / config.scale));
    const probe = document.createElement('canvas');
    probe.width = width;
    probe.height = height;
    const ctx2d = probe.getContext('2d', { willReadFrequently: true });
    ctx2d.imageSmoothingEnabled = true;
    ctx2d.imageSmoothingQuality = 'high';

    const ap = { steer: 0, throttle: 0, brake: 0 };
    let apOptions = { pace: 1 };
    const drive = () => {
        driveAutopilot(game.sim, ap, apOptions);
        game.touch.steer = -ap.steer;
        game.touch.throttle = ap.throttle;
        game.touch.brake = ap.brake;
    };

    game.setOnboardStyle(config.style);
    game.setOpponents(config.opponents);
    for (let i = 0; i < 20 && !game.running; i++) {
        game.start();
        await runtime.step(null);
    }
    if (game.launch) {
        // The lights-out hold comes from Math.random, whose seeded stream the
        // scene's presentation shares (the wet session draws more): one hold
        // for both sessions, so they start, and drive, the same race.
        game.launch.hold = 1;
    }
    game.setCameraMode('onboard');
    await runtime.step(null);
    resetAutopilotDriver(game.sim);
    apOptions = { pace: 1, others: (game.opponents ?? []).map((opp) => opp.sim) };

    // The forced presentation state; the control session turns every source off.
    const control = config.control === true;
    const life = game.raceLife ?? null;
    if (life && config.lampState >= 0 && !control) {
        life.forcedLampState = config.lampState;
    }
    if (control) {
        game.setVisorEffects(false);
    }
    const zones = game.flagZones;
    const zonesStep = zones.step;
    let flagHeld = false;
    zones.step = (dt, ctx) => {
        zonesStep.call(zones, dt, ctx);
        if (flagHeld) {
            zones.yellow = 1;
        }
    };
    const raiseFlag = () => {
        if (control) {
            return;
        }
        flagHeld = true;
        zones.yellow = 1;
        zones.onset++;
    };
    /** Before every frame: the film held at D = 1 (the control: the lamps hidden instead). */
    const holdSources = () => {
        if (control) {
            if (life?.lampMesh) {
                life.lampMesh.visible = false;
            }
            return;
        }
        const visor = game.visor;
        if (visor && visor.output.peel < 0 && visor.output.dirt < 0.99) {
            // D = dust + 0.8·bugs + grime = 1.
            visor.forceDirt(0.6, 0.5, 0);
        }
    };
    const sessionName = config.bare === true ? 'bare' : control ? 'control' : 'worst style';
    out.notes.push(`${sessionName}: running ${game.running}, visualsV2 ${game.visualsV2}, night ${game.atmosphere?.night === true}, weather ${game.weather}, `
        + `style ${game.getOnboardStyle()}, halo ${game.halo.visible}, composer ${Boolean(game.composer)}, bloom ${game.bloomPass?.strength ?? 'none'}, `
        + `lamps ${life ? life.forcedLampState : 'n/a'}, opponents ${game.opponents?.length ?? 0}, analysed ${width}×${height}`);

    /** The nearest rival ahead of the player within 12 m of its line, centre to centre (m), or Infinity. */
    const gapAhead = () => {
        const state = game.sim.state;
        const hx = Math.sin(state.heading);
        const hz = Math.cos(state.heading);
        let best = Infinity;
        for (const opp of game.opponents ?? []) {
            const s = opp.sim.state;
            const dx = s.x - state.x;
            const dz = s.z - state.z;
            if (dx * hx + dz * hz <= 0 || Math.abs(dx * hz - dz * hx) > 12) {
                continue;
            }
            best = Math.min(best, Math.hypot(dx, dz));
        }
        return best;
    };

    /**
     * One capture: every frame downscaled into the meter right after it is drawn.
     *
     * @param {string} name
     * @param {(frame: number) => boolean} keepGoing  Called before each frame
     * @param {'launch'|'drive'} mode  launch: no input until lights out, then
     *   the autopilot's steering at full throttle; drive: the autopilot
     */
    const capture = async (name, keepGoing, mode) => {
        const meter = makeMeter({ width, height, fps: config.fps });
        const facts = { gears: new Set(), minGap: Infinity, maxShutter: 0, maxLamps: 0, flagAt: null, radioAt: null, lightsOutAt: null, dirt: [], path: 0x811c9dc5 };
        const t0 = game.effectTime;
        let frame = 0;
        while (keepGoing(frame)) {
            const t = frame / config.fps;
            if (facts.flagAt === null && t >= 0.5) {
                raiseFlag();
                facts.flagAt = +(game.effectTime - t0).toFixed(3);
            }
            if (facts.radioAt === null && t >= 0.8) {
                if (!control) {
                    game.radioUntil = game.effectTime + 2.5;
                }
                facts.radioAt = +(game.effectTime - t0).toFixed(3);
            }
            holdSources();
            if (mode === 'drive') {
                drive();
            } else if (!game.launch) {
                drive();
                game.touch.throttle = 1;
                game.touch.brake = 0;
            } else {
                game.touch.steer = 0;
                game.touch.throttle = 0;
                game.touch.brake = 0;
            }
            const wasLaunching = Boolean(game.launch);
            await runtime.step(() => {
                ctx2d.drawImage(canvas, 0, 0, width, height);
                meter.addFrame(ctx2d.getImageData(0, 0, width, height).data);
            });
            if (wasLaunching && !game.launch && facts.lightsOutAt === null) {
                facts.lightsOutAt = +(game.effectTime - t0).toFixed(3);
            }
            facts.gears.add(game.drivetrain.gear);
            // The player's path (mm), hashed: both sessions must drive the same frames.
            facts.path = Math.imul(facts.path ^ Math.round(game.sim.state.x * 1000), 0x01000193) >>> 0;
            facts.path = Math.imul(facts.path ^ Math.round(game.sim.state.z * 1000), 0x01000193) >>> 0;
            facts.minGap = Math.min(facts.minGap, gapAhead());
            facts.maxShutter = Math.max(facts.maxShutter, game.gradePass?.postShutter ?? 0);
            facts.maxLamps = Math.max(facts.maxLamps, life?.lampMesh?.count ?? 0);
            if (frame % config.fps === 0) {
                facts.dirt.push(+(game.visor?.output.dirt ?? 0).toFixed(2));
            }
            frame++;
        }
        flagHeld = false;
        const result = meter.result();
        // The last frame (still in the probe canvas) with the flashing pixels marked.
        const classes = meter.classes();
        const image = ctx2d.getImageData(0, 0, width, height);
        const colours = [null, [255, 230, 0], [255, 120, 0], [255, 0, 255]];
        for (let i = 0; i < classes.length; i++) {
            const colour = colours[classes[i]];
            if (colour) {
                image.data[i * 4] = colour[0];
                image.data[i * 4 + 1] = colour[1];
                image.data[i * 4 + 2] = colour[2];
            }
        }
        ctx2d.putImageData(image, 0, 0);
        ctx2d.lineWidth = 1;
        for (const [reading, colour] of [[result.pixel, '#ff7800'], [result.redPixel, '#ff00ff'], [result.area, '#00ffff']]) {
            if (reading.worstWindow) {
                ctx2d.strokeStyle = colour;
                ctx2d.strokeRect(reading.worstWindow[0] + 0.5, reading.worstWindow[1] + 0.5, reading.worstWindow[2] - 1, reading.worstWindow[3] - 1);
            }
        }
        await runtime.post(`/__shot?name=${name}-${config.bare === true ? 'bare' : control ? 'control' : 'worst'}-flash-map.png`, probe.toDataURL('image/png'));
        const counts = meter.counts();
        const toBase64 = (bytes) => {
            let text = '';
            for (let i = 0; i < bytes.length; i += 0x8000) {
                text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
            }
            return btoa(text);
        };
        out.captures.push({
            name,
            ...result,
            counts: { general: toBase64(counts.general), red: toBase64(counts.red) },
            scene: {
                gears: [...facts.gears].sort(),
                minGapM: Number.isFinite(facts.minGap) ? +facts.minGap.toFixed(2) : null,
                maxPostShutter: +facts.maxShutter.toFixed(3),
                maxLampInstances: facts.maxLamps,
                flagAt: facts.flagAt,
                radioAt: facts.radioAt,
                lightsOutAt: facts.lightsOutAt,
                visorDirtPerSecond: facts.dirt,
                pathHash: facts.path,
            },
        });
    };

    // Launch: the fifth light to 2.5 s after lights out (the start holds the car; no input).
    game.touch.throttle = 0;
    let guard = 0;
    while (game.launch && (game.launch.prevLit ?? 0) < 5 && guard++ < 60 * config.fps) {
        holdSources();
        await runtime.step(null);
    }
    if (!game.launch) {
        out.notes.push('no start procedure (no rivals?): the launch capture starts at once');
    }
    let outFrame = -1;
    await capture('launch', (frame) => {
        if (outFrame < 0 && !game.launch) {
            outFrame = frame;
        }
        return frame < 12 * config.fps && (outFrame < 0 || frame - outFrame < 2.5 * config.fps || frame < config.seconds * config.fps);
    }, 'launch');

    // Close: follow until a rival is within the gap, then capture.
    let waited = 0;
    let closest = Infinity;
    while (waited < 90 * config.fps) {
        const gap = gapAhead();
        closest = Math.min(closest, gap);
        if (gap <= config.closeGap && Math.abs(game.sim.state.vForward) > 10) {
            break;
        }
        holdSources();
        drive();
        await runtime.step(null);
        waited++;
    }
    out.notes.push(`${sessionName}: close capture after ${(waited / config.fps).toFixed(1)} s of following; closest gap before it ${Number.isFinite(closest) ? closest.toFixed(1) : '∞'} m`);
    await capture('close', (frame) => frame < config.seconds * config.fps, 'drive');

    out.errors = runtime.errors.slice(0, 5);
    return out;
}

/**
 * Synthetic frames through the meter: rules that must hold before any
 * capture is trusted.
 */
function selfCheck() {
    const W = 64;
    const H = 36;
    const fps = 60;
    const run = (seconds, paint) => {
        const meter = createFlashMeter({ width: W, height: H, fps });
        const frame = new Uint8Array(W * H * 4);
        for (let f = 0; f < seconds * fps; f++) {
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const [r, g, b] = paint(f, x, y);
                    const p = (y * W + x) * 4;
                    frame[p] = r;
                    frame[p + 1] = g;
                    frame[p + 2] = b;
                    frame[p + 3] = 255;
                }
            }
            meter.addFrame(frame);
        }
        return meter.result();
    };
    const blink = (hz) => (f) => (Math.floor((f / fps) * hz * 2) % 2 === 0);
    const checks = [];
    const check = (name, fn) => {
        fn();
        checks.push(name);
    };

    check('a full-frame 5 Hz blink fails every general reading', () => {
        const r = run(2, (f) => (blink(5)(f) ? [230, 230, 230] : [20, 20, 20]));
        assert.equal(r.pixel.pass, false);
        assert.equal(r.area.pass, false);
        assert.equal(r.pass, false);
    });
    check('a full-frame 3 Hz blink (3 flashes a second) passes', () => {
        const r = run(3, (f) => (blink(3)(f) ? [230, 230, 230] : [20, 20, 20]));
        assert.equal(r.pixel.pass, true, JSON.stringify(r.pixel));
        assert.equal(r.area.pass, true, JSON.stringify(r.area));
        assert.equal(r.area.maxTransitionsPerSecond, 6);
    });
    check('a 10 Hz blink on 5% of a window passes on area, and is listed', () => {
        const r = run(2, (f, x, y) => (x >= 10 && x < 13 && y >= 10 && y < 13 && blink(10)(f) ? [255, 255, 255] : [30, 30, 30]));
        assert.equal(r.pass, true);
        assert.equal(r.pixel.pixels, 9);
    });
    check('a slow fade in one direction is a single transition', () => {
        const r = run(2, (f) => {
            const v = Math.round(20 + (200 * f) / (2 * fps));
            return [v, v, v];
        });
        assert.equal(r.pass, true);
        assert.equal(r.pixel.pixels, 0);
    });
    check('a 5 Hz red blink under the luminance step fails the red rule only', () => {
        const r = run(2, (f) => (blink(5)(f) ? [200, 0, 0] : [140, 0, 0]));
        assert.equal(r.pixel.pass, true, 'luminance change under 10%');
        assert.equal(r.redPixel.pass, false);
        assert.equal(r.redArea.pass, false);
        assert.equal(r.pass, false);
    });
    check('a scrolling stripe pattern flashes pixels but not the field (area reading passes)', () => {
        const r = run(2, (f, x) => (Math.floor((x + 2 * f) / 4) % 2 === 0 ? [230, 230, 230] : [20, 20, 20]));
        assert.equal(r.area.pass, true, JSON.stringify(r.area));
        assert.equal(r.pixel.pass, false);
    });
    check('a dark flicker between two levels above 0.8 is no flash', () => {
        const r = run(2, (f) => (blink(8)(f) ? [255, 255, 255] : [235, 235, 235]));
        assert.equal(r.pass, true);
    });
    return checks;
}

async function main() {
    const options = parseArgs(process.argv.slice(2), {
        track: 'marina_bay',
        weather: 'wet',
        style: 'broadcast',
        preset: 'high',
        opponents: 5,
        fps: 64,
        seconds: 3,
        closeGap: 7.6,
        scale: 4,
        size: '1920x1080',
        lamps: 'fast',
        out: '',
        noCache: false,
        timeout: 1200,
        selfCheck: false,
        noControl: false,
        noBare: false,
    });
    const checks = selfCheck();
    console.log(`flash meter self-check: ${checks.length} checks passed`);
    if (options.selfCheck) {
        return;
    }
    if (!(options.lamps in LAMP_STATES)) {
        throw new Error('--lamps is fast, double, single or none');
    }
    const [width, height] = options.size.split('x').map(Number);
    if (!(width > 0 && height > 0)) {
        throw new Error('--size expects WIDTHxHEIGHT');
    }
    const preset = resolvePreset(options.preset);
    const out = options.out || join(tmpdir(), 'padok-flash-audit', new Date().toISOString().replace(/[:.]/g, '-'));
    mkdirSync(out, { recursive: true });
    const gameDir = join(ROOT, 'resources', 'js', 'game').replaceAll('\\', '/');
    const meterPath = join(ROOT, 'scripts', 'game', 'lib', 'flash-meter.mjs').replaceAll('\\', '/');
    const entry = harnessEntrySource(flashScenario, [
        `import { driveAutopilot, resetAutopilotDriver } from ${JSON.stringify(`${gameDir}/autopilot.js`)};`,
        `import { createFlashMeter } from ${JSON.stringify(meterPath)};`,
    ], '{ createFlashMeter, driveAutopilot, resetAutopilotDriver }');
    const config = {
        track: options.track,
        fps: options.fps,
        seed: 1,
        quality: preset.quality,
        lowPower: preset.lowPower,
        camera: 'chase',
        weather: options.weather === 'wet' ? 'wet' : 'dry',
        fov: null,
        visualsV2: true,
        allowErrors: false,
        style: options.style,
        opponents: Math.max(0, Math.round(options.opponents)),
        seconds: options.seconds,
        closeGap: options.closeGap,
        scale: Math.max(1, options.scale),
        lampState: LAMP_STATES[options.lamps],
    };
    const session = async (control, bare = false) => {
        const label = bare ? 'bare' : control ? 'control' : 'worst';
        const quality = bare ? { ...(config.quality ?? {}), postFx: false } : config.quality;
        const report = await runHarness({
            entrySource: entry,
            config: { ...config, quality, control, bare, weather: control ? 'dry' : config.weather },
            gpu: 'hw',
            width,
            height,
            dpr: 1,
            timeoutSec: options.timeout,
            useCache: options.noCache !== true,
            onShot: (name, png) => writeFileSync(join(out, name), png),
            log: (line) => console.log(`[${label}] ${line}`),
        });
        writeFileSync(join(out, `session-${label}.json`), JSON.stringify(report, null, 2));
        if (report.failed) {
            throw new Error(`the ${label} session failed: ${report.error}\n${(report.errors ?? []).join('\n')}`);
        }
        return report;
    };
    const worst = await session(false);
    const control = options.noControl === true ? null : await session(true);
    const bare = options.noControl === true || options.noBare === true ? null : await session(true, true);
    const failAt = 2 * FLASH_RULES.maxFlashesPerSecond + 1;
    const decode = (base64) => new Uint8Array(Buffer.from(base64, 'base64'));
    const summary = { options: { ...options, width, height }, notes: [...worst.notes, ...(control?.notes ?? []), ...(bare?.notes ?? [])], captures: [] };
    let failed = false;
    for (const capture of worst.captures) {
        const [w, h] = capture.size;
        const row = {
            name: capture.name,
            frames: capture.frames,
            seconds: capture.seconds,
            size: capture.size,
            areaPx: capture.areaPx,
            scene: capture.scene,
            worst: { pixel: capture.pixel, pixelTransitionsOver3: capture.pixelTransitionsOver3, area: capture.area, redPixel: capture.redPixel, redArea: capture.redArea },
            control: null,
            added: null,
            bare: null,
            addedOverBare: null,
            literal: {
                pass: capture.pixel.pass && capture.redPixel.pass && capture.pixelTransitionsOver3.pass,
                pixel: capture.pixel.worstWindowShare,
                redPixel: capture.redPixel.worstWindowShare,
                transitionsOver3: capture.pixelTransitionsOver3.worstWindowShare,
            },
        };
        const general = decode(capture.counts.general);
        const red = decode(capture.counts.red);
        /** The pixels the worst style flashes and a baseline session does not. */
        const addedOver = (twin) => {
            const baseGeneral = decode(twin.counts.general);
            const baseRed = decode(twin.counts.red);
            const addedGeneral = general.map((v, i) => (baseGeneral[i] >= failAt ? 0 : v));
            const addedLiteral = general.map((v, i) => (baseGeneral[i] > FLASH_RULES.maxFlashesPerSecond ? 0 : v));
            const addedRed = red.map((v, i) => (baseRed[i] >= failAt ? 0 : v));
            return {
                reading: {
                    framesAligned: twin.frames === capture.frames && twin.scene.pathHash === capture.scene.pathHash,
                    pixel: maskReading(addedGeneral, failAt, w, h),
                    pixelTransitionsOver3: maskReading(addedLiteral, FLASH_RULES.maxFlashesPerSecond + 1, w, h),
                    redPixel: maskReading(addedRed, failAt, w, h),
                },
                addedGeneral,
                addedRed,
            };
        };
        const baseline = (twin) => ({ frames: twin.frames, scene: twin.scene, pixel: twin.pixel, pixelTransitionsOver3: twin.pixelTransitionsOver3, area: twin.area, redPixel: twin.redPixel, redArea: twin.redArea });
        const twin = control?.captures.find((c) => c.name === capture.name) ?? null;
        if (twin) {
            // A pixel the control flashes as well flashes with the scene's motion or the post, not a living source.
            row.control = baseline(twin);
            const added = addedOver(twin);
            row.added = added.reading;
            writeFileSync(join(out, `${capture.name}-added-mask.png`), maskPng(w, h, added.addedGeneral, added.addedRed, failAt));
        }
        const bareTwin = bare?.captures.find((c) => c.name === capture.name) ?? null;
        if (bareTwin) {
            // The floor: what the scene's motion, the head and the display flash with no post at all.
            row.bare = baseline(bareTwin);
            const added = addedOver(bareTwin);
            row.addedOverBare = added.reading;
            writeFileSync(join(out, `${capture.name}-added-over-bare-mask.png`), maskPng(w, h, added.addedGeneral, added.addedRed, failAt));
        }
        const perPixel = row.addedOverBare?.framesAligned ? row.addedOverBare : row.added?.framesAligned ? row.added : row.worst;
        row.perPixelBasis = perPixel === row.addedOverBare ? 'added over bare' : perPixel === row.added ? 'added over the control' : 'raw';
        row.pass = capture.area.pass && capture.redArea.pass && perPixel.pixel.pass && perPixel.redPixel.pass;
        failed ||= !row.pass;
        summary.captures.push(row);
    }
    writeFileSync(join(out, 'report.json'), JSON.stringify(summary, null, 2));
    console.log('');
    for (const note of summary.notes) {
        console.log(`  ${note}`);
    }
    const share = (reading) => `${reading.pixels} px, worst window ${(reading.worstWindowShare * 100).toFixed(1)}% of the limit`;
    for (const c of summary.captures) {
        const aligned = (reading) => (reading.framesAligned ? '' : ' (THE SESSIONS DROVE DIFFERENT FRAMES: the difference is not valid)');
        console.log(`\n${c.name}: ${c.pass ? 'PASS' : 'FAIL'} (area rule + per pixel ${c.perPixelBasis}; ${c.frames} frames, ${c.seconds} s, ${c.size.join('×')}, area limit ${c.areaPx} px a window)`);
        console.log(`  concurrent-area flashes (worst style): ${c.worst.area.maxTransitionsPerSecond} transitions in a second at most, red ${c.worst.redArea.maxTransitionsPerSecond} (fail at ${failAt})`);
        if (c.addedOverBare) {
            console.log(`  added over bare (every living source and the post): >3 flashes/s ${share(c.addedOverBare.pixel)}; red ${share(c.addedOverBare.redPixel)}; >3 transitions/s ${share(c.addedOverBare.pixelTransitionsOver3)}${aligned(c.addedOverBare)}`);
        }
        if (c.added) {
            console.log(`  added over the control (visor, lamps, flag, radio, wet): >3 flashes/s ${share(c.added.pixel)}; red ${share(c.added.redPixel)}; >3 transitions/s ${share(c.added.pixelTransitionsOver3)}${aligned(c.added)}`);
            console.log(`  control (the post kept): >3 flashes/s ${share(c.control.pixel)}; area ${c.control.area.maxTransitionsPerSecond}/s`);
        }
        if (c.bare) {
            console.log(`  bare (scene motion, head, display; no post): >3 flashes/s ${share(c.bare.pixel)}; red ${share(c.bare.redPixel)}; >3 transitions/s ${share(c.bare.pixelTransitionsOver3)}; area ${c.bare.area.maxTransitionsPerSecond}/s`);
        }
        console.log(`  literal rule, worst style raw per pixel: ${c.literal.pass ? 'PASS' : 'FAIL'}: >3 flashes/s ${share(c.worst.pixel)}; red ${share(c.worst.redPixel)}; >3 transitions/s ${share(c.worst.pixelTransitionsOver3)}`);
        console.log(`  scene: ${JSON.stringify(c.scene)}`);
    }
    console.log(`\nreport: ${join(out, 'report.json')}`);
    if (failed) {
        process.exitCode = 1;
    }
}

/**
 * A PNG of the added pixels (RGB): orange more than 3 flashes a second,
 * magenta red flashes, olive more than 3 transitions, dark grey steady.
 *
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} general
 * @param {Uint8Array} red
 * @param {number} failAt
 * @returns {Buffer}
 */
function maskPng(width, height, general, red, failAt) {
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) {
        const row = y * (width * 3 + 1);
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            const colour = red[i] >= failAt ? [255, 0, 255] : general[i] >= failAt ? [255, 120, 0] : general[i] > FLASH_RULES.maxFlashesPerSecond ? [120, 100, 0] : [16, 16, 16];
            raw[row + 1 + x * 3] = colour[0];
            raw[row + 2 + x * 3] = colour[1];
            raw[row + 3 + x * 3] = colour[2];
        }
    }
    const table = new Int32Array(256).map((_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        return c;
    });
    const crc = (bytes) => {
        let c = -1;
        for (const b of bytes) {
            c = table[(c ^ b) & 0xff] ^ (c >>> 8);
        }
        return (c ^ -1) >>> 0;
    };
    const chunk = (type, data) => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type), data]);
        const sum = Buffer.alloc(4);
        sum.writeUInt32BE(crc(body));
        return Buffer.concat([length, body, sum]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    });
}
