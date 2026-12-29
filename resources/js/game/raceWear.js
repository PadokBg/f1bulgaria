import { WEAR, WEAR_RATES, createCarWear, resetCarWear, stepCarWear, stepTyreDirt } from './carWear.js';
import { createWearPatches } from './carWearPatches.js';
import { isRescueTier } from './renderTier.js';
import { POINT, POSE, SURFACE, applySimCentre, createWheelProbe, probeWheels, projectPoint, resetWheelProbe } from './surfaceRule.js';

/**
 * Race wear (living cockpit WEAR, car spec CL F4–F7): the wet veil, the
 * wheels' dust and the player's car wear, for raceLife (CHASSIS) to compose
 * one line per method. The plume behind a car is its emitter's (particles.js).
 *
 * - Veil (CL F4, both tiers): how deep the camera sits in a rival's spray,
 *   from each rival's plume geometry out to 110 m; eased (τ 0.35 s in,
 *   0.9 s out), its rate limited to 1.0/s, fed to atmosphere.setVeil. 0 when
 *   dry, in replay and after a reset.
 * - Wheel dust (CL F7): the player's four wheels (both tiers) and, on
 *   desktop, every rival within 60 m, probed with surfaceRule and handed to
 *   the car's emitter (wheelSurface).
 * - Car wear (CL F5/F6): carWear's accumulators for the player, drawn by
 *   carWearPatches (marbles after the dirt patch; tyre-wear on the
 *   descriptor's front tyre material), and the tyres' vibration written to
 *   `rig._dyn.tyreJitter` (the camera sums it into the column jitter, X5).
 *   On the rescue tier (renderTier 'R': shadows off, the safe-graphics path
 *   that exists because some drivers fail to link shaders; ultra M20 keeps
 *   it free of new shader code) the patches are not installed; the CPU
 *   wear, the veil and the dust still run.
 * - Wide or not is the sim's verdict for the car's centre (applySimCentre),
 *   the same one particles.js emit()'s centre-off dust uses, so at a
 *   transition exactly one of the two paths emits.
 *
 * Lead decision L4: with `visualsV2` false every method is a no-op and
 * nothing is created (veil 0, no mist pool, no patches). With it on,
 * creating raceWear switches particles.js's living paths on.
 *
 * Presentation only (L7): reads the sims, the race and the rigs; writes the
 * particles, the atmosphere's veil, its own patches' uniforms and
 * rig._dyn.tyreJitter, never sim, state, race or track. A frame allocates
 * nothing: scalars live in Float64Arrays, the probes and projections are
 * reused, rivals sit in a dense array.
 */

/** CL F4 veil. */
export const VEIL = Object.freeze({
    /** The rival's speed gate: smoothstep(speedFrom, speedTo, v). */
    speedFrom: 20,
    speedTo: 55,
    /** Along-track gap (m): in from gapIn[0]..[1], out from gapOut[0]..[1]. */
    gapIn: Object.freeze([2, 6]),
    gapOut: Object.freeze([25, 110]),
    /** Plume half-width w(g) = width + widthGrow·g; lateral fade from w to widthOut·w. */
    width: 1.2,
    widthGrow: 0.035,
    widthOut: 2.2,
    tauIn: 0.35,
    tauOut: 0.9,
    /** Max change per second. */
    rate: 1.0,
});

/**
 * The spray's optical depth ahead of the eye (ultra 6.3), for the grade's
 * veil: τ at `count` log-spaced distances from `near` to `far` m. Car i,
 * `gap` m ahead along the track, leaves a trail of density
 * σ0·(v/80)²·e^(−s/L)·e^(−(lat/2.5)²) s m behind it, so along the ray
 * τᵢ(d) = σ0·(vᵢ/80)²·L·(e^(−(gapᵢ − min(d, gapᵢ))/L) − e^(−gapᵢ/L))·lateral,
 * summed over the visible, running cars within `range` m. L is `trail` m,
 * `calmTrail` m where the circuit's wind is at most `calmWind` m/s.
 * σ0 0.03/m [E] (≈ 44% loss at a 23 m gap) and the plume top (raceLife
 * SPRAY_TOP) are owner taste constants (O10).
 */
export const SPRAY_TAU = Object.freeze({
    count: 16,
    near: 1.5,
    far: 150,
    sigma0: 0.03,
    speedRef: 80,
    trail: 60,
    calmTrail: 90,
    calmWind: 3,
    lateral: 2.5,
    range: 120,
});

/** The table's distances (m). */
export const SPRAY_TAU_DISTANCES = Object.freeze(Array.from({ length: SPRAY_TAU.count },
    (_, k) => SPRAY_TAU.near * (SPRAY_TAU.far / SPRAY_TAU.near) ** (k / (SPRAY_TAU.count - 1))));

/** CL F7: rivals throw wheel dust within this distance of the camera (desktop). */
export const WHEEL_DUST_RANGE = 60;

// vars slots (this frame's scalars: the helpers read them, so no call boxes a double argument)
const V_VEIL = 0;
const V_TARGET = 1;
const V_CAM_X = 2;
const V_CAM_Z = 3;
const V_DT = 4;
/** The veil last handed to atmosphere.setVeil. */
const V_WRITTEN = 5;
const VARS = 6;

// A rival's scalars (Float64Array per record).
const R_DIRT = 0; // four slots
const R_IN_RANGE = 4;
const RIVAL_VARS = 5;

/**
 * Whether the wear's shader patches may be installed: not on the rescue
 * tier. `renderTier` (a renderTier.js result or its letter) wins over
 * `quality` (Game's quality object, resolved here).
 *
 * @param {{lowPower?: boolean, quality?: object|null, renderTier?: object|string|null}} options
 * @returns {boolean}
 */
export function wearShadersAllowed(options) {
    return !isRescueTier({
        renderTier: options.renderTier ?? null,
        lowPower: options.lowPower === true,
        quality: options.quality ?? null,
    });
}

/**
 * @param {{scene?: object, track: object, circuit?: object, particles?: object|null, atmosphere?: object|null,
 *   lowPower?: boolean, quality?: object|null, renderTier?: object|string|null, visualsV2?: boolean}} options
 *   quality / renderTier — the tier at creation: the rescue tier ('R') gets no wear shader patches
 */
export function createRaceWear(options) {
    const noop = () => {};
    if (options.visualsV2 !== true) {
        return {
            enabled: false,
            shaderWear: false,
            veil: 0,
            sprayTau: new Float32Array(SPRAY_TAU.count),
            wheelsOff: 0,
            wheelOnGravel: false,
            wear: null,
            attachPlayer: noop,
            attachRival: noop,
            detachRival: noop,
            setWet: noop,
            reset: noop,
            enterReplay: noop,
            frame: noop,
            dispose: noop,
        };
    }

    const track = options.track;
    const particles = options.particles ?? null;
    const atmosphere = options.atmosphere ?? null;
    const lowPower = options.lowPower === true;
    const shaderWear = wearShadersAllowed(options);
    const trackLength = track.count * track.spacing;
    particles?.setVisualsV2?.(true);
    const sprayTau = new Float32Array(SPRAY_TAU.count);
    const tauDistances = Float64Array.from(SPRAY_TAU_DISTANCES);
    const windSpeed = options.circuit?.look?.wind?.speed;
    const trail = Number.isFinite(windSpeed) && windSpeed <= SPRAY_TAU.calmWind ? SPRAY_TAU.calmTrail : SPRAY_TAU.trail;

    const vars = new Float64Array(VARS);
    const wear = createCarWear();
    // Projection points (surfaceRule POINT slots): the camera's and a rival's.
    const cameraPoint = new Float64Array(4);
    const rivalPoint = new Float64Array(4);
    const player = {
        rig: null,
        emitter: null,
        patches: null,
        probe: createWheelProbe(),
        /** The rig's near front wheels: [left (+X), right]. */
        frontLeft: null,
        frontRight: null,
    };
    /** @type {Array<{opp: object, rig: object, emitter: object|null, probe: object, vars: Float64Array}>} */
    const rivals = [];
    let wet = false;

    const api = {
        enabled: true,
        /** Whether the marbles and tyre-wear patches go on the player's car (not on the rescue tier). */
        shaderWear,
        /** 0..1, the wet spray veil (read by raceLife, VISOR's spray input and the lamps' dimming). */
        veil: 0,
        /** The spray's optical depth at SPRAY_TAU_DISTANCES (ultra 6.3); 0 when dry, in replay and after a reset. */
        sprayTau,
        /** The player's wheels over the edge while the centre is on track, 0..4 (VISOR dust). */
        wheelsOff: 0,
        /** Any of the player's wheels on gravel (optional soundExtras.gravel). */
        wheelOnGravel: false,
        /** The player's SURFACE code per wheel (fl, fr, rl, rr), read-only. */
        wheelSurface: player.probe.surface,
        /** The player's carWear state (read-only: tests, debugging). */
        wear,

        /**
         * @param {object} rig  The player's CarRig (descriptors attached)
         * @param {object} [carEffects]  Its carEffects: the dirt patch must be installed before the marbles
         */
        attachPlayer(rig, carEffects) {
            player.patches?.dispose();
            player.rig = rig;
            player.emitter = particles?.emitterFor?.(rig) ?? null;
            if (player.emitter) {
                // The own front-tyre mist (CL F4); Game may also have created it with {ownCar: true}.
                player.emitter.ownCar = true;
            }
            player.patches = shaderWear ? createWearPatches(rig, { lowPower, carEffects }) : null;
            player.frontLeft = null;
            player.frontRight = null;
            for (const wheel of rig.wheels ?? []) {
                if (wheel.axle === 'front') {
                    if (wheel.side > 0) {
                        player.frontLeft = wheel;
                    } else {
                        player.frontRight = wheel;
                    }
                }
            }
            resetCarWear(wear);
            wear[WEAR.RADIUS] = rig.descriptors?.wheels?.fl?.radius ?? 0.33;
            resetWheelProbe(player.probe);
            rig._dyn.tyreJitter = 0;
        },

        /**
         * @param {object} opp  A race entry with its rig (and, on desktop, its emitter)
         */
        attachRival(opp) {
            for (let i = 0; i < rivals.length; i++) {
                if (rivals[i].opp === opp) {
                    return;
                }
            }
            rivals.push({ opp, rig: opp.rig, emitter: opp.emitter ?? null, probe: createWheelProbe(), vars: new Float64Array(RIVAL_VARS) });
        },

        /** @param {object} opp */
        detachRival(opp) {
            for (let i = 0; i < rivals.length; i++) {
                if (rivals[i].opp === opp) {
                    rivals.splice(i, 1);
                    return;
                }
            }
        },

        /** @param {boolean|number} value  Wet track */
        setWet(value) {
            wet = value === true || value > 0;
            if (!wet) {
                clearVeil();
            }
        },

        /** A new session or race: clean car, no veil, no dust edges. */
        reset() {
            resetCarWear(wear);
            if (player.rig !== null) {
                wear[WEAR.RADIUS] = player.rig.descriptors?.wheels?.fl?.radius ?? 0.33;
                player.rig._dyn.tyreJitter = 0;
            }
            player.patches?.reset();
            resetWheelProbe(player.probe);
            player.emitter?.resetWheelSurface?.();
            for (let i = 0; i < rivals.length; i++) {
                const record = rivals[i];
                record.vars.fill(0);
                resetWheelProbe(record.probe);
                record.emitter?.resetWheelSurface?.();
            }
            api.wheelsOff = 0;
            api.wheelOnGravel = false;
            clearVeil();
        },

        /** Replay: the veil goes to 0 at once, the tyres stop shaking the wheel. */
        enterReplay() {
            clearVeil();
            if (player.rig !== null) {
                player.rig._dyn.tyreJitter = 0;
            }
            player.emitter?.resetWheelSurface?.();
            api.wheelsOff = 0;
            api.wheelOnGravel = false;
        },

        /**
         * A live frame (after the rigs and particles.update, so the rigs hold
         * this frame's rendered pose and the particles know the camera).
         *
         * @param {number} dt
         * @param {{race: object|null, sim: object, state: object, camera: object|null, motionScale?: number, wet?: boolean}} ctx
         */
        frame(dt, ctx) {
            if (!(dt > 0)) {
                return;
            }
            vars[V_DT] = dt;
            const snap = dt >= 0.25;
            const isWet = wet || ctx.wet === true;
            const camera = cameraPosition(ctx);
            vars[V_CAM_X] = camera === null ? NaN : camera.x;
            vars[V_CAM_Z] = camera === null ? NaN : camera.z;

            stepPlayer(ctx, snap, isWet);
            for (let i = 0; i < rivals.length; i++) {
                stepRival(rivals[i], snap);
            }
            stepVeil(ctx, isWet);
        },

        dispose() {
            player.patches?.dispose();
            if (player.rig !== null) {
                player.rig._dyn.tyreJitter = 0;
            }
            clearVeil();
            player.rig = null;
            player.emitter = null;
            player.patches = null;
            rivals.length = 0;
        },
    };

    return api;

    /** The camera's world position: the particles' (updated this frame), else the camera's own. */
    function cameraPosition(ctx) {
        if (particles !== null && particles.hasCamera === true) {
            return particles.camPos;
        }
        return ctx.camera ? ctx.camera.position : null;
    }

    function stepPlayer(ctx, snap, isWet) {
        const dt = vars[V_DT];
        const rig = player.rig;
        const sim = ctx.sim;
        if (rig === null || !sim || !rig.descriptors) {
            return;
        }
        const probe = player.probe;
        const state = ctx.state ?? sim.state;
        if (snap || sim.recovering === true) {
            resetWheelProbe(probe);
            player.emitter?.resetWheelSurface?.();
            api.wheelsOff = 0;
            api.wheelOnGravel = false;
            rig._dyn.tyreJitter = 0;
            return;
        }
        const pose = probe.pose;
        fillPose(pose, rig, sim.surface);
        pose[POSE.SPEED] = state.vForward;
        pose[POSE.DT] = dt;
        const off = probeWheels(probe, sim, rig.descriptors.wheels);
        // The sim's centre verdict, as emit()'s centre-off dust sees it.
        applySimCentre(probe, sim);
        const centreOn = probe.counts[1] <= SURFACE.KERB;
        api.wheelsOff = centreOn ? off : 0;
        api.wheelOnGravel = probe.surface[0] === SURFACE.GRAVEL || probe.surface[1] === SURFACE.GRAVEL
            || probe.surface[2] === SURFACE.GRAVEL || probe.surface[3] === SURFACE.GRAVEL;

        const out = state.out;
        const sig = player.emitter !== null ? player.emitter.sig : null;
        const race = ctx.race ?? null;
        wear[WEAR.DT] = dt;
        wear[WEAR.SPEED] = state.vForward < 0 ? -state.vForward : state.vForward;
        wear[WEAR.GLAT] = out && typeof out.ay === 'number' ? out.ay : 0;
        wear[WEAR.DRAFT] = race !== null && typeof race.playerDraft === 'number' ? race.playerDraft : 0;
        wear[WEAR.RACE_FACTOR] = race === null
            ? WEAR_RATES.raceFactor.solo
            : race.playerLaps && race.playerLaps.laps <= 1 ? WEAR_RATES.raceFactor.firstLap : WEAR_RATES.raceFactor.race;
        wear[WEAR.WET] = isWet ? 1 : 0;
        wear[WEAR.SAND] = particles !== null && particles.terrainKind === 'sand' ? 1 : 0;
        wear[WEAR.UNDERSTEER] = sig !== null ? sig.understeer : 0;
        wear[WEAR.INSIDE] = sig !== null ? sig.inside : 1;
        wear[WEAR.RHO_F] = out && typeof out.rhoF === 'number' ? out.rhoF : 0;
        wear[WEAR.LOCK_F] = out && typeof out.lockF === 'number' ? out.lockF : 0;
        wear[WEAR.LOCK_BLEND_L] = player.frontLeft !== null ? player.frontLeft.lockBlend : 0;
        wear[WEAR.LOCK_BLEND_R] = player.frontRight !== null ? player.frontRight.lockBlend : 0;
        stepCarWear(wear, probe, track);
        if (player.patches !== null) {
            player.patches.update(wear);
        }

        const motionScale = typeof ctx.motionScale === 'number' ? ctx.motionScale : 1;
        rig._dyn.tyreJitter = wear[WEAR.JITTER] * motionScale;

        if (player.emitter !== null) {
            player.emitter.wheelSurface(probe, wear, WEAR.DIRT);
        }
    }

    function stepRival(record, snap) {
        const dt = vars[V_DT];
        const opp = record.opp;
        const rig = record.rig;
        const sim = opp.sim;
        const rv = record.vars;
        if (!rig || !rig.descriptors || !sim) {
            return;
        }
        const probe = record.probe;
        const emitter = record.emitter;
        if (snap || sim.recovering === true || !rig.root.visible) {
            if (rv[R_IN_RANGE] !== 0) {
                rv[R_IN_RANGE] = 0;
                resetWheelProbe(probe);
                emitter?.resetWheelSurface?.();
            }
            return;
        }
        const dx = rig.root.position.x - vars[V_CAM_X];
        const dz = rig.root.position.z - vars[V_CAM_Z];
        const d2 = dx * dx + dz * dz;
        const pose = probe.pose;
        fillPose(pose, rig, sim.surface);
        pose[POSE.SPEED] = sim.state.vForward;
        pose[POSE.DT] = dt;

        // Desktop: wheel dust within range. Phone rivals have no emitter, or (visualsV2) a
        // sparks-only one whose wheelSurface does nothing: skip the probe for those too.
        if (emitter !== null && emitter.sparksOnly !== true && d2 < WHEEL_DUST_RANGE * WHEEL_DUST_RANGE) {
            rv[R_IN_RANGE] = 1;
            probeWheels(probe, sim, rig.descriptors.wheels);
            applySimCentre(probe, sim);
            stepTyreDirt(rv, R_DIRT, probe);
            emitter.wheelSurface(probe, rv, R_DIRT);
        } else if (rv[R_IN_RANGE] !== 0) {
            rv[R_IN_RANGE] = 0;
            resetWheelProbe(probe);
            emitter?.resetWheelSurface?.();
        }
    }

    /**
     * CL F4: target = wet × max over visible, running rivals of
     * smoothstep(20, 55, v)·smoothstep(2, 6, g)·(1 − smoothstep(25, 110, g))·(1 − smoothstep(w, 2.2w, l)),
     * g the along-track gap from the camera, l the lateral offset difference,
     * w = 1.2 + 0.035·g; eased and rate-limited.
     */
    function stepVeil(ctx, isWet) {
        const dt = vars[V_DT];
        let target = 0;
        const camX = vars[V_CAM_X];
        sprayTau.fill(0);
        if (isWet && camX === camX && ctx.sim) {
            const simHint = ctx.sim.trackIndexHint;
            cameraPoint[POINT.X] = camX;
            cameraPoint[POINT.Z] = vars[V_CAM_Z];
            const camIndex = projectPoint(track, cameraPoint, simHint === null || simHint === undefined ? null : simHint);
            const camDistance = camIndex * track.spacing + cameraPoint[POINT.ALONG];
            const camLateral = cameraPoint[POINT.LATERAL];
            for (let i = 0; i < rivals.length; i++) {
                const record = rivals[i];
                const rig = record.rig;
                const sim = record.opp.sim;
                if (!rig || !sim || !rig.root.visible || sim.recovering === true) {
                    continue;
                }
                const hint = sim.trackIndexHint;
                rivalPoint[POINT.X] = rig.root.position.x;
                rivalPoint[POINT.Z] = rig.root.position.z;
                const rivalIndex = projectPoint(track, rivalPoint, hint === null || hint === undefined ? null : hint);
                let gap = rivalIndex * track.spacing + rivalPoint[POINT.ALONG] - camDistance;
                if (gap > trackLength * 0.5) {
                    gap -= trackLength;
                } else if (gap < -trackLength * 0.5) {
                    gap += trackLength;
                }
                if (gap <= 0 || gap > SPRAY_TAU.range) {
                    continue;
                }
                const lateral = rivalPoint[POINT.LATERAL] - camLateral;
                const across = lateral < 0 ? -lateral : lateral;
                const speed = sim.state.vForward < 0 ? -sim.state.vForward : sim.state.vForward;
                // Ultra 6.3: this car's trail along the eye's ray, τᵢ(d) (SPRAY_TAU).
                const density = SPRAY_TAU.sigma0 * (speed / SPRAY_TAU.speedRef) * (speed / SPRAY_TAU.speedRef)
                    * Math.exp(-(across / SPRAY_TAU.lateral) * (across / SPRAY_TAU.lateral)) * trail;
                const far = Math.exp(-gap / trail);
                for (let k = 0; k < SPRAY_TAU.count; k++) {
                    const d = tauDistances[k] < gap ? tauDistances[k] : gap;
                    sprayTau[k] += density * (Math.exp(-(gap - d) / trail) - far);
                }
                if (gap <= VEIL.gapIn[0] || gap >= VEIL.gapOut[1]) {
                    continue;
                }
                const width = VEIL.width + VEIL.widthGrow * gap;
                const value = smoothstep(VEIL.speedFrom, VEIL.speedTo, speed)
                    * smoothstep(VEIL.gapIn[0], VEIL.gapIn[1], gap)
                    * (1 - smoothstep(VEIL.gapOut[0], VEIL.gapOut[1], gap))
                    * (1 - smoothstep(width, VEIL.widthOut * width, across));
                if (value > target) {
                    target = value;
                }
            }
        }
        vars[V_TARGET] = target;
        const veil = vars[V_VEIL];
        const tau = target > veil ? VEIL.tauIn : VEIL.tauOut;
        let step = (target - veil) * (1 - Math.exp(-dt / tau));
        const limit = VEIL.rate * dt;
        step = step > limit ? limit : step < -limit ? -limit : step;
        const next = veil + step;
        vars[V_VEIL] = next < 1e-5 ? 0 : next;
        publishVeil();
    }

    /** The veil to 0 at once (dry, replay, a reset). */
    function clearVeil() {
        vars[V_VEIL] = 0;
        sprayTau.fill(0);
        publishVeil();
    }

    /** The one writer of the veil's outputs: api.veil and, when it moved, the atmosphere's fog. */
    function publishVeil() {
        const value = vars[V_VEIL];
        api.veil = value;
        const delta = value - vars[V_WRITTEN];
        if (delta > 1e-4 || delta < -1e-4 || (value === 0 && vars[V_WRITTEN] !== 0)) {
            vars[V_WRITTEN] = value;
            if (atmosphere !== null && typeof atmosphere.setVeil === 'function') {
                atmosphere.setVeil(value);
            }
        }
    }
}

/**
 * A rig's rendered pose into surfaceRule POSE slots (updateCarRig has set
 * root from the interpolated state this frame; the ground from the sim's
 * surface).
 *
 * @param {Float64Array} pose
 * @param {object} rig
 * @param {{height: number, gradient: number, bank?: number}} surface
 */
function fillPose(pose, rig, surface) {
    const root = rig.root;
    pose[POSE.X] = root.position.x;
    pose[POSE.Z] = root.position.z;
    pose[POSE.HEADING] = root.rotation.y;
    pose[POSE.HEIGHT] = root.position.y;
    pose[POSE.GRADIENT] = surface && typeof surface.gradient === 'number' ? surface.gradient : 0;
    pose[POSE.BANK] = surface && typeof surface.bank === 'number' ? surface.bank : 0;
}

function smoothstep(e0, e1, x) {
    let t = (x - e0) / (e1 - e0);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return t * t * (3 - 2 * t);
}
