/**
 * Presentation purity of the living cockpit (plan v2 §6 row 43, L7): the
 * code that turns the race into what the wheel, the head and the flags show
 * must never change the race. Anti-cheat replays sim.js and race.js on the
 * server, so one stray write would make a lap the server rejects.
 *
 * Dynamic: one in-memory race on Monza (createSimFromData + createRace,
 * driveAutopilot; never the fixture writers) runs three times: plain, and
 * twice with Game's presentation frame loop around the same fixed steps (at
 * 144 Hz on the desktop path and 30 Hz on the phone path). The presentation
 * runs step every living module Game wires against write-trapping proxies of
 * sim, sim.state, race, race.entries[*] and opp.input (a write throws): the
 * presentation latches, the flag zones, the drivetrain's shift estimate, the
 * cockpit's actions and the chase camera with its head motion (onboard, the
 * style switched mid-race); since R2 also the car's life on every rig
 * (car.js updateCarRig with dyn.life, carLife), the rivals' presentation
 * drivetrains, the particle emitters and raceLife (ersModel, the rear-lamp
 * pattern and renderer, the haze target, raceWear: surfaceRule, carWear, the
 * veil), including the start procedure's grid frames (gridFrame,
 * holdParked) before the first tick and a wet second half; since R3 the
 * helmet visor (visor.js on a read-only track, with the bots' cached speed
 * plan, dirty films, automatic and manual tear-offs, the grid rule and a
 * request past the last film) whose gesture drives the cockpit's actions,
 * and the onboard post decisions (onboardPostView, the jello from the
 * head); since R4 the wet half as Game's setWeather drives it (row 13:
 * raceLife.setWet and the visor's rain: beads, trails, mist), the player's
 * own front-tyre mist emitter, the veil handed to the atmosphere and the
 * per-wheel surfaces the visor's dust reads. Only the fields Game itself hangs on a race entry (rig, _dyn,
 * drivetrain, emitter...) come back unwrapped. The player is steered off
 * once, so a recovery and its release are in the run. Every tick's car
 * states, the race result and the race trace must be the same bits in all
 * three runs, and the speed plan the bots share with the visor is unchanged.
 *
 * Static: the living modules never import sim.js, race.js, collisions.js,
 * autopilot.js or track.js, take only upper-case constants from physics.js,
 * and never assign through `.input.`, `sim.`, `race.` or `.state.`.
 *
 * The module list grew each round (R3: visor, onboardPostView; R4 added no
 * module, only the wet wiring above; car wave 4: rivalTags, carLinks and
 * carPaint, under the static checks).
 *
 *   node scripts/game/presentation-purity-selftest.mjs
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as THREE from 'three';
import { driveAutopilot, resetAutopilotDriver, speedPlanFor } from '../../resources/js/game/autopilot.js';
import { createChaseCamera } from '../../resources/js/game/camera.js';
import { buildCar, updateCarRig, updateRigLod } from '../../resources/js/game/car.js';
import { createCarLightUniforms, createShadeProbe, updateCarLight } from '../../resources/js/game/cockpitShadeProbe.js';
import { createLensExposure, lensExposure } from '../../resources/js/game/lensFlare.js';
import { createWetStreaks } from '../../resources/js/game/wetStreaks.js';
import { LIFE_OUT, createLife, gridRevsInto } from '../../resources/js/game/carLife.js';
import { circuitFor } from '../../resources/js/game/circuits.js';
import { createCockpitActions } from '../../resources/js/game/cockpitActions.js';
import { createActionOutputs, createCockpitEvents } from '../../resources/js/game/cockpitEvents.js';
import { createDevFx } from '../../resources/js/game/devFx.js';
import { COCKPIT_LAYOUT } from '../../resources/js/game/cockpitLayout.js';
import { createDrivetrain, shiftEta, updateDrivetrain } from '../../resources/js/game/drivetrain.js';
import { LAMP_STATE } from '../../resources/js/game/ersModel.js';
import { createFlagZones } from '../../resources/js/game/flagZones.js';
import { ParticleEffects } from '../../resources/js/game/particles.js';
import { createOnboardPostView, jelloUniform, onboardPostView } from '../../resources/js/game/onboardPostView.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import { createPresentationFeed, fillSplits } from '../../resources/js/game/presentationLatches.js';
import { RACE_TOTAL_LAPS, createRace, encodeRaceTrace, stepRace } from '../../resources/js/game/race.js';
import { createRaceLife } from '../../resources/js/game/raceLife.js';
import { createSimFromData } from '../../resources/js/game/sim.js';
import { VISOR_EVENTS } from '../../resources/js/game/cockpitShared.js';
import { createVisor } from '../../resources/js/game/visor.js';
import { TEAR_OFF_STACK } from '../../resources/js/game/visorTimeline.js';

const ROOT = new URL('../../', import.meta.url);
const MONZA = JSON.parse(readFileSync(new URL('public/game-tracks/monza.json', ROOT), 'utf8'));
const OPPONENTS = 3;
/**
 * The player is steered off at this tick (131 s in, lap 2, the rain on) until the sim recovers it. W3 (LB-A25)
 * re-picked it on the new line: at 75 s the off ran onto grass in the pilot style, the player then raced alone
 * 300-800 m behind the field, and the kerb strikes that had jolted the broadcast camera on the W2 line are gone.
 * The search tried 122, 125, 128, 131, 134 and 137 s in that order (the broadcast window after WET_FROM_TICK) and
 * took the first whose off reaches gravel in the broadcast style for at least 0.5 s with a rival within 110 m
 * ahead for at least 5 s of the wet part; the checks below re-check every path it feeds.
 */
const OFF_AT_TICK = 15720;
/** Safety cap: the race is over well before this (3 laps of Monza ≈ 250 s). */
const MAX_TICKS = 420 / FIXED_DT;
/** The start procedure shown before the first tick (Game #launchFrame: no sim step runs). */
const GRID_SECONDS = 3;
const LAUNCH_LIGHT_INTERVAL = 0.85;
/** From this tick on the track is wet (raceLife/particles setWet): the veil, spray and rain-lamp paths. */
const WET_FROM_TICK = 15000;
/** Game's LAUNCH_BITE_AT: the clutch bite, the third light (s after arming). */
const LAUNCH_BITE_AT = 2 * LAUNCH_LIGHT_INTERVAL;
/** A manual tear-off request this often (s, presentation time): with the automatic ones, the stack runs out. */
const TEAR_OFF_EVERY = 11;
/** FNV-1a of a float array's bits (the bots' speed plan the visor reads). */
const planHash = (array) => {
    const hash = createHash();
    for (let i = 0; i < array.length; i++) {
        hash.add(array[i]);
    }
    return hash.value();
};
/**
 * What Game hangs on a race entry for itself (setOpponents' Object.assign):
 * presentation state the proxies hand back unwrapped. Everything race.js
 * owns (sim, input, laps, overtake...) stays read-only.
 */
const GAME_KEYS = new Set(['rig', 'emitter', 'skidWriter', 'effects', 'drivetrain', 'prevX', 'prevZ', 'prevHeading', '_render', '_dyn']);

let checks = 0;
const check = (name, test) => {
    try {
        test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
};

/**
 * A deep write-trapping view: presentation code that assigns anything on
 * sim, race, an entry or their children throws. One cache per run keeps
 * identities (entry === race.playerLaps, entry.sim === sim) intact. Methods
 * come back unbound, so one called on a view runs with the view as `this`
 * and throws on its first write too.
 */
function readOnly(target, cache) {
    if (target === null || typeof target !== 'object') {
        return target;
    }
    const known = cache.get(target);
    if (known) {
        return known;
    }
    const refuse = (key) => {
        throw new Error(`presentation code wrote ${String(key)}`);
    };
    const proxy = new Proxy(target, {
        get(object, key) {
            const value = Reflect.get(object, key, object);
            return typeof value === 'function' || GAME_KEYS.has(key) ? value : readOnly(value, cache);
        },
        set: (object, key) => refuse(key),
        defineProperty: (object, key) => refuse(key),
        deleteProperty: (object, key) => refuse(key),
    });
    cache.set(target, proxy);
    return proxy;
}

/** FNV-1a over the bits of every entry's pose and speed, tick by tick. */
function createHash() {
    const scratch = new Float64Array(1);
    const bytes = new Uint8Array(scratch.buffer);
    let hash = 0x811c9dc5;
    return {
        add(value) {
            scratch[0] = value;
            for (let i = 0; i < 8; i++) {
                hash ^= bytes[i];
                hash = Math.imul(hash, 0x01000193) >>> 0;
            }
        },
        value: () => hash,
    };
}

/**
 * One race. `hz` null runs the plain race (no presentation code at all);
 * a number runs Game's presentation frame loop at that frame rate.
 * `stopAt` ends it early (ticks); `plant` is the mutation check's stray write;
 * `lowPower` runs the phone path (particles, raceLife and raceWear).
 *
 * @param {number|null} hz
 * @param {{stopAt?: number, plant?: ((tick: number, sim: object) => void)|null, lowPower?: boolean}} [options]
 */
function runRace(hz, { stopAt = MAX_TICKS, plant = null, lowPower = false } = {}) {
    const sim = createSimFromData(MONZA);
    const race = createRace(sim, OPPONENTS);
    resetAutopilotDriver(sim);
    const input = { steer: 0, throttle: 0, brake: 0 };
    const options = { pace: 1, others: race.opponents.map((opp) => opp.sim) };
    const hash = createHash();
    let tick = 0;
    let forcing = false;
    let forced = false;
    // Snapshot when the flag falls: a frame loop may run a few more ticks in that frame.
    let atResult = null;

    /** The fixed steps of one frame, exactly as Game's #step runs them. */
    const fixedSteps = (onTick) => {
        if (forcing && sim.recovering) {
            forcing = false;
        }
        if (!forced && tick >= OFF_AT_TICK) {
            forced = true;
            forcing = true;
        }
        if (forcing) {
            input.steer = 1;
            input.throttle = 0.6;
            input.brake = 0;
        } else {
            driveAutopilot(sim, input, options);
        }
        onTick?.before();
        const step = stepRace(race, input);
        tick++;
        for (const entry of race.entries) {
            const state = entry.sim.state;
            hash.add(state.x);
            hash.add(state.z);
            hash.add(state.heading);
            hash.add(state.vForward);
        }
        if (atResult === null && (race.result !== null || tick >= stopAt)) {
            atResult = { hash: hash.value(), ticks: tick, result: JSON.stringify(race.result), trace: encodeRaceTrace(race) };
        }
        plant?.(tick, sim);
        onTick?.after(step);
    };

    if (hz === null) {
        while (atResult === null) {
            fixedSteps(null);
            // Game clears the sim's render flag in its snap block (existing code, not the living wave).
            sim.snapRender = false;
        }
        return { ...atResult };
    }

    // ── Game's presentation state, as the constructor builds it ──────────
    const cache = new WeakMap();
    const view = (object) => readOnly(object, cache);
    const simView = view(sim);
    const raceView = view(race);
    const inputView = view(input);
    const events = createCockpitEvents();
    const feed = createPresentationFeed(events);
    const flagZones = createFlagZones(sim.track, MONZA_POSTS);
    const flagCtx = { sim: simView, race: raceView, attackGap: null };
    const train = createDrivetrain(false);
    const refs = { recordLapMs: null, recordSectorsMs: [null, null, null], personalLapMs: null, personalSectorsMs: [null, null, null] };
    const splits = [null, null, null];
    const outputs = createActionOutputs(COCKPIT_LAYOUT.buttons.length);
    const actions = createCockpitActions({ lowPower: false, layout: COCKPIT_LAYOUT, outputs });
    const telemetry = {
        events, time: 0, speedMs: 0, speedKph: 0, throttle: 0, brake: 0, rpm: 4000, gear: 1, upshiftRpm: 11900,
        manual: false, limiter: false, launch: false, shiftEta: -1, launchLit: 0, radio: 0, flagYellow: 0,
        flagBlue: 0, flagOnset: 0, attackBehind: 0, replay: false, reducedMotion: false, overtake: null,
    };
    const overtake = { available: false, active: false, charge: 0 };
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2200);
    // U2 (U-SHADOW): the shade probe and the car-light scalars, stepped like Game #stepShadows.
    const PROBE_STUB = { extensions: { has: () => true }, getRenderTarget: () => null, setRenderTarget() {}, render() {}, compile() {},
        getClearColor: (c) => c, getClearAlpha: () => 1, setClearColor() {}, clear() {} };
    const shadeProbe = createShadeProbe({ renderer: PROBE_STUB, track: simView.track });
    const carLight = createCarLightUniforms({ cockpit: null });
    const shadeCtx = { camera, carBodyMatrix: null, sunDir: new THREE.Vector3(0.3, 0.8, 0.2).normalize(), shadowLights: [], speed: 0, cut: 0 };
    const stepShade = (speed) => {
        shadeCtx.speed = speed;
        shadeCtx.cut = chase.cut;
        shadeCtx.carBodyMatrix = rig.body.matrixWorld;
        shadeProbe.step(dt, shadeCtx);
        shadeProbe.render(shadeCtx);
        updateCarLight(carLight, true, 0, 1, 1);
    };
    const halo = new THREE.Group();
    camera.add(halo);

    // R2, the car's life (visualsV2): real rigs, the particle emitters and
    // raceLife with its wear, as Game builds them (rivals get an emitter on
    // the desktop path only), and Game's own fields on the entries, as
    // setOpponents hangs them there.
    const scene = new THREE.Scene();
    const circuit = circuitFor(MONZA.slug);
    const particles = new ParticleEffects(scene, { lowPower, circuit, visualsV2: true });
    // U2 (U-RIG): the particles' camera motion and the wet streaks, as Game feeds them.
    const wetStreaks = createWetStreaks({ scene, lowPower, renderTier: null, visualsV2: true });
    const streakBuf = new Float32Array(40 * 8);
    const stepRig = (wetNow) => {
        particles.setCameraMotion(0, 0, -Math.abs(simView.state.vForward), chase.cut, 1 / 100);
        wetStreaks.update(dt, camera, wetNow ? 1 : 0, streakBuf, raceLife.lampEmitters(streakBuf));
    };
    const rig = buildCar();
    scene.add(rig.root, camera);
    // Game's player emitter carries the own front-tyre mist (R4, CL F4).
    const playerEmitter = particles.createEmitter(rig, { ownCar: true });
    // The atmosphere's veil input (raceWear → atmosphere.setVeil): recorded.
    const veilSink = { calls: 0, peak: 0 };
    const raceLife = createRaceLife({
        scene,
        track: sim.track,
        circuit,
        particles,
        atmosphere: {
            setVeil: (value) => {
                veilSink.calls++;
                veilSink.peak = Math.max(veilSink.peak, value);
            },
        },
        lowPower,
        quality: { shadows: lowPower ? 'low' : 'high' },
        visualsV2: true,
    });
    raceLife.attachPlayer(rig);
    raceLife.attachPlayerEffects(rig, null);
    const idle = (dyn) => {
        dyn.gLong = 0;
        dyn.gLat = 0;
        dyn.brake = 0;
        dyn.throttle = 0;
        dyn.lockF = 0;
        dyn.lockR = 0;
        dyn.spin = 0;
        dyn.kerbSide = 0;
        dyn.rumble = 0;
    };
    const newDyn = (seed) => ({ gLong: 0, gLat: 0, brake: 0, throttle: 0, lockF: 0, lockR: 0, spin: 0, kerbSide: 0, rumble: 0, life: createLife(seed) });
    const playerDyn = newDyn(0);
    race.opponents.forEach((opp, i) => {
        const oppRig = buildCar();
        scene.add(oppRig.root);
        Object.assign(opp, {
            rig: oppRig,
            emitter: lowPower ? null : particles.createEmitter(oppRig),
            drivetrain: createDrivetrain(false),
            _render: {},
            _dyn: newDyn(i + 1),
        });
        raceLife.attachRival(view(opp), i);
    });
    const oppViews = race.opponents.map((opp) => view(opp));
    const lifeCtx = {
        race: raceView,
        sim: simView,
        state: simView.state,
        camera,
        lit: 0,
        elapsed: 0,
        racing: false,
        reducedMotion: false,
        motionScale: 1,
        onboard: true,
        night: false,
        wet: false,
        cutSerial: 0,
    };
    const gridRpm = new Float64Array(1);

    const chase = createChaseCamera(camera, sim.track, { circuit, rig, halo, steeringWheel: new THREE.Group() });
    chase.setMode('onboard');
    chase.snap(simView.state, simView.surface);
    const render = {};

    // R3, the helmet visor as Game builds it (row 6): the bots' cached speed
    // plan (read, never written: hashed before and after), the track through
    // the write trap, a grid film. Its input is filled as #updateVisor fills it.
    const plan = speedPlanFor(sim.track, 1);
    const planBefore = planHash(plan);
    const visor = createVisor({ track: simView.track, circuit, lowPower, planSpeeds: plan });
    visor.reset(true);
    const visorInput = {
        speed: 0, offSurface: null, sandTerrain: false, onKerb: false, throttle: 0, brake: 0, gLat: 0,
        wheelAngle: 0, trackIndex: null, draft: 0, spray: Number.NaN, wheelsOff: 0, wheelSurface: null,
        rain: Number.NaN, tunnel: 0, night: 0, onboard: true, replay: false, launch: false,
        launchBiteEta: Infinity, recovering: false, finished: false, aspect: 16 / 9, fovV: camera.fov,
        renderScale: 1, gradePath: !lowPower,
    };
    const post = createOnboardPostView();
    // U2 (U-POST): the lens model reads no sim state.
    const lens = createLensExposure();
    const lensInput = { profile: 'onboard', sunDirView: { x: 0.05, y: 0.42, z: -0.9 }, frame: { fovV: 46.7, aspect: 16 / 9 }, haloVis: 1, cloudT: 1, night: false, sunColor: null, sunSprite: 1, wet: 0, gain: 1, exposure: 1, dirt: 0, flickerSafe: false };
    const postSettings = {
        highShadows: !lowPower, autoStage: 0, reducedMotion: false, motionBlur: !lowPower,
        night: false, tunnel: false, wet: false, preset: 'day',
    };
    const jello = new Float32Array(4);
    /** The visor's step of one frame (Game #updateVisor): its events as Game dispatches them. */
    const stepVisor = (launch, elapsed) => {
        const state = simView.state;
        visorInput.speed = Math.abs(state.vForward);
        visorInput.offSurface = simView.offSurface ?? null;
        visorInput.onKerb = simView.onKerb === true;
        visorInput.throttle = state.throttlePedal ?? inputView.throttle;
        visorInput.brake = state.brakePedal ?? inputView.brake;
        visorInput.gLat = chase.gLat;
        visorInput.trackIndex = simView.trackIndexHint;
        visorInput.draft = raceView.playerDraft;
        visorInput.spray = raceLife.veil;
        visorInput.wheelsOff = raceLife.playerWheelsOff;
        visorInput.wheelSurface = raceLife.playerWheelSurface;
        visorInput.launch = launch;
        visorInput.launchBiteEta = launch ? Math.max(0, LAUNCH_BITE_AT - elapsed) : Infinity;
        visorInput.recovering = simView.recovering === true;
        visorInput.finished = raceView.result !== null;
        visorInput.fovV = camera.fov;
        visor.update(visorInput, dt);
        const events = visor.output.events;
        if ((events & VISOR_EVENTS.PEEL_START) !== 0) log.peels++;
        if ((events & VISOR_EVENTS.TUG) !== 0) chase.nudgeHead('tearOff');
        if ((events & VISOR_EVENTS.DENIED) !== 0) log.denied++;
        if (visor.output.gesture.active) log.gestureFrames++;
        if (visor.output.dropCount > 0) log.beadFrames++;
        log.visorMistPeak = Math.max(log.visorMistPeak, visor.output.mist);
        // Every new film is dirtied at once (the ?visor=tearoff hook), so the automatic pull comes back.
        if (visor.output.film !== log.film && visor.output.peel < 0) {
            log.film = visor.output.film;
            visor.forceDirt(0.55, 0.2, 0);
        }
    };
    /** Game #updatePostFx's style decisions and the jello from the head (row 35). */
    const stepPost = () => {
        postSettings.wet = wet;
        onboardPostView(chase.getOnboardStyle(), postSettings, post);
        lensInput.gain = post.flare;
        lensInput.wet = wet ? 1 : 0;
        lensExposure(lens, lensInput);
        if (lens.active) log.lensFrames++;
        jelloUniform(jello, chase, post.jello);
        if (post.shutter > 0) log.shutterFrames++;
        if (jello[0] > 0) log.jelloFrames++;
    };

    const log = {
        shifts: 0, releases: 0, releaseShifts: 0, laps: 0, outLaps: 0, sectors: 0, ot: 0, yellowFrames: 0,
        paddleFrames: 0, styleSwitches: 0, cuts: chase.cut, onsets: 0,
        gridFrames: 0, lampFrames: 0, hazeFrames: 0, wheelsOffFrames: 0, veilPeak: 0, ersStates: 0,
        launches: 0, kicks: 0, rivalKicks: 0, lensFrames: 0,
        film: -1, peels: 0, denied: 0, gestureFrames: 0, gridRequests: 0, shutterFrames: 0, jelloFrames: 0,
        planUnchanged: false,
        beadFrames: 0, visorMistPeak: 0, mistAlivePeak: 0, sprayAlivePeak: 0, offWheelFrames: 0, veilCalls: 0, atmosphereVeilPeak: 0,
    };
    const dt = 1 / hz;
    let now = 0;
    let accumulator = 0;
    let outLapReported = false;
    let lastLap = 0;
    let lastSector = 0;
    let lastOt = 0;
    let lastGuardedShift = 0;
    let wet = false;
    const ersSeen = new Set();

    // The start procedure first (Game #launchFrame: no tick runs): the parked
    // cars rev and buzz on their grid revs, the onboard eye holds, the lamps
    // and the haze target run.
    for (let elapsed = dt, first = true; elapsed <= GRID_SECONDS; elapsed += dt, first = false) {
        const lit = Math.min(5, Math.floor(elapsed / LAUNCH_LIGHT_INTERVAL) + 1);
        idle(playerDyn);
        const life = playerDyn.life;
        life.rpm = 8800 + lit * 350;
        life.shifted = 0;
        life.gear = train.gear;
        life.snap = first;
        updateCarRig(rig, simView.state, simView.surface, dt, playerDyn);
        for (let i = 0; i < race.opponents.length; i++) {
            const opp = race.opponents[i];
            idle(opp._dyn);
            gridRpm[0] = elapsed;
            gridRevsInto(gridRpm, 0, i, lit);
            opp._dyn.life.rpm = gridRpm[0];
            opp._dyn.life.snap = first;
            updateCarRig(opp.rig, oppViews[i].sim.state, oppViews[i].sim.surface, dt, opp._dyn);
            updateRigLod(opp.rig, camera, raceLife.heroes.weight[i] ?? 0, true);
        }
        now += dt;
        chase.holdParked(dt);
        lifeCtx.lit = lit;
        lifeCtx.elapsed = elapsed;
        raceLife.gridFrame(dt, lifeCtx);
        stepShade(0);
        stepRig(wet);
        // T on the grid: early enough to finish before the bite, then too late (plan X10).
        if (first || (elapsed >= LAUNCH_BITE_AT - 0.5 && elapsed - dt < LAUNCH_BITE_AT - 0.5)) {
            visor.requestTearOff();
            log.gridRequests++;
        }
        stepVisor(true, elapsed);
        stepPost();
        log.gridFrames++;
    }
    lifeCtx.racing = true;
    // Game #launchFrame: gridRace left the player's snapRender set, and the first driving frame consumes it. The car
    // has not moved since the grid posed it, so for its life that frame is no teleport (Game.js gridSnapPending):
    // the standing start is the launch edge.
    let gridSnapPending = sim.snapRender === true;

    const onTick = {
        before: () => feed.beforeRaceStep(raceView),
        after: (step) => {
            for (const event of raceView.events) {
                if (event.type === 'overtake' && event.entry === raceView.playerLaps) {
                    feed.otArmed(now);
                }
            }
            if (step.playerEvent) {
                feed.lapFinished(now, view(step.playerEvent), raceView, refs);
            }
        },
    };

    for (let frame = 0; atResult === null; frame++) {
        const wasRecovering = simView.recovering;
        const lapsBefore = raceView.playerLaps.laps;
        accumulator += dt;
        while (accumulator >= FIXED_DT) {
            fixedSteps(onTick);
            accumulator -= FIXED_DT;
        }
        if (!outLapReported && lapsBefore === 1 && raceView.playerLaps.laps === 2) {
            outLapReported = true;
            feed.outLap(now, raceView.playerLaps.laps, RACE_TOTAL_LAPS);
        }
        feed.sectorPoll(now, simView, refs, raceView);
        feed.otPoll(now, raceView.playerLaps.overtakeActive === true, raceView.playerLaps.laps !== lapsBefore);
        fillSplits(simView, splits);
        if (!wet && tick >= WET_FROM_TICK) {
            // Game.setWeather('wet') (row 13): particles first, then raceLife and the visor's rain.
            wet = true;
            particles.setWet(true);
            raceLife.setWet(true);
            visor.setRain(1);
            lifeCtx.wet = true;
        }

        let teleport = false;
        if (sim.snapRender) {
            // Game's own snap block (not the living wave's code).
            sim.snapRender = false;
            teleport = true;
            feed.onSnap();
            chase.snap(simView.state, simView.surface);
        }

        // The player's rig with its life (Game #step), then the camera and its head.
        const state = simView.state;
        Object.assign(render, state);
        playerDyn.gLong = state.out?.ax ?? 0;
        playerDyn.gLat = state.out?.ay ?? state.yawRate * state.vForward;
        playerDyn.brake = state.brakePedal ?? inputView.brake;
        playerDyn.throttle = state.throttlePedal ?? inputView.throttle;
        playerDyn.lockF = state.out?.lockF ?? 0;
        playerDyn.lockR = state.out?.lockR ?? 0;
        playerDyn.spin = state.out?.spin ?? 0;
        playerDyn.kerbSide = state.out?.kerbSide ?? (simView.onKerb ? 1 : 0);
        playerDyn.rumble = chase.rumble;
        const life = playerDyn.life;
        life.rpm = train.visualRpm;
        life.shifted = lastGuardedShift;
        life.gear = train.gear;
        life.snap = teleport && !gridSnapPending;
        gridSnapPending = false;
        life.recovering = simView.recovering === true;
        updateCarRig(rig, render, simView.surface, dt, playerDyn);
        now += dt;
        chase.update(dt, render, simView, state.out);

        // The rivals (Game #updateOpponents): rig with its life, drivetrain, emitter.
        for (let i = 0; i < oppViews.length; i++) {
            const opp = race.opponents[i];
            const oppView = oppViews[i];
            const s = oppView.sim.state;
            const dyn = opp._dyn;
            if (oppView.sim.snapRender) {
                // Game clears the rival's render flag (existing code), on the real entry.
                opp.sim.snapRender = false;
                dyn.life.snap = true;
            }
            const oppRender = opp._render;
            Object.assign(oppRender, s);
            dyn.gLong = s.out?.ax ?? 0;
            dyn.gLat = s.out?.ay ?? s.yawRate * s.vForward;
            dyn.brake = s.brakePedal ?? oppView.input.brake;
            dyn.throttle = s.throttlePedal ?? oppView.input.throttle;
            dyn.lockF = s.out?.lockF ?? 0;
            dyn.lockR = s.out?.lockR ?? 0;
            dyn.spin = s.out?.spin ?? 0;
            dyn.kerbSide = s.out?.kerbSide ?? (oppView.sim.onKerb ? 1 : 0);
            dyn.rumble = 0;
            dyn.life.rpm = opp.drivetrain.visualRpm;
            dyn.life.shifted = opp.drivetrain.shifted;
            dyn.life.gear = opp.drivetrain.gear;
            dyn.life.recovering = oppView.sim.recovering === true;
            updateCarRig(opp.rig, oppRender, oppView.sim.surface, dt, dyn);
            updateRigLod(opp.rig, camera, raceLife.heroes.weight[i] ?? 0, true);
            dyn.life.snap = false;
            updateDrivetrain(opp.drivetrain, s.vForward, s.throttlePedal ?? oppView.input.throttle, dt);
            opp.emitter?.emit(dt, oppRender, oppView.sim.surface, oppView.sim, oppView.input, s.out);
        }
        playerEmitter.emit(dt, render, simView.surface, simView, inputView, state.out);
        particles.update(dt, camera);
        raceLife.frame(dt, lifeCtx);
        stepShade(Math.abs(state.vForward));
        stepRig(wet);

        flagZones.step(dt, flagCtx);

        const gearBefore = train.gear;
        updateDrivetrain(train, state.vForward, input.throttle, dt);
        const dir = train.shifted;
        const latched = feed.shiftLatched(now, dir, train.gear, gearBefore, Math.abs(state.vForward),
            state.throttlePedal ?? input.throttle, wasRecovering, simView.recovering, teleport);
        if (latched) {
            log.shifts++;
            chase.shiftKick(dir, train.gear - dir, events.shift.load);
        }
        lastGuardedShift = latched ? dir : 0;
        if (wasRecovering && !simView.recovering) {
            log.releases++;
            if (latched) log.releaseShifts++;
        }

        const entry = raceView.playerLaps;
        overtake.charge = entry.overtakeEnergy > 0 ? 1 : 0;
        overtake.available = entry.overtakeEnergy > 0;
        overtake.active = entry.overtakeActive === true;
        telemetry.time = now;
        telemetry.speedMs = Math.abs(state.vForward);
        telemetry.speedKph = telemetry.speedMs * 3.6;
        telemetry.throttle = state.throttlePedal ?? input.throttle;
        telemetry.brake = state.brakePedal ?? input.brake;
        telemetry.rpm = train.visualRpm;
        telemetry.gear = train.gear;
        telemetry.shiftEta = shiftEta(train, state.vForward, chase.gLong);
        telemetry.radio = feed.radioLevel(false, now, -1);
        telemetry.flagYellow = flagZones.yellow;
        telemetry.flagBlue = flagZones.blue;
        telemetry.flagOnset = flagZones.onset;
        telemetry.attackBehind = flagZones.attackBehind;
        telemetry.overtake = overtake;
        // The visor (Game: first thing in #updatePostFx) and the post
        // decisions, then the actions read the tear-off's gesture.
        if (frame > 0 && frame % Math.round(TEAR_OFF_EVERY * hz) === 0) {
            visor.requestTearOff();
        }
        stepVisor(false, 0);
        stepPost();
        actions.update(telemetry, dt, visor.output.gesture, 0);

        // A mid-race style switch, as V would do (the head's profile, levelling, FOV).
        if (frame > 0 && frame % Math.round(20 * hz) === 0) {
            chase.setOnboardStyle(chase.getOnboardStyle() === 'pilot' ? 'broadcast' : 'pilot');
            log.styleSwitches++;
        }

        if (flagZones.yellow) log.yellowFrames++;
        if (outputs.paddle[0] > 0 || outputs.paddle[1] > 0) log.paddleFrames++;
        if (events.lap.seq !== lastLap) {
            lastLap = events.lap.seq;
            if (events.lap.untimed === 1) log.outLaps++;
            else log.laps++;
        }
        if (events.sector.seq !== lastSector) {
            lastSector = events.sector.seq;
            log.sectors++;
        }
        if (events.ot.seq !== lastOt) {
            lastOt = events.ot.seq;
            log.ot++;
        }
        log.onsets = flagZones.onset;
        if (raceLife.lampMesh.count > 0) log.lampFrames++;
        if (raceLife.hazeAhead.active) log.hazeFrames++;
        if (raceLife.playerWheelsOff > 0) log.wheelsOffFrames++;
        log.veilPeak = Math.max(log.veilPeak, raceLife.veil);
        ersSeen.add(raceLife.playerErs.state);
        log.mistAlivePeak = Math.max(log.mistAlivePeak, particles.mist ? particles.mist.alive : 0);
        log.sprayAlivePeak = Math.max(log.sprayAlivePeak, particles.spray ? particles.spray.alive : 0);
        const surfaces = raceLife.playerWheelSurface;
        if (surfaces !== null && (surfaces[0] > 1 || surfaces[1] > 1 || surfaces[2] > 1 || surfaces[3] > 1)) log.offWheelFrames++;
    }
    log.veilCalls = veilSink.calls;
    log.atmosphereVeilPeak = veilSink.peak;
    log.cuts = chase.cut - log.cuts;
    log.launches = rig._dyn.lifeState[LIFE_OUT.LAUNCHES];
    log.kicks = rig._dyn.lifeState[LIFE_OUT.KICKS];
    log.rivalKicks = race.opponents.reduce((sum, opp) => sum + opp.rig._dyn.lifeState[LIFE_OUT.KICKS], 0);
    log.ersStates = ersSeen.size;
    log.planUnchanged = planHash(plan) === planBefore;
    log.filmsLeft = visor.output.stack;
    shadeProbe.dispose();
    wetStreaks.dispose();
    chase.dispose();
    raceLife.dispose();
    particles.dispose();
    return { ...atResult, log };
}

/**
 * Marshal posts the way decor.js places them (only `index` is read): one
 * every ~500 m round the lap is enough for the zones to name posts.
 */
const MONZA_POSTS = (() => {
    const sim = createSimFromData(MONZA);
    const count = sim.track.count;
    const every = Math.max(1, Math.round(500 / (sim.track.length / count)));
    const posts = [];
    for (let index = 0; index < count; index += every) {
        posts.push({ index });
    }
    return posts;
})();

// ── Dynamic: the presentation never changes the race ─────────────────────

const started = performance.now();
const plain = runRace(null);
const fast = runRace(144);
const slow = runRace(30, { lowPower: true });
const seconds = ((performance.now() - started) / 1000).toFixed(1);

check('the proxies trap writes, and the hash sees a single stray write the proxies cannot', () => {
    const sim = createSimFromData(MONZA);
    const race = createRace(sim, OPPONENTS);
    const cache = new WeakMap();
    assert.throws(() => { readOnly(sim, cache).state.vForward = 1; }, /wrote vForward/);
    assert.throws(() => { readOnly(race, cache).entries[1].input.throttle = 0; }, /wrote throttle/);
    assert.throws(() => { readOnly(race, cache).playerLaps.laps++; }, /wrote laps/);
    const short = runRace(null, { stopAt: 3000 });
    const planted = runRace(null, { stopAt: 3000, plant: (tick, target) => { if (tick === 1500) target.state.vForward += 1e-9; } });
    assert.equal(planted.ticks, short.ticks);
    assert.notEqual(planted.hash, short.hash, 'a 1e-9 m/s nudge changes the hash');
});

check('the plain race finishes and records a trace', () => {
    assert.ok(plain.result !== 'null', 'the race has a result');
    assert.equal(typeof plain.trace, 'string', 'encodeRaceTrace gives the race record');
});

for (const [label, run] of [['144 Hz', fast], ['30 Hz', slow]]) {
    check(`${label}: the presentation loop ran on write-trapping proxies and left every tick, the result and the trace bit-identical`, () => {
        assert.equal(run.ticks, plain.ticks, 'same number of ticks');
        assert.equal(run.hash, plain.hash, 'every car state, every tick');
        assert.equal(run.result, plain.result, 'race.result');
        assert.equal(run.trace, plain.trace, 'encodeRaceTrace');
    });
    check(`${label}: the run exercised the living paths (shifts, laps, sectors, OT, recovery, flags, paddles, style switches)`, () => {
        const { log } = run;
        assert.ok(log.shifts > 40, `latched shifts ${log.shifts}`);
        assert.ok(log.laps >= 2, `timed laps ${log.laps}`);
        assert.equal(log.outLaps, 1, 'the race\'s untimed first lap');
        assert.ok(log.sectors >= 6, `sector events ${log.sectors}`);
        assert.ok(log.ot >= 1, `overtake events ${log.ot}`);
        assert.ok(log.releases >= 1, 'the player was recovered and released');
        assert.equal(log.releaseShifts, 0, 'the release is no shift');
        assert.ok(log.yellowFrames > 0 && log.onsets >= 1, `a yellow zone (${log.yellowFrames} frames, ${log.onsets} onsets)`);
        assert.ok(log.paddleFrames > 0, 'the paddles moved');
        assert.ok(log.styleSwitches >= 5, `style switches ${log.styleSwitches}`);
        assert.ok(log.cuts >= log.styleSwitches, `each onboard switch and snap is a camera cut (${log.cuts})`);
    });
    check(`${label}: the car's life ran (grid frames, launch, upshift kicks, rival life, lamps, ERS, wheel dust${run === fast ? ', haze, veil' : ''})`, () => {
        const { log } = run;
        assert.ok(log.gridFrames >= GRID_SECONDS * 30 - 1, `grid frames ${log.gridFrames}`);
        assert.ok(log.launches >= 1, `the player's launch edge (${log.launches})`);
        assert.ok(log.kicks >= 3, `the player's upshift kicks (${log.kicks})`);
        assert.ok(log.rivalKicks >= 3, `the rivals' upshift kicks (${log.rivalKicks})`);
        assert.ok(log.lampFrames > 0, `lamp frames ${log.lampFrames}`);
        assert.ok(log.ersStates >= 2, `ERS lamp states seen ${log.ersStates}`);
        assert.ok(log.wheelsOffFrames > 0, `wheels over the edge (${log.wheelsOffFrames} frames)`);
        if (run === fast) {
            // Desktop only: the haze target (onboard) and the wet veil (a rival within 110 m ahead).
            assert.ok(log.hazeFrames > 0, `haze frames ${log.hazeFrames}`);
            assert.ok(log.veilPeak > 0, `veil peak ${log.veilPeak}`);
        }
    });
    check(`${label}: the visor ran (pulls with their gesture, the grid rule, an empty stack; post decisions) and left the bots' speed plan alone`, () => {
        const { log } = run;
        assert.equal(log.gridRequests, 2, 'two grid requests');
        assert.ok(log.peels >= 3, `films pulled ${log.peels}`);
        assert.ok(log.gestureFrames > 0, `gesture frames ${log.gestureFrames}`);
        assert.equal(log.filmsLeft, TEAR_OFF_STACK - log.peels, 'every pull took a film');
        if (log.filmsLeft === 0) {
            assert.equal(log.denied, 1, 'a request past the last film is denied once');
        }
        assert.ok(log.jelloFrames > 0 || run === slow, `jello frames ${log.jelloFrames}`);
        if (run === fast) {
            assert.ok(log.shutterFrames > 0, `broadcast shutter frames ${log.shutterFrames}`);
        }
        assert.ok(log.planUnchanged, 'speedPlanFor(track, 1) is the same bits after the run');
    });
    check(`${label}: the wet half ran as setWeather drives it (visor beads and mist, ${run === fast ? 'the mist pool, the veil into the atmosphere' : 'the spray pool'}, per-wheel surfaces)`, () => {
        const { log } = run;
        assert.ok(log.beadFrames > 0, `frames with beads on the visor ${log.beadFrames}`);
        assert.ok(log.visorMistPeak > 0, `visor mist peak ${log.visorMistPeak}`);
        assert.ok(log.sprayAlivePeak > 0, `spray particles alive at peak ${log.sprayAlivePeak}`);
        assert.ok(log.offWheelFrames > 0, `frames with a wheel off the track in the visor's input ${log.offWheelFrames}`);
        if (run === fast) {
            assert.ok(log.mistAlivePeak > 0, `desktop mist particles alive at peak ${log.mistAlivePeak}`);
            // raceWear hands the fog a new veil once it moved by more than 1e-4.
            assert.ok(log.veilCalls > 0 && Math.abs(log.atmosphereVeilPeak - log.veilPeak) <= 1e-4,
                `the atmosphere got the veil (${log.veilCalls} calls, peak ${log.atmosphereVeilPeak} vs ${log.veilPeak})`);
        }
    });
}

check('DEV ?fx=ers-*: devFx holds the rear lamps of every car in the named ERS pattern; without it, or on the inert raceLife, nothing changes', () => {
    /** Frames (of 2 s parked on the grid) with a lamp drawn, under a ?fx= spec. */
    const litFrames = (spec, visualsV2 = true) => {
        const scene = new THREE.Scene();
        const sim = createSimFromData(MONZA);
        const life = createRaceLife({
            scene, track: sim.track, circuit: circuitFor(MONZA.slug), particles: null, atmosphere: null,
            lowPower: false, quality: {}, visualsV2, createRaceWear: null,
        });
        const rig = buildCar();
        scene.add(rig.root);
        life.attachPlayer(rig);
        const fx = createDevFx(spec, '');
        fx.install({ raceLife: life });
        const ctx = {
            race: null, sim, state: sim.state, camera: new THREE.PerspectiveCamera(), lit: 0, elapsed: 0, racing: false,
            reducedMotion: false, motionScale: 1, onboard: false, night: false, wet: false, cutSerial: 0,
        };
        let frames = 0;
        for (let i = 0; i < 120; i++) {
            ctx.elapsed = i / 60;
            life.gridFrame(1 / 60, ctx);
            if (life.lampMesh && life.lampMesh.count > 0) frames++;
        }
        const forced = life.forcedLampState;
        life.dispose();
        return { frames, forced, lampState: fx.lampState };
    };
    const plain = litFrames('lap,shift');
    assert.equal(plain.lampState, -1);
    assert.equal(plain.forced, -1, 'no ers kind: raceLife runs its ERS model');
    assert.equal(plain.frames, 0, 'parked on a dry grid the ERS model lights nothing');
    for (const [spec, state] of [['ers-single', LAMP_STATE.SINGLE], ['ers-double', LAMP_STATE.DOUBLE], ['lap,ers-fast', LAMP_STATE.FAST]]) {
        const run = litFrames(spec);
        assert.equal(run.forced, state, `${spec}: raceLife.forcedLampState`);
        assert.ok(run.frames > 0, `${spec}: the lamps show the pattern (${run.frames} of 120 frames lit)`);
    }
    const inert = litFrames('ers-fast', false);
    assert.equal(inert.frames, 0, 'visualsV2 off: no lamps at all');
});

check('photosensitivity: the cockpit light follows a portal flag held ≥ TUNNEL_FLAG_HOLD (Game.js #followCockpitTunnel): a replay scrubbed across a portal swings it at most 3 times a second; a drive through is never held back', () => {
    const source = readFileSync(new URL('resources/js/game/Game.js', ROOT), 'utf8');
    const constant = (name) => {
        const match = new RegExp(`^const ${name} = ([0-9.]+);`, 'm').exec(source);
        assert.ok(match, `Game.js: const ${name} not found`);
        return Number(match[1]);
    };
    const hold = constant('TUNNEL_FLAG_HOLD');
    const rate = constant('COCKPIT_TUNNEL_RATE');
    const start = source.indexOf('#followCockpitTunnel(inTunnel, dt) {');
    assert.ok(start >= 0, 'Game.js: #followCockpitTunnel not found');
    const open = source.indexOf('{', start);
    let depth = 0;
    let end = open;
    for (; end < source.length; end++) {
        depth += source[end] === '{' ? 1 : source[end] === '}' ? -1 : 0;
        if (depth === 0) {
            break;
        }
    }
    const body = source.slice(open + 1, end);
    const follow = new Function('THREE', 'TUNNEL_FLAG_HOLD', 'COCKPIT_TUNNEL_RATE', 'inTunnel', 'dt', body);
    const run = (hz, seconds, flag) => {
        const game = { cockpitTunnel: 0, cockpitTunnelFlag: 0, cockpitTunnelFlagAge: hold };
        const dt = 1 / hz;
        const swings = [];
        let heading = 0;
        let last = 0;
        let enteredAt = -1;
        for (let i = 0; i < Math.round(seconds * hz); i++) {
            const t = i * dt;
            follow.call(game, THREE, hold, rate, flag(t), dt);
            const direction = Math.sign(game.cockpitTunnel - last);
            // A swing: the light reverses direction, however little (stricter than the flash rule's 10%).
            if (direction !== 0 && direction !== heading) {
                heading = direction;
                swings.push(t);
            }
            last = game.cockpitTunnel;
            if (enteredAt < 0 && game.cockpitTunnelFlag === 1) {
                enteredAt = t;
            }
        }
        let most = 0;
        for (let i = 0; i < swings.length; i++) {
            let n = 0;
            for (let j = i; j < swings.length && swings[j] - swings[i] < 1; j++) {
                n++;
            }
            most = Math.max(most, n);
        }
        return { most, enteredAt, final: game.cockpitTunnel };
    };
    for (const hz of [30, 60, 144]) {
        for (const scrubHz of [3, 5, 7]) {
            // The raw flag flips 2·scrubHz times a second (a slider dragged back and forth over the portal).
            const scrub = run(hz, 4, (t) => Math.floor(t * 2 * scrubHz) % 2 === 1);
            assert.ok(scrub.most <= 3, `${hz} Hz, ${scrubHz} Hz scrub: ${scrub.most} light reversals in a second`);
        }
        const drive = run(hz, 2, (t) => t >= 0.5);
        assert.ok(Math.abs(drive.enteredAt - 0.5) < 1.5 / hz, `${hz} Hz: a drive into the tunnel is followed at once (${drive.enteredAt})`);
        assert.ok(drive.final > 0.99, `${hz} Hz: the light settles in the tunnel (${drive.final})`);
    }
});

// ── Static: no living module can reach the sim, and none writes it ───────

const LIVING_MODULES = [
    // R1
    'presentationLatches.js', 'flagZones.js', 'cockpitActions.js', 'cockpitEvents.js', 'cockpitLayout.js',
    'onboardStyle.js', 'headMotion.js', 'devFx.js', 'cockpitTearOff.js',
    // R2 (car life), with the files they drive: car.js (updateCarRig) and particles.js (the emitters).
    'carLife.js', 'ersModel.js', 'rearLights.js', 'raceLife.js', 'surfaceRule.js', 'carWear.js', 'carWearPatches.js',
    'raceWear.js', 'carDescriptors.js', 'car.js', 'particles.js',
    // R3 (visor, post decisions).
    'visor.js', 'visorTimeline.js', 'visorOverlay.js', 'visorDirt.js', 'onboardPostView.js',
    // U2 (ultra wave): U-SHADOW, U-POST, U-ATMOS, U-RIG, U-ROAD.
    'cockpitShadeProbe.js', 'carLightPatch.js',
    'lensFlare.js', 'cameraExposure.js', 'padokComposer.js', 'postfx.js',
    'atmosphere.js', 'weatherSky.js', 'exposureKeys.js',
    'carLod.js', 'wetStreaks.js', 'fallingRain.js',
    'surfaceLooks.js', 'tunnelLight.js', 'skidmarks.js', 'nightLights.js', 'asphaltTexture.js', 'trackWearBake.js', 'trackWearWorker.js',
    // Car wave 4 (Падок P26): the rival tags, the suspension links, the paint and its patches.
    'rivalTags.js', 'carLinks.js', 'carPaint.js',
    // Step 7 W7: the painted mirrors (they read the rivals' poses), what the cars reflect at night and the driver seen from outside (lazy).
    'carMirrors.js', 'nightCarEnv.js', 'carDriver.js',
    // Car wave 5: the active aero, the replay clip recorder (lazy) and the TV director's car-mounted shots.
    'carAero.js', 'clipRecorder.js', 'tvDirector.js',
    // Step 7 W5.2: the desktop room (the composer, the grade's frame, the sky) and what phones keep of it.
    'roomStatic.js', 'roomDesktop.js',
];
const FORBIDDEN_IMPORTS = ['./sim.js', './race.js', './collisions.js', './autopilot.js', './track.js'];
const WRITES = [
    /\.input\.[\w$.[\]]*\s*(?:[-+*/]?=(?!=)|\+\+|--)/,
    /\bsim\.[\w$.[\]]*\s*(?:[-+*/]?=(?!=)|\+\+|--)/,
    /\brace\.[\w$.[\]]*\s*(?:[-+*/]?=(?!=)|\+\+|--)/,
    /\.state\.[\w$.[\]]*\s*(?:[-+*/]?=(?!=)|\+\+|--)/,
];
/** Comments out: a JSDoc type such as `import('./physics.js').CarState` is no import. */
const withoutComments = (source) => source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
/** Comments and string/template literals out, so prose never trips the scan. */
const codeOf = (source) => withoutComments(source)
    .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');

check('the living modules import nothing from the sim side (physics.js: upper-case constants only)', () => {
    let scanned = 0;
    for (const file of LIVING_MODULES) {
        const url = new URL(`resources/js/game/${file}`, ROOT);
        if (!existsSync(url)) {
            continue;
        }
        scanned++;
        const source = withoutComments(readFileSync(url, 'utf8'));
        const imports = [...source.matchAll(/^\s*import\s+([\s\S]*?)\s+from\s+'([^']+)'/gm), ...source.matchAll(/import\(\s*'([^']+)'\s*\)/g)];
        for (const match of imports) {
            const specifier = match[2] ?? match[1];
            assert.ok(!FORBIDDEN_IMPORTS.includes(specifier), `${file} imports ${specifier}`);
            if (specifier === './physics.js') {
                const names = (match[1].match(/\{([^}]*)\}/)?.[1] ?? '').split(',').map((name) => name.trim()).filter(Boolean);
                assert.ok(names.length > 0 && names.every((name) => /^[A-Z][A-Z0-9_]*$/.test(name)),
                    `${file} takes more than constants from physics.js: ${match[1]}`);
            }
        }
    }
    assert.ok(scanned >= 9, `the R1 modules exist (${scanned} scanned)`);
});

check('the living modules never assign through .input., sim., race. or .state.', () => {
    for (const file of LIVING_MODULES) {
        const url = new URL(`resources/js/game/${file}`, ROOT);
        if (!existsSync(url)) {
            continue;
        }
        const lines = codeOf(readFileSync(url, 'utf8')).split('\n');
        lines.forEach((line, i) => {
            for (const pattern of WRITES) {
                assert.ok(!pattern.test(line), `${file}:${i + 1} writes the sim side: ${line.trim()}`);
            }
        });
    }
});

check('the scan catches a write (the patterns are live)', () => {
    const samples = ['opp.input.throttle = 1;', 'sim.state.x += 2;', 'ctx.race.clock = 0;', 'entry.sim.recovering = true;', 'other.state.vForward++;'];
    for (const sample of samples) {
        assert.ok(WRITES.some((pattern) => pattern.test(codeOf(sample))), `not caught: ${sample}`);
    }
    for (const sample of ['if (sim.phase === \'flying\') {}', 'const race = ctx.race;', 'x = sim.state.x;', 'state.x !== 1']) {
        assert.ok(!WRITES.some((pattern) => pattern.test(codeOf(sample))), `false alarm: ${sample}`);
    }
});

console.log(`presentation-purity-selftest: ${checks} checks passed (3 races, ${plain.ticks} ticks each, ${seconds} s; `
    + `144 Hz: ${fast.log.shifts} shifts, ${fast.log.laps} laps, ${fast.log.sectors} sectors, ${fast.log.ot} OT events, `
    + `${fast.log.releases} release(s), ${fast.log.onsets} flag onset(s), ${fast.log.cuts} camera cuts; car life: `
    + `${fast.log.gridFrames} grid frames, ${fast.log.launches} launch, ${fast.log.kicks}+${fast.log.rivalKicks} kicks, `
    + `${fast.log.lampFrames} lamp / ${fast.log.hazeFrames} haze / ${fast.log.wheelsOffFrames} wheels-off frames, veil ${fast.log.veilPeak.toFixed(2)}; `
    + `visor: ${fast.log.peels} pulls, ${fast.log.gestureFrames} gesture frames, ${fast.log.denied} denied, `
    + `${fast.log.shutterFrames} shutter / ${fast.log.jelloFrames} jello frames; wet: ${fast.log.beadFrames} bead frames, `
    + `mist ${fast.log.mistAlivePeak} / spray ${fast.log.sprayAlivePeak} alive at peak; `
    + `30 Hz phone: ${slow.log.kicks}+${slow.log.rivalKicks} kicks, ${slow.log.lampFrames} lamp frames, ${slow.log.peels} pulls)`);
