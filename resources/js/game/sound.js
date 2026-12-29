/**
 * Engine and world sound: synthesis in Web Audio, not a sampled loop.
 *
 * The engine has two voices. The main one is the physical model in an
 * AudioWorklet (engineWorklet.js: cylinders, primary pipes, collectors,
 * intake), by default the 2026 V6 turbo hybrid (ENGINE_ERA 'hybrid', the
 * 'v6-hybrid' preset; the 2005 V10 stays as an A/B constant). Its module loads
 * asynchronously after start(), so the oscillator synthesis below plays until
 * the model is up, where there is no AudioWorklet, and for the rest of the
 * session once the audio thread cannot keep up (the worklet reports its own
 * load). The nearest rival gets a lighter model of its own (exhaust only,
 * another seed) while the player's model plays, the oscillator voice
 * otherwise; under load it is the first to go.
 *
 * An earlier attempt (a sampled clip) sounded like a stuck gear: pitching a
 * long recording does not follow the revs exactly. Here the pitch comes from
 * the drivetrain's real revs every frame: an engine at R rpm fires
 * firingsPerRev times a revolution, so it fires at R/60·F Hz. Gear changes
 * give the jump in pitch for free, because the revs really drop.
 *
 * The oscillator body has a moving pitch and a fixed shape: two PeriodicWave
 * oscillators (48 harmonics, the even ones stressed) at half the firing
 * frequency, detuned by ∓6 cents → tanh → three FIXED peaking filters (airbox
 * and pipes: they do not move with the revs, which is what makes it an engine
 * and not a synth) → a lowpass that opens with the throttle.
 *
 * Three separate nodes sit on the engine so that no writer overwrites
 * another: engineGain (written ONLY by update, every frame), engineDuck
 * (touched ONLY by events: a shift, a hit, an overrun) and engineAm (the LFO
 * depths of the limiter, the overrun and the burble). Everything used to go
 * through one AudioParam, and the upshift cut depended on the frame rate.
 *
 * The noises (intake, kerb, gravel, wind, tyres, crowd…) read ONE 4 s buffer,
 * each from a random offset: otherwise they are the same signal, and the
 * crowd was just louder wind.
 *
 * The replay is a TV picture: setBroadcast(true) drops the pilot's mix and
 * opens the trackside channel (updateBroadcast), with Doppler and a lowpass
 * by the distance to the TV post. The attract demo never starts the sound, so
 * it is silent by construction.
 *
 * A lazy chunk (step 7, W2.3): Game.js imports this module dynamically and
 * holds a stub until it arrives, so this module imports nothing (SHIFT_RPM
 * comes in as options.shiftRpm) and loads as plain ES in the engine lab and
 * in Node; the engineWorklet.js `?url` import stays in Game.js. The
 * AudioContext is created at start(), inside the user gesture (the „Карай“
 * button): here, or by Game's stub when this chunk had not arrived by then,
 * which hands it over (options.context). Network: the worklet module (loaded
 * at start) and, in races, the radio clips that radioVoice.js fetches and
 * decodeClip decodes. iOS: Safari plays Web Audio in the 'ambient' session,
 * which the silent switch mutes; start() asks for 'playback' while the game's
 * sound is on (requestAudioSession).
 *
 * Step 7 W4.16: every layer is built once and then only connected and
 * disconnected (gate): it connects when its target rises above 0 and lets go
 * GATE_HOLD seconds after the target fell back to 0, so an idle car renders the
 * engine and little else; a layer's sources start the first time it sounds. A
 * muted sound suspends its context, and nothing but unmuting (or W4-D11's clip
 * tap) runs it again. W4.15: earcons and the radio go through a uiBus past the
 * reverb sends and the ducks; the crowd follows the stands (setTrackData).
 */

/** Общо ниво — умерено; setVolume го скалира, M заглушава изцяло. */
const MASTER_VOLUME = 0.45;

/**
 * Ера на двигателя. 'hybrid' (по подразбиране): V6 турбо хибрид по правилата
 * от 2026 г. — 3 паления на оборот, стрелката и ухото в един мащаб
 * (drivetrain.js SHIFT_RPM ≈ реалните смени). 'v10': 5 паления на оборот и
 * оборотите за ухото ×1.55 — смяната на ~11 900 по стрелката звучи като
 * ~18 500 на V10 от 2005 г. Само константа — A/B на ухо.
 */
const ENGINE_ERA = 'hybrid';

const ENGINE_ERAS = {
    v10: { firingsPerRev: 5, rpmScale: 1.55, turbo: false, model: 'v10' },
    hybrid: { firingsPerRev: 3, rpmScale: 1, turbo: true, model: 'v6-hybrid' },
};

const ERA = ENGINE_ERAS[ENGINE_ERA];

/**
 * 2026: при спиране и в бавните завои ДВС не пада на празен ход — остава на
 * товар и върти MGU-K като генератор (зарежда батерията). Затова в бавните
 * части болидът звучи високо и „на газ", макар да не ускорява. Първите
 * HARVEST_DELAY секунди след отпускането са чист overrun (пукането), после
 * товарът се връща. Оценка по описанията на производителите — нивото се
 * сверява на ухо (setHarvestLoad в лабораторията).
 */
const HARVEST_LOAD = 0.6;
const HARVEST_DELAY = 0.25;
const HARVEST_RAMP = 0.35;

/**
 * Какво иска двигателят в този кадър: товар за ДВС и момент на MGU-K
 * (+ дава, − зарежда). Чиста функция — ползва я и scripts/game/engine-render.mjs,
 * за да рендерира WAV със същата логика като играта.
 *
 * @param {{ liftSeconds: number }} state   мутира се: време от отпускането
 * @param {number} throttle 0..1
 * @param {number} brake 0..1
 * @param {number} speed m/s
 * @param {number} dt s
 * @param {{ load: number, mguk: number }} out
 * @param {number} [harvestLoad]
 * @returns {{ load: number, mguk: number }}
 */
export function hybridEngineDemand(state, throttle, brake, speed, dt, out, harvestLoad = HARVEST_LOAD) {
    if (throttle < 0.15 && speed > 12) {
        state.liftSeconds += dt;
    } else {
        state.liftSeconds = 0;
    }
    const harvest = clamp01((state.liftSeconds - HARVEST_DELAY) / HARVEST_RAMP);
    out.load = Math.max(clamp01(throttle), harvestLoad * harvest);
    out.mguk = speed < 3 ? 0 : throttle > 0.3 ? clamp01(throttle) : -Math.max(clamp01(brake), 0.6 * harvest);

    return out;
}

/**
 * Ниво на физическия модел спрямо осцилаторния глас (изравнено на ухо в
 * лабораторията), тембър по камера и кога worklet-ът се смята за твърде
 * скъп: дял от реалното време на аудио нишката в два поредни отчета (по 1 s)
 * → обратно към осцилаторите до края на сесията.
 *
 * MODEL_MAX_LOAD (W4.16): the worklets report their own process() time only,
 * while the rest of the graph runs on the same audio thread. Before gating a
 * phone's graph cost ≈ 4.5× the engine worklet (RM W4.16), so the old 0.5 fired
 * at ≈ 2.75× real time, long after the sound broke up. After gating, the
 * busiest phone frame (kerb, slide, lock, rain, crowd, a rival) weighs
 * GATED_GRAPH_RATIO of W3-final's graph (45.25 / 91.25 in AUDIO-A's cost probe,
 * a biquad = 1; a plain straight 0.19), so the thread runs ≈ load ·
 * (1 + 4.5 · GATED_GRAPH_RATIO); the limit keeps that under 0.75 of real time
 * (load ≤ ≈ 0.23). NOT CONFIRMED on a real phone.
 */
const MODEL_ENABLED_FOR_ERA = true;
const MODEL_LEVEL = 2.5;
const MODEL_TONE_CHASE = 6500;
const MODEL_TONE_ONBOARD = 9500;
const GATED_GRAPH_RATIO = 0.5;
const MODEL_MAX_LOAD = 0.75 / (1 + 4.5 * GATED_GRAPH_RATIO);
const MODEL_CUT_SECONDS = 0.035;
const MODEL_BLIP_SECONDS = 0.09;

/**
 * How long dispose waits for an engine worklet to confirm it stopped before
 * it closes the context anyway (plan L6). A running context answers within a
 * render quantum (~3 ms); a suspended one first has to resume.
 */
const WORKLET_STOP_TIMEOUT_MS = 500;

/**
 * Visor tear-off (visor spec F5): the film peeling off next to the ear. A
 * band-pass noise sweep 2.5 -> 5 kHz over 90 ms at about -20 dB on the
 * pilot's mix, under the engine (it never ducks it), plus a 15 ms tick for
 * the tab. [E] Faint on purpose: the broadcast microphone is on the car.
 */
const TEAR_OFF_PEEL = Object.freeze({ from: 2500, to: 5000, seconds: 0.09, peak: 0.1, q: 1.4 });
const TEAR_OFF_TICK = Object.freeze({ frequency: 6200, seconds: 0.015, peak: 0.05 });

/**
 * Съперникът: олекотен модел (само ауспухът — отвън всмукването и
 * механиката не се чуват) на най-близкия бот, с друг seed — друг двигател.
 * Ниво спрямо собствения двигател и тембърът по разстоянието (Hz на пълна
 * близост над базовите 900).
 */
const RIVAL_MODEL_LEVEL = 0.45;
const RIVAL_MODEL_SEED = 0x51f15eed;
const RIVAL_MODEL_CUTOFF_SPAN = 4200;

/**
 * Миксът на модела по камера: отвън доминира ауспухът, в кокпита —
 * всмукването (въздушната кутия е над главата на пилота) и механиката (при
 * хибрида там са и турбото, и воят на MGU-K — затова mech е по-силен).
 */
const MODEL_MIX = {
    chase: { exhaust: 1, intake: 0.25, mech: 0.25, width: 0.4 },
    onboard: { exhaust: 0.65, intake: 0.9, mech: 0.75, width: 0.2 },
    broadcast: { exhaust: 1, intake: 0.1, mech: 0.15, width: 0.3 },
};

/** Хармоници в PeriodicWave (над Найкуист браузърът ги реже сам). */
const HARMONICS = 48;

/**
 * Период на зъбите на керба, m — СЪЩИЯТ като в mesh.js, sim и камерата, за
 * да съвпадат ухо и око: честота на тракането = скорост / период.
 */
const KERB_PERIOD = 0.9;

/** Обхват на съперника в ухото (m) и в ТВ картината (крайпътен пост). */
const RIVAL_RANGE = 70;
const BROADCAST_RANGE = 200;

/** Лимитерът „бие" на 27 Hz; пукот на всеки ~110 ms. */
const LIMITER_RATE = 27;
const LIMITER_CRACK_EVERY = 0.11;

/** Дължина на шумовия буфер, s. */
const NOISE_SECONDS = 4;

/**
 * W4.16: how long a layer stays connected after its target fell to 0 (its
 * setTargetAtTime tail is gone by then: τ ≤ 0.6 s), and the first start's
 * fade-in (setTargetAtTime reaches 95 % at 3 τ ≈ 1.5 s).
 */
const GATE_HOLD = 2;
const FIRST_START_TAU = 0.5;

/** W4.17: run over and the car standing this long → the pilot's mix at ≈ −12 dB. */
const RESULT_IDLE_SECONDS = 3;
const RESULT_IDLE_LEVEL = 0.25;

/**
 * W4.15: the stands are heard up to CROWD_RANGE m from their edge (squared
 * falloff, like the rival's proximity); the TV picture's light crowd bed, which
 * street circuits do not get (their stands are walls and balconies).
 */
const CROWD_RANGE = 150;
const BROADCAST_CROWD = 0.05;

/**
 * W4.15 Doppler: the closing speed comes from the interpolated positions and
 * the cars' own velocities (setDopplerRefs) through a 50 ms one-pole: Game's
 * frame difference of a raw sim position by a performance.now() interval made
 * the rival warble. The kerb rattle leans this far towards the kerb's side.
 */
const DOPPLER_TAU = 0.05;
const KERB_PAN = 0.6;

/**
 * The input events that grant user activation (MDN, "User activation"): a
 * passive listener resumes a context the browser suspended or iOS interrupted.
 */
const GESTURE_EVENTS = ['keydown', 'mousedown', 'pointerdown', 'pointerup', 'touchend'];

/**
 * W4.15 earcons ([type, Hz, s, peak, glide to Hz, delay s]), on the uiBus: a
 * double blip for a sector best, a falling 440 → 330 Hz buzz for an invalid
 * lap, a tick for a completed lap, a light chime for the first valid lap.
 */
const EARCONS = {
    sector: [
        ['sine', 1568, 0.05, 0.09, null, 0],
        ['sine', 1568, 0.05, 0.09, null, 0.085],
    ],
    invalid: [['sawtooth', 440, 0.3, 0.05, 330, 0]],
    lap: [['triangle', 2400, 0.03, 0.07, null, 0]],
    firstValid: [
        ['sine', 1046.5, 0.3, 0.08, null, 0],
        ['sine', 1568, 0.4, 0.07, null, 0.09],
    ],
};

/**
 * Предпочитанията за звука надживяват инстанцията (quit → нова обиколка).
 * Game.js's stub (W2.3) reads and writes the same two keys until this chunk
 * arrives; engine-sound-selftest pins that they match.
 */
const MUTE_KEY = 'padok-game-muted';
const VOLUME_KEY = 'padok-game-volume';

/**
 * iOS Safari пуска Web Audio в сесия „ambient", която бутонът за тих режим
 * заглушава — затова звукът идваше само при включен звънец. „playback"
 * (Audio Session API, Safari 16.4+) свири и в тих режим, но спира музиката на
 * други приложения, така че се иска само докато звукът в играта е пуснат.
 * Другаде API-то липсва и това е no-op.
 *
 * @param {'playback'|'auto'} type
 */
function requestAudioSession(type) {
    try {
        const session = typeof navigator !== 'undefined' ? navigator.audioSession : undefined;
        if (session && session.type !== type) {
            session.type = type;
        }
    } catch {
        // Отказ/стара имплементация — остава поведението по подразбиране.
    }
}

function readMuted() {
    try {
        return localStorage.getItem(MUTE_KEY) === '1';
    } catch {
        return false;
    }
}

function writeMuted(value) {
    try {
        localStorage.setItem(MUTE_KEY, value ? '1' : '0');
    } catch {
        // Блокирано хранилище (private mode) — предпочитанието е само за сесията.
    }
}

function readVolume() {
    try {
        const raw = localStorage.getItem(VOLUME_KEY);
        if (raw === null) {
            return 1;
        }
        const parsed = Number.parseFloat(raw);

        return Number.isFinite(parsed) ? clamp01(parsed) : 1;
    } catch {
        return 1;
    }
}

function writeVolume(value) {
    try {
        localStorage.setItem(VOLUME_KEY, String(value));
    } catch {
        // Както при mute — сесийно.
    }
}

function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
}

/**
 * Хармоничният спектър на двигателя: четните ордери силни, нечетните
 * приглушени (1/k^0.8 наклон), истинските палещи ордери (2, 4, 10 спрямо
 * основната на половин палеща честота) подчертани ×1.6.
 *
 * @param {AudioContext} ctx
 * @returns {PeriodicWave}
 */
function buildEngineWave(ctx) {
    const real = new Float32Array(HARMONICS);
    const imag = new Float32Array(HARMONICS);
    for (let k = 1; k < HARMONICS; k++) {
        let amplitude = (k % 2 === 0 ? 1 : 0.35) / k ** 0.8;
        if (k === 2 || k === 4 || k === 10) {
            amplitude *= 1.6;
        }
        imag[k] = amplitude;
    }

    return ctx.createPeriodicWave(real, imag);
}

/**
 * Пише AudioParam само при реална промяна на целта: булевите слоеве (керб,
 * чакъл, тунел) иначе трупат по едно събитие на кадър за нищо.
 *
 * @param {AudioParam} param
 * @param {number} value
 * @param {number} tau
 * @param {number} t
 */
function setP(param, value, tau, t) {
    const last = param._target;
    if (last !== undefined && Math.abs(last - value) <= 1e-4 * Math.max(1, Math.abs(value))) {
        return;
    }
    param._target = value;
    param.setTargetAtTime(value, t, tau);
}

/** Радиото: пращенето преди гласа, s; сила на гласа в микса; двигателят под него. */
const RADIO_SQUELCH_LEAD = 0.08;
const RADIO_LEVEL = 1.6;
const RADIO_ENGINE_DUCK = 0.45;

let radioCurveCache = null;

/**
 * Мека сатурация (tanh-подобна, рационална) — „пробитият" звук на отборното
 * радио. Кешира се: кривата е еднаква за всеки клип.
 *
 * @returns {Float32Array}
 */
function radioCurve() {
    if (radioCurveCache === null) {
        const samples = 1024;
        radioCurveCache = new Float32Array(samples);
        for (let i = 0; i < samples; i++) {
            const x = ((i / (samples - 1)) * 2 - 1) * 2.2;
            radioCurveCache[i] = x / (1 + Math.abs(x));
        }
    }

    return radioCurveCache;
}

/**
 * Замразява параметър на текущата му стойност преди нова автоматизация —
 * cancelScheduledValues сам би върнал стойността ОТПРЕДИ последната крива.
 *
 * @param {AudioParam} param
 * @param {number} t
 */
function holdParam(param, t) {
    if (typeof param.cancelAndHoldAtTime === 'function') {
        param.cancelAndHoldAtTime(t);
    } else {
        const value = param.value;
        param.cancelScheduledValues(t);
        param.setValueAtTime(value, t);
    }
    param._target = undefined;
}

/**
 * @typedef {object} SoundExtras
 * @property {boolean} [kerb]        колата е на керб
 * @property {boolean} [gravel]      в чакъла
 * @property {boolean} [grass]       в тревата
 * @property {boolean} [runoff]      на асфалтов run-off
 * @property {number}  [speed]       m/s
 * @property {number}  [slip]        странично плъзгане (state.slip)
 * @property {number}  [satF]        насищане на предните гуми 0..1+ (sim out.rhoF)
 * @property {number}  [satR]        насищане на задните 0..1+ (sim out.rhoR)
 * @property {number}  [lockF]       блокирани предни 0..1
 * @property {number}  [lockR]       блокирани задни 0..1
 * @property {number}  [spin]        буксуване 0..1
 * @property {{impulse: number}|null} [wallHit] удар в стена този кадър
 * @property {number}  [brake]       0..1
 * @property {number}  [crowd]       близост до трибуни 0..1
 * @property {boolean} [tunnel]      в тунела (Монако)
 * @property {boolean} [bridge]      под мост/кросоувър
 * @property {'chase'|'onboard'} [cameraMode]
 * @property {boolean} [onboard]     алтернатива на cameraMode
 * @property {number}  [gear]        drivetrain.gear; 0 = заден ход (свирене на кутията)
 * @property {boolean} [limiter]     ръчна + лимитер + газ (drivetrain.limiter)
 * @property {boolean} [replay]      ТВ кадър — миксът на пилота е свален (като setBroadcast)
 * @property {number}  [wet]         0..1 дъжд (алтернатива на setRain)
 * @property {number}  [trackIndex]  sim.trackIndexHint: the crowd and the structures of setTrackData
 * @property {number}  [kerbSide]    sim out.kerbSide: +1 kerb on the right (the track normal's side), −1 left, 0 none
 * @property {boolean} [runOver]     the solo lap is in or the race flag fell (W4.17)
 */

/**
 * W4.15, set once per track (setTrackData). `points` is the track itself, by
 * reference (prepareTrack's xs/zs, the index of extras.trackIndex); `stands`
 * are decor.js's grandstandBounds ({cx, cz, radius}); `tunnel` builds the
 * tunnel's convolver; `streetWalls` drops the TV crowd bed; `underStructures`
 * are [from, to] index ranges (inclusive, may wrap) under a structure, for the
 * slapback, or null.
 *
 * @typedef {object} TrackSoundData
 * @property {{xs: ArrayLike<number>, zs: ArrayLike<number>}} points
 * @property {Array<{cx: number, cz: number, radius: number}>} [stands]
 * @property {boolean} [tunnel]
 * @property {boolean} [streetWalls]
 * @property {Array<[number, number]>|null} [underStructures]
 */

/**
 * W4.15 (fixed with TVD's read-only director): the TV shot of this frame.
 *
 * @typedef {object} BroadcastView
 * @property {boolean} onCar     the camera rides on the car
 * @property {number} cutSerial  changes on every cut
 * @property {boolean} tunnel    the car is in the tunnel
 */

/**
 * drivetrain.js SHIFT_RPM, for a caller that passes no options.shiftRpm.
 * Game.js passes the constant itself (W2.3: this chunk imports nothing from
 * the Game chunk); engine-sound-selftest pins this copy to drivetrain.js, the
 * way kerb-profile-selftest pins KERB_PERIOD.
 */
const DEFAULT_SHIFT_RPM = 12200;

/**
 * @typedef {object} EngineSoundOptions
 * @property {number} [shiftRpm] drivetrain.js SHIFT_RPM: the scale of the rev
 *   ratio (filters, levels, turbo) and of the rival model's pseudo-revs.
 *   Passed in so that this lazy chunk imports nothing from the Game chunk;
 *   DEFAULT_SHIFT_RPM without it.
 * @property {boolean} [lowPower] Phones: the tunnel convolver gets a 0.35 s
 *   mono response instead of 0.7 s stereo, and the Haas delays (headphone
 *   polish on desktop) go. The engine worklets cost far more than either; the
 *   load guard (onModelMessage) drops them when the audio thread falls behind.
 *   The phone speaker's cues (W4.15): a mid band for gravel and grass, a crack
 *   on impacts.
 * @property {AudioContext|null} [context] A context the caller created inside
 *   the user gesture (Game's stub, when this chunk arrived after „Карай“): the
 *   first start() builds the graph on it instead of creating one, and dispose()
 *   closes it, built or not.
 * @property {string|null} [workletUrl] engineWorklet.js's URL (the Vite `?url`
 *   import in Game.js, a plain path in the lab); without it only the
 *   oscillator voice plays.
 * @property {boolean} [engineModel] false keeps the physical model off (A/B).
 */

/**
 * The game's engine and world sound. Game.js loads this chunk lazily and
 * destructures this export only, so Rollup leaves createEngineLab and the lab
 * controls out of the shipped chunk.
 *
 * @param {EngineSoundOptions} [options]
 */
export function createEngineSound(options) {
    return engineSound(options, false);
}

/**
 * The engine lab's sound (scripts/game/engine-lab.html): the game's object
 * plus four lab-only controls. setEngineModel(enabled) switches between the
 * physical model and the oscillator voice at once (the model stays loaded);
 * engineInfo() says whether the model plays, whether it failed and how much
 * of the audio thread the worklets use; tuneEngine(values) sends live preset
 * values (engineWorklet.js V6_HYBRID_PRESET / V10_PRESET keys) to the model;
 * setHarvestLoad(value) sets the hybrid's engine load while harvesting.
 *
 * @param {EngineSoundOptions} [options]
 */
export function createEngineLab(options) {
    return engineSound(options, true);
}

/**
 * @param {EngineSoundOptions} [options]
 * @param {boolean} lab Adds the lab controls (createEngineLab only)
 */
function engineSound(options = {}, lab) {
    const shiftRpm = options.shiftRpm ?? DEFAULT_SHIFT_RPM;
    if (!(Number.isFinite(shiftRpm) && shiftRpm > 0)) {
        throw new TypeError(`options.shiftRpm must be drivetrain.js SHIFT_RPM, got ${shiftRpm}`);
    }
    const lowPower = options.lowPower === true;
    const workletUrl = typeof options.workletUrl === 'string' ? options.workletUrl : null;
    let modelWanted = options.engineModel !== false && MODEL_ENABLED_FOR_ERA;
    // Физическият модел: null до зареждането; modelFailed спира нови опити.
    let model = null;
    let modelFailed = false;
    let modelLoadRatio = 0;
    let modelLoadStrikes = 0;
    // Гласът на съперника: създава се при първия бот в ухото, пада пръв,
    // ако аудио нишката не смогва (собственият двигател е по-важен).
    let rivalModel = null;
    let rivalModelFailed = false;
    let rivalLoadRatio = 0;
    // W4.16: the rival worklet was told to sleep (a new one is awake).
    let rivalAsleep = false;
    let lastRivalUpdateAt = 0;
    const rivalHarvestState = { liftSeconds: 0 };
    const rivalDemand = { load: 0, mguk: 0 };
    let broadcastRpm = 0;
    let broadcastLoad = 0.8;
    // Хибридът: време от отпускането и какво иска двигателят (без алокации в кадъра).
    const harvestState = { liftSeconds: 0 };
    const demand = { load: 0, mguk: 0 };
    let harvestLoad = HARVEST_LOAD;
    let ctx = null;
    // The caller's context (options.context) until the first start() builds
    // on it; dispose() closes it even when nothing was built.
    let handedContext = options.context ?? null;
    let nodes = null;
    let muted = readMuted();
    let volume = readVolume();
    // Отложеният suspend от stop(): пази се, за да може start() да го отмени.
    // Иначе бърз stop→start (blur→focus, край на реплей) първо резюмира
    // контекста, а закъснелият таймер го суспендва — и звукът "умира".
    let suspendTimer = null;
    // В спряно състояние (blur/меню) unmute с M НЕ бива да вдига мастера —
    // контекстът е още 'running' до отложения suspend и замразеният двигател
    // би избучал за части от секундата.
    let stopped = true;
    // ТВ картина: миксът на пилота е свален, крайпътният канал е активен.
    let broadcast = false;
    // Дали двигателят беше спрян (stop) преди ТВ картината — setBroadcast(true)
    // събужда контекста, за да се чуе fly-by-ът и след финал; при излизане
    // връщаме същото състояние, иначе замразеният двигател би избучал.
    let stoppedBeforeBroadcast = false;
    // Състояние между кадрите на update() — всичко е скаларно, нула алокации.
    let prevThrottle = 0;
    let nextCrackAt = 0;
    let bridgeUntil = 0;
    let lastScrapeAt = 0;
    let lastResumeTry = -1e9;
    let lastUpdateAt = 0;
    let boostEstimate = 0;
    let rainLevel = 0;
    // The last frame's view (update extras): the tear-off is heard onboard only.
    let lastOnboard = false;
    // The last update()'s extras.replay: earcons stay silent in a replay.
    let lastReplay = false;
    // W4.16: after dropModel the oscillator voice plays with the minimal layer
    // set (no Haas, stand reflection, turbo/harvest or lump/burble/overrun AM).
    let lean = false;
    // The context time the first start's fade-in ends (onstatechange keeps it).
    let fadeUntil = 0;
    // W4.17: since when the run is over and the car stands (context time; −1 = not).
    let standingSince = -1;
    // W4.15: setTrackData; the crowd per track index, filled lazily (−1 = not yet).
    let trackData = null;
    let crowdAlong = null;
    let underAlong = null;
    // W4.15 Doppler: the cars' interpolated states and the smoothed closing speed.
    let dopplerListener = null;
    let dopplerRivals = null;
    let dopplerIndex = -1;
    let dopplerAt = 0;
    let dopplerClosing = 0;
    // W4.15 TV mix: the shot's mix, latched on a cut.
    let broadcastOnCar = false;
    let lastCutSerial = Number.NaN;
    // W4.8 clip tap: the MediaStreamDestination and the gain feeding it.
    let tap = null;
    let tapFeed = null;
    let tapLive = false;
    // W4.16: Chromium's underrun counter at the last load report (−1 = not read).
    let lastUnderruns = -1;
    let gestureBound = false;
    // The layers' sources that started (a source starts once).
    const begun = new WeakSet();

    const masterLevel = () => (muted || stopped ? 0 : MASTER_VOLUME * volume);

    // W4.16: a muted sound never runs its context, except while the clip tap
    // records (W4-D11: the tap is the player's gesture; the master stays at 0).
    const mayRun = () => !stopped && (!muted || tapLive);

    const applyLevel = (tau) => {
        if (ctx && nodes) {
            nodes.master.gain.setTargetAtTime(masterLevel(), ctx.currentTime, tau);
        }
    };

    // The fade (applyLevel) has run its course by then; a context that must
    // not run is suspended, unless start()/unmute came in between.
    const scheduleSuspend = () => {
        if (suspendTimer !== null) {
            clearTimeout(suspendTimer);
        }
        suspendTimer = setTimeout(() => {
            suspendTimer = null;
            if (!mayRun()) {
                ctx?.suspend?.()?.catch?.(() => {});
            }
        }, 300);
    };

    const releaseTapNow = () => {
        if (tapFeed) {
            try {
                tapFeed.disconnect();
            } catch {
                // The context is already closed.
            }
        }
        if (tapLive) {
            tapLive = false;
            if (ctx && nodes && !mayRun()) {
                scheduleSuspend();
            }
        }
    };

    // Спиране: затихване и отложен suspend — паузата/менюто са тихи. Общо за
    // stop() и за излизането от ТВ картина, започнала при спрян двигател.
    const stopSound = () => {
        stopped = true;
        requestAudioSession('auto');
        if (!ctx || !nodes) {
            return;
        }
        releaseTapNow();
        applyLevel(0.1);
        scheduleSuspend();
    };

    // iOS 'interrupted' (обаждане, Siri) не е стандартно състояние — resume
    // може да се откаже; опитваме най-много веднъж в секунда. Never for a
    // muted or stopped sound (mayRun).
    const tryResume = () => {
        const now = typeof performance !== 'undefined' ? performance.now() : 0;
        if (!mayRun() || now - lastResumeTry < 1000) {
            return;
        }
        lastResumeTry = now;
        const promise = ctx.resume?.();
        promise?.catch?.(() => {});
    };

    // A user gesture may resume what the browser suspended (autoplay) or iOS
    // interrupted; passive, so it never delays the input it rides on.
    const onGesture = () => {
        if (ctx && nodes && ctx.state !== 'running' && ctx.state !== 'closed') {
            lastResumeTry = -1e9;
            tryResume();
        }
    };

    // ── W4.16 gating ─────────────────────────────────────────────────────
    // `edges` ([from, to, …]) go when the layer is quiet; `once` stay after
    // its first sound: a node feeding other layers too can only be dropped
    // whole, since disconnect() without arguments is the one form every
    // browser's compat data lists (the selective forms are not).
    const layer = (edges, once = [], layerSources = []) => ({ edges, once, sources: layerSources, on: false, zeroAt: -1, until: 0 });

    const connectLayer = (lay, t) => {
        for (const list of [lay.once, lay.edges]) {
            for (let i = 0; i < list.length; i += 2) {
                list[i].connect(list[i + 1]);
            }
        }
        lay.once = [];
        // A source starts once (start() twice throws): shared ones (minusOne)
        // too. Each noise reads the one buffer from its own random offset
        // (an oscillator ignores the argument).
        for (const src of lay.sources) {
            if (!begun.has(src)) {
                begun.add(src);
                src.start(t, Math.random() * (NOISE_SECONDS - 0.1));
            }
        }
        lay.on = true;
        lay.zeroAt = -1;
    };

    /**
     * @param {object|null} lay
     * @param {number} target the layer's level this frame (> 0 = sounding)
     * @param {number} t
     */
    const gate = (lay, target, t) => {
        if (!lay) {
            return;
        }
        if (target > 0 || t < lay.until) {
            lay.zeroAt = -1;
            if (!lay.on) {
                connectLayer(lay, t);
            }
        } else if (lay.on) {
            if (lay.zeroAt < 0) {
                lay.zeroAt = t;
            } else if (t - lay.zeroAt >= GATE_HOLD) {
                for (const node of new Set(lay.edges.filter((_, i) => i % 2 === 0))) {
                    node.disconnect();
                }
                lay.on = false;
            }
        }
    };

    // An event layer (cheer, overrun AM) sounds until `until` without a frame.
    const hold = (lay, until, t) => {
        if (lay) {
            lay.until = Math.max(lay.until, until);
            gate(lay, 0, t);
        }
    };

    const build = () => {
        ctx = handedContext ?? new (window.AudioContext || window.webkitAudioContext)();
        handedContext = null;

        // ── Помощници за възли ──────────────────────────────────────────
        const gain = (value) => {
            const node = ctx.createGain();
            node.gain.value = value;

            return node;
        };
        const biquad = (type, frequency, q = 1, gainDb = 0) => {
            const node = ctx.createBiquadFilter();
            node.type = type;
            node.frequency.value = frequency;
            node.Q.value = q;
            node.gain.value = gainDb;

            return node;
        };
        const osc = (type, frequency) => {
            const node = ctx.createOscillator();
            node.type = type;
            node.frequency.value = frequency;

            return node;
        };
        // Постоянен сигнал: ConstantSource, а в стар WebKit — зациклен буфер.
        const constant = (value) => {
            if (ctx.createConstantSource) {
                const node = ctx.createConstantSource();
                node.offset.value = value;

                return node;
            }
            const buffer = ctx.createBuffer(1, 128, ctx.sampleRate);
            buffer.getChannelData(0).fill(value);
            const node = ctx.createBufferSource();
            node.buffer = buffer;
            node.loop = true;

            return node;
        };

        // ── Мастер ─────────────────────────────────────────────────────
        const master = gain(0);
        master.connect(ctx.destination);

        // Brick-wall лимитер ПРЕДИ силата: прагът му е спрямо микса, не
        // спрямо избраната от играча сила (след master при 0.45 никога не
        // би се задействал). Пази редлайн + свистене + удар от клипване.
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -2;
        limiter.knee.value = 0;
        limiter.ratio.value = 20;
        limiter.attack.value = 0.001;
        limiter.release.value = 0.06;
        limiter.connect(master);

        // Лек компресор връзва слоевете.
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -18;
        compressor.ratio.value = 6;
        compressor.connect(limiter);

        // Всички слоеве се събират тук; оттук тръгват и send-овете.
        const mix = gain(1);
        mix.connect(compressor);

        // Миксът на пилота (двигател, всмукване, вятър, гуми, повърхности) —
        // ТВ картината го сваля наведнъж.
        const driverMix = gain(1);
        driverMix.connect(mix);

        // W4.15: earcons and the radio, after the mix (whose tunnel/bridge sends
        // would wet them) and past every duck.
        const uiBus = gain(1);
        uiBus.connect(compressor);

        // Общ −1 за униполярна AM: (LFO − 1)·depth ∈ [−2·depth, 0] — гейнът
        // само пада от базата, никога не я надвишава. The −1 feeds every
        // pair, so its edges stay (`once`); the LFO's go with the layer.
        const minusOne = constant(-1);
        const amPair = (lfo, targetParam) => {
            const depth = gain(0);

            return { depth, edges: [lfo, depth, depth, targetParam], once: [minusOne, depth], sources: [lfo, minusOne] };
        };
        const pairLayer = (pair) => layer(pair.edges, pair.once, pair.sources);

        // ── Двигател ─────────────────────────────────────────────────────
        const wave = buildEngineWave(ctx);
        const engineMix = gain(0.45);
        const oscA = osc('sine', 300);
        oscA.setPeriodicWave(wave);
        oscA.detune.value = -6;
        const oscB = osc('sine', 300);
        oscB.setPeriodicWave(wave);
        oscB.detune.value = 6;

        // „Буцест" празен ход: AM на палеща/10 при ниски обороти.
        const lumpLfo = osc('sine', 30);
        const lump = amPair(lumpLfo, engineMix.gain);

        // Soft clip — метални хармоници, без цифрова твърдост.
        const shaper = ctx.createWaveShaper();
        const curve = new Float32Array(512);
        for (let i = 0; i < 512; i++) {
            const x = (i / 511) * 2 - 1;
            curve[i] = Math.tanh(2.2 * x);
        }
        shaper.curve = curve;

        // Фиксираните форманти = тялото (въздушна кутия, изпускателни тръби).
        const formant1 = biquad('peaking', 260, 1.5, 8);
        const formant2 = biquad('peaking', 900, 2, 6);
        const formant3 = biquad('peaking', 2400, 3, 5);
        // Пиковете добавят ниво — трим, за да остане компресорът в същия режим.
        const formantTrim = gain(0.7);

        const engineFilter = biquad('lowpass', 800, 1.1);
        const engineGain = gain(0);
        const engineDuck = gain(1);
        // W4.15: written by playRadio only, so a contact's duck (engineDuck)
        // cannot cancel the radio's.
        const radioDuck = gain(1);
        const engineAm = gain(1);
        const engineOut = gain(1);

        // Both voices meet at engineDuck; from there the chain always plays.
        engineDuck.connect(radioDuck);
        radioDuck.connect(engineAm);
        engineAm.connect(engineOut);
        engineOut.connect(driverMix);
        const oscEngine = layer(
            [oscA, engineMix, oscB, engineMix, engineMix, shaper, shaper, formant1, formant1, formant2, formant2, formant3, formant3, formantTrim, formantTrim, engineFilter, engineFilter, engineGain, engineGain, engineDuck],
            [],
            [oscA, oscB]
        );

        // Лимитер: 27 Hz квадрат; overrun: 8–16 Hz квадрат; burble при
        // затворена газ на високи обороти: 11 Hz. Всеки със своя дълбочина,
        // защото ги пишат различни места (кадър vs събитие).
        const limiterLfo = osc('square', LIMITER_RATE);
        const limiterPair = amPair(limiterLfo, engineAm.gain);
        const overrunLfo = osc('square', 12);
        const overrunPair = amPair(overrunLfo, engineAm.gain);
        const burbleLfo = osc('square', 11);
        const burblePair = amPair(burbleLfo, engineAm.gain);

        // Haas ширина: закъснели копия встрани (8 и 5 ms) около сухия център.
        // Две страни, за да не „дърпа" прецедентният ефект към едната.
        const hasPanner = typeof ctx.createStereoPanner === 'function';
        let haas = null;
        if (hasPanner && !lowPower) {
            const edges = [];
            const once = [];
            for (const [delaySeconds, pan] of [
                [0.008, 1],
                [0.005, -1],
            ]) {
                const delay = ctx.createDelay(0.05);
                delay.delayTime.value = delaySeconds;
                const side = gain(0.3);
                const panner = ctx.createStereoPanner();
                panner.pan.value = pan;
                once.push(engineOut, delay);
                edges.push(delay, side, side, panner, panner, driverMix);
            }
            haas = layer(edges, once);
        }

        // Ранна рефлексия от трибуните (18 ms) — отваря се с близостта им.
        const standDelay = ctx.createDelay(0.05);
        standDelay.delayTime.value = 0.018;
        const standGain = gain(0);

        // ── Физическият модел: влиза в същата верига (duck/AM/Haas/тунел) ──
        // Тонът е въздухът между двигателя и ухото (отвън яде високото). Второ
        // рамо — ТВ картината: същият модел от крайпътния пост, с lowpass и
        // панорама по разстоянието (updateBroadcast).
        const modelTone = biquad('lowpass', MODEL_TONE_CHASE, 0.6);
        const modelLevel = gain(0);
        modelTone.connect(modelLevel);
        modelLevel.connect(engineDuck);
        const broadcastFilter = biquad('lowpass', 2000, 0.8);
        const broadcastGain = gain(0);
        // StereoPanner липсва в стари WebKit — тогава направо в микса.
        const panned = (node, panner) => (panner ? [node, panner, panner, mix] : [node, mix]);
        const broadcastPan = hasPanner ? ctx.createStereoPanner() : null;

        // ── Шумове (един буфер, различни офсети и филтри) ────────────────
        const noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * NOISE_SECONDS, ctx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) {
            data[i] = Math.random() * 2 - 1;
        }
        const makeNoise = () => {
            const src = ctx.createBufferSource();
            src.buffer = noiseBuffer;
            src.loop = true;

            return src;
        };
        // A noise layer into the pilot's mix: noise → filter → gain → driverMix.
        const noiseLayer = (filter, layerGain) => {
            const noise = makeNoise();

            return layer([noise, filter, filter, layerGain, layerGain, driverMix], [], [noise]);
        };

        // Всмукване/изпускане — диша с газта.
        const intakeFilter = biquad('bandpass', 1400, 0.8);
        const intakeGain = gain(0);

        // Кербове: високочестотен шум, AM на скорост/0.9 m → тракане, което
        // ускорява с колата и съвпада с видимите зъби. W4.15: panned to the
        // kerb's side (extras.kerbSide).
        const kerbFilter = biquad('highpass', 500, 0.7);
        const kerbGain = gain(0);
        const kerbLfo = osc('square', 31);
        const kerbDepth = gain(0); // вдига се само на керба
        const kerbNoise = makeNoise();
        const kerbPan = hasPanner ? ctx.createStereoPanner() : null;

        // Чакъл: нисък тътен с гранулирана AM (шум през 12 Hz lowpass =
        // случайно блуждаене → хрущене, не равен съсък). Тревата е същият
        // слой, наполовина и с отворен до 400 Hz филтър.
        const gravelFilter = biquad('lowpass', 240, 0.7);
        const gravelGain = gain(0);
        const gravelWalk = biquad('lowpass', 12, 0.7);
        const gravelAmDepth = gain(0);
        const gravelNoise = makeNoise();
        const walkNoise = makeNoise();
        const gravelEdges = [gravelNoise, gravelFilter, gravelFilter, gravelGain, gravelGain, driverMix, walkNoise, gravelWalk, gravelWalk, gravelAmDepth, gravelAmDepth, gravelGain.gain];
        // A phone speaker plays nothing of a 240–400 Hz rumble (W4.15): gravel
        // gets a 1–3 kHz crunch, grass a mid band, both on the same walk.
        let gravelMid = null;
        let gravelMidGain = null;
        if (lowPower) {
            gravelMid = biquad('bandpass', 1732, 0.87);
            gravelMidGain = gain(0);
            gravelEdges.push(gravelNoise, gravelMid, gravelMid, gravelMidGain, gravelMidGain, driverMix, gravelAmDepth, gravelMidGain.gain);
        }

        // Асфалтов run-off: сух съсък над 1800 Hz (гумата „пее" на гладкото).
        const runoffFilter = biquad('highpass', 1800, 0.7);
        const runoffGain = gain(0);

        // Вятър — квадрат на скоростта, пориви от бавен LFO.
        const windFilter = biquad('bandpass', 750, 0.4);
        const windGain = gain(0);
        const gust = amPair(osc('sine', 0.35), windGain.gain);
        const wind = noiseLayer(windFilter, windGain);
        wind.edges.push(...gust.edges);
        wind.once = gust.once;
        wind.sources.push(...gust.sources);

        // Свистене на гуми: тесен bandpass с вибрато + октава — вой, не съскане.
        const screechSource = makeNoise();
        const screechFilter = biquad('bandpass', 2600, 7);
        const screechOctave = biquad('bandpass', 5200, 7);
        const screechOctaveGain = gain(0.35);
        const screechGain = gain(0);
        const screechLfo = osc('sine', 5.5);
        const screechDepth = gain(260);

        // Подзавиване: предните са наситени, задните — не. По-висок, равен
        // „стърг" — различим от воя на плъзгащата задница.
        const scrubFilter = biquad('bandpass', 1800, 3);
        const scrubGain = gain(0);

        // Блокирана гума: нисък глас (950 Hz), накъсан на 17 Hz — гумата
        // „подскача" по асфалта. Буксуването споделя веригата с половин AM.
        const lockFilter = biquad('bandpass', 950, 4);
        const lockAm = gain(1);
        const lockGain = gain(0);
        const lockPair = amPair(osc('square', 17), lockAm.gain);
        const lockNoise = makeNoise();

        // Свирене на кутията: триъгълник на скорост·22 Hz, едва доловим.
        const whineOsc = osc('triangle', 20);
        const whineGain = gain(0);

        // Дъжд: пръски във високото, растат със скоростта (setRain/extras.wet).
        const rainFilter = biquad('bandpass', 4500, 0.5);
        const rainGain = gain(0);

        // ── Хибридна ера: турбо/MGU-H свирене и MGU-K harvest ─────────────
        let turbo = null;
        if (ERA.turbo) {
            // Boost следва газ·обороти с инерцията на турбината (0.35 s
            // нагоре, 0.6 s надолу); честотата на свиренето расте с него.
            const boost = constant(0);
            const turboSine = osc('sine', 1800);
            const turboTri = osc('triangle', 3600);
            const sineScale = gain(4200);
            const triScale = gain(8400);
            const turboHp = biquad('highpass', 1500, 0.7);
            const turboGain = gain(0);
            const turboLevel = gain(0.012);
            const harvestOsc = osc('sine', 2400);
            const harvestGain = gain(0);

            turbo = {
                boost,
                harvestOsc,
                harvestGain,
                whistle: layer(
                    [boost, sineScale, boost, triScale, boost, turboLevel, sineScale, turboSine.frequency, triScale, turboTri.frequency, turboLevel, turboGain.gain, turboSine, turboHp, turboTri, turboHp, turboHp, turboGain, turboGain, driverMix],
                    [],
                    [boost, turboSine, turboTri]
                ),
                harvest: layer([harvestOsc, harvestGain, harvestGain, driverMix], [], [harvestOsc]),
            };
        }

        // ── Тълпа: собствен шум → три форманта на глас (350/850/1900 Hz), всеки
        // с двойка бавни LFO — жагор, който диша, не равен съсък. ──────────
        const crowdSource = makeNoise();
        const crowdSum = gain(1);
        const crowdLfoRates = [
            [0.11, 0.23],
            [0.13, 0.19],
            [0.09, 0.27],
        ];
        const crowdGain = gain(0);
        // Възгласи (рекорд/финал): отделен път, чуваем и далеч от трибуните.
        const cheerGain = gain(0);
        const crowd = layer([crowdSum, crowdGain, crowdGain, mix, crowdSum, cheerGain, cheerGain, mix], [], [crowdSource]);
        [350, 850, 1900].forEach((frequency, i) => {
            const formant = biquad('bandpass', frequency, 2.5);
            const formantGain = gain(1);
            crowd.edges.push(crowdSource, formant, formant, formantGain, formantGain, crowdSum);
            for (const rate of crowdLfoRates[i]) {
                const pair = amPair(osc('sine', rate), formantGain.gain);
                pair.depth.gain.value = 0.22;
                crowd.edges.push(...pair.edges);
                crowd.once.push(...pair.once);
                crowd.sources.push(...pair.sources);
            }
        });

        // ── Пространство: тунел (конволюция, ensureTunnel) и мост (slapback)
        // върху ЦЕЛИЯ микс — преди само двигателят ставаше мокър и илюзията
        // се късаше. ──
        const bridgeSend = gain(0);
        const slapDelay = ctx.createDelay(0.1);
        slapDelay.delayTime.value = 0.045;
        const slapFeedback = gain(0.35);
        const slapLowpass = biquad('lowpass', 2000, 0.7);

        // ── Съперник / крайпътен канал: същото тяло в умалено, lowpass по
        // разстоянието, панорама по страната, Доплер по радиалната скорост. ──
        const rivalA = osc('sine', 300);
        rivalA.setPeriodicWave(wave);
        rivalA.detune.value = -6;
        const rivalB = osc('sine', 300);
        rivalB.setPeriodicWave(wave);
        rivalB.detune.value = 6;
        const rivalMix = gain(0.45);
        const rivalShaper = ctx.createWaveShaper();
        rivalShaper.curve = curve;
        const rivalFilter = biquad('lowpass', 900, 0.9);
        const rivalDuck = gain(1);
        const rivalGain = gain(0);
        const rivalPan = hasPanner ? ctx.createStereoPanner() : null;

        // Гласът на съперника от физическия модел: lowpass по разстоянието,
        // сила по близостта, панорама по страната (driveRivalModel).
        const rivalModelTone = biquad('lowpass', 900, 0.8);
        const rivalModelGain = gain(0);
        const rivalModelPan = hasPanner ? ctx.createStereoPanner() : null;

        const layers = {
            osc: oscEngine,
            lump: pairLayer(lump),
            limiter: pairLayer(limiterPair),
            overrun: pairLayer(overrunPair),
            burble: pairLayer(burblePair),
            haas,
            stand: layer([standDelay, standGain, standGain, driverMix], [engineOut, standDelay]),
            broadcast: layer([broadcastFilter, broadcastGain, ...panned(broadcastGain, broadcastPan)], [modelTone, broadcastFilter]),
            intake: noiseLayer(intakeFilter, intakeGain),
            kerb: layer(
                [kerbNoise, kerbFilter, kerbFilter, kerbGain, kerbLfo, kerbDepth, kerbDepth, kerbGain.gain, ...(kerbPan ? [kerbGain, kerbPan, kerbPan, driverMix] : [kerbGain, driverMix])],
                [],
                [kerbNoise, kerbLfo]
            ),
            gravel: layer(gravelEdges, [], [gravelNoise, walkNoise]),
            runoff: noiseLayer(runoffFilter, runoffGain),
            wind,
            screech: layer(
                [screechLfo, screechDepth, screechDepth, screechFilter.frequency, screechSource, screechFilter, screechSource, screechOctave, screechFilter, screechGain, screechOctave, screechOctaveGain, screechOctaveGain, screechGain, screechGain, driverMix],
                [],
                [screechSource, screechLfo]
            ),
            scrub: noiseLayer(scrubFilter, scrubGain),
            lock: layer([lockNoise, lockFilter, lockFilter, lockAm, lockAm, lockGain, lockGain, driverMix, ...lockPair.edges], lockPair.once, [lockNoise, ...lockPair.sources]),
            whine: layer([whineOsc, whineGain, whineGain, driverMix], [], [whineOsc]),
            rain: noiseLayer(rainFilter, rainGain),
            turbo: turbo?.whistle ?? null,
            harvest: turbo?.harvest ?? null,
            crowd,
            tunnel: null,
            bridge: layer([bridgeSend, slapDelay, slapDelay, slapFeedback, slapFeedback, slapLowpass, slapLowpass, slapDelay, slapLowpass, compressor], [mix, bridgeSend]),
            rival: layer(
                [rivalA, rivalMix, rivalB, rivalMix, rivalMix, rivalShaper, rivalShaper, rivalFilter, rivalFilter, rivalDuck, rivalDuck, rivalGain, ...panned(rivalGain, rivalPan)],
                [],
                [rivalA, rivalB]
            ),
            rivalModel: layer([rivalModelTone, rivalModelGain, ...panned(rivalModelGain, rivalModelPan)]),
        };

        // iOS: обаждане/Siri → 'interrupted'; при връщане в 'running' нивото
        // се прилага наново (the first start's fade keeps its pace).
        // Резюмиране при прекъсване, ако звукът може да свири (mayRun).
        ctx.onstatechange = () => {
            if (!ctx) {
                return;
            }
            if (ctx.state === 'running') {
                applyLevel(ctx.currentTime < fadeUntil ? FIRST_START_TAU : 0.05);
            } else if (ctx.state === 'interrupted') {
                tryResume();
            }
        };
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            for (const type of GESTURE_EVENTS) {
                window.addEventListener(type, onGesture, { capture: true, passive: true });
            }
            gestureBound = true;
        }

        nodes = {
            master,
            limiter,
            compressor,
            mix,
            driverMix,
            uiBus,
            engineMix,
            engineGain,
            engineDuck,
            radioDuck,
            engineFilter,
            oscA,
            oscB,
            lumpLfo,
            lumpDepth: lump.depth,
            limiterDepth: limiterPair.depth,
            overrunLfo,
            overrunDepth: overrunPair.depth,
            burbleDepth: burblePair.depth,
            standGain,
            intakeFilter,
            intakeGain,
            kerbGain,
            kerbDepth,
            kerbLfo,
            kerbPan,
            gravelFilter,
            gravelGain,
            gravelAmDepth,
            gravelMid,
            gravelMidGain,
            runoffGain,
            windFilter,
            windGain,
            gustDepth: gust.depth,
            screechFilter,
            screechOctave,
            screechGain,
            scrubGain,
            lockGain,
            lockDepth: lockPair.depth,
            whineOsc,
            whineGain,
            rainGain,
            turbo,
            crowdGain,
            cheerGain,
            tunnelSend: null,
            bridgeSend,
            rivalA,
            rivalB,
            rivalFilter,
            rivalDuck,
            rivalGain,
            rivalPan,
            noiseBuffer,
            modelTone,
            modelLevel,
            broadcastFilter,
            broadcastGain,
            broadcastPan,
            rivalModelTone,
            rivalModelGain,
            rivalModelPan,
            layers,
            // The pilot's layers: all quiet in the TV picture (updateBroadcast).
            driverLayers: Object.values(layers).filter((lay) => lay && ![crowd, layers.broadcast, layers.bridge, layers.rival, layers.rivalModel].includes(lay)),
            // The oscillator voice's layers: off while the model plays.
            oscLayers: [oscEngine, layers.lump, layers.limiter, layers.burble, layers.intake],
        };
        if (trackData?.tunnel === true) {
            ensureTunnel();
        }

        loadModel(ctx);
    };

    // ── Тунел: конволюцията се строи само на писта с тунел (W4.16) ─────────
    const ensureTunnel = () => {
        if (!ctx || !nodes || nodes.layers.tunnel) {
            return;
        }
        const convolver = ctx.createConvolver();
        const irLength = Math.floor(ctx.sampleRate * (lowPower ? 0.35 : 0.7));
        const irChannels = lowPower ? 1 : 2;
        const ir = ctx.createBuffer(irChannels, irLength, ctx.sampleRate);
        for (let channel = 0; channel < irChannels; channel++) {
            const channelData = ir.getChannelData(channel);
            let smoothed = 0;
            for (let i = 0; i < irLength; i++) {
                // Затихващ шум, леко изгладен (евтин lowpass) — бетонен тунел.
                const raw = (Math.random() * 2 - 1) * Math.exp((-6 * i) / irLength);
                smoothed = smoothed * 0.6 + raw * 0.4;
                channelData[i] = smoothed;
            }
        }
        convolver.buffer = ir;
        const tunnelSend = ctx.createGain();
        tunnelSend.gain.value = 0;
        nodes.tunnelSend = tunnelSend;
        nodes.layers.tunnel = layer([tunnelSend, convolver, convolver, nodes.compressor], [nodes.mix, tunnelSend]);
    };

    // ── Физически модел: асинхронно зареждане, отчети за натоварването ──────
    /**
     * Stops an engine worklet so the page can let go of it (plan L6). Chrome
     * keeps an AudioWorkletNode, and through it its AudioContext, alive for
     * as long as its processor is active, and a processor only turns
     * inactive when its process() returns false. That needs one more render
     * quantum after 'stop', so the node stays connected until the processor
     * confirms ('stopped'), or until the timeout for a context that cannot
     * render any more. Only then are the node disconnected and the port
     * closed. Resolves when the node is released; never rejects.
     *
     * @param {{node: AudioWorkletNode}} instance
     * @returns {Promise<void>}
     */
    const stopWorklet = (instance) =>
        new Promise((resolve) => {
            const node = instance.node;
            let timer = null;
            let released = false;
            const release = () => {
                if (released) {
                    return;
                }
                released = true;
                if (timer !== null) {
                    clearTimeout(timer);
                }
                try {
                    node.onprocessorerror = null;
                    node.port.onmessage = null;
                    node.port.close();
                    node.disconnect();
                } catch {
                    // The context is already closed.
                }
                resolve();
            };
            try {
                node.port.onmessage = (event) => {
                    if (event.data?.type === 'stopped') {
                        release();
                    }
                };
                // A processor that threw is already inactive: nothing to wait for.
                node.onprocessorerror = release;
                node.port.postMessage({ type: 'stop' });
            } catch {
                release();

                return;
            }
            timer = setTimeout(release, WORKLET_STOP_TIMEOUT_MS);
        });

    // A gated-off (and sleeping) rival voice does not reach the destination,
    // and Chrome runs no process() there: reconnect it, so the processor can
    // answer 'stop' at once instead of after the timeout.
    const stopRivalWorklet = (instance, graph, context) => {
        if (graph && !graph.layers.rivalModel.on) {
            connectLayer(graph.layers.rivalModel, context.currentTime);
        }

        return stopWorklet(instance);
    };

    const dropRivalModel = () => {
        rivalModelFailed = true;
        if (rivalModel) {
            stopRivalWorklet(rivalModel, nodes, ctx);
        }
        rivalModel = null;
        rivalLoadRatio = 0;
    };

    const dropModel = () => {
        modelFailed = true;
        lean = true;
        dropRivalModel();
        if (model) {
            stopWorklet(model);
        }
        model = null;
    };

    const onModelMessage = (data) => {
        if (data?.type !== 'load' || !Number.isFinite(data.ratio)) {
            return;
        }
        modelLoadRatio = data.ratio;
        // Два поредни тежки отчета (двата worklet-а заедно): телефонът не
        // смогва и звукът ще пука. Първо пада гласът на съперника, после и
        // собственият модел — осцилаторите са по-добри от накъсан звук.
        const total = modelLoadRatio + (rivalModel ? rivalLoadRatio : 0);
        // Chromium's playback stats (experimental, feature-detected; MDN
        // AudioPlaybackStats.underrunEvents): an underrun is a glitch heard,
        // a strike already at half the limit.
        const stats = ctx?.playbackStats ?? ctx?.playoutStats;
        const underruns = stats?.underrunEvents ?? stats?.fallbackFramesEvents;
        const glitched = Number.isFinite(underruns) && lastUnderruns >= 0 && underruns > lastUnderruns;
        if (Number.isFinite(underruns)) {
            lastUnderruns = underruns;
        }
        modelLoadStrikes = total > MODEL_MAX_LOAD || (glitched && total > MODEL_MAX_LOAD / 2) ? modelLoadStrikes + 1 : 0;
        if (modelLoadStrikes >= 2) {
            modelLoadStrikes = 0;
            if (rivalModel) {
                dropRivalModel();
            } else {
                dropModel();
            }
        }
    };

    /**
     * Олекотеният модел за съперника — в същия контекст, модулът вече е
     * зареден от собствения двигател.
     */
    const ensureRivalModel = () => {
        if (rivalModel || rivalModelFailed || !model || !ctx || !nodes) {
            return;
        }
        try {
            const node = new AudioWorkletNode(ctx, 'padok-engine', {
                numberOfInputs: 0,
                numberOfOutputs: 1,
                outputChannelCount: [2],
                processorOptions: { engine: ERA.model, seed: RIVAL_MODEL_SEED, lite: true },
            });
            node.connect(nodes.rivalModelTone);
            node.port.onmessage = (event) => {
                if (event.data?.type === 'load' && Number.isFinite(event.data.ratio)) {
                    rivalLoadRatio = event.data.ratio;
                }
            };
            node.onprocessorerror = dropRivalModel;
            const param = (name) => node.parameters.get(name);
            const t = ctx.currentTime;
            // Отвън: само ауспухът; ширината е на панорамата, не на банките.
            param('exhaust').setValueAtTime(1, t);
            param('intake').setValueAtTime(0, t);
            param('mech').setValueAtTime(0, t);
            param('width').setValueAtTime(0.15, t);
            rivalModel = { node, rpm: param('rpm'), load: param('load'), mguk: param('mguk') };
            rivalAsleep = false;
        } catch {
            rivalModelFailed = true;
        }
    };

    // W4.16: the rival worklet sleeps while its voice is gated off and wakes,
    // before any other message, as soon as the voice rises (AUDIO-B's port
    // messages 'sleep'/'wake').
    const gateRivalModel = (target, t) => {
        const lay = nodes.layers.rivalModel;
        gate(lay, target, t);
        if (rivalModel && lay.on === rivalAsleep) {
            rivalAsleep = !lay.on;
            rivalModel.node.port.postMessage({ type: lay.on ? 'wake' : 'sleep' });
            // Asleep it reports nothing: its last load must not count on.
            rivalLoadRatio = 0;
        }
    };

    /**
     * Най-близкият бот през физическия модел: сила и тембър по разстоянието,
     * панорама, Доплер върху оборотите (височината на модела ги следва).
     */
    const driveRivalModel = (distance, speed, pan, closing, rpm, shift, throttle) => {
        const t = ctx.currentTime;
        const audible = Number.isFinite(distance) && distance < RIVAL_RANGE;
        const proximity = audible ? Math.max(0, 1 - distance / RIVAL_RANGE) ** 2 : 0;
        const effectiveRpm = rpm ?? 4000 + Math.min(1, speed / 92) * (shiftRpm - 4000);
        const doppler = 1 + clamp((3 * closing) / 340, -0.3, 0.3);
        const dt = lastRivalUpdateAt > 0 ? Math.min(0.1, t - lastRivalUpdateAt) : 1 / 60;
        lastRivalUpdateAt = t;
        if (ERA.turbo) {
            hybridEngineDemand(rivalHarvestState, throttle ?? 1, 0, speed, dt, rivalDemand, harvestLoad);
        } else {
            rivalDemand.load = clamp01(throttle ?? 1);
            rivalDemand.mguk = 0;
        }

        const level = proximity * MODEL_LEVEL * RIVAL_MODEL_LEVEL;
        gateRivalModel(level, t);
        setP(rivalModel.rpm, effectiveRpm * ERA.rpmScale * doppler, 0.03, t);
        setP(rivalModel.load, rivalDemand.load, 0.03, t);
        setP(rivalModel.mguk, rivalDemand.mguk, 0.05, t);
        setP(nodes.rivalModelTone.frequency, 900 + RIVAL_MODEL_CUTOFF_SPAN * proximity, 0.06, t);
        setP(nodes.rivalModelGain.gain, level, 0.06, t);
        if (nodes.rivalModelPan) {
            setP(nodes.rivalModelPan.pan, clamp(pan, -1, 1), 0.06, t);
        }
        // Осцилаторният глас мълчи, докато свири моделът.
        setP(nodes.rivalGain.gain, 0, 0.05, t);
        gate(nodes.layers.rival, 0, t);
        // A sleeping processor gets no cut: it would be stale by the wake.
        if (shift !== 0 && nodes.layers.rivalModel.on) {
            rivalModel.node.port.postMessage(shift > 0 ? { type: 'cut', at: t, duration: MODEL_CUT_SECONDS } : { type: 'blip', at: t, duration: MODEL_BLIP_SECONDS });
        }
    };

    const loadModel = (context) => {
        if (
            workletUrl === null ||
            modelFailed ||
            !MODEL_ENABLED_FOR_ERA ||
            !context.audioWorklet ||
            typeof AudioWorkletNode !== 'function'
        ) {
            return;
        }
        let loading;
        try {
            loading = context.audioWorklet.addModule(workletUrl);
        } catch {
            // Синхронен отказ (невалиден адрес) не бива да спре целия звук.
            modelFailed = true;

            return;
        }
        loading
            .then(() => {
                if (ctx !== context || !nodes || model) {
                    return;
                }
                const node = new AudioWorkletNode(context, 'padok-engine', {
                    numberOfInputs: 0,
                    numberOfOutputs: 1,
                    outputChannelCount: [2],
                    processorOptions: { engine: ERA.model },
                });
                node.connect(nodes.modelTone);
                node.port.onmessage = (event) => onModelMessage(event.data);
                node.onprocessorerror = dropModel;
                const param = (name) => node.parameters.get(name);
                model = {
                    node,
                    rpm: param('rpm'),
                    load: param('load'),
                    exhaust: param('exhaust'),
                    intake: param('intake'),
                    mech: param('mech'),
                    limiter: param('limiter'),
                    mguk: param('mguk'),
                    width: param('width'),
                };
            })
            .catch(() => {
                // Без модул (мрежа, CSP, стар браузър) — остава осцилаторният глас.
                modelFailed = true;
            });
    };

    const modelLive = () => modelWanted && model !== null;

    /**
     * @param {'chase'|'onboard'|'broadcast'} kind
     * @param {number} t
     */
    const setModelMix = (kind, t) => {
        const mixSetting = MODEL_MIX[kind];
        setP(model.exhaust, mixSetting.exhaust, 0.15, t);
        setP(model.intake, mixSetting.intake, 0.15, t);
        setP(model.mech, mixSetting.mech, 0.15, t);
        setP(model.width, mixSetting.width, 0.15, t);
    };

    const ready = () => ctx !== null && nodes !== null && ctx.state === 'running';

    // Едно-shot помощници: тон и шумов взрив през микса (mute важи, тунелът
    // ги мокри). `when` е офсет в секунди — по часовника на контекста, не
    // setTimeout: не трепери под товар и не се губи при suspend. `ui`: the
    // uiBus instead (earcons, beeps, the radio: dry and never ducked).
    const oneShotTone = (type, freq, duration, peak, glideTo = null, when = 0, ui = false) => {
        if (!ready()) {
            return;
        }
        const t = ctx.currentTime + Math.max(0, when);
        const node = ctx.createOscillator();
        node.type = type;
        node.frequency.setValueAtTime(freq, t);
        if (glideTo !== null) {
            node.frequency.exponentialRampToValueAtTime(Math.max(20, glideTo), t + duration);
        }
        const envelope = ctx.createGain();
        envelope.gain.setValueAtTime(0.0001, t);
        envelope.gain.exponentialRampToValueAtTime(peak, t + 0.012);
        envelope.gain.exponentialRampToValueAtTime(0.0001, t + duration);
        node.connect(envelope);
        envelope.connect(ui ? nodes.uiBus : nodes.mix);
        node.start(t);
        node.stop(t + duration + 0.05);
        node.onended = () => {
            node.disconnect();
            envelope.disconnect();
        };
    };

    const noiseBurst = (filterFreq, filterType, duration, peak, when = 0, q = 1, ui = false) => {
        if (!ready()) {
            return;
        }
        const t = ctx.currentTime + Math.max(0, when);
        const src = ctx.createBufferSource();
        // Преизползва общия шумов буфер от build() през нов източник.
        src.buffer = nodes.noiseBuffer;
        const filter = ctx.createBiquadFilter();
        filter.type = filterType;
        filter.frequency.value = filterFreq;
        filter.Q.value = q;
        const envelope = ctx.createGain();
        envelope.gain.setValueAtTime(peak, t);
        envelope.gain.exponentialRampToValueAtTime(0.0001, t + duration);
        src.connect(filter);
        filter.connect(envelope);
        envelope.connect(ui ? nodes.uiBus : nodes.mix);
        src.start(t, Math.random() * (NOISE_SECONDS - 1));
        src.stop(t + duration + 0.05);
        src.onended = () => {
            src.disconnect();
            filter.disconnect();
            envelope.disconnect();
        };
    };

    /**
     * Срез на двигателя (ignition cut) върху даден duck възел — само
     * събитийната автоматизация, без per-frame презапис.
     *
     * @param {AudioParam} param
     * @param {number} t
     * @param {number} floor
     */
    const duckCut = (param, t, floor) => {
        holdParam(param, t);
        param.linearRampToValueAtTime(floor, t + 0.018);
        param.setTargetAtTime(1, t + 0.07, 0.03);
    };

    /**
     * Blip при сваляне: кратко „излайване" над базата (газта се повдига сама).
     *
     * @param {AudioParam} param
     * @param {number} t
     */
    const duckBlip = (param, t) => {
        holdParam(param, t);
        param.linearRampToValueAtTime(1.5, t + 0.03);
        param.setTargetAtTime(1, t + 0.09, 0.04);
    };

    /**
     * Крайпътен/съпернически канал — общото ядро на updateRival и
     * updateBroadcast.
     *
     * @param {number} distance
     * @param {number} speed
     * @param {number} pan
     * @param {number} closing
     * @param {number|undefined} rpm
     * @param {number} shift
     * @param {number} range
     * @param {number} dopplerGain
     * @param {number} maxLevel
     * @param {number} cutoffSpan
     */
    const driveRival = (distance, speed, pan, closing, rpm, shift, range, dopplerGain, maxLevel, cutoffSpan) => {
        const t = ctx.currentTime;
        const audible = Number.isFinite(distance) && distance < range;
        const proximity = audible ? Math.max(0, 1 - distance / range) ** 2 : 0;

        // Без подадени обороти: псевдо-обороти от скоростта (без смени).
        // Доплерът е преувеличен — физически точният (±v/340) е почти нечут.
        const effectiveRpm = rpm ?? 5000 + Math.min(1, speed / 92) * 9500;
        const doppler = 1 + clamp((dopplerGain * closing) / 340, -0.3, 0.3);
        const fundamental = Math.max(20, ((effectiveRpm * ERA.rpmScale) / 60) * ERA.firingsPerRev * 0.5 * doppler);
        gate(nodes.layers.rival, proximity, t);
        setP(nodes.rivalA.frequency, fundamental, 0.04, t);
        setP(nodes.rivalB.frequency, fundamental, 0.04, t);
        setP(nodes.rivalFilter.frequency, 900 + cutoffSpan * proximity, 0.06, t);
        setP(nodes.rivalGain.gain, proximity * maxLevel, 0.06, t);
        if (nodes.rivalPan) {
            setP(nodes.rivalPan.pan, clamp(pan, -1, 1), 0.06, t);
        }
        if (shift > 0) {
            duckCut(nodes.rivalDuck.gain, t, 0.05);
        } else if (shift < 0) {
            duckBlip(nodes.rivalDuck.gain, t);
        }
    };

    /**
     * Осцилаторният глас на двигателя (резерв и A/B): PeriodicWave двойка,
     * буцест празен ход, лимитер/burble AM, всмукване. Вика се от update(),
     * когато физическият модел не свири.
     */
    const updateOscillatorEngine = (n, t, firing, revRatio, throttle, rpm, onboard, limiterOn) => {
        const L = n.layers;
        // Плавни преходи (20–40 ms) — без стъпаловидно „циклене".
        setP(n.oscA.frequency, firing / 2, 0.02, t);
        setP(n.oscB.frequency, firing / 2, 0.02, t);
        const detuneDip = limiterOn ? -18 : 0;
        setP(n.oscA.detune, -6 + detuneDip, 0.01, t);
        setP(n.oscB.detune, 6 + detuneDip, 0.01, t);
        setP(n.lumpLfo.frequency, Math.max(5, firing / 10), 0.05, t);
        const lumpLevel = lean ? 0 : (1 - revRatio) ** 2 * 0.1;
        gate(L.lump, lumpLevel, t);
        setP(n.lumpDepth.gain, lumpLevel, 0.05, t);

        // Филтърът се отваря с газта и оборотите — „ръмжене" на пълна газ,
        // приглушено пърпорене на подаване. Onboard: +600 Hz (в каската
        // си); chase: таван 5.5 kHz (въздухът яде високото).
        const baseCutoff = 500 + revRatio * 3800 + throttle * 1600;
        const cutoff = onboard ? Math.min(7000, baseCutoff + 600) : Math.min(5500, baseCutoff);
        setP(n.engineFilter.frequency, cutoff, 0.04, t);
        gate(L.osc, 1, t);
        setP(n.engineGain.gain, 0.14 + throttle * 0.36 + revRatio * 0.12, 0.05, t);

        // Лимитер (ръчна, опрян таван с газ): 27 Hz срез, разстройка надолу и
        // пукот на всеки ~110 ms по часовника на контекста.
        gate(L.limiter, limiterOn ? 1 : 0, t);
        setP(n.limiterDepth.gain, limiterOn ? 0.19 : 0, 0.01, t);
        if (limiterOn) {
            if (nextCrackAt < t) {
                nextCrackAt = t;
            }
            let scheduled = 0;
            while (nextCrackAt < t + 0.03 && scheduled < 3) {
                noiseBurst(1200, 'bandpass', 0.025, 0.22, nextCrackAt - t, 2);
                nextCrackAt += LIMITER_CRACK_EVERY;
                scheduled++;
            }
        } else {
            nextCrackAt = 0;
        }

        // Burble: затворена газ на високи обороти = тихо къркорене.
        const burble = !lean && throttle < 0.05 && rpm > 8000 ? 0.06 : 0;
        gate(L.burble, burble, t);
        setP(n.burbleDepth.gain, burble, 0.05, t);

        gate(L.intake, 1, t);
        setP(n.intakeFilter.frequency, 900 + revRatio * 2400, 0.05, t);
        setP(n.intakeGain.gain, (0.02 + throttle * 0.09) * (onboard ? 1.5 : 1), 0.05, t);
    };

    /**
     * Стържене в стена: метален шум + звън, по силата; не по-често от
     * веднъж на 60 ms (стената дава контакт на всеки тик).
     *
     * @param {number} level 0..1
     */
    const wallScrape = (level) => {
        if (!ready() || !(level > 0)) {
            return;
        }
        const t = ctx.currentTime;
        if (t - lastScrapeAt < 0.06) {
            return;
        }
        lastScrapeAt = t;
        const strength = clamp01(level);
        noiseBurst(2500, 'highpass', 0.12 + 0.2 * strength, 0.15 * strength, 0, 0.7);
        noiseBurst(3000, 'bandpass', 0.1, 0.12 * strength, 0, 1.2);
        oneShotTone('square', 1400, 0.12, 0.05 * strength, 900);
        const duck = nodes.engineDuck.gain;
        holdParam(duck, t);
        duck.linearRampToValueAtTime(1 - 0.3 * strength, t + 0.01);
        duck.setTargetAtTime(1, t + 0.04, 0.05);
    };

    const onTrack = (array, index) => array !== null && Number.isInteger(index) && index >= 0 && index < array.length;

    /**
     * W4.15: the crowd at a track index from the stands (setTrackData),
     * computed once per index; without the data, Game's extras.crowd.
     *
     * @param {SoundExtras} extras
     * @returns {number} 0..1
     */
    const crowdAt = (extras) => {
        const index = extras.trackIndex;
        if (!onTrack(crowdAlong, index)) {
            return clamp01(extras.crowd ?? 0);
        }
        if (crowdAlong[index] < 0) {
            const x = trackData.points.xs[index];
            const z = trackData.points.zs[index];
            let level = 0;
            for (const stand of trackData.stands) {
                const edge = Math.max(0, Math.hypot(x - stand.cx, z - stand.cz) - (stand.radius || 0));
                if (edge < CROWD_RANGE) {
                    level = Math.max(level, (1 - edge / CROWD_RANGE) ** 2);
                }
            }
            crowdAlong[index] = level;
        }

        return crowdAlong[index];
    };

    // A car's world velocity: forward (sin h, cos h), vLateral along
    // (cos h, −sin h) (physics.js CarState).
    const velocityX = (car) => (car.vForward || 0) * Math.sin(car.heading) + (car.vLateral || 0) * Math.cos(car.heading);
    const velocityZ = (car) => (car.vForward || 0) * Math.cos(car.heading) - (car.vLateral || 0) * Math.sin(car.heading);

    /**
     * W4.15: the closing speed −(v_rel·LOS) of rival `index` from the refs of
     * setDopplerRefs, through a one-pole of DOPPLER_TAU on the audio clock; a
     * new nearest rival (or a gap) starts from its own value.
     *
     * @returns {number} m/s, + = approaching
     */
    const refsClosing = (index, t) => {
        const listener = dopplerListener;
        const rival = dopplerRivals[index];
        const dx = rival.x - listener.x;
        const dz = rival.z - listener.z;
        const distance = Math.hypot(dx, dz);
        let closing = distance > 0.01 ? -((velocityX(rival) - velocityX(listener)) * dx + (velocityZ(rival) - velocityZ(listener)) * dz) / distance : 0;
        // A ref not filled yet (Game's `_render` starts empty) is no motion.
        if (!Number.isFinite(closing)) {
            closing = 0;
        }
        if (index !== dopplerIndex || !(t - dopplerAt < 0.25)) {
            dopplerClosing = closing;
        } else {
            dopplerClosing += (closing - dopplerClosing) * (1 - Math.exp(-(t - dopplerAt) / DOPPLER_TAU));
        }
        dopplerIndex = index;
        dopplerAt = t;

        return dopplerClosing;
    };

    const sound = {
        start() {
            // Преди build/resume: типът на сесията важи за звука, пуснат след него.
            if (!muted) {
                requestAudioSession('playback');
            }
            let first = false;
            if (!ctx) {
                try {
                    build();
                    first = true;
                } catch {
                    // Без Web Audio (стар браузър/политика) — играта работи тихо.
                    ctx = null;
                    nodes = null;
                    return;
                }
            }
            // Отменя висящ suspend от предишен stop() — виж suspendTimer.
            if (suspendTimer !== null) {
                clearTimeout(suspendTimer);
                suspendTimer = null;
            }
            stopped = false;
            lastResumeTry = -1e9;
            // A muted start builds but never runs the context (W4.16).
            if (mayRun()) {
                tryResume();
            } else {
                scheduleSuspend();
            }
            // W4.16: the first start fades in over ≈ 1.5 s, later ones in 0.2 s.
            if (first) {
                fadeUntil = ctx.currentTime + 3 * FIRST_START_TAU;
            }
            applyLevel(first ? FIRST_START_TAU : 0.2);
        },

        stop() {
            stopSound();
        },

        setMuted(value) {
            muted = value;
            requestAudioSession(value || stopped ? 'auto' : 'playback');
            writeMuted(value);
            // Спряно състояние остава тихо и при unmute — предпочитанието е
            // записано, силата идва при следващия start().
            applyLevel(0.05);
            if (!ctx || !nodes) {
                return;
            }
            // W4.16: mute fades, then suspends; unmute is the player's own
            // gesture, so it may run the context again.
            if (mayRun()) {
                lastResumeTry = -1e9;
                tryResume();
            } else {
                scheduleSuspend();
            }
        },

        muted() {
            return muted;
        },

        /**
         * Сила 0..1 (умножава MASTER_VOLUME), запазва се между сесиите.
         *
         * @param {number} value
         */
        setVolume(value) {
            volume = clamp01(Number.isFinite(value) ? value : 1);
            writeVolume(volume);
            applyLevel(0.05);
        },

        volume() {
            return volume;
        },

        /**
         * Дъжд 0..1 — пръски, растящи със скоростта. Алтернатива: extras.wet.
         *
         * @param {number} level
         */
        setRain(level) {
            rainLevel = clamp01(level ?? 0);
        },

        /**
         * ТВ картина (реплей): миксът на пилота пада, крайпътният канал
         * (updateBroadcast) поема. Без контекст (attract) само се помни.
         *
         * @param {boolean} on
         */
        setBroadcast(on) {
            const next = Boolean(on);
            if (next === broadcast) {
                return;
            }
            broadcast = next;
            if (!ctx || !nodes) {
                return;
            }
            const t = ctx.currentTime;
            setP(nodes.driverMix.gain, broadcast ? 0 : 1, 0.25, t);
            broadcastOnCar = false;
            lastCutSerial = Number.NaN;
            if (broadcast) {
                // Реплеят тръгва и след финал, когато stop() вече е свалил
                // мастера: събуждаме контекста като start(), но помним, за да
                // върнем тишината при излизане (Game решава дали да start()-не).
                // A muted sound stays suspended (W4.16: mayRun).
                stoppedBeforeBroadcast = stopped;
                if (suspendTimer !== null) {
                    clearTimeout(suspendTimer);
                    suspendTimer = null;
                }
                stopped = false;
                lastResumeTry = -1e9;
                tryResume();
                applyLevel(0.2);
                // Кадровите send-ове (тунел, мост) иначе замръзват на
                // стойността от последния жив кадър — update() не тече тук.
                if (nodes.tunnelSend) {
                    setP(nodes.tunnelSend.gain, 0, 0.12, t);
                }
                setP(nodes.bridgeSend.gain, 0, 0.05, t);
                bridgeUntil = 0;
                // Лек фонов жагор в ТВ картината; not on street circuits.
                setP(nodes.crowdGain.gain, trackData?.streetWalls === true ? 0 : BROADCAST_CROWD, 0.4, t);
                // Съперникът в ухото на пилота не е част от ТВ кадъра.
                setP(nodes.rivalModelGain.gain, 0, 0.05, t);
            } else {
                // Каналът не бива да остане на нивото на последния fly-by.
                setP(nodes.rivalGain.gain, 0, 0.05, t);
                setP(nodes.broadcastGain.gain, 0, 0.05, t);
                if (stoppedBeforeBroadcast) {
                    stoppedBeforeBroadcast = false;
                    stopSound();
                }
            }
        },

        broadcasting() {
            return broadcast;
        },

        /**
         * Кадър на пилота. `rpm` е drivetrain.visualRpm (blip/задържане/лимитер
         * идват оттам), `throttle` 0..1. Нищо тук не пише в sim.
         *
         * @param {number} rpm
         * @param {number} throttle
         * @param {SoundExtras} extras
         */
        update(rpm, throttle, extras) {
            if (!ctx || !nodes) {
                return;
            }
            if (ctx.state !== 'running') {
                if (ctx.state === 'interrupted') {
                    tryResume();
                }
                return;
            }

            const t = ctx.currentTime;
            const n = nodes;
            const L = n.layers;
            const speed = extras.speed ?? 0;
            const onboard = extras.cameraMode === 'onboard' || extras.onboard === true;
            lastOnboard = onboard;
            lastReplay = extras.replay === true;
            // W4.17: the run is over and the car stands → the pilot's mix
            // steps back to ≈ −12 dB, so the result screen does not drone.
            if (extras.runOver === true && Math.abs(speed) < 1) {
                if (standingSince < 0) {
                    standingSince = t;
                }
            } else {
                standingSince = -1;
            }
            const resultIdle = standingSince >= 0 && t - standingSince >= RESULT_IDLE_SECONDS;
            // ТВ кадър през extras: миксът на пилота пада като при setBroadcast,
            // но каналът остава на updateRival (не е реплей от ТВ пост).
            if (!broadcast) {
                setP(n.driverMix.gain, lastReplay ? 0 : resultIdle ? RESULT_IDLE_LEVEL : 1, resultIdle ? 0.5 : 0.25, t);
            }
            const slip = extras.slip ?? 0;
            const brake = extras.brake ?? 0;
            const limiterOn = extras.limiter === true;
            // Стъпка по часовника на контекста — за турбо инерцията.
            const audioDt = lastUpdateAt > 0 ? Math.min(0.1, t - lastUpdateAt) : 1 / 60;
            lastUpdateAt = t;

            // Буксуване: от sim (out.spin) или груб proxy — пълна газ, бавно и
            // накъсана задница = мощностен занос. Вдига оборотите за ухото.
            let spin = extras.spin;
            if (spin === undefined) {
                spin = throttle > 0.9 && speed < 25 && slip > 0.2 ? (1 - speed / 25) * clamp01((slip - 0.2) / 0.4) : 0;
            }
            spin = clamp01(spin);
            const audioRpm = rpm + spin * 2000;
            const revRatio = clamp01(audioRpm / shiftRpm);
            const firing = Math.max(40, ((audioRpm * ERA.rpmScale) / 60) * ERA.firingsPerRev);

            // ── Двигател: физическият модел, ако е зареден ──
            // Същите обороти и газ; срязването в лимитера, пукотите и blip-овете
            // са вътре в модела, затова осцилаторните AM слоеве мълчат.
            if (modelLive()) {
                setP(model.rpm, audioRpm * ERA.rpmScale, 0.02, t);
                // Хибридът зарежда при спиране: ДВС на товар, MGU-K като генератор.
                if (ERA.turbo) {
                    hybridEngineDemand(harvestState, throttle, brake, speed, audioDt, demand, harvestLoad);
                } else {
                    demand.load = clamp01(throttle);
                    demand.mguk = 0;
                }
                setP(model.load, demand.load, 0.02, t);
                setP(model.mguk, demand.mguk, 0.05, t);
                setP(model.limiter, limiterOn ? 1 : 0, 0.005, t);
                setModelMix(onboard ? 'onboard' : 'chase', t);
                setP(n.modelTone.frequency, onboard ? MODEL_TONE_ONBOARD : MODEL_TONE_CHASE, 0.15, t);
                setP(n.modelLevel.gain, MODEL_LEVEL, 0.08, t);
                setP(n.engineGain.gain, 0, 0.08, t);
                setP(n.lumpDepth.gain, 0, 0.05, t);
                setP(n.limiterDepth.gain, 0, 0.01, t);
                setP(n.burbleDepth.gain, 0, 0.05, t);
                setP(n.intakeGain.gain, 0, 0.05, t);
                nextCrackAt = 0;
                // W4.16: the oscillator voice and its AM pairs let go.
                for (const lay of n.oscLayers) {
                    gate(lay, 0, t);
                }
            } else {
                setP(n.modelLevel.gain, 0, 0.08, t);
                updateOscillatorEngine(n, t, firing, revRatio, throttle, rpm, onboard, limiterOn);
            }
            gate(L.overrun, 0, t);
            gate(L.haas, lean ? 0 : 1, t);
            gate(L.broadcast, 0, t);

            // ── Повърхности ──
            // Базата и дълбочината са равни → гейнът се люлее 0..0.32
            // (униполярна AM). Само LFO върху нулева база би обръщал знака на
            // шума — нечуто; истинското „тракане" иска включване/изключване.
            const kerbLevel = extras.kerb ? 0.16 : 0;
            gate(L.kerb, kerbLevel, t);
            setP(n.kerbGain.gain, kerbLevel, 0.015, t);
            setP(n.kerbDepth.gain, kerbLevel, 0.015, t);
            setP(n.kerbLfo.frequency, clamp(speed / KERB_PERIOD, 10, 170), 0.05, t);
            if (n.kerbPan) {
                setP(n.kerbPan.pan, KERB_PAN * clamp(extras.kerbSide || 0, -1, 1), 0.03, t);
            }

            const gravelLevel = extras.gravel ? 0.22 : extras.grass ? 0.11 : 0;
            gate(L.gravel, gravelLevel, t);
            setP(n.gravelFilter.frequency, extras.grass ? 400 : 240, 0.05, t);
            setP(n.gravelGain.gain, gravelLevel, 0.04, t);
            // Шумът след 12 Hz lowpass е ~0.014 RMS → ×35 дава люлеене ≈ ±0.5
            // от нивото; отрицателните върхове само обръщат знака (нечуто).
            setP(n.gravelAmDepth.gain, gravelLevel * 35, 0.04, t);
            if (n.gravelMid) {
                // Gravel's crunch: −3 dB at 1 and 3 kHz (Q 0.87); grass: ≈ 0.6–1.5 kHz.
                setP(n.gravelMid.frequency, extras.gravel ? 1732 : 950, 0.05, t);
                setP(n.gravelMid.Q, extras.gravel ? 0.87 : 1.05, 0.05, t);
                setP(n.gravelMidGain.gain, gravelLevel * 0.5, 0.04, t);
            }

            const runoffLevel = extras.runoff ? 0.06 * Math.min(1, speed / 30) : 0;
            gate(L.runoff, runoffLevel, t);
            setP(n.runoffGain.gain, runoffLevel, 0.05, t);

            // ── Вятър / кутия ──
            const windBase = Math.min(1, (speed / 92) ** 2) * 0.1 * (onboard ? 1.9 : 0.6);
            gate(L.wind, windBase, t);
            setP(n.windFilter.frequency, onboard ? 600 + speed * 14 : 750, 0.1, t);
            setP(n.windGain.gain, windBase * 1.35, 0.1, t);
            setP(n.gustDepth.gain, windBase * 0.35, 0.1, t);

            // Задният ход е с прави зъби (без синхрон) — единственото свирене
            // на кутията, което пилотът наистина чува: по-високо и по-силно
            // при ниска скорост. Напред — едва доловим триъгълник по скоростта.
            const speedRatio = Math.min(1, speed / 92);
            const reverse = extras.gear === 0;
            setP(n.whineOsc.frequency, Math.max(20, speed * (reverse ? 60 : 22)), 0.03, t);
            const whineLevel = reverse
                ? 0.03 * Math.min(1, speed / 8)
                : 0.015 * speedRatio ** 1.5;
            gate(L.whine, whineLevel, t);
            setP(n.whineGain.gain, whineLevel * (onboard ? 1.8 : 1), 0.05, t);

            const rain = clamp01(extras.wet ?? rainLevel) * (0.02 + 0.05 * Math.min(1, speed / 40));
            gate(L.rain, rain, t);
            setP(n.rainGain.gain, rain, 0.1, t);

            // ── Гуми ──
            // Свистене: расте със страничното плъзгане; по-високо и по-остро
            // при по-силно плъзгане и скорост. Чуваш лимита ПРЕДИ чакъла.
            const slipLevel = clamp01((slip - 0.22) / 0.5);
            const speedFactor = Math.min(1, speed / 22);
            const screechFreq = 1900 + slipLevel * 1100 + Math.min(speed, 60) * 6;
            const screech = Math.min(0.4, slipLevel * 0.32 * speedFactor);
            // The vibrato LFO goes with the layer: off at target 0 (W4.16).
            gate(L.screech, screech, t);
            setP(n.screechFilter.frequency, screechFreq, 0.03, t);
            setP(n.screechFilter.Q, 5 + 6 * slipLevel, 0.03, t);
            setP(n.screechOctave.frequency, screechFreq * 2, 0.03, t);
            setP(n.screechGain.gain, screech, 0.03, t);

            // Подзавиване от реалните сигнали (sim out): предни наситени, задни не.
            // W4.15: the onset stays at rho 0.9 (0 there; selftest pin).
            const satF = extras.satF;
            const understeer =
                satF === undefined ? 0 : clamp01((satF - 0.9) * 10) * clamp01((0.95 - (extras.satR ?? 0)) * 5);
            const scrub = understeer * 0.12 * speedFactor;
            gate(L.scrub, scrub, t);
            setP(n.scrubGain.gain, scrub, 0.04, t);

            // Блокиране: sim out.lockF/lockR, а преди v3 — евристиката на
            // следите (спирачка + начално плъзгане). Буксуването е с половин AM.
            let lock;
            if (extras.lockF !== undefined || extras.lockR !== undefined) {
                lock = Math.max(clamp01(extras.lockF ?? 0), clamp01(extras.lockR ?? 0) * 0.7);
            } else {
                lock = brake > 0.7 && slip > 0.12 ? 0.6 : 0;
            }
            const lockLevel = (lock * 0.3 + spin * 0.15) * Math.min(1, speed / 12);
            gate(L.lock, lockLevel, t);
            setP(n.lockGain.gain, lockLevel, 0.03, t);
            setP(n.lockDepth.gain, lock > spin ? 0.5 : 0.25, 0.03, t);

            // ── Свят ──
            const crowd = crowdAt(extras);
            gate(L.crowd, crowd, t);
            setP(n.crowdGain.gain, crowd * 0.11, 0.2, t);
            gate(L.stand, lean ? 0 : crowd, t);
            setP(n.standGain.gain, crowd * 0.22, 0.2, t);

            // Тунелът (Монако): мокър send към риверба само вътре.
            if (L.tunnel) {
                const send = extras.tunnel ? 0.9 : 0;
                gate(L.tunnel, send, t);
                setP(n.tunnelSend.gain, send, 0.12, t);
            }

            // Мостът: slapback за 0.4 s след преминаване (прозорецът на Game е
            // няколко метра — ехото трябва да го надживее). W4.15: under a
            // structure of setTrackData too; without either it stays disconnected.
            if (extras.bridge || (onTrack(underAlong, extras.trackIndex) && underAlong[extras.trackIndex] === 1)) {
                bridgeUntil = t + 0.4;
            }
            const bridge = t < bridgeUntil ? 0.5 : 0;
            gate(L.bridge, bridge, t);
            setP(n.bridgeSend.gain, bridge, 0.05, t);

            // Стена: стържене по силата на удара (ограничено в wallScrape).
            const wallHit = extras.wallHit;
            if (wallHit && wallHit.impulse > 0) {
                wallScrape(Math.min(1, wallHit.impulse / 10));
            }

            // ── Хибрид: турбо инерция, wastegate при отпускане, harvest при спиране ──
            // Моделът има собствени турбо, wastegate и MGU-K — осцилаторните
            // слоеве свирят само с осцилаторния двигател (and not in the
            // minimal set after dropModel).
            if (n.turbo && (modelLive() || lean)) {
                if (n.turbo.boost.offset) {
                    setP(n.turbo.boost.offset, 0, 0.1, t);
                }
                setP(n.turbo.harvestGain.gain, 0, 0.05, t);
                boostEstimate = 0;
                gate(L.turbo, 0, t);
                gate(L.harvest, 0, t);
            } else if (n.turbo) {
                const boostTarget = throttle * revRatio;
                const tau = throttle > 0 ? 0.35 : 0.6;
                gate(L.turbo, boostTarget, t);
                if (n.turbo.boost.offset) {
                    setP(n.turbo.boost.offset, boostTarget, tau, t);
                }
                boostEstimate += (boostTarget - boostEstimate) * (1 - Math.exp(-audioDt / tau));
                if (prevThrottle > 0.6 && throttle < 0.1 && boostEstimate > 0.5) {
                    noiseBurst(2600, 'bandpass', 0.22, 0.1, 0, 1.5);
                    oneShotTone('sine', 3200, 0.25, 0.04, 900);
                }
                const harvest = brake > 0.3 && speed > 5 ? 0.02 * brake : 0;
                gate(L.harvest, harvest, t);
                setP(n.turbo.harvestOsc.frequency, 2400 + speed * 30, 0.05, t);
                setP(n.turbo.harvestGain.gain, harvest, 0.05, t);
            }

            prevThrottle = throttle;
        },

        /**
         * Смяна на предавка: при качване — ignition-cut „крак" (срез на
         * duck възела + метален щрак); при сваляне — blip (височината идва от
         * drivetrain.visualRpm, тук е само „лайването" на газта + всмукване).
         *
         * @param {1|-1} direction
         */
        shift(direction) {
            if (!ready()) {
                return;
            }
            const t = ctx.currentTime;
            if (modelLive()) {
                // Моделът срязва запалването сам: тръбите доехтяват, а
                // несгорялото гориво пука при повторното палене. Отвън остава
                // само металното щракане на зъбите на кутията.
                if (direction > 0) {
                    model.node.port.postMessage({ type: 'cut', at: t, duration: MODEL_CUT_SECONDS });
                    noiseBurst(2600, 'bandpass', 0.04, 0.12, 0, 2);
                } else {
                    model.node.port.postMessage({ type: 'blip', at: t, duration: MODEL_BLIP_SECONDS });
                    noiseBurst(2200, 'bandpass', 0.04, 0.08, 0, 2);
                }

                return;
            }
            if (direction > 0) {
                duckCut(nodes.engineDuck.gain, t, 0.02);
                noiseBurst(1900, 'bandpass', 0.07, 0.5);
            } else {
                duckBlip(nodes.engineDuck.gain, t);
                noiseBurst(1400, 'bandpass', 0.08, 0.25, 0, 0.8);
            }
        },

        /**
         * Отпускане на газта на високи обороти: 2–5 пукота (lowpass шум
         * 420–700 Hz) в рамките на 0.5 s + накъсване 8–16 Hz на двигателя за
         * 0.6 s. Връща офсетите на пукотите (секунди от сега), за да мигне
         * пламъкът в СЪЩИТЕ моменти.
         *
         * @param {number} revRatio 0..1
         * @returns {number[]} офсети в секунди (възходящи); празен без контекст
         */
        overrun(revRatio) {
            if (!ready()) {
                return [];
            }
            const t = ctx.currentTime;
            const count = clamp(2 + Math.floor(clamp01(revRatio) * 3), 2, 5);
            const offsets = [];
            let at = 0.02 + Math.random() * 0.05;
            for (let i = 0; i < count && at < 0.5; i++) {
                offsets.push(at);
                at += 0.06 + Math.random() * 0.08;
            }

            // Моделът пали горивото в колектора — пукотът излиза през
            // тръбите с техния тембър; пламъкът на Game мига в същите моменти.
            if (modelLive()) {
                model.node.port.postMessage({ type: 'pops', times: offsets.map((offset) => t + offset), strength: 1 });

                return offsets;
            }

            for (const offset of offsets) {
                noiseBurst(420 + Math.random() * 280, 'lowpass', 0.03 + Math.random() * 0.03, 0.25 + Math.random() * 0.15, offset, 0.9);
            }
            if (lean) {
                return offsets;
            }

            // The AM layer sounds for the 0.45 s and its 0.06 s release.
            hold(nodes.layers.overrun, t + 0.8, t);
            nodes.overrunLfo.frequency.setValueAtTime(8 + Math.random() * 8, t);
            const depth = nodes.overrunDepth.gain;
            holdParam(depth, t);
            depth.linearRampToValueAtTime(0.175, t + 0.02);
            depth.setValueAtTime(0.175, t + 0.45);
            depth.setTargetAtTime(0, t + 0.45, 0.06);

            return offsets;
        },

        /**
         * Декодира гласов клип в контекста на играта. null без Web Audio или
         * при повреден файл — радиото тогава остава само текстово.
         *
         * @param {ArrayBuffer} data
         * @returns {Promise<AudioBuffer|null>}
         */
        async decodeClip(data) {
            if (!ctx) {
                return null;
            }
            try {
                return await ctx.decodeAudioData(data);
            } catch {
                return null;
            }
        },

        /**
         * Гласов клип „по радиото": тесен честотен диапазон като на
         * отборното радио, леко изкривяване, пращене преди и след и приглушен
         * двигател отдолу. W4.15: through the uiBus (past the tunnel/bridge
         * sends; mute and volume still apply at the master); the engine's
         * dip is radioDuck's, which no contact can cancel.
         * Резолва се, когато клипът свърши (веднага, ако звукът е спрян).
         *
         * @param {AudioBuffer} buffer
         * @returns {Promise<void>}
         */
        playRadio(buffer) {
            if (!ready() || !buffer) {
                return Promise.resolve();
            }

            const start = ctx.currentTime + RADIO_SQUELCH_LEAD;
            const end = start + buffer.duration;

            noiseBurst(2600, 'bandpass', 0.09, 0.05, 0, 0.9, true);
            noiseBurst(2600, 'bandpass', 0.07, 0.04, end - ctx.currentTime + 0.02, 0.9, true);

            const source = ctx.createBufferSource();
            source.buffer = buffer;
            const highpass = ctx.createBiquadFilter();
            highpass.type = 'highpass';
            highpass.frequency.value = 380;
            const lowpass = ctx.createBiquadFilter();
            lowpass.type = 'lowpass';
            lowpass.frequency.value = 3200;
            const shaper = ctx.createWaveShaper();
            shaper.curve = radioCurve();
            const level = ctx.createGain();
            level.gain.value = RADIO_LEVEL;

            source.connect(highpass);
            highpass.connect(lowpass);
            lowpass.connect(shaper);
            shaper.connect(level);
            level.connect(nodes.uiBus);

            // Двигателят отстъпва на гласа, после се връща.
            const duck = nodes.radioDuck.gain;
            holdParam(duck, ctx.currentTime);
            duck.linearRampToValueAtTime(RADIO_ENGINE_DUCK, start);
            duck.setTargetAtTime(1, end, 0.12);

            source.start(start);

            return new Promise((resolve) => {
                source.onended = () => {
                    source.disconnect();
                    highpass.disconnect();
                    lowpass.disconnect();
                    shaper.disconnect();
                    level.disconnect();
                    resolve();
                };
            });
        },

        /**
         * Бийп на стартовите светлини (по-висок и дълъг при гасенето) и
         * радиото без глас (W4.15: a clip that is not there), on the uiBus.
         *
         * @param {number} freq
         * @param {number} [duration]
         */
        beep(freq, duration = 0.09) {
            oneShotTone('square', freq, duration, 0.12, null, 0, true);
        },

        /**
         * W4.15 earcons (EARCONS), dry on the uiBus. Silent in the TV
         * picture, in a replay frame and in the attract (no context).
         *
         * @param {'sector'|'invalid'|'lap'|'firstValid'} kind
         */
        earcon(kind) {
            if (broadcast || lastReplay) {
                return;
            }
            for (const [type, freq, duration, peak, glideTo, when] of Array.isArray(EARCONS[kind]) ? EARCONS[kind] : []) {
                oneShotTone(type, freq, duration, peak, glideTo, when, true);
            }
        },

        /**
         * Удар между коли: тъп нискочестотен взрив + кратко „хлътване" на
         * двигателя, мащабирано по силата.
         *
         * @param {number} strength 0..1
         */
        impact(strength) {
            if (!ready()) {
                return;
            }
            noiseBurst(230, 'lowpass', 0.16, 0.35 + strength * 0.5);
            oneShotTone('sine', 95, 0.14, 0.3 + strength * 0.3, 48);
            if (lowPower) {
                // A phone speaker plays nothing of the thump above: a 1.2–2.5 kHz
                // crack of 40 ms (Q 1.33), lower, wider and louder than the
                // shift's 2.6 kHz click (Q 2, 0.12).
                noiseBurst(1732, 'bandpass', 0.04, 0.3 + strength * 0.3, 0, 1.33);
            }

            const t = ctx.currentTime;
            const duck = nodes.engineDuck.gain;
            holdParam(duck, t);
            duck.linearRampToValueAtTime(0.4, t + 0.01);
            duck.setTargetAtTime(1, t + 0.05, 0.05);
        },

        /**
         * Visor tear-off (visor spec F5): the peel and the tab tick, on the
         * pilot's mix (so the TV picture drops it) and only onboard. Follows
         * mute and stop through the master like every one-shot.
         *
         * @param {boolean} [onboard] The view now (Game: halo.visible); without
         *        it, the last update()'s camera mode — the grid's launch frames
         *        do not pass one.
         * @returns {boolean} Whether it was played
         */
        tearOff(onboard) {
            const inCockpit = typeof onboard === 'boolean' ? onboard : lastOnboard;
            if (!ready() || !inCockpit || broadcast) {
                return false;
            }
            const t = ctx.currentTime;
            const src = ctx.createBufferSource();
            src.buffer = nodes.noiseBuffer;
            const band = ctx.createBiquadFilter();
            band.type = 'bandpass';
            band.Q.value = TEAR_OFF_PEEL.q;
            band.frequency.setValueAtTime(TEAR_OFF_PEEL.from, t);
            band.frequency.exponentialRampToValueAtTime(TEAR_OFF_PEEL.to, t + TEAR_OFF_PEEL.seconds);
            const envelope = ctx.createGain();
            // The pull accelerates: a soft onset, the loudest part near the end.
            envelope.gain.setValueAtTime(0.0001, t);
            envelope.gain.exponentialRampToValueAtTime(TEAR_OFF_PEEL.peak, t + TEAR_OFF_PEEL.seconds * 0.8);
            envelope.gain.exponentialRampToValueAtTime(0.0001, t + TEAR_OFF_PEEL.seconds);
            src.connect(band);
            band.connect(envelope);
            envelope.connect(nodes.driverMix);
            src.start(t, Math.random() * (NOISE_SECONDS - 1));
            src.stop(t + TEAR_OFF_PEEL.seconds + 0.05);
            src.onended = () => {
                src.disconnect();
                band.disconnect();
                envelope.disconnect();
            };

            // The tab letting go: a 15 ms high tick.
            const tick = ctx.createOscillator();
            tick.type = 'triangle';
            tick.frequency.setValueAtTime(TEAR_OFF_TICK.frequency, t);
            const tickEnvelope = ctx.createGain();
            tickEnvelope.gain.setValueAtTime(TEAR_OFF_TICK.peak, t);
            tickEnvelope.gain.exponentialRampToValueAtTime(0.0001, t + TEAR_OFF_TICK.seconds);
            tick.connect(tickEnvelope);
            tickEnvelope.connect(nodes.driverMix);
            tick.start(t);
            tick.stop(t + TEAR_OFF_TICK.seconds + 0.02);
            tick.onended = () => {
                tick.disconnect();
                tickEnvelope.disconnect();
            };

            return true;
        },

        /** Виж wallScrape в затварянето — достъпен и от update(). */
        wallScrape,

        /**
         * Подиумен джингъл: мажорно арпеджио за П1-П3, неутрално за назад.
         * Нотите са по часовника на контекста — не се губят при suspend.
         *
         * @param {number} position
         */
        fanfare(position) {
            const notes = position <= 3
                ? [523.25, 659.25, 783.99, 1046.5] // C-E-G-C
                : [440, 554.37]; // кратко и неутрално
            notes.forEach((freq, i) => {
                oneShotTone('triangle', freq, 0.32, 0.16, null, i * 0.14);
            });
        },

        /** Камбанка за нов личен рекорд: два възходящи чисти тона. */
        recordChime() {
            oneShotTone('sine', 880, 0.22, 0.14);
            oneShotTone('sine', 1174.66, 0.3, 0.14, null, 0.13);
        },

        /**
         * Възглас на трибуните (рекорд, финал, гасене на светлините):
         * надигане на жагора + клаксони, чуваеми навсякъде по пистата.
         *
         * @param {number} [strength] 0..1
         */
        cheer(strength = 1) {
            if (!ready()) {
                return;
            }
            const s = clamp01(strength);
            const t = ctx.currentTime;
            // The crowd layer sounds through the swell and its 0.6 s release.
            hold(nodes.layers.crowd, t + 4.4, t);
            const swell = nodes.cheerGain.gain;
            holdParam(swell, t);
            swell.linearRampToValueAtTime(0.16 * s, t + 0.25);
            swell.setValueAtTime(0.16 * s, t + 1.4);
            swell.setTargetAtTime(0, t + 1.4, 0.6);
            for (const [when, freq] of [
                [0.15, 370],
                [0.5, 415],
                [0.9, 349],
            ]) {
                oneShotTone('sawtooth', freq, 0.45, 0.04 * s, freq * 0.97, when);
            }
        },

        /**
         * Най-близкият съперник: сила по разстоянието, тон по оборотите му
         * (или по скоростта, ако няма трансмисия), панорама според страната,
         * Доплер по радиалната скорост. Извън обхват → тишина. В ТВ режим
         * каналът е на updateBroadcast и това е no-op.
         *
         * @param {number} distance Метри до най-близката друга кола (Infinity = няма)
         * @param {number} speed Нейната скорост, m/s
         * @param {number} pan [-1, 1] — отляво/отдясно на камерата
         * @param {number} [closing] Скорост на сближаване, m/s (+ = приближава)
         * @param {number} [rpm] Оборотите ѝ (opp.drivetrain.visualRpm)
         * @param {number} [shift] +1/−1 в кадъра на смяна на предавка, иначе 0
         * @param {number} [throttle] Газта ѝ 0..1 (товар за физическия модел)
         * @param {number} [index] W4.15: the nearest rival's index in
         *        setDopplerRefs' rivals; with refs set, `closing` is ignored
         *        and comes from the cars' velocities (refsClosing)
         */
        updateRival(distance, speed, pan, closing = 0, rpm = undefined, shift = 0, throttle = undefined, index = undefined) {
            if (!ready() || broadcast) {
                return;
            }
            const t = ctx.currentTime;
            if (dopplerListener && onTrack(dopplerRivals, index) && dopplerRivals[index]) {
                closing = refsClosing(index, t);
            } else {
                dopplerIndex = -1;
            }
            // Гласът от модела тръгва едва когато има бот в ухото — соло
            // обиколката не плаща за втори worklet.
            if (modelLive() && Number.isFinite(distance) && distance < RIVAL_RANGE) {
                ensureRivalModel();
            }
            if (modelLive() && rivalModel) {
                driveRivalModel(distance, speed, pan, closing, rpm, shift, throttle);

                return;
            }
            setP(nodes.rivalModelGain.gain, 0, 0.05, t);
            gateRivalModel(0, t);
            driveRival(distance, speed, pan, closing, rpm, shift, RIVAL_RANGE, 3, 0.22, 2200);
        },

        /**
         * Крайпътен fly-by в ТВ картината: разстояние до ТВ поста, скорост от
         * кадрите, панорама спрямо камерата, Доплер ×2, lowpass по
         * разстоянието (900 + 6000·(1−d/200)² Hz).
         *
         * @param {number} distance Метри от ТВ поста до колата
         * @param {number} speed m/s (от разликата на кадрите)
         * @param {number} pan [-1, 1]
         * @param {number} [closing] m/s (+ = приближава към поста)
         * @param {number} [rpm] Обороти от scratch трансмисията на реплея
         * @param {number} [shift] +1/−1 при смяна на предавка в реплея
         * @param {BroadcastView} [view] W4.15: the shot (one reused object).
         *        A shot on the car gets the onboard mix (no distance, pan or
         *        Doppler), switched on a new cutSerial only; the tunnel's send
         *        follows view.tunnel.
         */
        updateBroadcast(distance, speed, pan, closing = 0, rpm = undefined, shift = 0, view = undefined) {
            if (!ready() || !broadcast) {
                return;
            }
            const t = ctx.currentTime;
            const n = nodes;
            const L = n.layers;
            // W4.16: the pilot's layers are silent in the TV picture.
            for (const lay of n.driverLayers) {
                gate(lay, 0, t);
            }
            gateRivalModel(0, t);
            gate(L.bridge, 0, t);
            gate(L.crowd, trackData?.streetWalls === true ? 0 : BROADCAST_CROWD, t);
            if (view && view.cutSerial !== lastCutSerial) {
                lastCutSerial = view.cutSerial;
                broadcastOnCar = view.onCar === true;
            }
            if (L.tunnel) {
                const send = view?.tunnel ? 0.9 : 0;
                gate(L.tunnel, send, t);
                setP(n.tunnelSend.gain, send, 0.12, t);
            }
            const onCar = broadcastOnCar;
            if (onCar) {
                distance = 0;
                pan = 0;
                closing = 0;
            }
            if (!modelLive()) {
                gate(L.broadcast, 0, t);
                driveRival(distance, speed, pan, closing, rpm, shift, BROADCAST_RANGE, 2, 0.5, 6000);

                return;
            }

            // Истинският двигател и в ТВ картината: Доплерът мести оборотите
            // (височината на модела следва тях), разстоянието — lowpass и сила.
            const audible = Number.isFinite(distance) && distance < BROADCAST_RANGE;
            const proximity = audible ? Math.max(0, 1 - distance / BROADCAST_RANGE) ** 2 : 0;
            const effectiveRpm = rpm ?? 5000 + Math.min(1, speed / 92) * 9500;
            const doppler = 1 + clamp((2 * closing) / 340, -0.3, 0.3);
            // Реплеят не носи газта: растящи обороти = пълна газ, падащи без
            // смяна = спиране (хибридът зарежда на товар, V10 е отпуснат).
            const rising = effectiveRpm - broadcastRpm;
            const brakingLoad = ERA.turbo ? harvestLoad : 0;
            const loadGoal = shift !== 0 ? broadcastLoad : rising > 15 ? 1 : rising < -40 ? brakingLoad : broadcastLoad;
            broadcastLoad += (loadGoal - broadcastLoad) * 0.3;
            broadcastRpm = effectiveRpm;

            setP(model.rpm, effectiveRpm * ERA.rpmScale * doppler, 0.03, t);
            setP(model.load, broadcastLoad, 0.03, t);
            setP(model.mguk, ERA.turbo ? (loadGoal >= 1 ? 0.8 : loadGoal === brakingLoad ? -0.6 : 0) : 0, 0.08, t);
            setP(model.limiter, 0, 0.005, t);
            setModelMix(onCar ? 'onboard' : 'broadcast', t);
            setP(n.modelTone.frequency, onCar ? MODEL_TONE_ONBOARD : MODEL_TONE_CHASE, 0.1, t);
            const level = proximity * MODEL_LEVEL * 0.5;
            gate(L.broadcast, level, t);
            setP(n.broadcastFilter.frequency, 900 + 6000 * proximity, 0.06, t);
            setP(n.broadcastGain.gain, level, 0.06, t);
            if (n.broadcastPan) {
                setP(n.broadcastPan.pan, clamp(pan, -1, 1), 0.06, t);
            }
            setP(n.rivalGain.gain, 0, 0.05, t);
            gate(L.rival, 0, t);
            if (shift > 0) {
                model.node.port.postMessage({ type: 'cut', at: t, duration: MODEL_CUT_SECONDS });
            } else if (shift < 0) {
                model.node.port.postMessage({ type: 'blip', at: t, duration: MODEL_BLIP_SECONDS });
            }
        },

        /**
         * W4.8 clip tap: the whole mix before the master (so neither the
         * volume nor mute thins a clip), from the limiter into a lazily made
         * MediaStreamAudioDestinationNode. W4-D11: a muted run records too —
         * the context runs while the tap is live, the master stays at 0.
         * releaseTap() lets go (stop() and dispose() do too).
         *
         * @returns {MediaStreamTrack|null} null without a context (the
         *          attract) or without MediaStreamAudioDestinationNode
         */
        tapStream() {
            if (!ctx || !nodes || typeof ctx.createMediaStreamDestination !== 'function') {
                return null;
            }
            try {
                let track = tap?.stream.getAudioTracks()[0];
                if (!track || track.readyState === 'ended') {
                    tap = ctx.createMediaStreamDestination();
                    track = tap.stream.getAudioTracks()[0];
                }
                if (!tapFeed) {
                    tapFeed = ctx.createGain();
                    nodes.limiter.connect(tapFeed);
                }
                tapFeed.connect(tap);
                tapLive = true;
                if (!stopped && ctx.state !== 'running') {
                    lastResumeTry = -1e9;
                    tryResume();
                }

                return track ?? null;
            } catch {
                releaseTapNow();

                return null;
            }
        },

        releaseTap() {
            releaseTapNow();
        },

        /**
         * W4.15: the track's sound data, once per track (TrackSoundData). The
         * crowd per index is filled lazily; the tunnel's convolver is built
         * here (or at the first start) only when `tunnel` is true.
         *
         * @param {TrackSoundData|null} data
         */
        setTrackData(data) {
            trackData = data ?? null;
            const count = trackData?.points?.xs?.length ?? 0;
            // −1 = not computed yet; a track whose data has no stands has no crowd.
            crowdAlong = count > 0 ? new Float32Array(count).fill(trackData.stands?.length > 0 ? -1 : 0) : null;
            underAlong = null;
            if (count > 0 && Array.isArray(trackData.underStructures)) {
                underAlong = new Uint8Array(count);
                for (const [from, to] of trackData.underStructures) {
                    if (onTrack(underAlong, from) && onTrack(underAlong, to)) {
                        for (let i = from; ; i = (i + 1) % count) {
                            underAlong[i] = 1;
                            if (i === to) {
                                break;
                            }
                        }
                    }
                }
            }
            if (trackData?.tunnel === true) {
                ensureTunnel();
            }
        },

        /**
         * W4.15 Doppler: the player's and the rivals' interpolated states
         * (Game's `_render` objects, read by reference every frame: x, z,
         * heading, vForward, vLateral), once per race; null clears them.
         *
         * @param {object|null} listener
         * @param {object[]|null} rivals
         */
        setDopplerRefs(listener, rivals) {
            dopplerListener = listener ?? null;
            dopplerRivals = Array.isArray(rivals) ? rivals : null;
            dopplerIndex = -1;
        },

        /**
         * For the run-end fields (W4.18): the context's state ('none' before
         * one exists) and which engine voice plays.
         *
         * @returns {{state: string, model: 'worklet'|'oscillator'|'none'}}
         */
        audioStatus() {
            return { state: (ctx ?? handedContext)?.state ?? 'none', model: modelLive() ? 'worklet' : nodes ? 'oscillator' : 'none' };
        },

        /**
         * Tears the sound down (plan L6: no closed AudioContext may stay in
         * the heap after a quit). Synchronous for the caller: the context and
         * the graph are detached at once, so a late addModule() cannot build
         * a node any more (loadModel's `ctx !== context` check). The context
         * itself closes only after every engine worklet confirmed it stopped
         * (stopWorklet); a suspended context is resumed for that, silent
         * because the master gain is zeroed first. The master stays connected
         * until then: Chrome only renders (and so only runs process() in) a
         * worklet whose output still reaches the destination. A handed-over
         * context that no start() built on yet (options.context) closes too.
         *
         * @returns {Promise<void>} Settles once the context is closed
         */
        dispose() {
            if (suspendTimer !== null) {
                clearTimeout(suspendTimer);
                suspendTimer = null;
            }
            if (gestureBound) {
                gestureBound = false;
                for (const type of GESTURE_EVENTS) {
                    window.removeEventListener(type, onGesture, { capture: true });
                }
            }
            const context = ctx ?? handedContext;
            handedContext = null;
            const graph = nodes;
            const rival = rivalModel;
            const worklets = [];
            if (rivalModel) {
                worklets.push(rivalModel);
            }
            if (model) {
                worklets.push(model);
            }
            rivalModel = null;
            model = null;
            ctx = null;
            nodes = null;
            releaseTapNow();
            tap = null;
            tapFeed = null;
            if (!context) {
                return Promise.resolve();
            }
            context.onstatechange = null;
            try {
                graph?.master.gain.cancelScheduledValues(0);
                graph?.master.gain.setValueAtTime(0, context.currentTime);
            } catch {
                // The context is already closed.
            }
            const close = () => {
                try {
                    graph?.master.disconnect();
                } catch {
                    // Already closed.
                }
                try {
                    return Promise.resolve(context.close?.()).catch(() => {});
                } catch {
                    return Promise.resolve();
                }
            };
            if (worklets.length === 0 || context.state === 'closed') {
                return close();
            }
            const stops = worklets.map((instance) => (instance === rival ? stopRivalWorklet(instance, graph, context) : stopWorklet(instance)));
            if (context.state !== 'running') {
                // A processor only answers from process(), which needs rendering.
                try {
                    context.resume?.()?.catch?.(() => {});
                } catch {
                    // Resume refused (an iOS interruption): the timeout closes it.
                }
            }

            return Promise.all(stops).then(close);
        },
    };

    if (lab) {
        Object.assign(sound, {
            /**
             * Физическият модел срещу осцилаторния глас (A/B в лабораторията).
             * Изключеният модел остава зареден — връщането е мигновено.
             *
             * @param {boolean} enabled
             */
            setEngineModel(enabled) {
                modelWanted = Boolean(enabled) && MODEL_ENABLED_FOR_ERA;
            },

            /**
             * Състоянието на модела: свири ли и колко от аудио нишката ползва.
             *
             * @returns {{ active: boolean, failed: boolean, load: number, rival: boolean }}
             */
            engineInfo() {
                return {
                    active: modelLive(),
                    failed: modelFailed,
                    load: modelLoadRatio + (rivalModel ? rivalLoadRatio : 0),
                    rival: rivalModel !== null,
                };
            },

            /**
             * Настройка на модела на живо (лабораторията) — ключовете на пресета
             * (engineWorklet.js V6_HYBRID_PRESET / V10_PRESET).
             *
             * @param {object} values
             */
            tuneEngine(values) {
                model?.node.port.postMessage({ type: 'tune', values });
            },

            /**
             * Товарът на ДВС при зареждане в спирачна зона (0 = отпуснат като до
             * 2025 г.). За сверяване на ухо в лабораторията.
             *
             * @param {number} value
             */
            setHarvestLoad(value) {
                harvestLoad = clamp01(Number.isFinite(value) ? value : HARVEST_LOAD);
            },
        });
    }

    return sound;
}
