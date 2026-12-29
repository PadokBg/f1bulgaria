/**
 * A presentation-only 2026 ERS model per car (car spec CL F3, plan X25): it
 * drives the rear lights of every car, nothing else. The wheel display keeps
 * cockpit.js ERS_ESTIMATE (the two are never on screen together: the
 * player's own lamps are hidden onboard).
 *
 * FIA 2026 Technical Regulations, Issue 12:
 * - C5.2.9: a 4 MJ state-of-charge window (we start at 3.4 MJ and keep a
 *   0.25 MJ reserve);
 * - C5.2.10: at most 8.5 MJ harvested per lap;
 * - C5.2.8: MGU-K power ≤ 1800 − 5·km/h kW (under 350 kW above 290 km/h),
 *   and in override mode min(350, 7100 − 20·km/h), 350 kW to 337.5 km/h.
 *
 * Lamp states (sourced semantics, estimated triggers):
 * - FAST (super clipping): harvesting up to 250 kW while the driver stays
 *   flat out, once the battery is at its reserve;
 * - DOUBLE: flat out with the battery at its reserve and no clipping (the
 *   lap's harvest cap is used up, or too slow to clip): neither deploying
 *   nor harvesting;
 * - SINGLE (derate): deploying flat out above 290 km/h, below 350 kW, and
 *   not in override mode;
 * Deployment ramps in with speed (traction-limited below 90 km/h, full from
 * 270 km/h), so twisty tracks end their laps with charge to spare.
 * - NONE otherwise, and always while recovering or not racing.
 *
 * Pure: reads plain numbers, never sim or race state. One car is a
 * ERS_STRIDE slice of a caller's Float64Array (raceLife keeps every car in
 * one), so a frame allocates nothing.
 */

/** Tuning. `deployShare` is the calibrated estimate (see the selftest's bench). */
export const ERS = Object.freeze({
    /** MJ */
    socMax: 4,
    socStart: 3.4,
    reserve: 0.25,
    lapCap: 8.5,
    /**
     * Share of the C5.2.8 power a car deploys flat out (the rest is the
     * driver's energy map), and the traction ramp under it: below
     * deployFrom (m/s) the rear tyres are already saturated by the engine
     * and the MGU-K deploys nothing extra, from deployTo on it deploys the
     * full share. Calibrated on headless bot races (every car, autopilot
     * player at pace 0.95): super clipping is 11.9% of flat-out time at
     * Monza, 10.7% at Spa, 6.4% at Baku, 0.0% at Monaco and the Hungaroring
     * (targets 5–20% and ≤5%). Re-calibrated to the middle of Monza's band
     * in W3 (lead ruling LB-A8): the new racing line keeps the bots flat out
     * longer, and 0.45 read 21.2% there. Without the ramp no share meets
     * both: 0.35 still clips 10% of the time at Monaco and the Hungaroring.
     */
    deployShare: 0.3,
    deployFrom: 25,
    deployTo: 75,
    /** kW */
    deployMax: 350,
    deployAt0: 1800,
    deployPerKph: 5,
    overrideAt0: 7100,
    overridePerKph: 20,
    brakeHarvest: 350,
    coastHarvest: 120,
    clipHarvest: 250,
    /** Pedal thresholds. */
    deployThrottle: 0.9,
    flatThrottle: 0.95,
    clipExitThrottle: 0.5,
    /**
     * Super clipping starts only after this long flat out (s): a bot's
     * cruise-control chatter touches 0.95 for a tick or two, and once in,
     * clipping holds until a lift below clipExitThrottle, which chatter at
     * ~0.85 never makes.
     */
    clipEntryFlat: 0.25,
    coastPedal: 0.1,
    /** m/s */
    deployMinSpeed: 3,
    clipMinSpeed: 50,
    clipExitSpeed: 40,
    coastMinSpeed: 25,
    brakeFrom: 8,
    brakeTo: 25,
    /** 290 km/h: C5.2.8 keeps full power below it. */
    derateSpeed: 80.6,
});

/** Lamp-state flags. brakeHarvest (flash while harvesting under braking) is unsourced: off (owner decision D13). */
export const ERS_LIGHT = Object.freeze({ brakeHarvest: false });

/** The lamp states, as rearLights.js shows them. */
export const LAMP_STATE = Object.freeze({ NONE: 0, SINGLE: 1, DOUBLE: 2, FAST: 3 });

// Slots.
const SOC = 0;
const LAP_HARVEST = 1;
const CLIPPING = 2;
const POWER = 3;
const STATE = 4;
const PROGRESS = 5;
const DEPLOYING = 6;
const FLAT_TIME = 7;

/**
 * Input slots: the caller writes one car's frame here, then calls
 * stepErs(buf, base). Nothing fractional crosses the call (an uninlined
 * call boxes every fractional argument; the headMotion.js pattern).
 * Booleans are 0 or 1; PROGRESS is the lap progress 0..1 (-1 unknown; a wrap
 * starts the lap's harvest budget); SHARE overrides ERS.deployShare when
 * positive (the calibration bench).
 */
export const ERS_IN = Object.freeze({
    DT: 8,
    SPEED: 9,
    THROTTLE: 10,
    BRAKE: 11,
    OVERRIDE: 12,
    RECOVERING: 13,
    PROGRESS: 14,
    RACING: 15,
    SHARE: 16,
});

/** Floats per car. */
export const ERS_STRIDE = 17;

/** Read-only slots for callers and tests. */
export const ERS_OUT = Object.freeze({ SOC, LAP_HARVEST, CLIPPING, POWER, STATE, DEPLOYING });

/**
 * Race start (or reset / replay seek): 3.4 MJ, nothing harvested this lap.
 *
 * @param {Float64Array} buf
 * @param {number} base
 */
export function resetErs(buf, base) {
    buf[base + SOC] = ERS.socStart;
    buf[base + LAP_HARVEST] = 0;
    buf[base + CLIPPING] = 0;
    buf[base + POWER] = 0;
    buf[base + STATE] = LAMP_STATE.NONE;
    buf[base + PROGRESS] = -1;
    buf[base + DEPLOYING] = 0;
    buf[base + FLAT_TIME] = 0;
    buf[base + ERS_IN.SHARE] = 0;
}

/**
 * Writes one car's inputs (tests and tools; hot paths write the ERS_IN
 * slots themselves).
 *
 * @param {Float64Array} buf
 * @param {number} base
 * @param {number} dt  s
 * @param {number} speed  m/s (vForward)
 * @param {number} throttle  The ramped pedal, 0..1
 * @param {number} brake  The ramped pedal, 0..1
 * @param {boolean} override  Override mode (race.js overtakeActive)
 * @param {boolean} recovering
 * @param {number} progress  Lap progress 0..1, -1 unknown
 * @param {boolean} racing
 */
export function setErsInput(buf, base, dt, speed, throttle, brake, override, recovering, progress, racing) {
    buf[base + ERS_IN.DT] = dt;
    buf[base + ERS_IN.SPEED] = speed;
    buf[base + ERS_IN.THROTTLE] = throttle;
    buf[base + ERS_IN.BRAKE] = brake;
    buf[base + ERS_IN.OVERRIDE] = override ? 1 : 0;
    buf[base + ERS_IN.RECOVERING] = recovering ? 1 : 0;
    buf[base + ERS_IN.PROGRESS] = progress;
    buf[base + ERS_IN.RACING] = racing ? 1 : 0;
}

/**
 * C5.2.8 MGU-K power limit (kW) at a speed.
 *
 * @param {number} speed  m/s
 * @param {boolean} override  Override (overtake) mode
 * @returns {number}
 */
export function deployLimitKw(speed, override) {
    const kph = speed * 3.6;
    const limit = override ? ERS.overrideAt0 - ERS.overridePerKph * kph : ERS.deployAt0 - ERS.deployPerKph * kph;
    return limit < 0 ? 0 : limit > ERS.deployMax ? ERS.deployMax : limit;
}

/**
 * One frame of one car, from its ERS_IN slots.
 *
 * @param {Float64Array} buf
 * @param {number} base
 * @returns {number} The lamp state (LAMP_STATE)
 */
export function stepErs(buf, base) {
    const dt = buf[base + ERS_IN.DT];
    const speed = buf[base + ERS_IN.SPEED];
    const throttle = buf[base + ERS_IN.THROTTLE];
    const brake = buf[base + ERS_IN.BRAKE];
    const override = buf[base + ERS_IN.OVERRIDE] === 1;
    const recovering = buf[base + ERS_IN.RECOVERING] === 1;
    const progress = buf[base + ERS_IN.PROGRESS];
    const racing = buf[base + ERS_IN.RACING] === 1;
    const deployShare = buf[base + ERS_IN.SHARE] > 0 ? buf[base + ERS_IN.SHARE] : ERS.deployShare;
    const v = speed < 0 ? -speed : speed;
    const step = dt > 0 ? dt : 0;
    const previous = buf[base + PROGRESS];
    if (progress >= 0 && previous >= 0 && previous > 0.85 && progress < 0.15) {
        buf[base + LAP_HARVEST] = 0;
    }
    buf[base + PROGRESS] = progress;

    let soc = buf[base + SOC];
    let lapHarvest = buf[base + LAP_HARVEST];
    const atReserve = soc <= ERS.reserve;
    const flat = throttle >= ERS.flatThrottle;
    const flatTime = flat ? buf[base + FLAT_TIME] + step : 0;
    buf[base + FLAT_TIME] = flatTime;

    // Super clipping: enters flat out at speed on an empty battery, lasts to the lift.
    let clipping = buf[base + CLIPPING] === 1;
    if (clipping && (throttle < ERS.clipExitThrottle || v < ERS.clipExitSpeed || recovering || !racing)) {
        clipping = false;
    }
    if (!clipping && racing && !recovering && flatTime >= ERS.clipEntryFlat && v > ERS.clipMinSpeed && atReserve && lapHarvest < ERS.lapCap) {
        clipping = true;
    }

    let power = 0;
    let deploying = false;
    if (racing && !recovering) {
        if (!clipping && throttle >= ERS.deployThrottle && v > ERS.deployMinSpeed && soc > ERS.reserve) {
            deploying = true;
            // C5.2.8 (inlined deployLimitKw) × the share × the traction ramp.
            const kph = v * 3.6;
            let limit = override ? ERS.overrideAt0 - ERS.overridePerKph * kph : ERS.deployAt0 - ERS.deployPerKph * kph;
            limit = limit < 0 ? 0 : limit > ERS.deployMax ? ERS.deployMax : limit;
            let ramp = (v - ERS.deployFrom) / (ERS.deployTo - ERS.deployFrom);
            ramp = ramp < 0 ? 0 : ramp > 1 ? 1 : ramp;
            power = limit * deployShare * throttle * ramp * ramp * (3 - 2 * ramp);
            soc -= (power * step) / 1000;
            if (soc < 0) {
                soc = 0;
            }
        }
        let harvest = 0;
        if (clipping) {
            harvest = ERS.clipHarvest;
        } else if (!deploying) {
            let under = (v - ERS.brakeFrom) / (ERS.brakeTo - ERS.brakeFrom);
            under = under < 0 ? 0 : under > 1 ? 1 : under;
            harvest = ERS.brakeHarvest * brake * under * under * (3 - 2 * under);
            if (throttle < ERS.coastPedal && brake < ERS.coastPedal && v > ERS.coastMinSpeed) {
                harvest += ERS.coastHarvest;
            }
        }
        if (harvest > 0) {
            let energy = (harvest * step) / 1000;
            const lapRoom = ERS.lapCap - lapHarvest;
            const socRoom = ERS.socMax - soc;
            if (energy > lapRoom) {
                energy = lapRoom > 0 ? lapRoom : 0;
            }
            if (energy > socRoom) {
                energy = socRoom > 0 ? socRoom : 0;
            }
            soc += energy;
            lapHarvest += energy;
            power -= step > 0 ? (energy * 1000) / step : 0;
            // The lap's budget is spent: clipping ends (the lamps go to DOUBLE).
            if (clipping && lapHarvest >= ERS.lapCap) {
                clipping = false;
            }
        }
    }

    let state = LAMP_STATE.NONE;
    if (!recovering && racing) {
        if (clipping) {
            state = LAMP_STATE.FAST;
        } else if (flat && soc <= ERS.reserve) {
            state = LAMP_STATE.DOUBLE;
        } else if (flat && deploying && v > ERS.derateSpeed && !override) {
            state = LAMP_STATE.SINGLE;
        } else if (ERS_LIGHT.brakeHarvest && brake >= 0.3 && power < 0) {
            state = LAMP_STATE.FAST;
        }
    }

    buf[base + SOC] = soc;
    buf[base + LAP_HARVEST] = lapHarvest;
    buf[base + CLIPPING] = clipping ? 1 : 0;
    buf[base + POWER] = power;
    buf[base + STATE] = state;
    buf[base + DEPLOYING] = deploying ? 1 : 0;
    return state;
}
