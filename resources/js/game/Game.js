/**
 * Оркестратор на играта: сцена, камера, вход, цикъл, хронометър.
 *
 * Времето се брои в стъпки на симулацията, НЕ по стенен часовник. Освен че е
 * коректно (кадрите се колебаят, стъпките не), това е предпоставката за
 * сървърна валидация по-късно: обиколка = брой стъпки × FIXED_DT.
 */

import * as THREE from 'three';
import { ENV_INTENSITY, createLightingSnapshot } from './atmosphere.js';
import { createSkyEnvironment, domeBands, hdriFor, renderSkyCube, skyKey } from './weatherSky.js';
import { createAtmosphere } from './atmosphere.js';
import { createAsphaltTextures } from './asphaltTexture.js';
// Read-only: the visor's calm-stretch map reads the bots' cached speed plan.
import { speedPlanFor } from './autopilot.js';
import {
    attachCarModel,
    buildCar,
    buildCarShadowProxy,
    buildGhostRigFromTemplate,
    buildOpponentRigFromTemplate,
    loadCarTemplate,
    refreshTyreMaterials,
    resetCarAero,
    setCarShadowProxyGeometry,
    templateResources,
    updateCarRig,
    updatePlayerLod,
    updateRigLod,
} from './car.js';
import { PADOK_CAR_BOOT } from './carBoot.generated.js';
import { carTemplateFailure } from './carModel.js';
import { MIRROR } from './carPaint.js';
import { CHASE_TUNING, createChaseCamera } from './camera.js';
import { cameraFrame, createCameraFrame, particleShutter, residualShutter } from './cameraModel.js';
import { createCarEffects, rivalBlobs } from './carEffects.js';
import { createLife, gridRevsInto } from './carLife.js';
import { frontUrls, PLAIN_PITS } from './natureFiles.js';
import { circuitFor, frontsFor, lessNatureFor, realCityFor, realNatureFor, realStandsFor, realWorldFor } from './circuits.js';
import { calmCircuit, groundUrl, lightNatureFor, lightWalls, loadLightNature, patchLand, rainTint, roadTint, shadeFloor, skyUrl, VERGE_SCALE, wearFronts } from './lightNature.js';
// Step 7 W5.2: the composer with its passes and their per-frame feed, the CSM runtime, the lightweight AA and the
// photographed sky are the desktop room (roomDesktop.js), a lazy chunk phones never load. Game reaches it through
// this.room; what phones and a desktop without its room run is in roomStatic.js.
import {
    chassisVelocity,
    clampRoomFallbackQuality,
    createCascadedShadows,
    roomDesktopOutcome,
    setGradeFlickerSafe,
    startRoomDesktop,
} from './roomStatic.js';
// Step 7 W2.1: the cockpit, the visor and its overlay are the cockpitChunk.js
// chunk (#attachCockpit); what Game reads without them is in cockpitShared.js.
import { VISOR_EVENTS, WHEEL_FRAMINGS, advanceErsEstimate, createErsEstimate, resetErsEstimate, setCoverageMask } from './cockpitShared.js';
import { LAP_STATE, LAUNCH_PHASE, createCockpitEvents } from './cockpitEvents.js';
// Step 7 W3a D7-7 (LD-8): when the cockpit chunk is fetched, built, compiled and first drawn.
import {
    COCKPIT_BUILT, COCKPIT_COMPILED, COCKPIT_FETCHED, COCKPIT_FETCHING, COCKPIT_READY, cockpitBuildDue, cockpitFetchDue,
    cockpitFetchFailed, cockpitLanded, cockpitPrefetchDue, cockpitRetrySpecifier, cockpitUploadDue, cockpitWaits,
    createCockpitLoad,
} from './cockpitLoadPolicy.js';
import { createFlagZones } from './flagZones.js';
import { createOnboardPostView } from './onboardPostView.js';
import { bgSeconds, bgSignedSeconds } from './bgFormat.js';
import { ONBOARD_STYLES, effectiveOnboardStyle, isOnboardStyle } from './onboardStyle.js';
import { createPresentationFeed, fillSplits } from './presentationLatches.js';
import { consumeShift, consumeTearOff, gamepadConnected, hapticPulse, pollTearOffButton, readGamepad } from './gamepad.js';
import { nightFlood } from './nightFlood.js';
import { applyNightSheen, createNightLights } from './nightLights.js';
import { ParticleEffects } from './particles.js';
import { HELMET_APERTURE, createLensExposure } from './lensFlare.js';
import { createReplayDriver, createReplayOut } from './replayDriver.js';
import { SkidMarks } from './skidmarks.js';
import { COLORS, GRASS_TEXTURE_MEAN, trackMeshPhases } from './mesh.js';
import { UV_METRE_UNIT, applySurfaceShaders, asphaltMapsFor, surfaceRepeat } from './surfaceShader.js';
import { CAR, FIXED_DT, speedKmh } from './physics.js';
import {
    FRAME_EVERY,
    MAX_WARNINGS,
    SIM_VERSION,
    createSim,
    decodeFrames,
    encodeFrames,
    encodeTrace,
    soloSpawnIndex,
} from './sim.js';
import {
    RACE_PENALTY_MS,
    RACE_TOTAL_LAPS,
    RACE_VERSION,
    classifyRace,
    createRace,
    encodeRaceTrace,
    gridRace,
    gridSlot,
    overtakeCharge,
    raceGap,
    racePenalties,
    recordTimingAt,
    stepRace,
    trackWrap,
} from './race.js';
import { hashString, mulberry32 } from './random.js';
import engineWorkletUrl from './engineWorklet.js?url';
import { isLowPowerDevice, isMobileDevice } from './device.js';
import { shouldCaptureGameKey } from './keyboard.js';
import {
    advanceQualityGovernor,
    createCadenceState,
    createLadderState,
    createQualityMemory,
    forceLadder,
    GOVERNOR,
    GOVERNOR_DIAG_FORCE,
    resetCadenceForRun,
    restartCadenceWindow,
    setLadderRung,
} from './qualityGovernor.js';
import { RENDER_TIERS, isRescueTier, resolveRenderTier, sameRenderTier } from './renderTier.js';
import { setRescueFoliage } from './vegetation.js';
import { prepareTrack, projectOnTrack } from './track.js';
import { SHIFT_RPM, UPSHIFT, createDrivetrain, shiftDown, shiftEta, shiftUp, updateDrivetrain } from './drivetrain.js';
import { TUNNEL_LIGHT } from './tunnelLight.js';
import { setFlickerSafeFoliage } from './vegetation.js';
import { setFlickerSafeStructures, setRescueStructures } from './decor.js';
import { hasPatch, removePatch } from './materialPatch.js';
import { createBrakeCue } from './brakeCue.js';
import { LIFT_PLAN_PACE, createAutoThrottle, laneTrafficAhead, needsLift } from './autoThrottle.js';
import { createSteerShaper } from './steerShaping.js';
import { sectorsFromFrames } from './ghostSectors.js';

/**
 * D5 (P0): the tunnel lit physically dark, behind visualsV2. false = NO-GO
 * (step 5 QA U6: the entry gate is unmet under the binding AE integrator):
 * every consumer is wired and lands dark. true flips it on the lead's call.
 */
const TUNNEL_LIT_WANTED = false;

/** localStorage ключ на духа (най-бързата ТИ обиколка на това устройство). */
const ghostKey = (slug) => `padok-ghost-${slug}`;

/**
 * Step 7 W3a D7-7: the cockpit chunk's one loader. Built, its source text
 * names the hashed chunk (the build rewrites the specifier): that is how the
 * one retry asks for the same file under a new URL (cockpitRetrySpecifier).
 */
const importCockpitChunk = () => import('./cockpitChunk.js');

/** An idle callback, or a short timeout where the browser has none (Safari). */
const whenIdle = (callback) => (typeof requestIdleCallback === 'function'
    ? requestIdleCallback(callback, { timeout: 1000 })
    : setTimeout(callback, 200));

/** Максимално време, което един кадър може да добави — спира спиралата на
 *  смъртта. Свалено (0.25→0.1): след GC пауза/смяна на таб 0.25 s → ~30 стъпки в
 *  един кадър, който сам е дълъг и се самоподхранва. 0.1 = до 12 стъпки. */
const MAX_FRAME_TIME = 0.1;

/**
 * Поредни гръмнали кадри, след които играта се смята за трайно счупена
 * (виж Game.#frameFailed). Гръмнал шейдър гърми на всеки кадър и удря
 * прага за 50 ms; еднократен fluke от чужд API не сваля играта.
 */
const FATAL_FRAME_ERRORS = 3;

/** HUD телеметрия — не по-често от 30 Hz. Vue реактивността на всеки кадър
 *  (60+ Hz) е излишен diff/patch; 30 Hz е гладко за таймера, наполовина churn. */
const TELEMETRY_INTERVAL = 1 / 30;

/**
 * ?v= of public/game-textures/{grass,gravel}: the first 8 hex of sha256 over
 * their files (name + bytes, sorted). ground-textures-selftest checks it, so a
 * new texture never hides behind an immutable cache entry of the old one.
 */
const GROUND_TEXTURES_V = '88b68d10';

/**
 * Step 7 W2: how many times a ground map (public/game-textures/{grass,gravel})
 * repeats per surface tile (surfaceShader SURFACE_TILES, 2.5 / 3.0 m). Each
 * file holds one CC0 set, about half a tile wide (1.4 / 1.5 m), so the grass
 * and the pebbles keep their real size; four copies in one file only cost
 * four times the bytes. surfaceShader setMapTiles scales the S2 travel to match.
 */
const GROUND_MAP_TILES = 2;

/**
 * ?v= of each public/game-hdri photograph: the first 8 hex of its sha256
 * (ground-textures-selftest checks it and that every name the circuits and
 * weatherSky.js hdriFor can ask for has one), so nginx may serve it immutable.
 */
const HDRI_V = { sky_2k: '462a3cc6', sky_overcast_2k: '312b1b04' };

/** '#RRGGBB' → 0xRRGGBB. */
const hexColour = (hex) => Number.parseInt(hex.slice(1), 16);

/**
 * Rival palettes (extras.padok.regions.rivals): our own 8-slot liveries,
 * numbers 9/21/38/52/70, never Padok's marks — no real teams.
 */
const RIVAL_PALETTES = PADOK_CAR_BOOT.regions.rivals;

/** The procedural stand-in rivals (the car file failed to load): each palette's crown. */
const FALLBACK_RIVAL_COLOURS = RIVAL_PALETTES.map((key) => hexColour(PADOK_CAR_BOOT.regions.palettes[key].crown));

/**
 * Ghost hologram tints (extras.padok.regions.ghosts): the official ghost
 * (solo only, errata E7), a leaderboard rival's or race rival's ghost (≥ 12
 * OKLab×100 from every rival crown and prow in normal, protan, deutan and
 * tritan vision), the player's own best.
 */
const GHOST_TINTS = Object.freeze({
    official: hexColour(PADOK_CAR_BOOT.regions.ghosts.official),
    rival: hexColour(PADOK_CAR_BOOT.regions.ghosts.rival),
    personal: hexColour(PADOK_CAR_BOOT.regions.ghosts.personal),
});

/** Измислени имена на ботовете за класирането — никакви реални пилоти. */
const BOT_NAMES = ['В. Колев', 'М. Петров', 'Г. Илиев', 'Д. Стоянов', 'Н. Радев', 'Х. Марков'];
/**
 * The bots' driver codes on the rival tags and cockpit sides, F1 style: the
 * surname's letters, never a Bulgarian number or function word. Next to the
 * place number „2 ПЕТ" read "two five", „4 СТО" "four hundred" and „3 ИЛИ"
 * "three or" (step 6), so Петров, Илиев and Стоянов take consonant codes.
 * rival-tags-selftest keeps them unique, three letters, the surname's initial,
 * off a deny list.
 */
const BOT_CODES = ['КОЛ', 'ПТР', 'ИЛВ', 'СТН', 'РАД', 'МАР'];

/** Радар за кола отстрани: докъде напред/назад и встрани се „вижда", м. */
const RADAR_ALONG = 7;
const RADAR_LATERAL = 6;

/** Радиото: най-много едно съобщение на толкова стъпки (без наказанията). */
const RADIO_GAP_TICKS = Math.round(1.5 / FIXED_DT);
/** Смяна на позиция се казва, щом се задържи толкова (страна до страна трепти). */
const RADIO_POSITION_SETTLE_TICKS = Math.round(1 / FIXED_DT);
/** Кола зад теб на по-малко от толкова секунди = атака. */
const RADIO_ATTACK_GAP = 0.6;
const RADIO_ATTACK_COOLDOWN_TICKS = Math.round(25 / FIXED_DT);
/** Грешка на бот се казва, ако е на по-малко от толкова метра от теб. */
const RADIO_MISTAKE_RANGE = 250;

/** Стартова процедура (състезание): интервал между светлините. Решетката,
 *  дистанцията и наказанията живеят в race.js — сървърът ги преиграва. */
const LAUNCH_LIGHT_INTERVAL = 0.85; // s между палене на две светлини

/** Веене на карирания флаг на маршала — скорост (rad/s) и амплитуда (rad). */
const FLAG_WAVE_SPEED = 8;
const FLAG_WAVE_AMP = 0.6;

const CAMERA = {
    distance: 9.5,
    height: 3.6,
    lookAhead: 12,
    /** Field of view при покой и при максимална скорост. */
    fovIdle: 62,
    fovFast: 84,
    /** Колко бързо камерата догонва колата. По-високо = по-залепена. */
    followDamping: 7.5,
};

/**
 * Tone mapping — A/B на снимки от Монца (2026-09-10, HDRI ден): AgX при
 * експозиция ×1.3 избелва небето и прави червената ливрея пастелна; ACES
 * избутва червеното към оранжево и леко замъглява; Khronos Neutral пази
 * тона (червеното остава червено, небето — синьо) при същата експозиция като
 * досегашната картина. Затова Neutral е по подразбиране; другите два стоят
 * на един ред разстояние. И двата пътя (composer → OutputPass; телефон →
 * директен рендер) четат renderer.toneMapping.
 */
const TONE_MAPPING = 'neutral';
const TONE_PRESETS = {
    neutral: { mapping: THREE.NeutralToneMapping, exposureScale: 1, saturationScale: 1 },
    agx: { mapping: THREE.AgXToneMapping, exposureScale: 1.3, saturationScale: 1.065 },
    aces: { mapping: THREE.ACESFilmicToneMapping, exposureScale: 1, saturationScale: 1 },
};

/**
 * Bloom: греят само стойности > 1.0 в линейния HDR буфер — слънцето,
 * прожекторите, стартовите светлини, HDR глоу по болида. Старите 0.1 бяха
 * невидими за цената си (10 blur прохода). Нощем по-силен: светлините СА
 * картината.
 */
const BLOOM = { strength: 0.16, nightStrength: 0.3, radius: 0.28, threshold: 1.08 };

/** Споделен resolved promise за composer конфигурации без lazy Ultra модул. */
const COMPOSER_READY = Promise.resolve();

/** Сенчестата кутия около колата (полуразмер, m) и разстоянието до слънцето. */
const SHADOW_HALF_SIZE = 30;
const SUN_DISTANCE = 300;
/**
 * U-SHADOW S5 (visualsV2): metres the 60 m sun box sits ahead of the car on
 * the phone and desktop Low, so a gantry's or bridge's shadow shows from about
 * 48 m ahead instead of popping in at 30 m. The car and the chase camera stay
 * inside (12 m behind).
 */
const SUN_BOX_AHEAD = 18;

/** Base grid revs of the start procedure (#launchFrame adds the lights and the blips). */
const LAUNCH_BASE_RPM = 8800;

/**
 * Marshal posts in a yellow zone (flagZones.js): the flag waves as it always
 * has (rest + sin(effectTime · rate) · amp, rad), goes back to `stowed` when
 * the zone ends, and the post's LED panel burns steady at `panel` meanwhile
 * (never blinking: a lit panel is a steady yellow).
 */
const FLAG_POST = Object.freeze({ rest: 0.15, amp: 0.45, rate: 7, stowed: 1.25, panel: 3 });

/**
 * How long the wheel's RADIO light stays on for a radio message that falls
 * back to the text and a beep (no voice), s: about as long as a clip.
 */
const RADIO_TEXT_SECONDS = 2.5;

/**
 * Rate (1/s) at which the cockpit's tunnel light follows the portal flag: a
 * tenth of a second, as the sun is cut off at 260 km/h. Eased so the screen's
 * backlight bleed does not pop; exposure adaptation stays atmosphere.js's job.
 */
const COCKPIT_TUNNEL_RATE = 10;

/**
 * Photosensitivity (plan v2 §0 rule 7): the portal flag the cockpit light
 * follows holds each state at least this long (s), so the light swings at
 * most 3 times a second (1.5 flashes) even when a replay is scrubbed back
 * and forth across a portal; the raw flag can flip at 3–7 Hz then. Driving
 * through a tunnel is one flip each way and is never held back. The same
 * guard atmosphere.js keeps on the exposure (its 1/3–0.4 s flag hold).
 */
const TUNNEL_FLAG_HOLD = 0.34;

/**
 * Narrowest desktop window (CSS px) that counts as a wide cockpit device: the
 * full wheel framing by default and the wide face print and screen layout.
 * Phones never do, whatever their width; below it a laptop's window is too
 * small for the whole wheel to leave the screen readable.
 */
const WIDE_COCKPIT_MIN_WIDTH = 1000;

/** prefers-reduced-motion keeps this share of the camera motion (onboard head, chase shake) and of the speed blur. */
const REDUCED_MOTION_SCALE = 0.25;

/**
 * cameraModel.js profile per view, for the road's motion pre-filter (S2).
 * Onboard follows the style in effect (ONBOARD_STYLES[style].cameraProfile,
 * see #feedSurfaceMotion); this entry is only the fallback.
 */
const SURFACE_CAMERA_PROFILE = Object.freeze({ onboard: 'onboard-pilot', chase: 'chase', tv: 'tv' });

/**
 * The narrowest cut of the canvas, in its own px, that a share card's hero is
 * made of (captureParcFerme): a phone's 400 to 600 px, stretched to the
 * Story's 1080, read coarse (E-4), and the track's outline is sharper.
 */
const HERO_MIN_WIDTH = 720;

/** Seconds from arming the start procedure to the clutch bite (the third light, LAUNCH_PHASE.BITE). */
const LAUNCH_BITE_AT = 2 * LAUNCH_LIGHT_INTERVAL;

/**
 * Presented frame rate for the kerb's Nyquist fade: an EMA of 1/rawDt, so a
 * single long frame does not make the fade jitter; clamped to what a display
 * can present.
 */
const PRESENTED_FPS = Object.freeze({ initial: 60, alpha: 0.1, min: 20, max: 240 });

/**
 * Step 7 W2.2: the TV director (tvDirector.js) is a chunk of its own, and
 * until it lands Game holds this inert stand-in, so every per-frame reader
 * (cutSerial, onCar, active, cameraMode) works unchanged. A director reads
 * the same before its first start() and its cutSerial only grows from 0, so
 * the swap is no cut (tv-director-selftest). Frozen: nothing writes to it.
 */
const TV_DIRECTOR_STANDIN = Object.freeze({
    active: false,
    onCar: false,
    cutSerial: 0,
    car: null,
    cameraMode: () => 'tv',
    start: () => false,
    stop() {},
    setCamera() {},
    setSpeed() {},
    seek() {},
    setCarShots() {},
    setFlickerSafe() {},
    dispose() {},
});

/**
 * Step 7 W5.2: the desktop room (roomDesktop.js), fetched as soon as this
 * chunk runs and awaited before `new Game`: the constructor decides the
 * context's MSAA, the CSM controller and the composer. Settles with null when
 * the room is there (at once on a phone, which has none), with 'load' or
 * 'timeout' when it is not; never rejects. A Game built without its room runs
 * at tier L and says why in roomFallback.
 *
 * @type {Promise<null|'load'|'timeout'>}
 */
export const roomReady = startRoomDesktop({ lowPower: isLowPowerDevice() });

/**
 * Твърд таван за мобилния/low-power път. Настройката се прилага и върху
 * запазен ръчен пресет, и при жива смяна, така че стар Ultra избор не може да
 * върне скъпите проходи, сенки или плътност на частиците на слаб хардуер.
 *
 * @param {object} quality
 */
function clampLowPowerQuality(quality) {
    quality.postFx = false;
    quality.motionBlur = false;
    // 'off' е спасителният режим (виж SHADOWS_OFF в Game/Index.vue): таванът
    // за слаб хардуер го СВАЛЯ до 'low', ако го презапише, и телефонът с
    // счупен сенчест шейдър пак остава без картина.
    quality.shadows = quality.shadows === 'off' ? 'off' : 'low';
    quality.csmQuality = 'low';
    quality.ao = false;
    quality.particles = clamp(Number.isFinite(quality.particles) ? quality.particles : 0.5, 0.25, 0.5);
    quality.dpr = clamp(Number.isFinite(quality.dpr) ? quality.dpr : 1.5, 0.5, 1.5);
}

/**
 * Auto-only стъпки след изчерпване на динамичната резолюция. Те са монотонни
 * за текущата сесия. Step 7, W1.9: stage 1 changes no program (csm.js
 * 'balanced' = Auto's CSM keys at Medium's sizes, no motion blur, fewer
 * particles) and lands mid-run; stage 2 relinks every lit program, so a
 * running Game only learns it and the next one is built at it
 * (createQualityMemory, behind the loading screen). A manual choice starts
 * from the requested profile.
 *
 * @param {object} quality
 * @param {number} stage 0 = full, 1 = balanced, 2 = safe
 */
function clampAdaptiveQuality(quality, stage) {
    if (quality.adaptive !== true || stage <= 0) {
        return;
    }
    quality.motionBlur = false;
    quality.particles = Math.min(Number.isFinite(quality.particles) ? quality.particles : 1, 0.75);
    quality.csmQuality = 'balanced';

    if (stage >= 2) {
        quality.postFx = false;
        quality.shadows = quality.shadows === 'off' ? 'off' : 'low';
        quality.csmQuality = 'low';
        quality.ao = false;
        quality.particles = Math.min(quality.particles, 0.5);
    }
}

/**
 * Step 7 W5.3: how full the load bar is, of 100, when each phase starts, in
 * the order they run: the construction's (Game #phases), the loads, the
 * programs, the first frames. The shares follow the time each takes on a
 * phone; construction-phases-selftest keeps the table in step with the seams.
 */
const PROGRESS = Object.freeze({
    sky: 2,
    light: 6,
    car: 7,
    ground: 8,
    pit: 11,
    decor: 13,
    road: 16,
    terrain: 19,
    trees: 21,
    backdrop: 23,
    stands: 24,
    surfaces: 26,
    asphalt: 27,
    lights: 29,
    particles: 30,
    run: 35,
    cockpit: 36,
    shadows: 37,
    ghost: 38,
    picture: 39,
    loads: 40,
    compile: 50,
    programs: 56,
    frames: 92,
    ready: 100,
});

/**
 * Step 7 W5.3: the next task, so that a tap on Отказ and a paint may come in
 * between. scheduler.yield where the browser has it (Chrome, Firefox): its
 * continuation goes ahead of most waiting tasks, so a file that landed may
 * stand behind it. Else (Safari) a message port, at the end of the line: a
 * hidden tab holds timers for a second, never messages. Never an animation
 * frame: a hidden tab gets none, and the lab steps its frames only after
 * `ready`.
 *
 * @returns {Promise<void>}
 */
const nextTask = () => globalThis.scheduler?.yield?.() ?? new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
        port1.close();
        resolve();
    };
    port2.postMessage(null);
});

/**
 * Step 7 W5.3: what the last circuit's build computed, for the next Game on it
 * (quit → the same track, a rebuild after a lost context): the terrain's
 * height grid and the trees' places, half of a phone's track build. Numbers
 * only: meshes, materials and textures are made anew, so dispose() frees all a
 * Game has on the GPU. One circuit; the key holds whatever changes the numbers.
 */
let lastTrack = { key: '', parts: new Map() };

/**
 * @param {string} key
 * @returns {(name: string, compute: () => object) => object} mesh.js TrackMeshOptions.kept
 */
const keptForTrack = (key) => {
    if (lastTrack.key !== key) {
        lastTrack = { key, parts: new Map() };
    }
    const { parts } = lastTrack;

    return (name, compute) => {
        if (!parts.has(name)) {
            parts.set(name, compute());
        }
        return parts.get(name);
    };
};

/**
 * Step 7 W5.4: the page's `resume` option (recoveryPolicy.js rebuildResume),
 * known values only.
 *
 * @param {{mode?: string, cameraMode?: string, transmission?: string}|null|undefined} resume
 * @returns {boolean}
 */
const isResume = (resume) => ['race', 'solo'].includes(resume?.mode)
    && ['chase', 'onboard'].includes(resume.cameraMode)
    && ['auto', 'manual'].includes(resume.transmission);

export class Game {
    /**
     * @param {HTMLCanvasElement} canvas
     * @param {object} trackData Съдържанието на {slug}.json
     * @param {(telemetry: object) => void} onTelemetry
     * @param {(result: object) => void} [onFinish] Извиква се веднъж при
     *        завършена квалификационна обиколка (за резултатния екран).
     */
    constructor(canvas, trackData, onTelemetry, onFinish = () => {}, options = {}) {
        this.canvas = canvas;
        // Фатална грешка (виж #fail): Vue сваля играта и показва съобщение. По
        // подразбиране само логва — играта е ползваема и без Vue.
        this.onFatalError = (error) => {
            console.error('Game: фатална грешка', error);
        };
        this.failed = false;
        this.failure = null; // грешката, ако е гръмнало преди Vue да закачи своя onFatalError
        this.frameErrors = 0; // поредни гръмнали кадри (виж #frameFailed)
        this.onTelemetry = onTelemetry;
        this.onFinish = onFinish;
        this.simVersion = SIM_VERSION;
        this.onProgress = options.onProgress ?? (() => {});
        // Камерата от кокпита е зад флаг (features.game_cockpit) — без него
        // клавишът C и реплеят остават на външните камери.
        this.cockpitAllowed = options.allowCockpit === true;
        // FEATURE_GAME_VISUALS_V2 (features.game_visuals_v2; admins always):
        // the rollout switch for the ultra wave's visible wiring (asphalt
        // maps, road motion filter, flicker-safe foliage, rival back faces).
        // Off keeps every device, phones above all, on today's programs.
        // Fixed for the Game's life: flipping it would recompile mid-race.
        this.visualsV2 = options.visualsV2 === true;
        // Една преценка за слабо устройство — ползва се на 5+ места.
        this.lowPower = isLowPowerDevice();
        // Step 7 W5.2: the desktop room as roomReady left it. Null on a phone,
        // and on a desktop whose room failed ('load'), took too long ('timeout')
        // or was not awaited ('pending'): roomFallback names it for the page's
        // failure beacon, null when nothing is missing.
        const { room, fallback } = roomDesktopOutcome({ lowPower: this.lowPower });
        this.room = room;
        this.roomFallback = fallback;
        // Качествени настройки: десктопът тръгва с всичко, телефонът — без
        // composer/motion blur и с малка сенчеста карта. HUD-ът ги сменя през
        // setQuality(); всеки десктоп-only разход в другите модули се гейтва
        // с `!game.lowPower && game.quality.X`. ao/particles са само флагове
        // за следващите пакети (AO проход, плътност на частиците).
        this.quality = {
            adaptive: true,
            postFx: !this.lowPower,
            motionBlur: !this.lowPower,
            shadows: this.lowPower ? 'low' : 'high',
            csmQuality: this.lowPower ? 'low' : 'auto',
            ao: false,
            particles: this.lowPower ? 0.5 : 1,
            dpr: 1, // попълва се от baseDpr по-долу
            ...(options.quality && typeof options.quality === 'object' ? options.quality : {}),
        };
        if (this.lowPower) {
            clampLowPowerQuality(this.quality);
        }
        // Step 7, W1.9: what Auto learnt on this device (the governor's version,
        // GPU family, pixel bucket). Its stage applies here and only here, before anything
        // is built (context MSAA, CSM, composer, terrain, foliage): a stage
        // that relinks compiles behind the loading screen, never on a live page.
        this.qualityMemory = createQualityMemory({
            gpu: options.gpuFamily ?? null,
            width: canvas.clientWidth || window.innerWidth,
            height: canvas.clientHeight || window.innerHeight,
            dpr: window.devicePixelRatio,
        });
        this.autoQualityStage = this.quality.adaptive === true && !this.lowPower ? this.qualityMemory.stage : 0;
        this.autoQualityLearned = this.qualityMemory.stage;
        clampAdaptiveQuality(this.quality, this.autoQualityStage);
        // Last: stage 1 above names a CSM profile this session cannot build. A
        // phone, which has no room either, already sits at these values.
        if (this.room === null) {
            clampRoomFallbackQuality(this.quality);
        }
        // quality_stage ({stage: needed, applied, rung}) per Auto step and per
        // rung of the phone ladder (step 7 W5.5); W4.18 counts the calls.
        this.onQualityStage = noop;
        // The ladder's one offer of the lite look; never without `liteOffer`.
        this.onLiteOffer = noop;
        // Визуалната идентичност на пистата: питлейн, терен, светлина, а вече
        // и ГЕОМЕТРИЯ — widthProfile/banking влизат в prepareTrack (circuits.js).
        this.circuit = circuitFor(trackData.slug);
        // The city trial: single houses with real fronts. Fixed for the Game's life.
        this.realCity = realCityFor(this.circuit, this);
        this.landmarks = trackData.landmarks;
        this.track = prepareTrack(trackData, this.circuit);
        // The real nature (natureSession.js, a desktop's lazy chunk): its line gives the circuit another look, so #construct
        // waits for it before the first phase. Null: today's drawn plants. Fixed for the Game's life.
        this.nature = null;
        this.natureLine = realNatureFor(this.circuit, this) || lessNatureFor(this.circuit, this)
            ? import('./natureSession.js').then(({ startNature }) => startNature(this, trackData)).catch((error) => {
                console.warn('The real nature could not start; continuing with the drawn one.', error);

                return null;
            })
            : null;

        // The rescue look (SAFE_GRAPHICS, shadows 'off' = render tier R) is the
        // last try after the driver has already failed on this device, so its
        // context is the lightest one: no multisampled backbuffer (its memory
        // and per-frame resolve) and the browser's own GPU choice instead of
        // forcing the discrete one. #setupComposer keeps the lightweight AA
        // pass out of this look too, so R compiles no new shader code.
        const rescueContext = this.quality.shadows === 'off';
        this.renderer = new THREE.WebGLRenderer({
            canvas,
            // MSAA на контекста е за директния mobile/Low път. Останалият
            // десктоп рисува в offscreen MSAA target на composer-а;
            // multisample backbuffer-ът там получаваше само fullscreen quad-а
            // на OutputPass, а струваше ~236 MB на DPR 2/1440p + резолв на кадър.
            antialias: !rescueContext && (this.lowPower || this.quality.postFx === false),
            powerPreference: rescueContext ? 'default' : 'high-performance',
        });
        // Над 2 нищо не се печели визуално; на телефон 1.5 е неразличимо в
        // движение, а е -44% пиксели. Отгоре работи и динамичният governor.
        const requestedDpr = Number.isFinite(this.quality.dpr) && this.quality.dpr > 0
            ? this.quality.dpr
            : Infinity;
        this.baseDpr = Math.min(window.devicePixelRatio, this.lowPower ? 1.5 : 2, requestedDpr);
        this.quality.dpr = this.baseDpr;
        this.renderScale = 1;
        this.resolutionPinned = false; // admin capture: renderScale held at 1, governor off
        // W4.8: the burn-in of the clip that records, {paint, lapMs}: paint runs after every render, lapMs is the
        // official time once the replay has gone over the line (#clipClock).
        this.clip = null;
        this.longestFrameMs = 0; // firstMinuteStats: the longest frame since the last attempt start
        this.frameAvgMs = 0; // сийдва се от първия реален кадър (виж #governResolution)
        this.scaleCooldown = 0;
        this.vsyncMs = GOVERNOR.maxVsyncMs;
        this.prevFrameMs = GOVERNOR.maxVsyncMs;
        this.outlierCount = 0;
        this.outlierTimer = 0;
        this.autoQualitySlowSeconds = 0;
        // advanceQualityGovernor's options, refilled every frame by
        // #governResolution: a literal there was 48 B of garbage a frame.
        // liteOffer: the page's device has not answered the offer yet.
        this.governorOptions = { adaptive: false, lowPower: false, racing: true, ladder: false, liteOffer: options.liteOffer === true };
        // The phone's overhead casters (the traverse below), the ladder's overheadShadow lever.
        this.overheadCasters = [];
        // One tier table for every consumer (renderTier.js); setQuality
        // re-resolves it and warms up when it changes. csmBuilt copies the
        // cascadedShadows construction gate below.
        this.renderTier = resolveRenderTier({
            lowPower: this.lowPower,
            quality: this.quality,
            autoStage: this.autoQualityStage,
            csmBuilt: this.quality.shadows !== 'off',
        });
        Object.assign(this, createCadenceState(), createLadderState());
        // Cadence-lock releases this run (session telemetry, ultra-plan §7):
        // on a 30 Hz-pinned phone one release is the cliff where added GPU
        // work shows. Not cadence state, so a manual quality change keeps it.
        this.cadenceReleases = 0;
        // Step 7 H3: a desktop opens at the scale it proved on this track, so
        // the first allocation is the only one; without one it is measured
        // (jumpPending). A diagnostic build's forced rung takes its scale here.
        if (GOVERNOR_DIAG_FORCE !== null) {
            forceLadder(this, this.lowPower && this.renderTier.tier !== 'R');
        } else if (!this.lowPower) {
            this.qualityMemory.seedJump(this);
        }
        // The canvas gets its real size here, before the phases paint their 2D canvases (boards, crowd, tree atlas). A new
        // size makes the browser wait for its GPU process, and after the last phase that process was still busy with
        // them: 0.1 s of frozen page on a fast PC, 0.35 s where there is a forest. resize() then sets the same size.
        this.renderer.setDrawingBufferSize(canvas.clientWidth || 1, canvas.clientHeight || 1, this.baseDpr * this.renderScale);

        // The browser can take the WebGL context away (driver reset, GPU memory
        // pressure, a GPU-process crash). Frames after that draw nothing while the
        // sim, HUD and sound go on, so the loss ends this instance; Index.vue
        // rebuilds a new Game on a fresh canvas (recoveryPolicy.js) rather than
        // three's in-place restore, which loses every offscreen target (env map,
        // CSM, composer). preventDefault() stays: without it Chrome never offers a
        // context back.
        this.contextLost = false;
        this.onContextLostEvent = (event) => {
            event.preventDefault();
            this.contextLost = true;
            this.#fail(new Error('Браузърът прекъсна WebGL контекста.'));
        };
        canvas.addEventListener('webglcontextlost', this.onContextLostEvent);

        // Драйвер, който не може да свърже шейдър, е другият начин да се стигне
        // до празно платно с жив HUD: three само логва в конзолата и рисува
        // нищо. Известен случай е Pixel 10 (Tensor G5 / PowerVR) на Android 17
        // — „Shader Error 1282, VALIDATE_STATUS false" с празен лог, който бие
        // и по други сайтове с 3D (three.js#34311). Първият такъв шейдър сваля
        // играта със съобщение вместо да я остави да „върви" невидима.
        this.shaderFailed = false;
        this.renderer.debug.onShaderError = (gl, program, vertexShader, fragmentShader) => {
            this.shaderFailed = true;
            const log = (shader) => gl.getShaderInfoLog(shader)?.trim() || '(празен лог)';
            this.#fail(
                new Error(
                    `Шейдърът не се свърза: ${gl.getProgramInfoLog(program)?.trim() || '(празен лог)'} · ` +
                        `vertex: ${log(vertexShader)} · fragment: ${log(fragmentShader)}`
                )
            );
        };

        // Филмов tone mapping + сенки. Експозицията е част от атмосферата на
        // пистата (мек Спа срещу ярко крайбрежие в Зандвоорт), мащабирана за
        // избрания tone mapper (виж TONE_MAPPING).
        const tone = TONE_PRESETS[TONE_MAPPING];
        this.renderer.toneMapping = tone.mapping;
        this.renderer.toneMappingExposure = this.circuit.atmosphere.exposure * tone.exposureScale;
        this.renderer.shadowMap.enabled = this.quality.shadows !== 'off';
        // Телефон: PCF (не Soft) — tap-овете са в пъти по-евтини, а на
        // малък екран разликата не се чете.
        this.renderer.shadowMap.type = this.lowPower ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
        this.maxAniso = this.renderer.capabilities.getMaxAnisotropy?.() ?? 1;

        // The light nature (phone, and a desktop without the real one): its colours before anything is built, its files (200 KB) beside the car's.
        const line = lightNatureFor(trackData.slug, { ...this.renderTier, visualsV2: this.visualsV2, real: this.natureLine !== null });
        this.lightNature = line ? loadLightNature(line, { slug: trackData.slug, phone: this.lowPower, night: this.circuit.atmosphere.night === true, maxAniso: this.maxAniso }) : null;
        this.plantWood = noop;
        /** Its grounds and clouds (#loadTrackTextures), in one order however they come. */
        this.natureMaps = { open: null, wood: null, clouds: null };
        if (line) {
            this.circuit = calmCircuit(this.circuit, line);
        }

        const atmosphere = this.circuit.atmosphere;
        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(COLORS.sky); // сменя се от небето по-долу
        this.scene.fog = new THREE.Fog(atmosphere.fogColor, atmosphere.fogNear, atmosphere.fogFar);

        this.camera = new THREE.PerspectiveCamera(CAMERA.fovIdle, 1, 0.5, 2200);

        // HDRI-то, външният болид и PBR текстурите се зареждат асинхронно и
        // тръгват ПРЕДИ синхронния строеж на сцената (buildTrackMeshes: терен,
        // дървета, OSM — стотици ms на телефон), така че мрежата се застъпва
        // с CPU работата вместо да я чака. Изчакваме ги ПРЕДИ старта (виж
        // Game/Index.vue), за да не подменят вида по средата на играта. Никога
        // не reject-ват — при липса остава процедурното. Прогресът тежи по
        // реалните байтове: болидът е най-голямото сваляне.
        this.loadParts = { car: 0, env: 0, tex: 0 };
        // U-ATMOS: the page passes the weather to the constructor, so the sky
        // is rendered for it once (setWeather below then finds it applied).
        this.weather = options.weather === 'wet' ? 'wet' : 'dry';

        // Step 7 W5.3: the rest is built in phases, one task each (#phases, run
        // by #construct), so the page paints and answers Отказ between them.
        // What the page touches before `ready` stands here: the defaults of its
        // callbacks (a phase that wrote one would wipe the page's own), the
        // run's plain state, the sound's stub, the personal ghost and the
        // minimap. What it sets meanwhile waits for the last phase (DEFERRED_CALLS).

        // The lap the player is measured against (getTarget): the page's split
        // chip and result line follow it through this callback.
        this.onTargetChange = noop;

        this.input = { throttle: 0, brake: 0, steer: 0 };
        this.keys = new Set();
        this.touch = { throttle: 0, brake: 0, steer: 0 };
        // Авто-газ (мобилно): болидът ускорява сам, играчът само насочва (tilt) и
        // спира. Включва се от Vue при мобилно устройство.
        this.autoThrottle = false;
        this.sound = createSoundStub();
        // Vue-то закача този callback, за да маха replay overlay-а, когато
        // реплеят свърши отвътре (R рестарт/reset), не само от своя бутон.
        this.onReplayEnd = () => {};
        this.ghost = this.#loadGhost();
        this.ghostRig = null;
        this.replay = null; // {frames, t, camIndex} — активен ТВ реплей

        // AI съперници („състезание"): полето живее в race.js (детерминирана
        // симулация, която сървърът преиграва); тук са записите му + ригове.
        this.race = null;
        this.opponents = [];
        // Място в „състезанието" (позиция П1..Пn): цели обиколки + прогрес.
        // В състезание това е race.playerLaps (брои се на всеки тик).
        this.playerRace = { laps: 0, lastProgress: 0 };
        // Бойната обиколка 1 вече е отчетена в телеметрията.
        this.outLapReported = false;
        // Стартова процедура: {elapsed, hold} докато тече отброяването със
        // светлините — симулацията е замразена, никой не потегля преди гасене.
        this.launch = null;
        // A controller was connected when the start procedure was armed: only
        // then does #launchFrame poll its Y (navigator.getGamepads allocates).
        this.launchPad = false;
        // Vue-то показва светлините през този callback (брой светнали, null = край).
        this.onLaunch = () => {};

        // Финал на състезанието: {position, standings} след race.totalLaps.
        this.raceResult = null;
        this.onRaceFinish = () => {};
        // Окончателното класиране, когато полето доизкара след флага.
        this.onRaceClassification = () => {};
        // Радио съобщенията от състезанието: {id, text, tone}.
        this.onRaceMessage = () => {};
        // Задочният съперник: реално състезание на играч от класацията като
        // полупрозрачна кола без контакт (виж setRaceRival).
        this.raceRival = null;
        this.radio = createRadioState();
        // Гласът на радиото: генерирани клипове през радио филтъра на звука.
        // Без клипове (не са генерирани) радиото остава само текстово.
        // W2.3: radioVoice.js is a chunk of its own, fetched with the first
        // race grid (#loadRadioVoice): null for solo laps and until it arrives.
        this.radioVoice = null;
        this.radioVoiceReady = null;
        this.radioVoiceEnabled = true;

        // Соло резултатният екран пада симетрично на подиума: вътрешен reset
        // (R / „Рестарт" по време на реплей) чисти и Vue състоянието през това.
        this.onResultClear = () => {};


        // Дуел: духът на съперник от класацията (сървърни кадри). Докато е
        // зареден, се показва ТОЙ (корал), а не личният/официалният.
        this.rivalGhost = null;
        // The personal ghost (#loadGhost above) is the target until a rival
        // or, without one, the official ghost arrives. The page attaches
        // onTargetChange after construction and reads getTarget() then.
        this.#emitTarget();

        // Живата делта срещу духа: указател в кадрите му (локално търсене).
        this.ghostDeltaHint = 0;

        // Attract: духът кара демо зад pre-start екрана, докато чакаш „Карай".
        // Never before the warm-up (`warmedUp`, set where `ready` resolves): the
        // official ghost's small JSON lands mid-load, and a hidden demo frame
        // then linked every unlinked program synchronously, freezing the
        // loading screen for tens of seconds (step 6: ~24 s to КАРАЙ on a first
        // desktop visit). The page starts the demo after `ready` anyway.
        this.attractId = null;
        this.warmedUp = false;

        // Мини-картата: нормализирани точки на трасето (веднъж) за Vue canvas.
        this.minimap = buildMinimap(this.track);

        this.accumulator = 0;
        this.lastFrame = 0;
        this.running = false;
        this.paused = false;
        // A pause the page holds (its pause menu): see setPauseHold.
        this.pauseHeld = false;
        this.rafId = null;
        // One repaint of a stopped canvas after resize: see #scheduleStillFrame.
        this.stillFrameId = null;
        // Пазят инвариантите на асинхронните loader-и: не подменяй вида СЛЕД
        // старта (късен pop) и не пипай renderer-а СЛЕД освобождаване.
        this.started = false;
        this.disposed = false;
        // Lazy Ultra postfx lifecycle: generation-ът обезсилва късен import при
        // смяна на preset/quit, а ready държи warm-up екрана до реалното закачане.
        this.composerGeneration = 0;
        this.composerReady = COMPOSER_READY;
        this.gtaoPass = null;

        // The device class is decided once, here: it picks the face print and
        // screen layout the cockpit is built with and the default wheel
        // framing. A later resize across the threshold keeps both.
        const wideCockpit = !isMobileDevice() && window.innerWidth >= WIDE_COCKPIT_MIN_WIDTH;
        const panelTier = wideCockpit ? 'wide' : 'compact';
        // The rescue tier (renderTier.js R) links only the pre-wave programs:
        // a driver there has already refused one. So its cockpit has no
        // tear-off (the free glove's smear shader and the film) and the Game
        // no visor (below): three's compile() links every material in the
        // scene graph, hidden ones too. Fixed for the Game's life.
        this.rescueBuilt = isRescueTier({ renderTier: this.renderTier });
        // Step 7 W2.1: built from the cockpit chunk (#attachCockpit) with this
        // panel tier, the device class decided here.
        this.cockpitPanelTier = panelTier;
        this.cockpit = null;
        this.cockpitModule = null;
        // "Цял волан" (with Hor+) on laptops and desktops, "Близък" on phones;
        // the HUD setting overrides it (setWheelFraming).
        this.wheelFramingDefault = wideCockpit ? 'full' : 'close';
        this.wheelFraming = this.wheelFramingDefault;

        // Step 7 W5.4: an automatic rebuild after a lost context picks the run
        // up (recoveryPolicy.js rebuildResume): the page arms it right after
        // `ready`, so no demo starts on its own before that. An unknown value
        // is a normal start.
        this.autoArmed = options.autoArm === true && isResume(options.resume);
        // `constructed` once every phase has run; `built` resolves then, and
        // stays open on a Game that was disposed or failed on the way. Whatever
        // lands while the phases run (a chunk, the car, the maps) waits for it:
        // it never meets a half-built Game and enters the scene last, as it did
        // when the constructor was one task.
        this.constructed = false;
        this.deferredCalls = [];
        this.built = new Promise((resolve) => {
            this.#markBuilt = resolve;
        });
        this.landings = this.built; // the end of the line (#landing)
        this.ready = this.#construct(options, trackData);
        // Handled here: a failure after the page has left is no unhandled rejection. `ready` still carries it.
        this.ready.catch(noop);
    }

    /** Resolves `built`. */
    #markBuilt = noop;

    /** A phase is running: a failure inside it is told to the page at its end. */
    #inPhase = false;

    /** The furthest point of the load bar told so far (#report). */
    #progress = 0;

    /**
     * Step 7 W5.3: runs #phases, one phase a task, then waits for the loads and
     * the warm-up. Its promise is `ready`: resolved when the Game can start, or
     * when it was disposed first; rejected with the first failure otherwise,
     * during the loads and the warm-up too.
     *
     * Between two phases the page may dispose the Game (Отказ) or the browser
     * may take its context: no later phase runs then. A failure inside a phase
     * is told at the phase's end, because the page answers it with a teardown.
     *
     * @param {object} options The constructor's
     * @param {object} trackData The constructor's
     */
    async #construct(options, trackData) {
        const phases = this.#phases(options, trackData);
        let phase = phases.next();
        let told = false;
        if (this.natureLine) {
            this.#report(phase.value);
            told = true;
            this.nature = await this.natureLine;
        }
        while (!phase.done && !this.disposed && !this.failed) {
            if (!told) {
                this.#report(phase.value);
            }
            told = false;
            await nextTask();
            if (!this.disposed && !this.failed) {
                phase = this.#runPhase(phases);
            }
        }
        if (!this.failed && !this.disposed) {
            this.#markBuilt();
            await phase.value.catch((error) => {
                throw this.failure ?? error;
            });
        }
        if (this.failed) {
            throw this.failure;
        }
    }

    /**
     * One phase, to the next seam. The last one also makes the page's deferred calls.
     *
     * @param {Generator<string, Promise<void>>} phases
     * @returns {IteratorResult<string, Promise<void>>}
     */
    #runPhase(phases) {
        let phase = { done: false, value: undefined };
        this.#inPhase = true;
        try {
            phase = phases.next();
            if (phase.done) {
                for (const [method, values] of this.deferredCalls.splice(0)) {
                    method.apply(this, values);
                }
            }
        } catch (error) {
            this.#fail(error);
        }
        this.#inPhase = false;
        if (this.failed) {
            this.#tellFailure();
        }

        return phase;
    }

    /**
     * A place in line for what has landed: after the construction, in the order
     * things came, and behind the loading screen one a task, so two builders of
     * a tenth of a second each never add up.
     *
     * @returns {Promise<void>}
     */
    #landing() {
        this.landings = this.landings.then(() => (this.warmedUp ? undefined : nextTask()));

        return this.landings;
    }

    /**
     * Everything the constructor left, in the order it always had. Each `yield`
     * is a seam, named after the phase that follows it (PROGRESS). Nothing here
     * writes a page callback, and nothing that lands later touches the Game
     * before `built`.
     *
     * @param {object} options The constructor's
     * @param {object} trackData The constructor's
     * @returns {Generator<string, Promise<void>>} The loads and the warm-up
     */
    *#phases(options, trackData) {
        yield 'sky';
        const envReady = yield* this.#setupEnvironment();

        yield 'car';
        this.carRig = buildCar();
        this.carShadowProxy = buildCarShadowProxy();
        this.carRig.shadowProxy = this.carShadowProxy;
        this.carRig.body.add(this.carShadowProxy);
        configureCarShadowCasters(this.carRig, this.carShadowProxy);
        // The P26 suspension links of every LOD0 car (one instanced draw, car spec T3) and the
        // non-colour rival cue (errata E11: DOM tags over the canvas, hidden onboard) are chunks of
        // their own (car wave 5, the Game chunk's budget), loaded alongside the car; the warm-up
        // waits for the links' program. A failed load leaves them null: no links, no tags.
        this.carLinks = null;
        this.rivalTags = null;
        this.carLinksReady = import('./carLinks.js').then(async ({ createCarLinks }) => {
            await this.#landing();
            if (!this.disposed) {
                this.carLinks = createCarLinks({ lowPower: this.lowPower });
                this.scene.add(this.carLinks.mesh);
            }
        }, () => {});
        import('./rivalTags.js').then(async ({ createRivalTags }) => {
            await this.#landing();
            if (this.disposed) {
                return;
            }
            this.rivalTags = createRivalTags({ layer: options.tagLayer ?? null, lowPower: this.lowPower });
            this.rivalTags.setReducedMotion(this.reducedMotion);
            this.#tagOpponents();
        }, () => {});
        // The player's LOD view for #presentCars, one reused object (updatePlayerLod reads it per frame).
        this.playerLodView = { onboard: false, subject: false };
        // The halo's coverage for the pilot's near-field defocus (postfx.js
        // createOnboardCarMask): built with the composer, null without one.
        this.onboardCarMask = null;
        this.carTemplate = null;
        // Why the procedural car stands in for the P26 ('load', 'contract',
        // 'build'; carModel carTemplateFailure), null while the P26 drives.
        // Index.vue sends it once per page to the failure beacon
        // (car_model_fallback): otherwise the fallback is silent.
        this.carModelFallback = null;
        // W5.7: the page's GLB download (startGame, as soon as this chunk was in), parsed by carModel, which loads
        // MODEL_URL itself when it failed. Not kept on the instance, so nothing holds the 600 KB after the parse.
        const templateReady = loadCarTemplate({ bufferPromise: options.carBuffer ?? null }).then((template) => {
            this.carTemplate = template;
            return template;
        });
        this.carEffects = null;
        // Болидът „Падок P26" (public/game-models/padok-car.glb, generated by
        // scripts/game/car). Не се ли зареди (липсва, мрежа, невалиден
        // договор) — остава процедурният силует по-горе. Спирачното
        // греене/ауспухът се закачат СЛЕД подмяната — attachCarModel скрива
        // децата на body-то.
        const carReady = templateReady.then(async (template) => {
            await this.#landing();
            if (template === null) {
                // attachCarModel would ask for the file again: one load, one answer.
                return { attached: false, failure: carTemplateFailure() ?? 'load' };
            }
            return attachCarModel(
                this.carRig,
                () => this.disposed || this.started,
                (fraction) => {
                    this.loadParts.car = fraction;
                    this.#reportProgress();
                },
                {
                    environment: () => this.scene.environment,
                    environmentRotation: () => this.scene.environmentRotation,
                    maxAniso: this.maxAniso,
                    lowPower: this.lowPower,
                    onboardViews: this.cockpitAllowed,
                    rescue: isRescueTier({ renderTier: this.renderTier }),
                }
            );
        }).then((result) => {
            // The rivals and the ghost follow the player's car: the template
            // only when it built on the player (a file that validated but
            // cannot be built gives every car the stand-in, never a failed
            // game). The page reports a fallback (carModelFallback).
            if (!result.attached) {
                this.carTemplate = null;
            }
            this.carModelFallback = result.failure;
            return this.raceLifeReady;
        }).then(() => {
            if (this.disposed) {
                return;
            }
            this.loadParts.car = 1;
            this.#reportProgress();
            // attachCarTemplate already put the GLB's shadow_proxy in; idempotent, and explicit about the handle.
            setCarShadowProxyGeometry(this.carShadowProxy, this.carTemplate);
            this.#assertCarFrontSide();
            // The halo hoop and pillar for the pilot's near-field mask (composer tiers only).
            this.onboardCarMask?.setMeshes(this.carRig.parts);
            configureCarShadowCasters(this.carRig, this.carShadowProxy);
            this.cascadedShadows?.refreshMaterials();
            this.#pointCarsAtEnvironment();
            this.carEffects = createCarEffects(this.carRig, {
                night: this.atmosphere?.night === true,
                lowPower: this.lowPower,
                quality: this.quality,
                camera: this.camera,
                gradePass: () => this.gradePass,
                track: this.track,
                // Ultra 1.7: the plank sparks' road glow at night (visualsV2, never on R).
                emitter: this.playerEmitter,
                visualsV2: this.visualsV2,
                renderTier: this.renderTier,
            });
            // The car's wear (marbles, tyre wear) patches its paint and tyres
            // after carEffects' dirt patch, and before the warm-up compiles them.
            this.raceLife?.attachPlayerEffects(this.carRig, this.carEffects);
            // U-SHADOW: the halo from this car's descriptors, and the car-light
            // patch after dirt and marbles (v1 M14), before the warm-up.
            this.#applyShadowTier();
        });
        // Grass and gravel are applied in their decode callbacks, which arrive
        // after the constructor, once surfaceMaterials (below) exists. The
        // asphalt maps are synchronous: #syncAsphaltTextures, further down.
        const trackReady = this.#loadTrackTextures();
        // W1.2: armco along the physical wall and the pit straight's concrete
        // wall (trackside.js, a lazy chunk). The fetch starts here, alongside
        // the textures, and overlaps the synchronous track build below; the
        // callback runs after the constructor, when trackGroup exists. #warmup
        // waits for it, so the barriers are in the scene before its compile
        // and the CSM refresh, and their draws link behind the loading
        // screen. A failed chunk load leaves the track without barriers (the
        // pre-W1 look), never a failed game; so does a builder that throws
        // (the catch covers the callback too, or #warmup and with it `ready`
        // would reject). The rescue tier gets the phone's lighter rail
        // profile (rescueBuilt).
        this.tracksideReady = import('./trackside.js').then(async ({ tracksideTasks }) => {
            const nature = await this.nature?.scenery;
            await this.#landing();
            // Step 7 W2: not for a half-built Game (a constructor that threw
            // after this fetch started; see #attachCockpit).
            const work = this.constructed && !this.disposed
                && tracksideTasks(this.trackGroup, this.track, this.circuit, this.lowPower, this.lowPower || this.rescueBuilt, nature?.landmarks ?? this.landmarks, nature?.plants);
            while (work && !this.disposed && !work.next().done) {
                await this.#landing();
            }
            if (work && !this.disposed) {
                nature?.attach();
            }
            // By day: a phone and the rescue look keep their light, a real city brings its own.
            const real = realWorldFor(this);
            if (this.constructed && !this.disposed && this.visualsV2 && !this.lowPower && !this.rescueBuilt && !this.realCity && this.circuit.atmosphere.night !== true && !(real && this.circuit.paintedFronts)) {
                lightWalls(this.trackGroup, !real);
            }
        }).catch((error) => console.warn('Trackside barriers failed to build; continuing without them.', error));
        // W2.4 (pulled into W1 for the chunk budget): a circuit's landmark
        // (Monaco's harbour with three's Water, Suzuka's ferris wheel, the Las
        // Vegas Strip's neon since W2) is the trackDressing.js chunk, fetched
        // only where there is one, and attached and awaited exactly like the
        // barriers above.
        this.dressingReady = this.circuit.landmark
            ? import('./trackDressing.js').then(async ({ attachDressing }) => {
                await this.#landing();
                if (this.constructed && !this.disposed) {
                    attachDressing(this.trackGroup, this.track, this.circuit, this.lowPower);
                }
            }).catch((error) => console.warn('Track dressing failed to build; continuing without it.', error))
            : null;

        // The real nature stands on what the barriers' task built, attached and awaited like it; it never rejects.
        this.natureReady = this.nature ? this.tracksideReady.then(() => this.nature.build(() => this.#landing())) : null;
        // The city trial: its chunk and its two pictures come where the circuit names a kit, attached and awaited like the
        // barriers above. Whatever fails leaves the houses mesh.js built.
        this.cityReady = this.realCity
            ? import('./realCity.js').then(async ({ loadCity, cityTasks }) => {
                const files = await loadCity(this.realCity.kit, this.circuit.atmosphere?.night === true);
                // Its ground takes in what stands behind the barriers, and the beds of the real nature lie on its paving:
                // that ground is patched first (materialPatch.js).
                await this.tracksideReady;
                await this.natureReady;
                await this.#landing();
                const work = this.constructed && !this.disposed && cityTasks({
                    trackGroup: this.trackGroup,
                    track: this.track,
                    circuit: this.circuit,
                    settings: this.realCity,
                    files,
                    maxAniso: this.maxAniso,
                    flickerSafe: this.flickerSafe,
                    upload: (texture) => this.renderer.initTexture(texture),
                });
                while (work && !this.disposed && !work.next().done) {
                    await this.#landing();
                }
            }).catch((error) => console.warn('The real city failed to build; continuing with the plain one.', error))
            : null;
        // The grandstands and the pits, the same way.
        const realStands = realStandsFor(this);
        const builtStands = realStands || (this.visualsV2 && !this.rescueBuilt);
        // Built by #warmup, behind everything else that lands: the scene does not depend on the network.
        const turn = new Promise((resolve) => { this.buildStands = resolve; });
        this.standsReady = builtStands
            ? import('./realStands.js').then(async ({ loadStands, standTasks }) => {
                const files = await loadStands(realStands ? 'full' : 'small');
                await turn;
                await this.#landing();
                const work = this.constructed && !this.disposed && standTasks({
                    trackGroup: this.trackGroup,
                    track: this.track,
                    circuit: this.circuit,
                    files,
                    maxAniso: this.maxAniso,
                    bare: this.lowPower || this.renderTier.composer ? 0 : this.renderer.toneMappingExposure,
                });
                while (work && !this.disposed && !work.next().done) {
                    await this.#landing();
                }
            }).catch((error) => console.warn('The real grandstands failed to build; continuing with the plain ones.', error))
            : null;
        this.pitsReady = realStands || (builtStands && !PLAIN_PITS.includes(trackData.slug))
            ? import('./realPits.js').then(async ({ loadPits, pitTasks }) => {
                const picture = await loadPits(realStands ? 'full' : 'small');
                await turn;
                await this.standsReady;
                await this.#landing();
                const work = this.constructed && !this.disposed && pitTasks({ trackGroup: this.trackGroup, track: this.track, circuit: this.circuit, picture, maxAniso: this.maxAniso });
                while (work && !this.disposed && !work.next().done) {
                    await this.#landing();
                }
            }).catch((error) => console.warn('The real pits failed to build; continuing with the plain ones.', error))
            : null;

        // Step 7 W2.1: the cockpit (cockpit.js and its parts), the helmet
        // visor and its overlay are the cockpitChunk.js chunk, fetched here
        // for a player who may open the onboard camera, beside the barriers
        // and the dressing and before the track build it overlaps.
        // #attachCockpit builds it after the constructor, before the warm-up
        // and the shadow module's landing, which both wait for this (the car
        // light shares the cockpit's uniforms): its programs link behind the
        // loading screen and the first cockpit frame never waits. Never
        // rejects. Step 7 W3a D7-7 (LD-8; cockpitLoadPolicy.js): that is the
        // eager load, for an onboard start (and the default). A chase start
        // passes cockpitLoad 'lazy': nothing here, and nothing of the cockpit
        // on the path to `ready`; the chunk comes after „Карай“ (start). A
        // failed fetch keeps chase and retries once on the next switch; the
        // second failure, or a build that throws, ends as cockpitAllowed =
        // false (#dropCockpit): the chase camera, never a failed game.
        this.cockpitLoad = createCockpitLoad(options.cockpitLoad);
        this.cockpitReady = this.cockpitAllowed && !this.cockpitLoad.lazy ? this.#fetchCockpit() : null;

        const look = this.atmosphere?.look ?? this.circuit.look;
        this.trackGroup = yield* trackMeshPhases(this.track, this.circuit, {
            lowPower: this.lowPower,
            quality: this.quality,
            look,
            maxAniso: this.maxAniso,
            visualsV2: this.visualsV2,
            // The houses' storeys (mesh.js) and the forest's seeds: track.js copies the three lists it knows only.
            landmarks: this.landmarks,
            // The wood waits: #warmup plants it, when its picture has come or has not.
            nature: this.lightNature && {
                line: this.lightNature.line,
                settled: new Promise((resolve) => { this.plantWood = resolve; }),
                // A draw a task: planted in one it held a phone's loading screen still.
                rest: () => (this.warmedUp ? undefined : nextTask()),
            },
            // The whole track file: a page left open over a deploy may get another one for the same circuit.
            kept: keptForTrack(JSON.stringify([trackData, this.lowPower, this.visualsV2, this.quality, look])),
        });

        yield 'surfaces';
        this.scene.add(this.trackGroup);
        if (this.lightNature) {
            void this.built.then(() => setTimeout(this.lightNature.giveUp, 6000));
        }
        this.surfaceMaterials = this.trackGroup.userData.surfaces;
        // The light nature's grounds on the land; the pictures come with the verge's (#loadTrackTextures).
        this.layLand = this.lightNature?.line.ground ? patchLand(this.surfaceMaterials.terrain, this.lowPower) : noop;
        // W1.7: the phone terrain's sky fill (a no-op off lowPower), kept by atmosphere with the sky and weather.
        this.atmosphere?.setTerrainFill(this.trackGroup.userData.terrain?.mesh.material, this.trackGroup.userData.sampler?.meanColor);
        // Flicker-safe follows prefers-reduced-motion (setReducedMotion), which
        // the page reports after construction.
        this.flickerSafe = false;
        // W3a FOL: the foliage guard's flicker-safe level (#applyFlickerSafe), also with visualsV2 off (LD-3 a).
        this.foliageFlickerSafe = false;
        this.surfaceController = applySurfaceShaders(this.surfaceMaterials, this.track, this.circuit, {
            lowPower: this.lowPower,
            quality: this.quality,
            autoStage: this.autoQualityStage,
            flickerSafe: this.flickerSafe,
            visualsV2: this.visualsV2,
            // setTier shows it only while the surface tier is R (rescue).
            rescueGrid: this.trackGroup.userData.rescueGrid ?? null,
            cloudTexture: this.atmosphere?.cloudTexture ?? null,
            cloudStrength: this.atmosphere?.cloudShadow?.strength ?? 0,
            wet: 0,
            phase3: this.visualsV2,
            // Night: the painted run-off is lit with the asphalt round it (nightFlood.js).
            paintGain: nightFlood(this.circuit, this.visualsV2 && !this.rescueBuilt).road,
            cloudShadow: this.atmosphere?.cloudShadow ?? null,
            maxAniso: this.maxAniso,
            maxTextureSize: this.renderer.capabilities.maxTextureSize,
            grandstands: this.trackGroup.userData.grandstandBounds ?? null,
        });
        // W3 occluder light (surfaceController.setLighting): the scene's lights
        // by reference until U-ATMOS's lightingSnapshot replaces them.
        this.surfaceLighting = {
            hemiSky: this.hemisphere.color,
            hemiGround: this.hemisphere.groundColor,
            hemiIntensity: this.hemisphere.intensity,
            sunColor: this.sun.color,
            sunIntensity: this.sun.intensity,
            // U-ATMOS's sun specular share and the wet film's sky (trackWear
            // wetEnvFactor; #applyLightingSnapshot, visualsV2). Non-integral
            // first, so the fields are doubles before the first rain.
            sunSpecular: 0.5,
            wetEnv: 0.5,
            night: this.atmosphere?.night === true,
        };
        this.surfaceLighting.sunSpecular = 1;
        this.surfaceLighting.wetEnv = 1;

        yield 'asphalt';
        // Built on first use and kept (see #syncAsphaltTextures).
        this.asphaltTextures = null;
        this.asphaltColors = null;
        this.#syncAsphaltTextures();
        // S2 road motion feed (#feedSurfaceMotion): one camera frame and one
        // conditions object, reused every frame.
        this.surfaceCameraFrame = createCameraFrame();
        this.surfaceCameraConditions = { compEV: 0, preset: 'day', wet: false };
        this.presentedFps = PRESENTED_FPS.initial;
        this.marshalFlag = this.trackGroup.userData.marshalFlag; // вее се на летящата обиколка
        this.startLights = this.trackGroup.userData.startLights; // 5-те светлини на гантрито
        this.decorAnimations = this.trackGroup.userData.animations ?? []; // виенското колело и др.
        this.marshalPosts = this.trackGroup.userData.marshalPosts ?? []; // жълти флагове по постовете
        // Track flags (flagZones.js): the player's recovery post (the rule
        // this file always used), incidents ahead and the blue flag in a race.
        // One context object, refilled every #step frame; the posts it names
        // wave here (#waveFlagPosts), the ones it drops are stowed.
        this.flagZones = createFlagZones(this.track, this.marshalPosts);
        this.flagCtx = { sim: null, race: null, attackGap: null };
        this.flagPostSerial = this.flagZones.postSerial;
        this.litPosts = new Int32Array(this.flagZones.posts.length);
        this.litPostCount = 0;
        this.scene.add(this.carRig.root);

        yield 'lights';
        applyNightSheen(this.surfaceMaterials);
        this.nightLights = createNightLights(
            this.scene,
            this.track,
            this.circuit,
            this.trackGroup.userData.floodlights,
            {
                lowPower: this.lowPower,
                quality: this.quality,
                pitRange: this.trackGroup.userData.pitRange,
                grandstands: this.trackGroup.userData.grandstandBounds,
                sun: this.sun,
                sunDir: this.sunDir,
                pixelScale: this.baseDpr * this.renderScale,
                visualsV2: this.visualsV2,
                rescue: this.rescueBuilt,
            }
        );

        yield 'particles';
        // Дим/чакъл/искри + следите от гуми на играча. Размерът на частиците
        // е в буферни пиксели — казваме им реалния DPR (и после governor-а).
        // U-ATMOS: the snapshot scales the sun from its authored (night: floodlit) level.
        this.sunBaseIntensity = this.sun.intensity;
        this.particles = new ParticleEffects(this.scene, {
            lowPower: this.lowPower,
            quality: this.quality,
            // Ultra U2 (U-RIG): the titanium sparks, streaked droplets and lit mist; R keeps today's.
            visualsV2: this.visualsV2,
            renderTier: this.renderTier,
            circuit: this.circuit,
            sunDir: this.sunDir,
            sunColor: this.atmosphere?.sunColor ?? this.circuit.atmosphere.sunColor,
            sunIntensity: this.atmosphere?.sunIntensity ?? this.circuit.atmosphere.sunIntensity,
        });
        // ownCar: the player's own front-tyre mist in the wet (CL F4; the
        // particles run it only with visualsV2, raceWear sets it again).
        this.playerEmitter = this.particles.createEmitter(this.carRig, { ownCar: true });
        // Car life (living cockpit CHASSIS + WEAR): every car's 2026 rear
        // lamps, the heat-haze target ahead, the player's car wear and the
        // wheels' dust; and the wet road's streaks (ultra U2 §5.8). Lead
        // decision L4: behind features.game_visuals_v2, so both load only
        // with it, as their own chunk (U-RIG hand-off §8: the game chunk's
        // budget). Without the flag raceLife and wetStreaks stay null and no
        // rig gets a dyn.life, so car.js runs exactly the pre-life rig. The
        // chunk loads in parallel with the car GLB; #attachRaceLife builds
        // them, the GLB's block (the wear patches, in their §5.3 order) and
        // the warm-up wait for it, so their programs link behind the loading
        // screen. A failed chunk load (a deploy replaced the hashed files
        // under an open tab, a dropped request) is not fatal: like
        // cockpitShadeProbe and the meter, the game runs the pre-life rig
        // with both left null, so `ready` and the warm-up never see it. A
        // throw inside #attachRaceLife is a bug and still fails `ready`.
        this.raceLife = null;
        this.wetStreaks = null;
        this.raceLifeReady = this.visualsV2
            ? Promise.all([import('./raceLife.js'), import('./wetStreaks.js')]).then(
                ([life, streaks]) => this.#attachRaceLife(life.createRaceLife, streaks.createWetStreaks),
                (error) => {
                    if (!this.disposed) {
                        console.warn('Car life failed to load; continuing without it.', error);
                    }
                }
            )
            : Promise.resolve();
        // Handled here so a failed attach is not an unhandled rejection; `ready` still sees it.
        this.raceLifeReady.catch(() => {});
        this.streakSources = new Float32Array(40 * 8);
        this.roadStreakSources = new Float32Array(40 * 8);
        // The particles' camera motion feed (#feedParticleMotion); its own chassis velocity
        // (_eyeVelocity is written only where a grade pass exists, never on L and P).
        this.particleCameraPrev = new THREE.Vector3();
        this.particleEyeVelocity = new THREE.Vector3();
        this.particleCameraFrame = createCameraFrame();
        this.particleCameraConditions = { compEV: 0, preset: 'day', wet: false };
        this.particleCut = 0;
        // raceLife's per-frame context (plan v2 §4.9), one reused object (#raceLifeContext).
        this.raceLifeCtx = {
            race: null,
            sim: null,
            state: null,
            camera: this.camera,
            lit: 0,
            elapsed: 0,
            racing: false,
            reducedMotion: false,
            motionScale: 1,
            onboard: false,
            night: this.atmosphere?.night === true,
            wet: false,
            cutSerial: 0,
            // The drawing buffer's height (renderScale and DPR included): the haze plumes' 4 px cells.
            viewportHeight: 0,
        };
        // The player's car-life input (carLife.createLife), refilled every
        // frame while visualsV2; rivals carry theirs in opp._dyn.life.
        this.playerLife = createLife(0);
        // A new run (#resetPlayerRace) restarts the life's transients on its next frame.
        this.playerLifeSnap = true;
        // The grid placement's snapRender, still pending at lights out (#launchFrame).
        this.gridSnapPending = false;
        // gridRevsInto's in/out slot: the rivals' revs on the grid.
        this.gridRpm = new Float64Array(1);
        this.skidMarks = new SkidMarks(this.scene, { lowPower: this.lowPower, quality: this.quality, visualsV2: this.visualsV2 });
        this.skidMarks.setTunnel(this.track, this.circuit.tunnel ?? null);
        this.playerSkidWriter = this.skidMarks.createWriter(this.carRig, this.playerEmitter);
        this.pendingImpact = null;
        this.lastWallHitTick = -1;
        this.wasLocking = false;

        Promise.all([envReady, this.built]).then(() => {
            if (this.disposed) {
                return;
            }
            this.loadParts.env = 1;
            this.#reportProgress();
            this.#pointCarsAtEnvironment();
        });
        trackReady.then(() => {
            this.loadParts.tex = 1;
            this.#reportProgress();
        });
        // U-SHADOW: the U2 shadow module (desktop, and phones with visualsV2;
        // never the rescue tier) loads alongside the rest and lands before the
        // warm-up (G5c), so its programs compile with the others.
        const shadowModuleReady = this.#shadowModuleWanted() ? this.#loadShadowModule(false) : Promise.resolve();
        const loaded = Promise.all([envReady, carReady, trackReady, templateReady, this.surfaceController.ready])
            .then(() => {
                // this.carTemplate, not templateReady's value: carReady drops a template the player's car could not use.
                this.#upgradeGhostRig(this.carTemplate);
                // Step 7 W2.2: the TV director's chunk loads while the warm-up links;
                // the demo and the replay wait for it, `ready` does not (it never rejects).
                // A phone has no demo: it asks after `ready`, below.
                if (!this.lowPower) {
                    void this.#loadTvDirector();
                }
                // U-SHADOW: never rejects (a failed chunk keeps the pre-wave look).
                return shadowModuleReady.then(() => this.#warmup());
            })
            .then(() => {
                if (!this.failed) {
                    this.#report('ready');
                    this.warmedUp = true;
                    // The phone's director: nothing before the start waits for its bytes. startReplay asks for it itself.
                    if (this.lowPower) {
                        whenIdle(() => {
                            if (!this.disposed && !this.failed) {
                                void this.#loadTvDirector();
                            }
                        });
                    }
                }
            });
        // #construct awaits it after the last phase.
        loaded.catch(noop);

        yield 'run';
        // Сенки: всичко ПРИЕМА сянка; хвърлят я колата и подбраният декор
        // близо до трасето (гантри, пит стена/гараж, гуми, табели, мостове —
        // виж castShadow в decor.js). Тежките далечни меши (земя, терен,
        // дървета, OSM сгради) не хвърлят: тяхната сянка не се вижда, а струва.
        // Сенчестият pass рисува декора всеки кадър (frustumCulled=false), но
        // общата му геометрия е десетки хиляди триъгълника — поносимо.
        this.scene.traverse((o) => {
            if (o.isMesh) {
                o.receiveShadow = true;
                // Телефон: декорът НЕ хвърля сянка (цял geometry pass по-малко);
                // колите си я пазят — тяхната е тази, която „стъпва" на пътя.
                if (this.lowPower) {
                    // U-SHADOW S5 (visualsV2): the structures a car drives under
                    // (gantry, footbridge, crossover girders) cast, so the cockpit
                    // and the road take their shadows; never the tunnel (its
                    // ceiling inside the moving box would draw a line through the
                    // gallery; the cockpit's tunnel hand-over covers it).
                    o.castShadow = this.visualsV2 && o.userData.overheadOccluder === true;
                    if (o.castShadow) {
                        this.overheadCasters.push(o);
                    }
                }
            }
        });
        configureCarShadowCasters(this.carRig, this.carShadowProxy);

        // Цялата постъпкова логика (повърхности, физика, хронометър, запис на
        // входа) живее в sim.js — същият код тича и в сървърната валидация.
        this.sim = createSim(this.track, this.circuit);
        // A solo run starts at rest on the final straight (sim.js
        // soloSpawnIndex): a few seconds to the line instead of a full
        // out-lap. The trace is recorded from there and the server derives
        // the same index from the track, so it never trusts a client start.
        // The car waits there from the start: the still frame before „Карай“
        // shows where the run begins, and a start() without setOpponents(0)
        // still records a trace the server accepts.
        this.soloSpawnIndex = soloSpawnIndex(this.track);
        this.sim.reset(true, this.soloSpawnIndex);

        // „СПИРАЙ“: the braking cue against a comfortable speed plan
        // (brakeCue.js), evaluated per rendered frame while driving. The page
        // turns it off through setBrakeCue; brakeCueState is the HUD's 0|1.
        this.brakeCue = createBrakeCue(this.track);
        // Race lap 1: the car ahead for the cue, copied per frame from the
        // auto-throttle's lane scan (#readInput), one object, no allocation.
        this.cueTraffic = { gapM: Infinity, closingMs: 0 };
        this.cueOptions = { traffic: null };
        this.brakeCueEnabled = true;
        this.brakeCueState = 0;
        // Only a phone buzzes for a braking zone (iOS has no vibrate at all).
        this.brakeCueVibrates = isMobileDevice();
        // Its policy (autoThrottle.js): the brake lifts it, on lap 1 of a race
        // so does a car close ahead in the lane, and with the steering assist on
        // so do the plan and the front tyres (autoThrottlePlan: setSteerAssist).
        // No wall hold: the brake cannot reverse a car from rest in physics.js
        // (auto-throttle-selftest), so neither are its wallHitAgeS / reversingS
        // inputs here. #readInput fills the inputs once per frame; aheadGapM /
        // closingMs (the nearest car ahead in the lane) also serve the braking
        // cue's traffic.
        this.autoThrottlePolicy = createAutoThrottle();
        this.autoThrottleInputs = { brake: 0, aheadGapM: Infinity, closingMs: 0, raceLap: 0, lift: false };
        this.autoThrottlePlan = null;
        // „Помощ при завиване“ (steerShaping.js): the keys and the on-screen
        // steering zone are shaped to the front tyres' grip. The page turns it
        // on (setSteerAssist): phones steering with buttons by default, desktop
        // keys by choice, tilt never; a gamepad stick writes after it.
        this.steerAssist = false;
        this.steerShaper = createSteerShaper();

        this.effectTime = 0;

        yield 'cockpit';
        // Камера: chase (по подразбиране) или бордова (C). Halo силуетът е
        // дете на камерата — видим само в бордовия режим.
        this.cameraMode = 'chase';
        this.scene.add(this.camera);
        // Built only for players who may open it: ~0.25-0.4 s of main-thread
        // geometry and canvas work (more on a phone) plus its programs in the
        // warm-up, for a view nobody else can reach. Without it `halo` is an
        // empty group, so the camera, the TV director and the visibility
        // toggles below need no special case.
        // The display's MGU-K stand-in (cockpitShared.js advanceErsEstimate), reset on every restart.
        this.cockpitErs = createErsEstimate();
        // The replay and the attract demo run their own, from a fresh store:
        // they never inherit or drain the live run's charge.
        this.cockpitReplayErs = createErsEstimate();
        // The living cockpit's presentation latches (presentationLatches.js):
        // one fixed-shape event record for the Game's life, written from the
        // sim, race and drivetrain edges whatever the camera, and read by the
        // cockpit's actions (cockpitActions.js) through the telemetry below.
        // Presentation only: the feed reads sim and race, never writes them.
        this.cockpitEvents = createCockpitEvents();
        this.feed = createPresentationFeed(this.cockpitEvents);
        // This frame snapped the car (recovery, restart): its gear change is no shift.
        this.teleportFrame = false;
        // End (effectTime) of a text-only radio message: the wheel's RADIO light.
        this.radioUntil = -1;
        // The page's timing references (setTimingReferences), copied: never the page's object.
        this.timingRefs = {
            recordLapMs: null,
            recordSectorsMs: [null, null, null],
            personalLapMs: null,
            personalSectorsMs: [null, null, null],
        };
        // The HUD's live splits (telemetry `splits`), one reused array.
        this.splitsOut = [null, null, null];
        // Seconds to the car behind (#radioTelemetry, 30 Hz); null = none.
        this.attackBehindGap = null;
        // The last tvDirector.cutSerial the replay frame saw.
        this.lastCutSerial = 0;
        // The replay's camera for Game's readers, set each replay frame (#replayFrame).
        this.replayView = 'tv';
        // The guarded shift of the last frame (+1/-1/0), for the car's life (R2).
        this.lastGuardedShift = 0;
        // Contract K2, filled in #updateCockpit. Every field exists from the start:
        // one fixed shape keeps the per-frame writes monomorphic, so the
        // numbers are never boxed on the heap.
        this.cockpitTelemetry = {
            speedKph: 0,
            gear: 1,
            rpm: 4000,
            upshiftRpm: UPSHIFT,
            manual: false,
            limiter: false,
            aspect: 1,
            fov: 60,
            hasModel: false,
            gLong: 0,
            gLat: 0,
            launch: false,
            night: 0,
            bloom: false,
            hdr: false,
            overtake: null,
            lapLabel: null,
            delta: null,
            framing: this.wheelFraming,
            ers: this.cockpitErs,
            // Living cockpit (plan v2 §6 row 2); cockpit.js documents each field.
            events: this.cockpitEvents,
            time: 0,
            speedMs: 0,
            throttle: 0,
            brake: 0,
            shiftEta: -1,
            launchLit: 0,
            radio: 0,
            flagYellow: 0,
            flagBlue: 0,
            flagOnset: 0,
            attackBehind: 0,
            replay: false,
            reducedMotion: false,
        };
        // The overtake state is refreshed every frame (#refreshCockpitOvertake);
        // the delta and the lap label at the HUD's 30 Hz (the delta search and
        // the race tower run there). The wheel reads the last values every frame.
        this.cockpitOvertake = { available: false, active: false, charge: 0 };
        this.cockpitDelta = null;
        this.cockpitLapLabel = null;
        this.cockpitLap = -1;
        // Grid revs of the start procedure: the sound and the shift lights.
        this.launchRpm = 0;
        // Eased 0..1 tunnel light for the cockpit (Monaco), see COCKPIT_TUNNEL_RATE,
        // following the held portal flag (TUNNEL_FLAG_HOLD) and its age, s.
        this.cockpitTunnel = 0;
        this.cockpitTunnelFlag = 0;
        this.cockpitTunnelFlagAge = TUNNEL_FLAG_HOLD;
        // The weather's environment factor on the car (carFinish applyWeatherEnvironment): 1 dry, at
        // night and without the finish; the mirror glass follows it (#followCockpitTunnel).
        this.carWeatherEnv = 1;
        // Contract K1: one reused light rig. Directions and live light
        // objects are shared by reference; colours are refilled per frame
        // (#updateCockpitLightRig) because atmosphere and nightLights retune them.
        const cockpitFill = this.nightLights?.fillLight ?? null;
        this.cockpitLightRig = {
            sunDirection: this.sunDir,
            sunColor: new THREE.Color(),
            hemisphereSky: new THREE.Color(),
            hemisphereGround: new THREE.Color(),
            // The night fill is static (nightLights): its direction is set once.
            fillDirection: cockpitFill
                ? new THREE.Vector3().subVectors(cockpitFill.position, cockpitFill.target.position).normalize()
                : null,
            fillColor: cockpitFill ? new THREE.Color() : null,
            spotLights: this.nightLights?.spotLights ?? [],
            environmentIntensity: this.scene.environmentIntensity,
            exposure: this.renderer.toneMappingExposure,
            tunnel: 0,
            wet: 0,
            // Constant per circuit preset, so it needs no smoothing.
            night: this.atmosphere?.night === true ? 1 : 0,
            skyZenith: this.atmosphere?.zenith ?? null,
            skyHorizon: this.atmosphere?.horizon ?? null,
            // U2 cockpit shadows (U-SHADOW; cockpitLighting CockpitLightRig):
            // cloudK per frame (#stepShadows), the rest per tier (#applyShadowTier).
            cloudK: 1,
            halo: null,
            shadeProbe: null,
            shadowLight: null,
            overheadOccluders: this.trackGroup.userData.overheadOccluders ?? null,
            carBounds: null,
            designEye: null,
            carLight: null,
            // D5 / D6 switches, off until INT flips them (tunnel P0, weather lighting).
            tunnelLit: false,
            weatherLit: false,
        };
        // U-SHADOW: cockpitShadeProbe.js, loaded lazily (#loadShadowModule),
        // carries the cockpit's U2 GLSL, the probe, the car-light patch and the
        // halo source; until it arrives (and on the rescue tier, which never
        // loads it) everything draws exactly as before.
        // G5b (above) may already have started the load: keep it.
        this.shadowModule ??= null;
        this.shadowModuleLoad ??= null;
        // U3 (step 5): carFinish.js, loaded with the shadow module (its own chunk).
        this.finishModule = null;
        this.carLightUniforms = null;
        this.carLightPatched = [];
        // D5 (P0): the tunnel lit physically dark (#applyTunnelLit); the car light's
        // per-frame inputs (the lazy module's CarLightFrame), and the followed car's
        // lap metres in a typed array (a double stored here would box).
        this.tunnelLit = false;
        this.carLightFrame = null;
        this.carLightDistance = new Float64Array(1).fill(Number.NaN);
        // The grade's own shadow lift, which the atmosphere scales in a lit bore (#updatePostFx).
        this.gradeLift = new THREE.Vector3();
        this.haloSet = null;
        this.haloSetKey = null;
        this.shadeProbe = null;
        this.shadeProbeIdle = true;
        this.sunBoxAhead = false;
        // One reused probe context (#shadeProbeContext), read at render time.
        this.shadeProbeCtx = { camera: this.camera, carBodyMatrix: null, sunDir: this.sunDir, shadowLights: null, shadowLight: null, speed: 0, cut: 0 };
        // The procedural car's halo set and the probe; the GLB car redoes it in carReady.
        this.#applyShadowTier();
        // Step 7 W2.1: the cockpit builds into this group and this wheel pivot
        // (#attachCockpit), so the camera, the TV director and the grade hold
        // the objects the cockpit will be from the start. Without a cockpit
        // the halo stays an empty group and there is no wheel.
        this.halo = new THREE.Group();
        this.halo.visible = false;
        this.camera.add(this.halo);
        // Воланът в бордовата камера — върти се със state.steer.
        this.steeringWheel = this.cockpitAllowed ? new THREE.Group() : null;
        this.chaseCamera = createChaseCamera(this.camera, this.track, {
            circuit: this.circuit,
            rig: this.carRig,
            halo: this.halo,
            steeringWheel: this.steeringWheel,
            lowPower: this.lowPower,
        });
        this.chaseCamera.snap(this.sim.state, this.sim.surface);
        this.#applyWheelFraming();
        // Player camera-motion setting (0..1) and prefers-reduced-motion,
        // folded into one scale by #applyCameraMotion.
        this.cameraMotion = 1;
        this.reducedMotion = false;
        // The onboard style (onboardStyle.js): the player's pick, null = this
        // device's default (phones and reduced motion get the pilot view).
        // `onboardStyle` is the one in effect, as the camera runs it.
        this.onboardStyleSetting = null;
        this.onboardStyle = 'broadcast';
        this.#applyOnboardStyle();
        // The helmet visor (visor.js, plan v2 rows 6, 7): dirt on the outer
        // tear-off film, the automatic and manual tear-offs, beads, mist,
        // tint and inner fog. Only with the cockpit, the one view that shows
        // it. Its calm-stretch map reads the bots' speed plan (autopilot.js
        // speedPlanFor: a cached, pure read that race.js also makes). The
        // hands animate the pull from its gesture (cockpitTearOff.js). The
        // overlay draws the visor where the onboard grade cannot (phones,
        // desktop Low, the grade's fallback frames): one clip-space draw hung
        // under the camera, hidden whenever it has nothing to show. A Game
        // built on the rescue tier has no visor at all (no tear-off rig in
        // its cockpit, see rescueBuilt), like the pre-wave rescue look.
        // setVisorEffects/setVisorTint (the page) reach it through these.
        this.visorEffects = true;
        this.visorTint = 'auto';
        // Step 7 W2.1: built with the cockpit (#attachCockpit).
        this.visor = null;
        this.visorOverlay = null;
        // The visor's per-frame input (visor.js VisorInput), one fixed shape
        // refilled by #updateVisor. rain stays NaN (the visor's setRain) and
        // spray NaN without raceLife's veil (the visor falls back to the draft).
        this.visorInput = {
            speed: 0,
            offSurface: null,
            sandTerrain: false,
            onKerb: false,
            throttle: 0,
            brake: 0,
            gLat: 0,
            wheelAngle: 0,
            trackIndex: null,
            draft: 0,
            spray: Number.NaN,
            wheelsOff: 0,
            wheelSurface: null,
            rain: Number.NaN,
            tunnel: 0,
            night: 0,
            onboard: false,
            replay: false,
            launch: false,
            launchBiteEta: Infinity,
            recovering: false,
            finished: false,
            aspect: 16 / 9,
            fovV: 46.7,
            renderScale: 1,
            gradePath: false,
        };
        // DEV only: the sim-side values #updateVisor checks the visor left alone.
        this.visorGuard = import.meta.env.DEV ? new Float64Array(8) : null;
        // A camera cut the exposure should open on (atmosphere.snapExposure):
        // a new run on the grid or start line, a live respawn. Consumed by
        // the next frame's atmosphere update, which knows the tunnel flag.
        this.exposureSnapPending = true;
        // W3a O3 (LD-A41 item 3): a seek or a switch to the TV camera under
        // „Без мигащи ефекти“ keeps its cut's snap while the photosensitivity
        // hold refuses it (#updateExposure).
        this.exposureSnapRetry = false;
        yield 'shadows';
        // Спасителният режим не строи каскадните сенки: те кърпят всеки
        // материал със свой GLSL, а точно свързването на шейдър е това, което
        // гърми на счупения драйвер.
        this.cascadedShadows = this.quality.shadows === 'off' ? null : createCascadedShadows({
            room: this.room,
            camera: this.camera,
            scene: this.scene,
            renderer: this.renderer,
            lightDirection: this.sunDir,
            lowPower: this.lowPower,
            quality: this.quality,
            shadowProxy: this.carShadowProxy,
        });

        // G-force наклоните на бордовата камера (изгладени ускорения).
        this.gLong = 0;
        this.gLat = 0;

        // Звукът: синтезиран двигател (sound.js). Контекстът се създава чак
        // при start() — бутонът „Карай" е потребителският жест. Физическият
        // модел е отделен worklet модул — Vite го дава като URL (`?url`).
        // W2.3: sound.js is a chunk of its own, fetched from here. Until it
        // arrives, and for good if it cannot load (the game then runs
        // silent), createSoundStub stands in; a stub that start() reached
        // first hands its gesture-made AudioContext over. SHIFT_RPM goes in,
        // so the chunk imports nothing from this one.
        // W4.15: the track's sound data, once (the stub keeps it for the real
        // sound): the crowd from the stands, the tunnel's reverb only where
        // there is one, no TV crowd bed on the street circuits.
        this.sound.setTrackData({
            points: this.track,
            stands: this.trackGroup.userData.grandstandBounds ?? null,
            tunnel: this.circuit.tunnel !== undefined,
            streetWalls: this.circuit.streetWalls === true,
            underStructures: null,
        });
        this.soundReady = import('./sound.js')
            .then(({ createEngineSound }) => {
                if (!this.disposed) {
                    this.sound = this.sound.handOver((context) => createEngineSound({ lowPower: this.lowPower, workletUrl: engineWorkletUrl, shiftRpm: SHIFT_RPM, context }));
                }
            })
            .catch((error) => {
                this.sound.dispose();
                console.warn('Engine sound failed to load; the game runs silent.', error);
            });

        yield 'ghost';
        // Духът: най-бързата обиколка на това устройство, полупрозрачен болид,
        // каращ редом с теб на летящата обиколка. Реплеят ползва същите кадри.
        // Без личен рекорд се зарежда ОФИЦИАЛНИЯТ дух на Падок (златист) —
        // и първият играч на пистата има срещу кого да кара.
        this.ghostRig = buildGhostRig();
        if (this.rivalGhost !== null || this.raceRival !== null) {
            tintGhostRig(this.ghostRig, GHOST_TINTS.rival); // a duel's ghost landed before its rig
        }
        this.ghostRig.root.visible = false;
        this.scene.add(this.ghostRig.root);
        this.ghostDriver = createReplayDriver(this.track, this.circuit);
        this.ghostOut = createReplayOut();
        if (!this.ghost) {
            this.#loadOfficialGhost();
        }
        this.lastLapFrames = null; // кадрите на току-що завършената обиколка
        this.lastLapMs = null; // and its official time (the replay burn-in's clock, W4.8)
        const sampler = this.trackGroup.userData.sampler;
        const groundHeight = sampler
            ? (typeof sampler.heightAt === 'function'
                ? (x, z) => sampler.heightAt(x, z)
                : typeof sampler.height === 'function'
                    ? (x, z) => sampler.height(x, z)
                    : undefined)
            : undefined;
        // Step 7 W2.2: the director is a chunk of its own (#loadTvDirector). Its
        // options are taken here, where it used to be made, the camera's own near
        // plane among them: the live camera may sit onboard (0.045) when it lands.
        this.tvDirectorOptions = {
            rig: this.carRig,
            chaseCamera: this.chaseCamera,
            halo: this.halo,
            helicopter: this.trackGroup.userData.helicopter,
            grandstandBounds: this.trackGroup.userData.grandstandBounds,
            pitRange: this.trackGroup.userData.pitRange,
            groundHeight,
            obstacles: this.trackGroup,
            near: this.camera.near,
            loop: true,
            // W3a TVD: the phone path (no post-fx, context MSAA only) films from the heli and low shots and, on the
            // director's PHONE_STILL stretches, from fixed trackside cameras; the lab read its posts and car shots as the
            // flashing phone shots. So does a desktop without post-fx (Low, the rescue look): with no shutter the pans past
            // trees read 7 to 14 changes a second. A preset changed during a session counts from the next load.
            lowPower: this.lowPower || this.quality.postFx === false,
        };
        this.tvDirector = TV_DIRECTOR_STANDIN;
        this.tvDirectorLoad = null;
        // +1 on every startReplay and stopReplay: a replay still waiting for the
        // chunk is dropped when the lap is reset meanwhile.
        this.replayRequest = 0;
        this.lastLapAnalysis = null;
        this.lapAnalysis = createLapAnalysisRecorder(this.track);

        // Преизползвани обекти (нула алокации/кадър в hot path) + акумулатори.
        this._render = {};
        // updateCarRig's input for the player, one fixed shape (#step and the
        // grid refill it); life is the car's life while visualsV2, else null.
        this._carDyn = { gLong: 0, gLat: 0, brake: 0, throttle: 0, lockF: 0, lockR: 0, spin: 0, kerbSide: 0, rumble: 0, life: null };
        this._soundExtras = {
            kerb: false,
            gravel: false,
            speed: 0,
            slip: 0,
            brake: 0,
            crowd: 0,
            tunnel: false,
            cameraMode: 'chase',
            limiter: false,
            spin: 0,
            wet: false,
            wallHit: null,
            grass: false,
            runoff: false,
            satF: 0,
            satR: 0,
            lockF: 0,
            lockR: 0,
            gear: 1,
            trackIndex: -1,
            kerbSide: 0,
            runOver: false,
        };
        // The grid's sound frame (#launchFrame), one fixed shape like the drive's.
        this._launchSoundExtras = { kerb: false, gravel: false, speed: 0, cameraMode: 'chase', crowd: 0, wet: false, trackIndex: -1 };
        // The TV shot for the replay's sound (sound.updateBroadcast), reused.
        this._broadcastView = { onCar: false, cutSerial: 0, tunnel: false };
        // W4.15 earcons: the feed's lap and sector events already heard.
        this.earconLapSeq = this.feed.events.lap.seq;
        this.earconSectorSeq = this.feed.events.sector.seq;
        this.earconValidHeard = false;
        this._screenPoint = new THREE.Vector3();
        // Onboard grade inputs (postfx.js updateGradeView), reused every frame:
        // one fixed shape (plan v2 §4.9) whose references are set once here;
        // #updatePostFx rewrites the numbers. The style's decisions come from
        // onboardPostView.js into _postView.
        this._eyeVelocity = new THREE.Vector3();
        this._postView = createOnboardPostView();
        this._postSettings = {
            highShadows: false,
            autoStage: 0,
            reducedMotion: false,
            motionBlur: false,
            night: false,
            tunnel: false,
            wet: false,
            preset: 'day',
        };
        this._sunUv = new THREE.Vector2(0.5, 0.5);
        // The lens (T6 re-aimed, ultra D3): lensFlare.js's exposure for the
        // live camera and its reused inputs; the eye and the sun in the
        // cockpit group's frame for the halo test (haloOccluders).
        this._lens = createLensExposure();
        this._lensInput = {
            profile: 'onboard',
            sunDirView: new THREE.Vector3(),
            frame: { fovV: 60, aspect: 16 / 9, pitch: 0 },
            haloVis: 1,
            cloudT: 1,
            night: false,
            sunColor: null,
            sunSprite: 1,
            wet: 0,
            gain: 1,
            exposure: 1,
            dirt: 0,
            flickerSafe: false,
            // D8: the helmet's shade retuned for the R1 pitch, behind the flag (D11).
            penumbraDeg: this.visualsV2 ? HELMET_APERTURE.penumbraDegV2 : HELMET_APERTURE.penumbraDeg,
        };
        // The exposure meter's per-frame view (#updateExposure), one reused object.
        this.meterView = { camera: this.camera, onboard: false, profile: 'chase', night: false, centreU: 0.5, centreV: 0.5, depthTexture: null };
        // The page's toggles: the lens on, flicker-safe following reduced motion.
        this.lensFlareEnabled = true;
        this.flickerSafeSetting = null;
        // The spray veil is drawn in the grade this frame (car-ahead §6.3):
        // the fog veil then stands down (#updatePostFx).
        this.sprayVeilInGrade = false;
        this._lensEye = new Float64Array(3);
        this._lensSun = new Float64Array(3);
        // atmosphere.cloudTransmittanceInto writes here (a returned double is boxed).
        this._lensCloud = new Float64Array(1);
        this._lensGroupInverse = new THREE.Matrix4();
        this._lensScratch = new THREE.Vector3();
        this._veilColor = new THREE.Color(0, 0, 0);
        this._gradeView = {
            camera: null,
            onboard: false,
            velocity: null,
            defocusPx: 0,
            dirt: 0,
            pitch: 0,
            variant: 'onboard',
            dt: 0,
            cut: 0,
            shutter: 0,
            // The chassis frame the cockpit is locked to (the shutter's rigid reprojection).
            cockpitMatrix: this.halo.matrixWorld,
            jello: new Float32Array(4),
            flare: { strength: 0, veil: 0 },
            sunUv: this._sunUv,
            sunVisible: false,
            sunColor: this.sun.color,
            // Step 7 W2.1: visor and rasterizeWater come with the cockpit chunk
            // (#attachCockpit): null until then, and for good without a cockpit.
            visor: null,
            visorOn: false,
            veilColor: this._veilColor,
            rasterizeWater: null,
            lensTaps: 4,
            hazeAhead: this.raceLife?.hazeAhead ?? null,
            // Ultra U2 (U-RIG → U-POST): the heroes' haze plumes, the spray veil and glow, the rigid car boxes.
            hazeSlots: this.raceLife?.hazeSlots ?? null,
            hazeBox: this.raceLife?.hazeBox ?? null,
            sprayTau: this.raceLife?.sprayTau ?? null,
            sprayGlow: this.raceLife?.sprayGlow ?? null,
            sprayTop: this.raceLife?.sprayTop ?? 0,
            rigidCars: this.raceLife?.rigidCars ?? null,
            haze: 1,
            brow: 0,
            tint: 0,
            // T8 (owner D9): the style grade stays off.
            styleGrade: null,
            // Ultra U2 (plan v2 §5.5). The lens (lensFlare.js), its shade
            // texel (U-SHADOW's probe lens texture; null = a lit lens) and
            // the far-depth sun (U-ATMOS P1), set per frame by the room's updateLens;
            // the lit spray's colour (null = the sky light). raceLife's
            // car-ahead feeds (rigidCars, hazeSlots, hazeBox, sprayTau,
            // sprayGlow, sprayTop) are U-RIG's row R10, after hazeAhead.
            lens: this._lens,
            lensShade: null,
            lensFarSun: false,
            sprayColor: null,
            // Car wave 4 (E31, W4-13): the road plane, the player's sprung
            // body and its bounds (the car box: what moves with the eye),
            // and whether the halo mask was drawn this frame.
            ground: null,
            carBody: null,
            carBounds: null,
            carMask: false,
        };
        this.telemetryAccum = TELEMETRY_INTERVAL; // първи кадър праща телеметрия веднага
        this.flagWave = 0;

        // Трансмисия (обороти/предавка за HUD).
        this.manualTransmission = (this.autoArmed ? options.resume : options).transmission === 'manual';
        this.drivetrain = createDrivetrain(this.manualTransmission);
        // When (effectTime) the pedal was last over 0.8: a lift crackles only right after it.
        this.fullThrottleAt = -1;

        yield 'picture';
        this.#placeCameraBehindCar();
        this.#bindEvents();
        this.#setupComposer();
        // Step 7 W2.1, W5.3: the Game is whole. A cockpit chunk's callback
        // (#attachCockpit, #dropCockpit) that finds this unset belongs to a
        // construction that failed after the fetch started.
        this.constructed = true;
        this.resize();
        // DEV-only per-pass GPU/CPU timings (?gputimer in the page URL). Vite
        // folds import.meta.env.DEV to false in production builds, so Rollup
        // drops this branch and never emits gpuTimer.js.
        if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('gputimer')) {
            import('./gpuTimer.js')
                .then(({ attachGpuTimer }) => {
                    if (!this.disposed && !this.gpuTimer) {
                        this.gpuTimer = attachGpuTimer({
                            renderer: this.renderer,
                            getComposer: () => this.composer,
                            isDisposed: () => this.disposed,
                        });
                    }
                })
                .catch((error) => {
                    // No overlay then; the reason stays readable from the console.
                    this.gpuTimerError = error;
                });
        }
        // DEV-only presentation hooks for the living cockpit (?fx=lap|yellow|
        // blue|radio|launch|shift|ers-single|ers-double|ers-fast and
        // ?visor=dirty|tearoff|rain|fog, devFx.js): they force what the
        // wheel, the rear lamps and the visor show, never the sim. Like
        // gpuTimer.js, Rollup drops the import in production.
        this.devFx = null;
        if (import.meta.env.DEV) {
            const params = new URLSearchParams(window.location.search);
            const fx = params.get('fx');
            const visorFx = params.get('visor');
            if (fx || visorFx) {
                Promise.all([import('./devFx.js'), this.raceLifeReady])
                    .then(([{ createDevFx }]) => {
                        if (!this.disposed) {
                            this.devFx = createDevFx(fx ?? '', visorFx ?? '');
                            this.devFx.install(this);
                        }
                    })
                    .catch((error) => console.warn('devFx failed to load', error));
            }
        }

        return loaded;
    }

    /**
     * The first minute's numbers for the page's telemetry (W4.18): the
     * programs three has linked and the longest frame (ms) since the last
     * attempt start. A hidden tab pauses the loop and resume() restarts its
     * clock, so no frame spans one. The page reads them inside
     * onAttemptStart, before the counter starts over.
     *
     * @returns {{programs: number|null, longestFrameMs: number}}
     */
    firstMinuteStats() {
        return { programs: this.renderer?.info.programs?.length ?? null, longestFrameMs: this.longestFrameMs };
    }

    /** Стартира цикъла. */
    start() {
        if (this.running || this.failed || this.disposed) {
            return;
        }

        this.stopAttract();
        // A capture framing never reaches live play (setCaptureFraming).
        this.chaseCamera.setCaptureFraming(null);
        this.running = true;
        this.paused = false;
        this.pauseHeld = false;
        this.started = true;
        this.lastFrame = performance.now();
        // Гратис за governor-а: първата секунда носи компилации/първи качвания
        // и EMA-то още се сийдва — не е сигнал за стъпка.
        this.scaleCooldown = GOVERNOR.downCooldown;
        this.autoQualitySlowSeconds = 0;
        resetCadenceForRun(this);
        // Step 7, W1.9: a lock this device proved on this track and mode (a
        // 30 Hz-pinned phone): the run opens at its scale instead of relearning.
        if (!this.resolutionPinned && this.qualityMemory.seed(this)) {
            this.#applyRenderScale();
        }
        this.cadenceReleases = 0;
        this.#resetPlayerRace();
        this.sound.start();
        this.onLaunch(this.launch ? 0 : null);
        this.#notify(this.onAttemptStart);
        this.longestFrameMs = 0;
        this.rafId = requestAnimationFrame(this.#frame);
        // Step 7 W3a D7-7: a chase start fetches the cockpit chunk once, when idle after „Карай“.
        if (this.cockpitAllowed && cockpitPrefetchDue(this.cockpitLoad)) {
            whenIdle(() => {
                if (!this.disposed && this.cockpitAllowed && cockpitPrefetchDue(this.cockpitLoad)) {
                    void this.#fetchCockpit();
                }
            });
        }
    }

    /**
     * Step 7 W2.2: the TV director's chunk, fetched once (the warm-up starts
     * it). The director replaces the stand-in and takes the car-shot setting
     * the page made meanwhile (#applyFlickerSafe). A failed load keeps the
     * stand-in (no demo and no replay, never a failed game), and the next
     * call tries again (an engine that caches a failed import() for the
     * page's life, see lobbyPrefetch.js, needs a reload for that).
     * Step 7 W4.4: the structures' sight tags and barrierTopY come in a
     * chunk of their own (sightTags.js), built before the director, which
     * indexes them. They are optional: a failed load or build leaves the
     * director without them (the view before W4.4), never without a director.
     *
     * @returns {Promise<import('./tvDirector.js').TvDirector|null>}
     */
    #loadTvDirector() {
        this.tvDirectorLoad ??= Promise.all([
            import('./tvDirector.js').then(({ createTvDirector }) => createTvDirector),
            import('./sightTags.js').then(({ addSightTags }) => {
                if (!this.disposed) {
                    addSightTags(this.trackGroup, this.track, this.circuit);
                }
            }).catch((error) => console.warn('Sight tags failed to build; the TV director films without them.', error)),
        ])
            .then(([createTvDirector]) => {
                if (this.disposed) {
                    return null;
                }
                if (this.tvDirector === TV_DIRECTOR_STANDIN) {
                    this.tvDirector = createTvDirector(this.camera, this.track, this.circuit, this.tvDirectorOptions);
                    this.#applyFlickerSafe();
                }
                return this.tvDirector;
            })
            .catch((error) => {
                this.tvDirectorLoad = null;
                console.warn('The TV director failed to load; no demo or replay until it does.', error);
                return null;
            });
        return this.tvDirectorLoad;
    }

    /**
     * Attract режим: духът (официалният или дуелният) кара ТВ демо зад
     * pre-start екрана. Спира се сам при start()/dispose.
     * Step 7 W2.2: it waits for the director's chunk. The guards are read
     * before the wait (lowPower only there: perf-capture lifts it for this
     * call alone), and the state again after it.
     */
    async startAttract() {
        // W1.14: never on a phone — a ghost that lands after the warm-up
        // (official, or a duel ghost from a link) calls this too.
        if (this.lowPower || this.attractId !== null || this.running || this.disposed || !this.warmedUp) {
            return;
        }
        const director = await this.#loadTvDirector();
        // КАРАЙ, another demo, a failure or a teardown while the chunk loaded.
        if (director === null || this.attractId !== null || this.running || this.disposed || this.failed) {
            return;
        }

        const ghost = this.rivalGhost ?? this.ghost;
        if (!ghost?.frames || ghost.frames.length < 6) {
            return;
        }

        if (!director.start(ghost.frames)) {
            return;
        }
        this.playerSkidWriter?.end();
        director.setCamera('tv');
        this.replay = { attract: true, lapMs: ghost.lapMs ?? ticksToMs(ghost.lapTicks) };
        resetErsEstimate(this.cockpitReplayErs);
        this.visor?.cancelGesture();
        this.raceLife?.enterReplay();
        resetCarAero(this.carRig);
        this.#stowFlagPosts();
        this.lastFrame = performance.now();

        const loop = (now) => {
            if (this.running || this.disposed || this.failed || this.replay === null) {
                this.attractId = null;
                return;
            }
            this.attractId = requestAnimationFrame(loop);
            const rawDt = (now - this.lastFrame) / 1000;
            const dt = Math.min(rawDt, MAX_FRAME_TIME);
            this.lastFrame = now;
            try {
                // Step 7 H3: a desktop with no stored scale measures one here,
                // before „Карай“, where the reallocation costs no race frame.
                if (this.jumpPending) {
                    this.#governResolution(rawDt);
                }
                this.#replayFrame(dt);
                this.frameErrors = 0;
            } catch (error) {
                this.#frameFailed(error);
            }
        };
        this.attractId = requestAnimationFrame(loop);
    }

    /**
     * The demo of a ghost that landed: only before the first start() (a run on
     * the pause sheet is not `running`, and the demo would take its car), and
     * never on a rebuild that is about to be armed (autoArmed).
     */
    #startDemo() {
        if (!this.started && !this.autoArmed) {
            this.startAttract();
        }
    }

    /**
     * Гръмнал кадър. Еднократна грешка (напр. haptics/звук API на екзотичен
     * браузър) само се логва — кадърът е вече пропуснат, следващият идва.
     * Повторение на ПОРЕДНИ кадри значи трайно счупване (гръмнал шейдър
     * гърми на всеки кадър) → #fail.
     *
     * @param {unknown} error
     */
    #frameFailed(error) {
        this.frameErrors++;
        if (this.frameErrors >= FATAL_FRAME_ERRORS) {
            this.#fail(error);
            return;
        }
        console.error('Game: кадърът гръмна, продължаваме', error);
    }

    /**
     * Наблюдателските callback-и (телеметрия на сесията във Vue) са странични:
     * гръмнат ли, старт/обиколка/пауза продължават, а грешката отива в
     * конзолата. Иначе throw от статистиката би замразил играта преди първия
     * кадър или би загубил резултата на обиколката.
     *
     * @param {Function|undefined|null} callback
     * @param {unknown} [payload]
     */
    #notify(callback, payload) {
        if (typeof callback !== 'function') {
            return;
        }
        try {
            callback(payload);
        } catch (error) {
            console.error('Game: наблюдател гръмна', error);
        }
    }

    /**
     * Изключение, избягало от кадъра (renderer.render/compile), е фатално за
     * тази инстанция: three не може да развие renderStateStack/renderListStack
     * след throw, а гръмнал onBeforeCompile гърми отново на всеки кадър —
     * „продължаваме" би значело безкраен полунарисуван кадър с растяща памет
     * (точно това виждаха телефоните при кръпка върху липсващ chunk).
     * Спираме цикъла и сигнализираме на Vue да свали играта с съобщение.
     *
     * @param {unknown} error
     */
    #fail(error) {
        if (this.failed || this.disposed) {
            return;
        }
        this.failed = true;
        this.failure = error;
        // Спирането не бива да скрие сигнала: гръмне ли и то, Vue все пак
        // трябва да разбере, а dispose() ще довърши чистенето.
        try {
            this.stop();
            this.stopAttract();
        } catch (stopError) {
            console.error('Game: спирането след грешка гръмна', stopError);
        }
        if (!this.#inPhase) {
            this.#tellFailure();
        }
    }

    /** The page's word on the failure: its handler tears this Game down. */
    #tellFailure() {
        try {
            this.onFatalError(this.failure);
        } catch (callbackError) {
            console.error('Game: onFatalError гръмна', callbackError);
        }
    }

    stopAttract() {
        if (this.attractId === null) {
            return;
        }
        cancelAnimationFrame(this.attractId);
        this.attractId = null;
        this.replay = null;
        this.tvDirector.stop();
        this.#placeCameraBehindCar();
    }

    /** Спира цикъла, без да освобождава ресурси. */
    stop() {
        this.running = false;
        this.sound?.stop();
        if (this.rafId !== null) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
    }

    /** Замразява симулацията, без да нулира обиколката. */
    pause() {
        if (!this.running) {
            return;
        }
        this.paused = true;
        this.#notify(this.onPauseChange, true);
        this.stop();
    }

    /** Продължава същата фиксирана симулация след pause/blur. */
    resume() {
        if (!this.paused || this.running || this.disposed || this.failed) {
            return;
        }
        this.paused = false;
        this.#notify(this.onPauseChange, false);
        this.running = true;
        this.lastFrame = performance.now();
        restartCadenceWindow(this);
        // In a replay too: its TV mix stood through the pause, only a start wakes what stop() put to sleep.
        this.sound.start();
        this.rafId = requestAnimationFrame(this.#frame);
    }

    /**
     * A pause the page holds: its pause menu after the player leaves
     * fullscreen mid-lap. Unlike a blur or a hidden tab, window focus and a
     * visible tab do not lift it — only setPauseHold(false), from the
     * player's own click, does.
     *
     * @param {boolean} held
     */
    setPauseHold(held) {
        this.pauseHeld = held === true;
        if (this.pauseHeld) {
            this.pause();
        } else {
            this.resume();
        }
    }

    /**
     * Връща колата в началото: решетката в състезание, соло спауна на
     * последната права сам на пистата.
     *
     * @param {boolean} keepRecords Дали рекордът да се запази
     */
    reset(keepRecords = true) {
        // Step 7 W5.4: no new run on a dead canvas; the page rebuilds the Game first.
        if (this.failed || this.disposed) {
            return;
        }
        this.stopReplay();
        this.chaseCamera.setCaptureFraming(null);
        resetCarAero(this.carRig);
        // Solo: at rest on the spawn, with the trace recorded from there (the
        // server replays from the same index). A race restarts on its grid.
        this.sim.reset(keepRecords, this.race ? null : this.soloSpawnIndex);
        this.brakeCue.reset();
        this.brakeCueState = 0;
        this.steerShaper.reset();
        // Without the records the wheel's session bests go too (#resetPlayerRace
        // below clears the rest of the latches and the flags).
        this.feed.reset(keepRecords);
        this.lapAnalysis.reset();
        this.lastLapAnalysis = null;
        this.accumulator = 0;
        // Нова обиколка = ново състезание: решетка + светлини отначало.
        // Vue-то сваля подиума през същия callback (R по време на подиум).
        this.raceResult = null;
        this.onRaceFinish(null);
        this.onResultClear();
        if (this.race) {
            gridRace(this.race);
            // Ново състезание — нов инженер по радиото.
            void this.radioVoice?.startRace();
        }
        this.#gridOpponents();
        this.#gridPlayer();
        if (!this.race) {
            // #gridPlayer only glues the rig to a grid slot: a paused or
            // stopped game would otherwise show the car where the lap ended.
            updateCarRig(this.carRig, this.sim.state, this.sim.surface, 1);
        }
        this.#armLaunch();
        this.#resetPlayerRace();
        this.#placeCameraBehindCar();
        if (this.started) {
            this.#notify(this.onAttemptStart);
            this.longestFrameMs = 0;
        }
    }

    /**
     * Зарежда духа на съперник от класацията (сървърните кадри от
     * потвърдената му обиколка) — дуелът „Карай срещу…".
     *
     * @param {{frames: string, lap_ticks: number|null, lap_ms: number, name: string}} data
     * @returns {boolean}
     */
    setRivalGhost(data) {
        const frames = decodeFrames(data.frames);
        if (!frames || frames.length < 6) {
            return false;
        }

        const knownTicks = Number.isInteger(data.lap_ticks) && data.lap_ticks > 0 ? data.lap_ticks : null;
        // lap_ticks липсва при стари записи — извежда се от кадрите.
        const lapTicks = knownTicks ?? Math.floor(frames.length / 3) * FRAME_EVERY;
        this.rivalGhost = {
            frames,
            lapTicks,
            // The server's time when the ticks are only an estimate from the frames.
            lapMs: knownTicks === null && Number.isFinite(data.lap_ms) && data.lap_ms > 0 ? data.lap_ms : ticksToMs(lapTicks),
            // A server record carries no sector times: derived once from its frames.
            sectorsMs: sectorsFromFrames(this.track, frames, FRAME_EVERY, knownTicks),
            name: data.name,
        };
        this.ghostDriver?.reset();
        tintGhostRig(this.ghostRig, GHOST_TINTS.rival); // корал = съперник от класацията
        this.#emitTarget();

        // Демото зад pre-start екрана превключва на дуелния дух.
        if (!this.running) {
            this.stopAttract();
            this.#startDemo();
        }

        return true;
    }

    /**
     * Задочна битка: най-доброто състезание на играч от класацията
     * „Състезание" кара в твоето като полупрозрачна кола — без контакт, но с
     * интервал в кулата, радио на всяка обиколка и сравнение на финала.
     * Кадрите тръгват от гасенето на светлините, затова времето се подравнява
     * по часовника на състезанието.
     *
     * @param {{frames: string, name: string, total_ms: number, race_ms: number,
     *          penalties: number, race_ticks: number|null}} data
     * @returns {boolean}
     */
    setRaceRival(data) {
        const frames = decodeFrames(data.frames);
        if (!frames || frames.length < 6) {
            return false;
        }

        this.raceRival = {
            frames,
            name: data.name,
            totalMs: data.total_ms,
            raceMs: data.race_ms,
            penalties: data.penalties,
            raceTicks: data.race_ticks ?? Math.floor(frames.length / 3) * FRAME_EVERY,
            timing: null,
        };
        this.#resetRaceRivalTiming();
        this.ghostDriver?.reset();
        tintGhostRig(this.ghostRig, GHOST_TINTS.rival); // корал = съперник от класацията

        return true;
    }

    /**
     * The braking cue on or off (the player's setting „Подсказка за спиране“).
     * Off, telemetry reports brakeCue 0 and a phone never buzzes for it.
     *
     * @param {boolean} enabled
     */
    setBrakeCue(enabled) {
        this.brakeCueEnabled = enabled === true;
        if (!this.brakeCueEnabled) {
            this.#quietBrakeCue();
        }
    }

    /** The cue dark with no history: its next update starts a fresh measurement. */
    #quietBrakeCue() {
        this.brakeCue.reset();
        this.brakeCueState = 0;
    }

    /**
     * Гласът на радиото вкл/изкл (настройка на играча). Текстът остава винаги.
     *
     * @param {boolean} enabled
     */
    setRadioVoice(enabled) {
        this.radioVoiceEnabled = enabled;
        this.radioVoice?.setEnabled(enabled);
        // Включен по средата на състезание: инженер, ако още няма избран.
        if (enabled && this.race && this.radioVoice?.voice() === null) {
            void this.radioVoice.startRace();
        }
    }

    /**
     * The radio voice for a race (W2.3): the first race grid fetches its
     * chunk, and every grid draws a new engineer (startRace). Without the
     * chunk the radio stays text-only, as without generated clips.
     */
    #loadRadioVoice() {
        if (this.radioVoice) {
            void this.radioVoice.startRace();
            return;
        }
        this.radioVoiceReady ??= import('./radioVoice.js')
            .then(({ createRadioVoice }) => {
                if (this.disposed) {
                    return;
                }
                // A getter: this.sound is a stub until the sound chunk arrives.
                // A line with a clip that is not there (not generated, not
                // fetched, not decoded) falls back as if the voice were off.
                this.radioVoice = createRadioVoice(() => this.sound, {
                    onMissingClip: (line) => {
                        if (!this.disposed) {
                            this.#radioFallback(line.tag);
                        }
                    },
                });
                this.radioVoice.setEnabled(this.radioVoiceEnabled);
                if (this.race) {
                    void this.radioVoice.startRace();
                }
            })
            .catch((error) => console.warn('Radio voice failed to load; the radio stays text-only.', error));
    }

    /**
     * Конфигурира AI съперниците (вика се от pre-start екрана, преди start()).
     *
     * В състезание колите СЕ БЛЪСКАТ (collisions.js) — и играчът. Полето е
     * чиста детерминирана симулация (race.js): сървърът преиграва целия
     * запис, заедно с ботовете и ударите, и времето отива в класацията
     * „Състезание" — отделна от обиколките „Сам на пистата".
     *
     * @param {number} count 0 = сам на пистата
     * @param {{raceLevel?: string, raceLaps?: number}} [format] race.js RACE_LEVELS key
     *        (novak / pilot / champion) and RACE_FORMAT_LAPS count (1 Спринт, 3
     *        Пълно); both go into the trace, and an unknown one throws
     */
    setOpponents(count, { raceLevel = 'champion', raceLaps = RACE_TOTAL_LAPS } = {}) {
        this.#clearOpponents();

        if (!count) {
            // Alone on track: back to the solo spawn, whatever the last run
            // was (a race grid included). The page calls this right before
            // every solo start(), whose #resetPlayerRace then reads the
            // spawn's progress, so the first run starts here too.
            this.sim.reset(true, this.soloSpawnIndex);
            this.brakeCue.reset();
            this.brakeCueState = 0;
            updateCarRig(this.carRig, this.sim.state, this.sim.surface, 1);
            this.#placeCameraBehindCar();
            this.#emitTarget();
            return;
        }

        // Полето + решетката: симулациите и параметрите на ботовете идват от
        // race.js (детерминирано по пистата); тук им се закачат ригове.
        this.race = createRace(this.sim, count, { level: raceLevel, laps: raceLaps });
        // A race has no target lap (getTarget() is null): the page drops the
        // solo ghost's sectors, so a race split never compares against it.
        this.#emitTarget();
        // Инженерът за това състезание (случаен глас) + изтеглени клипове.
        this.#loadRadioVoice();
        this.opponents = this.race.opponents;

        // Процедурният резерв (P26 не се е заредил): геометрията е идентична
        // за всички ботове — първият риг я дава на останалите (5× по-малко GPU
        // буфери). Материалите остават per-кола (ливрея + изсветляване). The
        // P26 rigs share the template's geometry already.
        let templateGeometries = null;
        // W1.8 (cars-05): phone rivals have no carEffects and cast no shadow;
        // each gets its contact blob (one geometry and material for all, the
        // player's blob program on every tier), added after the stand-in's
        // geometry sharing below so that loop never sees it.
        const addRivalBlob = this.lowPower ? rivalBlobs(this.atmosphere?.night === true) : null;

        for (let i = 0; i < count; i++) {
            const opp = this.opponents[i];

            // Car wave 4 (W4-10): palette i % 5, the bot's three-letter code on its cockpit side and its tag.
            const paletteKey = RIVAL_PALETTES[i % RIVAL_PALETTES.length];
            const code = BOT_CODES[i % BOT_CODES.length];
            // Телефон: ботовете не хвърлят сянка — 5 × 16 меша в 512 картата
            // всеки кадър бяха най-скъпият ред в състезателния режим; they get
            // carEffects' contact blob instead (rivalBlobs, W1.8).
            let rig = null;
            if (this.carTemplate) {
                try {
                    // Phones too (W4-7): LOD1 / LOD2 rigs without shadows; desktop LOD0 / 1 / 2 through the proxy.
                    rig = buildOpponentRigFromTemplate(this.carTemplate, paletteKey, {
                        lowPower: this.lowPower,
                        castShadow: !this.lowPower,
                        environment: this.scene.environment,
                        environmentRotation: this.scene.environmentRotation,
                        maxAniso: this.maxAniso,
                        rescue: isRescueTier({ renderTier: this.renderTier }),
                        code,
                    });
                } catch (error) {
                    // A livery the file cannot build (its extras validated):
                    // this rival takes the stand-in, the race still starts.
                    console.error(`Падок P26: rival livery "${paletteKey}" could not be built; the stand-in takes its place.`, error);
                    rig = null;
                }
            }
            if (rig === null) {
                rig = buildOpponentRig(FALLBACK_RIVAL_COLOURS[i % FALLBACK_RIVAL_COLOURS.length], !this.lowPower);
                if (templateGeometries === null) {
                    templateGeometries = [];
                    rig.root.traverse((object) => {
                        if (object.isMesh) {
                            templateGeometries.push(object.geometry);
                        }
                    });
                } else {
                    // buildCar е детерминиран → редът на обхождане съвпада 1:1.
                    let next = 0;
                    rig.root.traverse((object) => {
                        if (object.isMesh) {
                            object.geometry.dispose();
                            object.geometry = templateGeometries[next++];
                        }
                    });
                }
            }
            // S2: rivals built after a weather switch start with its look.
            rig.setWet(this.weather === 'wet' ? 1 : 0);
            addRivalBlob?.(rig);
            this.scene.add(rig.root);

            // Ultra 1.6: phone rivals' sparks only, and only as the rank-0 hero (visualsV2).
            const emitter = this.lowPower
                ? (this.visualsV2 ? this.particles.createEmitter(rig, { sparksOnly: true }) : null)
                : this.particles.createEmitter(rig);
            const skidWriter = this.lowPower ? null : this.skidMarks.createWriter(rig, emitter);
            const effects = this.lowPower
                ? null
                : createCarEffects(rig, {
                    night: this.atmosphere?.night === true,
                    lowPower: false,
                    quality: this.quality,
                    isPlayer: false,
                    track: this.track,
                    seed: hashString(`${this.track.slug}:${i}`),
                    emitter,
                    visualsV2: this.visualsV2,
                    renderTier: this.renderTier,
                });

            // Само презентация — автопилотът чете от същия обект единствено
            // полетата, които race.js е сложил (темпо, линия, others).
            Object.assign(opp, {
                rig,
                // D7: the car-light uniforms (#applyRivalCarLight), null until installed.
                carLight: null,
                emitter,
                skidWriter,
                effects,
                drivetrain: createDrivetrain(false),
                prevX: 0,
                prevZ: 0,
                prevHeading: 0,
                _render: {},
                // updateCarRig's input, one fixed shape (#updateOpponents
                // refills it). life: the car's life (visualsV2 only; car.js
                // owns the state it keeps, rig._dyn.lifeState).
                _dyn: {
                    gLong: 0,
                    gLat: 0,
                    brake: 0,
                    throttle: 0,
                    lockF: 0,
                    lockR: 0,
                    spin: 0,
                    kerbSide: 0,
                    rumble: 0,
                    life: this.visualsV2 ? createLife(i + 1) : null,
                },
            });
            // Lamps, ERS, haze target and wheel dust; the index seeds its grid revs.
            this.raceLife?.attachRival(opp, i);
            this.#applyRivalCarLight(opp);
        }
        this.finishModule?.syncRivalPaints(this);
        // The tags hold the rigs: set again whenever a rival's rig is replaced.
        this.#tagOpponents();
        // W4.15 Doppler: the sound reads the interpolated states every frame
        // (#updateRivalSound passes the nearest one's index).
        this.sound.setDopplerRefs(this._render, this.opponents.map((opp) => opp._render));

        this.#gridOpponents();
        this.#gridPlayer();
        this.#armLaunch();
        this.#resetPlayerRace();
        // GLB материалите се добавят след първоначалния ready/warm-up. CSM
        // трябва да ги patch-не преди първия grid кадър, иначе всяка каскада
        // се сумира като отделно слънце до следващия периодичен scan.
        // Изключение от renderer.compile е програмна грешка в кръпка, не
        // „бавна компилация" — следващият кадър би гръмнал със същото.
        void this.#warmup().catch((error) => this.#fail(error));
    }

    /**
     * ТВ реплей на последната завършена обиколка: колата повтаря кадрите,
     * камерата скача между крайпътни постове като телевизионна режисура.
     * Step 7 W2.2: it waits for the director's chunk (the result and podium
     * dialogs keep their button busy); a reset, a stopReplay or another
     * startReplay meanwhile drops it.
     *
     * @returns {Promise<boolean>} Дали има какво да се повтори
     */
    async startReplay() {
        // A failed game has no canvas left to show it on.
        if (this.failed || !this.lastLapFrames || this.lastLapFrames.length < 6) {
            return false;
        }
        const request = ++this.replayRequest;
        const director = await this.#loadTvDirector();
        if (director === null || request !== this.replayRequest || this.failed || this.disposed) {
            return false;
        }

        if (!director.start(this.lastLapFrames)) {
            return false;
        }
        this.playerSkidWriter?.end();
        director.setCamera('tv');
        director.setSpeed(1);
        this.replay = { attract: false, lapMs: this.lastLapMs };
        resetErsEstimate(this.cockpitReplayErs);
        // The wheel drops every running envelope: the replay is another run.
        this.cockpitEvents.generation++;
        // The hand goes back to the grip; the visor holds its film in replay.
        this.visor?.cancelGesture();
        // No haze and no veil in replay; only the player's lamps run (#replayFrame).
        this.raceLife?.enterReplay();
        resetCarAero(this.carRig);
        // No live yellow zone in replay: its posts go dark until the next live frame.
        this.#stowFlagPosts();
        this.ghostRig.root.visible = false;
        // ТВ картина: без halo и без двигател в ухото. Съперниците се крият —
        // записът е само на играча, а замразени в кадъра биха изглеждали
        // катастрофирали.
        for (const opp of this.opponents) {
            opp.rig.root.visible = false;
        }
        this.halo.visible = false;
        this.sound.setBroadcast(true);

        return true;
    }

    /** Изход от реплея — обратно към резултатния екран/колата. */
    stopReplay() {
        // Step 7 W2.2: a replay still waiting for its chunk (startReplay) is dropped too.
        this.replayRequest++;
        if (!this.replay) {
            return;
        }
        this.replay = null;
        this.tvDirector.stop();
        // Y was not read during the replay: one read now, so a press held
        // through it is no fresh press afterwards, and nothing is left pending.
        pollTearOffButton();
        consumeTearOff();
        this.cockpitEvents.generation++;
        // Back on the live car: a cut for the exposure too.
        this.exposureSnapPending = true;
        this.playerSkidWriter?.end();
        this.sound.setBroadcast(false);
        this.chaseCamera.setCaptureFraming(null);
        this.chaseCamera.setMode(this.cameraMode);
        this.halo.visible = this.cameraMode === 'onboard';
        // Step 7 W3a D7-7: an onboard choice that waited through the replay
        // (a lazy cockpit got ready meanwhile, and #warmCockpit cannot switch
        // during one) takes effect now; setCameraMode still waits for a
        // cockpit that is not ready. Eager: wanted is the live camera.
        if (this.cockpitLoad.wanted && this.cameraMode !== 'onboard') {
            this.setCameraMode('onboard');
        }
        for (const opp of this.opponents) {
            opp.rig.root.visible = true;
        }
        if (this.running && !this.sound.broadcasting()) {
            this.sound.start();
        }
        this.#placeCameraBehindCar();
        // Vue-то маха своя replay overlay през този callback.
        this.onReplayEnd();
    }

    /** Преоразмерява рендера към текущия размер на canvas-а. */
    resize() {
        const width = this.canvas.clientWidth || 1;
        const height = this.canvas.clientHeight || 1;

        this.renderer.setSize(width, height, false);
        this.camera.aspect = width / height;
        this.camera.updateProjectionMatrix();
        // The chase and onboard FOV is horizontal: the new aspect's vertical
        // angle now, not at the next update(), which the grid and a pause
        // never run. A TV director (replay, attract) applies its own per frame.
        if (!this.replay) {
            this.chaseCamera?.refreshFov();
        }

        this.composer?.setSize(width, height);
        this.lightweightAa?.setSize(width, height, this.renderer.getPixelRatio());
        if (this.gradePass) {
            this.gradePass.uniforms.uAspect.value = width / height;
        }
        this.#scheduleStillFrame();
    }

    /**
     * Whether nothing else will paint the canvas: a started game that is
     * stopped (paused, or held by the page's pause menu). The attract demo
     * and the running loop paint their own frames.
     *
     * @returns {boolean}
     */
    #needsStillFrame() {
        return this.started && !this.running && !this.disposed && !this.failed && this.attractId === null;
    }

    /**
     * renderer.setSize clears the WebGL drawing buffer, and a stopped game
     * has no loop to repaint it: the page's pause menu (leaving fullscreen
     * resizes the stage) would sit on an empty canvas. One frame of the
     * frozen scene, no simulation step (dt 0, like the warm-up renders),
     * coalesced across the several resizes a fullscreen change fires. A
     * hidden tab gets no animation frames; the loop is back by then.
     */
    #scheduleStillFrame() {
        if (this.stillFrameId !== null || !this.#needsStillFrame()) {
            return;
        }
        this.stillFrameId = requestAnimationFrame(() => {
            this.stillFrameId = null;
            if (!this.#needsStillFrame()) {
                return;
            }
            try {
                this.#render();
            } catch (error) {
                this.#frameFailed(error);
            }
        });
    }

    /**
     * Управление от екранните бутони.
     *
     * @param {{throttle?: number, brake?: number, steer?: number}} values
     */
    setTouchInput(values) {
        Object.assign(this.touch, values);
    }

    /**
     * „Помощ при завиване“ on or off (steerShaping.js). The page decides: the
     * buttons and the keys unless the player turned it off (LB-A54: on desktop
     * too), tilt never; a gamepad's stick writes after the shaper. The
     * automatic throttle's lifts for stepped steering go with it.
     *
     * @param {boolean} enabled
     */
    setSteerAssist(enabled) {
        this.steerAssist = enabled === true;
        this.steerShaper.reset();
        this.autoThrottlePlan = this.steerAssist ? speedPlanFor(this.track, LIFT_PLAN_PACE) : null;
    }

    /** Задава трансмисията (авто/ръчна). Вика се ПРЕДИ старта (pre-start екран). */
    setTransmission(mode) {
        this.manualTransmission = mode === 'manual';
        this.drivetrain.manual = this.manualTransmission;
    }

    /**
     * Сменя качествените настройки на живо (HUD). Частично обновяване —
     * подаваш само ключовете, които сменяш. postFx/ao пресъздават composer-а
     * (и претоплят шейдърите), shadows сменя сенчестата карта, dpr — базовата
     * резолюция; motionBlur/particles са флагове, четени по кадър. На телефон
     * composer-ът остава изключен независимо от postFx. Персистирането е
     * работа на HUD-а.
     *
     * @param {Partial<{adaptive: boolean, postFx: boolean, motionBlur: boolean,
     *                  shadows: 'low'|'high', ao: boolean, particles: number,
     *                  dpr: number}>} partial
     */
    /**
     * The RENDER_TIERS name of the tier this Game renders at now ('phone',
     * 'high', …), for the session telemetry. A getter, so the page never
     * imports renderTier.js itself: sharing a module with the lazy Game chunk
     * cost the page its own Vite manifest entry.
     *
     * @returns {string|null}
     */
    get renderTierName() {
        return RENDER_TIERS[this.renderTier?.tier] ?? null;
    }

    setQuality(partial = {}) {
        if (this.disposed) {
            return;
        }
        const previous = { ...this.quality };
        Object.assign(this.quality, partial);
        const quality = this.quality;
        const adaptiveChanged = quality.adaptive !== previous.adaptive;
        if (adaptiveChanged || quality.adaptive !== true) {
            this.autoQualityStage = 0;
            this.autoQualitySlowSeconds = 0;
            // Ръчен избор сменя цената на кадъра: заключената каденца не важи.
            Object.assign(this, createCadenceState());
            // The fresh window opens at the scale drawn now, not at 1: at the
            // floor it is judged, and the phone ladder walks on (step 7 W5.5).
            restartCadenceWindow(this);
        }
        clampAdaptiveQuality(quality, this.autoQualityStage);
        if (this.lowPower) {
            clampLowPowerQuality(quality);
        }
        // Step 7 W5.2: without its room the session stays at tier L, whatever
        // the menu or the governor asks for.
        if (this.room === null) {
            clampRoomFallbackQuality(quality);
        }
        let shadowStructureChanged = quality.shadows !== previous.shadows
            || quality.csmQuality !== previous.csmQuality;

        if (quality.shadows !== previous.shadows) {
            this.#applyShadowSize(this.sun, quality.shadows);
        }
        // Step 7, W1.9: a CSM step that kept every program (Auto stage 1,
        // csm.js 'balanced': new sizes in place) needs no warm-up.
        let csmInPlace = false;
        if (shadowStructureChanged) {
            csmInPlace = this.cascadedShadows?.setQuality(quality).relinked === false
                && quality.shadows === previous.shadows;
            shadowStructureChanged = !csmInPlace;
        }
        if (quality.dpr !== previous.dpr) {
            this.baseDpr = clamp(quality.dpr, 0.5, 3);
            quality.dpr = this.baseDpr;
            // Друг пикселен бюджет — преценката за каденцата е правена на стария.
            Object.assign(this, createCadenceState());
            restartCadenceWindow(this);
            this.#applyRenderScale();
        }
        if (quality.particles !== previous.particles) {
            this.particles.setDensity(quality.particles);
        }
        const composerChanged = quality.postFx !== previous.postFx || quality.ao !== previous.ao;
        if (composerChanged) {
            this.#disposeComposer();
            this.#setupComposer();
            this.resize();
            if (this.lightNature) {
                this.atmosphere?.refreshSky();
            }
        }
        const tier = resolveRenderTier({
            lowPower: this.lowPower,
            quality,
            autoStage: this.autoQualityStage,
            csmBuilt: Boolean(this.cascadedShadows),
        });
        if (csmInPlace && this.renderTier) {
            this.renderTier = { ...this.renderTier, csm: tier.csm };
        }
        const tierChanged = !sameRenderTier(tier, this.renderTier);
        this.renderTier = tier;
        // The volume clouds of High and Ultra come or go with the tier.
        void this.room?.syncClouds(this);
        // W3a FOL (LD-A3 step 3): tier R draws the foliage guard at its own rescue level, also after a drop to R
        // mid-session; leaving R draws the band again. Instance counts only, nothing recompiles.
        if (this.trackGroup && setRescueFoliage(this.trackGroup, tier.tier === 'R') > 0) {
            this.cascadedShadows?.invalidate();
        }
        // Leaving rescue builds the visor overlay; the warm-up below links it.
        this.#ensureVisorOverlay();
        if ((tierChanged || quality.dpr !== previous.dpr) && !this.started && !this.lowPower) {
            // Step 7 H3: the scale it opened with (a stored jump, the demo's
            // own) was measured on the old preset: the decision opens again.
            // Before the asphalt below, which reads the canvas's width.
            this.qualityMemory.seedJump(this);
            this.#applyRenderScale();
        }
        // Before the warm-up: its compile builds the cockpit's new variant too.
        // After the tier: the cockpit's U2 shadow defines follow it.
        const cockpitShadingChanged = this.#applyCockpitShading();
        const shadowTierChanged = this.#applyShadowTier();
        // Ultra U2 (U-RIG): R swaps today's spark pool back in; M/H/U the sparks' rigid alpha; H/U micro-bursts.
        this.particles.setTier(tier);
        this.wetStreaks?.setTier(tier);
        // The road re-patches for its tier (true only when a program's GLSL
        // changed; entering rescue also shows the unlit grid mesh).
        const surfaceChanged = this.surfaceController?.setTier(tier.surface) === true;
        this.skidMarks?.setTier(tier.surface);
        // W3a STR (LD-A3 step 3): tier R draws the street fences' rail only, also after a drop to R
        // mid-session; leaving R brings their mesh back. A texture swap: nothing recompiles.
        if (this.trackGroup && setRescueStructures(this.trackGroup, tier.tier === 'R') > 0) {
            this.cascadedShadows?.invalidate();
        }
        // After setTier: the run-off takes the maps only where its patch runs.
        const asphaltChanged = this.#syncAsphaltTextures();
        const carRescueChanged = this.#applyCarRescue();
        if (composerChanged || shadowStructureChanged || cockpitShadingChanged || tierChanged
            || surfaceChanged || asphaltChanged || carRescueChanged || shadowTierChanged) {
            void this.#warmup().catch((error) => this.#fail(error));
        }
    }

    /**
     * Car materials for the render tier (car wave 4, W4-6): stock
     * vertex-colour materials on the rescue tier R, which links no custom car
     * shader; the P26 paint elsewhere. The suspension links follow on their
     * own (rig.uprightsSteer).
     *
     * @returns {boolean} Whether a material changed (warm up then)
     */
    #applyCarRescue() {
        const rescue = isRescueTier({ renderTier: this.renderTier });
        let changed = this.carRig.setRescue?.(rescue) === true;
        for (const opp of this.opponents) {
            changed = opp.rig?.setRescue?.(rescue) === true || changed;
        }
        return changed;
    }

    /**
     * U2 cockpit and car shadows (U-SHADOW) for the render tier: the halo set
     * from the car's descriptors (11 pieces per pixel, 6 on Gouraud and phones),
     * the shade probe (desktop tiers), the phone's sun map for the cockpit tap,
     * the forward sun box (S5) and the car-light patch (behind visualsV2).
     * Nothing on the rescue tier R. Construction, carReady and setQuality only.
     *
     * @returns {boolean} Whether a program changed (warm up then)
     */
    #applyShadowTier() {
        const tier = this.renderTier?.tier ?? 'R';
        const rescue = tier === 'R';
        const phone = tier === 'P';
        const rig = this.cockpitLightRig;
        const module = this.shadowModule;
        if (!module) {
            // Leaving the rescue tier mid-session: load it, then this runs again and warms up.
            if (this.#shadowModuleWanted()) {
                void this.#loadShadowModule(true);
            }
            return false;
        }
        this.#applyTunnelLit(TUNNEL_LIT_WANTED);
        const descriptors = this.carRig.descriptors ?? null;
        const detail = this.renderTier?.cockpitLow ? 'low' : 'full';
        if (rescue || (phone && !this.visualsV2)) {
            this.haloSet = null;
            this.haloSetKey = null;
        } else if (this.haloSetKey?.descriptors !== descriptors || this.haloSetKey?.detail !== detail) {
            const source = module.haloSourceFor(descriptors);
            this.haloSet = module.createHaloOccluderSet({ ...source, detail });
            this.haloSetKey = { descriptors, detail };
            rig.designEye = source.eye;
            this.shadeProbe?.setEye(source.eye);
        }
        rig.halo = this.haloSet;
        rig.carBounds = descriptors?.bounds ?? null;
        // The probe: desktop tiers, while the cockpit or the flag's veils read it.
        const wantProbe = !rescue && !phone && (this.cockpitAllowed || this.visualsV2);
        if (wantProbe && !this.shadeProbe) {
            this.shadeProbe = module.createShadeProbe({
                renderer: this.renderer,
                track: this.track,
                eye: rig.designEye ?? undefined,
                carBox: rig.carBounds,
            });
            // Its guard: flicker-safe (the page's setting, else reduced motion),
            // with or without visualsV2 (#applyFlickerSafe, G17; LD-3 (a)).
            this.shadeProbe?.setFlickerSafe(this.flickerSafe);
        } else if (!wantProbe && this.shadeProbe) {
            this.shadeProbe.dispose();
            this.shadeProbe = null;
        }
        this.shadeProbe?.setCarBox(rig.carBounds);
        rig.shadeProbe = this.shadeProbe;
        rig.shadowLight = phone && this.visualsV2 ? this.sun : null;
        this.sunBoxAhead = this.visualsV2 && (phone || tier === 'L');
        const lightChanged = this.#applyCarLight(!rescue && this.visualsV2);
        return this.finishModule.syncPlayerFinish(this, !rescue && this.visualsV2) || lightChanged;
    }

    /** Whether this session can use the U2 shadow module (desktop, or a phone with the flag). */
    #shadowModuleWanted() {
        return this.renderTier?.tier !== 'R' && (!this.lowPower || this.visualsV2);
    }

    /**
     * Loads cockpitShadeProbe.js once (its own chunk) and brings the cockpit
     * and the car to the tier. Mid-session (`warm`), a changed program warms up.
     *
     * @param {boolean} warm
     * @returns {Promise<void>}
     */
    #loadShadowModule(warm) {
        // Step 7 W2.1: and after the cockpit chunk (cockpitReady never rejects):
        // createCarLightUniforms shares the cockpit's uniforms.
        this.shadowModuleLoad ??= Promise.all([import('./cockpitShadeProbe.js'), import('./carFinish.js'), this.cockpitReady]).then(async ([module, finish]) => {
            await this.#landing();
            if (this.disposed) {
                return;
            }
            this.shadowModule = module;
            this.finishModule = finish;
            this.carLightUniforms = module.createCarLightUniforms({ cockpit: this.cockpit?.materials?.uniforms ?? null });
            // ready waits on this and never rejects for it: a throw while bringing the cockpit and
            // the car to the tier keeps whatever had been applied by then (a warm-up compiles it).
            let changed = true;
            try {
                const shadingChanged = this.#applyCockpitShading();
                changed = this.#applyShadowTier() || shadingChanged;
            } catch (error) {
                console.warn('Shadow module failed to apply; continuing without the rest of it.', error);
            }
            if (warm && changed) {
                void this.#warmup().catch((error) => this.#fail(error));
            }
        }, () => {
            // No module (a failed chunk load): the pre-wave look stays.
            this.shadowModuleLoad = null;
        });
        return this.shadowModuleLoad;
    }

    /**
     * The car-light patch (U-SHADOW S0 + S7.3 + P0) on the player's paint and
     * wheels, after carEffects' dirt and raceLife's marbles (their patches go
     * on first). Behind visualsV2 (chase-visible), never on the rescue tier.
     *
     * @param {boolean} enabled
     * @returns {boolean} Whether a program changed
     */
    #applyCarLight(enabled) {
        const wanted = enabled && this.carEffects
            ? [...(this.carRig.paintMaterials ?? []), ...(this.carRig.wheelMaterials ?? [])]
            : [];
        let changed = false;
        for (const material of this.carLightPatched) {
            if (!wanted.includes(material) && removePatch(material, this.shadowModule.CAR_LIGHT_PATCH)) {
                changed = true;
            }
        }
        const module = this.shadowModule;
        for (const material of wanted) {
            if (!hasPatch(material, module.CAR_LIGHT_PATCH)) {
                module.installCarLightPatch(material, this.carLightUniforms, { lowPower: this.lowPower, halo: true });
                changed = true;
            }
        }
        this.carLightPatched = wanted;
        this.cockpitLightRig.carLight = wanted.length > 0 ? this.carLightUniforms : null;
        for (const opp of this.opponents) {
            changed = this.#applyRivalCarLight(opp) || changed;
        }
        return changed;
    }

    /**
     * D7: a rival's paint and tyres take the car-light patch without the halo,
     * with its own uniforms (k from its own lap metres), as the player's paint
     * and tyres do with it: every rival compiles the same programs, apart from
     * the player's. Installed after dirt and marbles, as on the player; only
     * while the tunnel is lit (D5: behind visualsV2, never on the rescue
     * tier): before that a rival's k is 1 and the patch an identity, so no
     * patch and no per-frame update (#updateOpponents skips carLight null).
     *
     * @param {object} opp
     * @returns {boolean} Whether a program changed
     */
    #applyRivalCarLight(opp) {
        const module = this.shadowModule;
        if (!module) {
            return false;
        }
        const paints = opp.rig ? [...opp.rig.paintMaterials, ...opp.rig.wheelMaterials] : [];
        let changed = false;
        if (this.tunnelLit && paints.length > 0) {
            opp.carLight ??= module.createCarLightUniforms({ cockpit: null });
            for (const material of paints) {
                if (!hasPatch(material, module.CAR_LIGHT_PATCH)) {
                    module.installCarLightPatch(material, opp.carLight, { lowPower: this.lowPower, halo: false });
                    changed = true;
                }
            }
        } else {
            for (const material of paints) {
                changed = removePatch(material, module.CAR_LIGHT_PATCH) || changed;
            }
            opp.carLight = null;
        }
        return changed;
    }

    /**
     * D5 (P0): the tunnel lit physically dark, one switch for every consumer:
     * road and walls (one shared uTunnelOn; phones also gate the direct sun,
     * their tunnel casts no shadow and has no lamps), skid marks, the metered
     * and scripted exposure, the cockpit key and ambient, and the car light
     * (k at each car: carLightFrame, #stepShadows / #updateOpponents).
     * Behind visualsV2, never on R. Uniform writes only: no program changes.
     *
     * @param {boolean} on
     */
    #applyTunnelLit(on) {
        this.tunnelLit = on === true && this.visualsV2 && this.renderTier?.tier !== 'R';
        this.surfaceController?.setTunnelLighting({ ...TUNNEL_LIGHT, on: this.tunnelLit, direct: this.lowPower });
        this.skidMarks?.setTunnelLit(this.tunnelLit);
        this.atmosphere?.setTunnelLit(this.tunnelLit);
        this.cockpitLightRig.tunnelLit = this.tunnelLit;
        const frame = (this.carLightFrame ??= this.shadowModule.createCarLightFrame());
        frame.lit = this.tunnelLit;
        frame.phone = this.lowPower;
        frame.tunnel = this.circuit.tunnel ?? null;
        frame.trackLength = this.track.length;
        frame.flood = nightFlood(this.circuit, this.visualsV2 && !this.rescueBuilt).car;
    }

    /**
     * U2 shadows, once per live, launch or replay frame (never the warm-up or
     * a photo): the road's cloud at the car for the cockpit key and the car's
     * direct light (S0), the car-light scalars, and the shade probe's step
     * (its passes run in #render, after the frame). Allocation-free.
     *
     * @param {number} dt
     * @param {number} speed m/s of the car the camera follows
     */
    #stepShadows(dt, speed) {
        const car = this.carRig.root.position;
        const cloudK = this.surfaceController ? this.surfaceController.cloudShadowAt(car.x, car.z) : 1;
        this.cockpitLightRig.cloudK = cloudK;
        if (this.cockpitLightRig.carLight !== null) {
            // D5: the IBL openness at the followed car (1 until tunnelLit; a phone's direct
            // light goes with it). The numbers go in through the frame, never as arguments.
            const frame = this.carLightFrame;
            frame.night = this.cockpitLightRig.night;
            frame.cloudK = cloudK;
            frame.distanceM = this.carLightDistance[0];
            frame.sceneEnv = this.scene.environmentIntensity;
            frame.sunSpec = this.surfaceLighting.sunSpecular;
            this.shadowModule.updateCarLightFrame(this.carLightUniforms, this.halo.visible === true, frame);
        }
        this.finishModule?.stepPlayerFinish(this);
        // The probe runs only while someone reads it: the cockpit, or (flag)
        // the chase and TV veils' lens texel while U-POST's lens is active
        // (the room's updateLens ran this frame; without U-POST's rows _lens is absent).
        // Off-frame suns in chase then cost nothing. Going idle restarts it:
        // its state reads lit (not ready) until it has run again, so the frame
        // that comes back to it (bound before this step) shows no stale shade.
        const lensActive = this.visualsV2 && this._lens?.active === true;
        const probeWanted = this.shadeProbe !== null && (this.halo.visible === true || lensActive);
        if (probeWanted) {
            const ctx = this.shadeProbeCtx;
            ctx.speed = speed;
            ctx.cut = this.chaseCamera.cut + this.tvDirector.cutSerial;
            this.shadeProbe.step(dt, ctx);
        } else if (!this.shadeProbeIdle) {
            this.shadeProbe?.invalidate();
        }
        this.shadeProbeIdle = !probeWanted;
    }

    /**
     * The shade probe's passes (U-SHADOW S3), after the frame so its shadow
     * maps and matrices are this frame's; they run only after #stepShadows,
     * so the warm-up, still frames and photos never move its filters.
     */
    #renderShadeProbe() {
        const ctx = this.shadeProbeCtx;
        ctx.camera = this.camera;
        ctx.carBodyMatrix = this.carRig.body.matrixWorld;
        ctx.sunDir = this.sunDir;
        const csm = this.cascadedShadows;
        if (csm?.active) {
            ctx.shadowLights = csm.lights;
            ctx.shadowLight = null;
        } else {
            ctx.shadowLights = null;
            ctx.shadowLight = this.sun.castShadow ? this.sun : null;
        }
        this.shadeProbe.render(ctx);
    }

    /**
     * Step 7 W2.1: builds the cockpit from its lazy chunk (cockpitChunk.js)
     * as the constructor built it before the split, in the same order: the
     * cockpit into the halo group and the wheel pivot the camera, the TV
     * director and the grade were handed at construction, its light rig and
     * shading tier, the visor with its tear-off gesture, its overlay and what
     * the page set while the chunk loaded (the visor effects, the tint, the
     * rain: their setters found no visor), the grade's visor feed and last
     * the coverage mask over every layer the halo now holds (#setupComposer
     * ran before there was a cockpit). Before the warm-up and the shadow
     * module's landing (both wait for cockpitReady), so every cockpit program
     * links behind the loading screen.
     *
     * @param {{createCockpit: Function, createVisor: Function, createVisorOverlay: Function, rasterizeWater: Function}} module
     *        The cockpit chunk's exports
     */
    #attachCockpit(module) {
        // A constructor that threw after the fetch started left a half-built
        // Game that nobody holds; one torn down or failed while the chunk
        // loaded (the page drops it) needs no cockpit either.
        if (!this.constructed || this.disposed || this.failed) {
            return;
        }
        this.cockpitModule = module;
        this.cockpit = module.createCockpit({
            lowPower: this.lowPower,
            panelTier: this.cockpitPanelTier,
            group: this.halo,
            steeringWheel: this.steeringWheel,
            ...(this.rescueBuilt ? { tearOffFactory: null } : {}),
            // Step 7 W3a D7-7: built after the shadow module (lazy, a retry), the cockpit adopts the
            // uniforms the car's paint already reads (cockpitLighting withSharedUniforms); null when eager.
            sharedUniforms: this.carLightUniforms ?? null,
        });
        this.cockpit.setLightRig(this.cockpitLightRig);
        this.#applyCockpitShading();
        this.visor = !this.rescueBuilt
            ? module.createVisor({ track: this.track, circuit: this.circuit, lowPower: this.lowPower, planSpeeds: speedPlanFor(this.track, 1) })
            : null;
        if (this.visor) {
            this.cockpit.setTearOff(this.visor.output.gesture);
            this.#ensureVisorOverlay();
            this.visor.setEnabled(this.visorEffects);
            this.visor.setTint(this.visorTint);
            this.visor.setRain(this.weather === 'wet' ? 1 : 0);
        }
        this._gradeView.visor = this.visor?.output ?? null;
        this._gradeView.rasterizeWater = module.rasterizeWater;
        this.#applyCoverageMask();
    }

    /**
     * Step 7 W2.1: the cockpit chunk did not load (a deploy replaced the
     * hashed files under an open tab, a dropped request) or did not build.
     * The game goes on as for a player without the flag: cockpitAllowed
     * false refuses the onboard camera, C, T and the replay's onboard shot; a
     * camera the page already set to onboard goes back to chase (the page's
     * settings follow it through the telemetry's cameraMode); the halo is an
     * empty, hidden group under the camera again. Whatever was built is
     * released: a build that threw part-way left its pieces in the halo.
     * What the constructor built for an allowed player stays, unused: the
     * grade's onboard programs and the car's onboard views. `ready` and the
     * warm-up wait on it.
     *
     * @param {unknown} error
     */
    #dropCockpit(error) {
        this.cockpitAllowed = false;
        // A half-built Game (see #attachCockpit) or one torn down meanwhile.
        if (!this.constructed || this.disposed) {
            return;
        }
        console.warn('The cockpit failed to load; continuing with the chase camera.', error);
        if (this.cameraMode === 'onboard') {
            this.setCameraMode('chase');
        }
        this.visorOverlay?.dispose();
        this.visorOverlay = null;
        this.visor = null;
        this.cockpit?.dispose();
        this.cockpit = null;
        this.cockpitModule = null;
        this.steeringWheel = null;
        this._gradeView.visor = null;
        this._gradeView.rasterizeWater = null;
        this.halo.clear();
        this.halo.name = '';
        this.halo.visible = false;
        if (this.halo.parent !== this.camera) {
            this.camera.add(this.halo);
        }
    }

    /**
     * Step 7 W3a D7-7: fetches the cockpit chunk: the eager constructor, the
     * lazy prefetch, a request for onboard, the one retry. The retry asks for
     * the same chunk under a new URL, because the browser keeps a failed
     * import() for the page's life. Never rejects.
     *
     * @returns {Promise<void>}
     */
    #fetchCockpit() {
        const load = this.cockpitLoad;
        load.stage = COCKPIT_FETCHING;
        const retry = load.failures > 0 ? cockpitRetrySpecifier(String(importCockpitChunk), load.failures) : null;
        return (retry ? import(/* @vite-ignore */ new URL(retry, import.meta.url).href) : importCockpitChunk())
            .then(async (module) => {
                await this.#landing();
                this.#cockpitLanded(module);
            }, async (error) => {
                await this.built;
                this.#cockpitFailed(error);
            })
            .catch((error) => this.#dropCockpit(error));
    }

    /**
     * The chunk landed. The eager first fetch builds at once, before the
     * warm-up (W2.1); any other build waits until it is due (#buildCockpit).
     *
     * @param {object} module The chunk's exports
     */
    #cockpitLanded(module) {
        if (cockpitLanded(this.cockpitLoad, module)) {
            this.#attachCockpit(module);
            this.cockpitLoad.stage = COCKPIT_READY;
        } else {
            this.#buildCockpit();
        }
    }

    /**
     * A fetch failed: chase goes on and the onboard choice stands. One
     * standing now (an eager start the page had set to onboard, a switch
     * that waited) retries at once, else the next request does. The last
     * fetch allowed failing ends the cockpit (#dropCockpit).
     *
     * @param {unknown} error
     */
    #cockpitFailed(error) {
        const load = this.cockpitLoad;
        // The last fetch, or a Game torn down or half-built (see #attachCockpit) meanwhile.
        if (cockpitFetchFailed(load) || !this.constructed || this.disposed) {
            this.#dropCockpit(error);
            return;
        }
        console.warn('The cockpit failed to load; chase until it is tried again.', error);
        if (this.cameraMode === 'onboard') {
            this.setCameraMode('chase');
            load.wanted = true;
        }
        if (load.wanted) {
            void this.#fetchCockpit();
        }
    }

    /**
     * Builds a fetched cockpit, hidden, once it is due: at a calm moment or
     * on the player's request (cockpitBuildDue). The build is one long
     * main-thread task, kept off the lap. Then its programs compile.
     */
    #buildCockpit() {
        whenIdle(() => {
            const load = this.cockpitLoad;
            if (!this.constructed || this.disposed || this.failed || load.stage !== COCKPIT_FETCHED) {
                return;
            }
            if (!cockpitBuildDue(load, this.#cockpitCalm())) {
                this.#buildCockpit();
                return;
            }
            load.stage = COCKPIT_BUILT;
            try {
                this.#attachCockpit(load.module);
            } catch (error) {
                this.#dropCockpit(error);
                return;
            }
            void this.#warmCockpit().catch((error) => this.#dropCockpit(error));
        });
    }

    /** Nothing is timed or racing: the moments a build cannot cost a lap (stopped, paused, a replay, the grid, a solo out-lap). */
    #cockpitCalm() {
        return !this.running || this.replay !== null || this.launch !== null || (!this.race && this.sim.phase !== 'flying');
    }

    /**
     * The built cockpit's programs, compiled for the live scene and the
     * target it is drawn into while it stays hidden (no synchronous link at
     * the switch). Step 7 W3a CKP-2 (LD-A31): then its first draw is due
     * (#uploadCockpit), and the onboard view asked for meanwhile, live or in
     * the replay, waits for it (#showCockpit).
     */
    async #warmCockpit() {
        await this.#awaitPrograms(this.#compileScene(this.camera));
        if (this.disposed || !this.cockpit) {
            return;
        }
        this.cockpitLoad.stage = COCKPIT_COMPILED;
        this.#showCockpit();
    }

    /**
     * The onboard view asked for meanwhile, live or in the replay: it shows
     * once the cockpit is ready, and waits until then (#cockpitWaits; asked
     * for on a frame that is not calm, a compiled cockpit is taken as it is).
     */
    #showCockpit() {
        if (this.cockpitLoad.wanted) {
            this.setCameraMode('onboard');
        }
        if (this.replay && this.cockpitLoad.replay === 'onboard') {
            this.setReplayCamera('onboard');
        }
    }

    /**
     * Step 7 W3a CKP-2 (LD-A31): the compiled cockpit's first draw, from
     * #render before the frame's own draw, on the first calm frame (the
     * build's own moments, cockpitUploadDue): the scene once with the halo
     * shown, into the target #compileScene compiles for, so the cockpit's
     * textures and buffers upload here, not on its first onboard frame (W2's
     * #warmup draws an eager cockpit for the same reason). The halo is hidden
     * again before the frame's own draw, and #render's next lines hide the
     * visor overlay. Ready after it (set first: a draw that throws is not
     * repeated on every frame), or once a standing onboard choice takes it on
     * a frame that is not calm; the view asked for shows from the next frame
     * (a task after this one, so this frame stays as it was drawn).
     */
    #uploadCockpit() {
        const load = this.cockpitLoad;
        if (cockpitUploadDue(load, this.#cockpitCalm())) {
            load.stage = COCKPIT_READY;
            const previousTarget = this.renderer.getRenderTarget();
            const target = this.composerTarget
                ?? (this.lightweightAa ? new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }) : null);
            const shown = this.halo.visible;
            this.halo.visible = true;
            try {
                this.#updateCockpit(0);
                this.#updateVisorOverlay();
                this.renderer.setRenderTarget(target);
                this.renderer.render(this.scene, this.camera);
            } finally {
                this.halo.visible = shown;
                this.renderer.setRenderTarget(previousTarget);
                if (target !== null && target !== this.composerTarget) {
                    target.dispose();
                }
            }
        }
        if (load.stage === COCKPIT_READY) {
            setTimeout(() => this.disposed || this.#showCockpit());
        }
    }

    /**
     * Whether the onboard view waits for the lazy (or retried) cockpit; the
     * request fetches the chunk when nothing is in flight.
     *
     * @returns {boolean}
     */
    #cockpitWaits() {
        const load = this.cockpitLoad;
        if (!cockpitWaits(load, this.#cockpitCalm())) {
            return false;
        }
        if (cockpitFetchDue(load)) {
            void this.#fetchCockpit();
        }
        return true;
    }

    /**
     * The cockpit's shading tier follows the quality it is drawn at, not only
     * the device: once Auto steps down (or the player picks Low) the desktop
     * per-pixel lobes cost more GPU time than the rest of the cockpit, on the
     * very path meant to save it. Phones are always on the Gouraud tier.
     *
     * @returns {boolean} Whether the tier changed (its programs need compiling)
     */
    #applyCockpitShading() {
        if (!this.cockpit) {
            return false;
        }
        // Stage 2 drops the composer; stage 1 keeps every program (W1.9).
        const low = this.lowPower || this.quality.postFx === false;
        // U-SHADOW: the render tier picks the cockpit's shadow features; the
        // rescue tier R and a phone without visualsV2 compile today's programs.
        return this.cockpit.setLowShading({
            low,
            tier: this.renderTier?.tier ?? null,
            visualsV2: this.visualsV2,
            glsl: this.shadowModule?.COCKPIT_SHADOW_GLSL ?? null,
        });
    }

    /** Сух/мокър визуален режим без промяна на детерминираната физика. */
    setWeather(mode) {
        const wet = mode === 'wet';
        this.weather = wet ? 'wet' : 'dry';
        this.surfaceController?.setWet(wet ? 1 : 0);
        this.particles?.setWet(wet);
        this.skidMarks?.setWet(wet);
        this.sound?.setRain?.(wet ? 0.75 : 0);
        // S2: wet paint and tyres (the intermediate compound) on the player and the rivals.
        const carWet = wet ? 1 : 0;
        this.carRig?.setWet(carWet);
        for (const opp of this.opponents ?? []) {
            opp.rig?.setWet?.(carWet);
        }
        // Living cockpit, wet (plan v2 row 13): the rain lamps, the spray
        // veil, the mist and the plumes (raceLife → raceWear, visualsV2
        // only), and the rain on the helmet visor (beads, trails, mist).
        // Drying clears the veil and its fog at once (raceWear.setWet(false)).
        this.raceLife?.setWet(wet);
        this.visor?.setRain(wet ? 1 : 0);
        this.#applyCarShots();
        // U-ATMOS: the sky and the light follow the weather (visualsV2).
        this.#applyWeatherSky(wet);
    }

    /** Скорост на активния ТВ реплей. */
    setReplaySpeed(speed) {
        this.tvDirector?.setSpeed(speed);
    }

    /** Камера на активния реплей: телевизионна, chase или бордова. */
    setReplayCamera(mode) {
        if (mode === 'onboard' && !this.cockpitAllowed) {
            return;
        }
        // Step 7 W3a D7-7: onboard waits for the lazy cockpit, then shows (#warmCockpit).
        this.cockpitLoad.replay = mode;
        if (mode === 'onboard' && this.#cockpitWaits()) {
            return;
        }
        this.tvDirector?.setCamera(mode);
        // W3a O3: the switch to the TV camera is a cut (the director's cutSerial);
        // under the toggle its snap waits out the photosensitivity hold.
        if (mode === 'tv' && this.flickerSafe === true) {
            this.exposureSnapRetry = true;
        }
    }

    /**
     * The chase's capture framing (CAMERA): 'story' puts the chase on
     * CAPTURE_CHASE, 'feed' and anything else is the live chase; a change in
     * chase is a cut. Callers set it only while the chase is the replay
     * camera. One chase serves live play and replays and keeps a framing until
     * told null, so Game drops it on replay exit, a start and a restart: a
     * dialog closed mid-recording never leaves it on live play.
     *
     * @param {'story'|'feed'|null} mode
     */
    setCaptureFraming(mode) {
        this.chaseCamera.setCaptureFraming(mode);
    }

    /** Търсене по относителното време на реплея (0..1). */
    setReplayTime(fraction) {
        this.playerSkidWriter?.end();
        this.tvDirector?.seek(fraction);
        // W3a O3: a seek is a cut; under the toggle its snap waits out the hold.
        if (this.flickerSafe === true) {
            this.exposureSnapRetry = true;
        }
    }

    seekReplay(fraction) {
        this.setReplayTime(fraction);
    }

    /**
     * Снимка на текущия кадър; с burnIn — с долната лента на клипа (W4.9).
     * The frame is drawn and copied in one task (a WebGL canvas without
     * preserveDrawingBuffer holds it only there), so with a burn-in the
     * painter's chunk is loaded first.
     *
     * @param {{burnIn?: {name: string|null, sectors: Array<{ms: number|null, state: string}>}|null}} [options]
     * @returns {Promise<Blob|null>}
     */
    capturePhoto({ burnIn = null } = {}) {
        // Not before the warm-up: a half-built Game has nothing to draw, and a frame would link every program at once.
        if (this.disposed || this.failed || !this.warmedUp || !this.canvas?.toBlob) {
            return Promise.resolve(null);
        }
        const painter = burnIn
            ? this.#clipRecorder().then(({ photoBlob }) => photoBlob, () => null)
            : Promise.resolve(null);
        return painter.then((photoBlob) => {
            if (this.disposed || this.failed) {
                return null;
            }
            try {
                this.#render();
            } catch (error) {
                this.#fail(error);
                return null;
            }
            if (photoBlob) {
                return photoBlob(this.canvas, { ...burnIn, clock: () => this.#clipClock() });
            }
            return new Promise((resolve) => {
                this.canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.94);
            });
        }).catch(() => null);
    }

    /**
     * The parc-fermé still for the share cards (W4.11): the replay's car in
     * the director's pose, drawn by the existing pipeline and copied in one
     * task (no preserveDrawingBuffer), then the camera put back and the view
     * drawn again, so the screen never shows the pose. The canvas's centre
     * crop at the asked shape, scaled to the asked size; the pose takes the
     * crop's width, or the canvas's when that is narrower (a portrait phone),
     * so the car keeps its framing. No render target: in three 0.180 one
     * changes the output defines, so new programs. No speed streaks. Without
     * a replay it is the car that stands on the screen, once the run is over:
     * the share cards ask under the result. Null before that, for a crop
     * under HERO_MIN_WIDTH, in an onboard view (its cockpit, visor and grade
     * are the eye's), without a director (the stand-in has no pose) and on
     * any failure: the card then draws the track's outline.
     *
     * @param {{width: number, height: number}} size
     * @returns {Promise<ImageBitmap|null>}
     */
    async captureParcFerme({ width, height }) {
        const camera = this.camera;
        const canvas = this.canvas;
        const position = camera.position.clone();
        const quaternion = camera.quaternion.clone();
        const fov = camera.fov;
        const streaks = this.gradePass?.uniforms.uSpeed ?? {};
        const speed = streaks.value;
        const { clip } = this;
        const scale = Math.min(canvas.width / width, canvas.height / height);
        if (
            this.disposed ||
            this.failed ||
            this.halo.visible ||
            !(this.replay || this.#isRunOver()) ||
            width * scale < HERO_MIN_WIDTH ||
            typeof createImageBitmap !== 'function' ||
            !this.tvDirector?.parcFermePose?.(camera, Math.min(width / height, camera.aspect))
        ) {
            return null;
        }
        let picture = null;
        streaks.value = 0;
        this.clip = null;
        try {
            this.#render();
            picture = createImageBitmap(
                canvas,
                (canvas.width - width * scale) / 2,
                (canvas.height - height * scale) / 2,
                width * scale,
                height * scale,
                { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' }
            );
        } catch (error) {
            this.#fail(error);
        }
        camera.position.copy(position);
        camera.quaternion.copy(quaternion);
        camera.fov = fov;
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld();
        streaks.value = speed;
        this.clip = clip;
        if (!this.failed) {
            try {
                this.#render();
            } catch (error) {
                this.#fail(error);
            }
        }
        return picture?.catch(() => null) ?? null;
    }

    /**
     * Клип от canvas-а (W4.8): MP4 или WebM, със звука и, с burnIn, с долната
     * лента (името, времето, секторите, „Падок.“, padok.bg/game); null в
     * браузър без MediaRecorder/captureStream. The admin capture pins the
     * resolution, so its burn-in keeps the format's whole frame. A page's
     * first clip warms its encoder up first: null too when the player leaves
     * the replay or the game, or the graphics context is lost, meanwhile.
     *
     * @param {number} [seconds]
     * @param {{burnIn?: {name: string|null, sectors: Array<{ms: number|null, state: string}>, fullSize?: boolean}|null}} [options]
     * @returns {Promise<Blob|null>}
     */
    recordClip(seconds = 12, { burnIn = null } = {}) {
        const { replay } = this;
        return this.#clipRecorder().then(async ({ recordClip }) => {
            const audio = this.sound.tapStream?.() ?? null;
            try {
                return await recordClip(this.canvas, seconds, audio, burnIn ? {
                    ...burnIn,
                    fullSize: burnIn.fullSize ?? this.resolutionPinned === true,
                    clock: () => this.#clipClock(),
                    onFrame: (paint) => {
                        this.clip = paint && { paint };
                    },
                } : null, () => this.disposed || this.failed || this.replay !== replay);
            } finally {
                if (audio) {
                    this.sound.releaseTap?.();
                }
            }
        }).catch(() => null);
    }

    /** clipRecorder.js, the lazy chunk of clips and burn-in photos: one import site, one manifest entry. */
    #clipRecorder() {
        return import('./clipRecorder.js');
    }

    /**
     * The burn-in's lap clock: the replay's place on the lap it replays, scaled
     * to that lap's official time; null outside a replay (the burn-in then
     * prints no time). The replay loops, so a clip that films the car over the
     * line holds the official time from there to its end, all three sectors
     * passed, also when the player leaves the replay meanwhile. In a capture's
     * chase the strip hangs at the top: the car drives through its low place.
     *
     * @returns {{lapMs: number, sector: number, top: boolean}|null}
     */
    #clipClock() {
        const held = this.clip?.lapMs;
        const lapMs = held ?? this.replay?.lapMs;
        if (!(held || this.tvDirector?.active) || !(lapMs > 0)) {
            return null;
        }
        const at = held ? 1 : this.tvDirector.progress();
        return {
            lapMs: at * lapMs,
            sector: at < 1 ? 0 : 3,
            top: this.chaseCamera.framed && this.#exposureView() === 'chase',
        };
    }

    /** Данните от последната завършена обиколка за резултатния анализ. */
    getLapAnalysis() {
        return this.lastLapAnalysis;
    }

    /**
     * Chase ↔ бордова (halo) камера. Без ефект по време на ТВ реплей.
     *
     * @param {'chase'|'onboard'} mode
     */
    setCameraMode(mode) {
        if (this.replay || (mode !== 'chase' && mode !== 'onboard')) {
            return;
        }
        // Step 7 W3a D7-7: the choice; a lazy cockpit that is not ready yet
        // keeps chase until it is, then shows (#warmCockpit).
        this.cockpitLoad.wanted = mode === 'onboard';
        if (mode === 'onboard' && !this.cockpitAllowed) {
            return;
        }
        if (mode === this.cameraMode || (mode === 'onboard' && this.#cockpitWaits())) {
            return;
        }
        this.cameraMode = mode;
        this.chaseCamera.setMode(mode);
        // The start-light countdown renders a parked car without a camera
        // update. Place the eye immediately when selecting the cockpit there.
        this.chaseCamera.snap(this.sim.state, this.sim.surface);
        this.halo.visible = mode === 'onboard';
    }

    /**
     * The onboard style (HUD cards, the quick bar, V): 'broadcast' („Като по
     * телевизията“) or 'pilot' („Като пилот“); null (or garbage) follows this
     * device's default (onboardStyle.js defaultOnboardStyle: phones and
     * prefers-reduced-motion get the pilot view). The halo and FOV overrides
     * stay on top of it; the camera ignores a repeat, so re-sending the same
     * style is not a cut. Works before the start and in replays.
     *
     * @param {'broadcast'|'pilot'|null} style
     */
    setOnboardStyle(style) {
        this.onboardStyleSetting = isOnboardStyle(style) ? style : null;
        this.#applyOnboardStyle();
    }

    /**
     * @returns {'broadcast'|'pilot'} The style in effect (the setting, else this device's default)
     */
    getOnboardStyle() {
        return this.onboardStyle;
    }

    /** Resolves the style in effect and hands it to the camera (head, levelling, kick, FOV, pillar). */
    #applyOnboardStyle() {
        this.onboardStyle = effectiveOnboardStyle(this.onboardStyleSetting, this.lowPower, this.reducedMotion === true);
        this.chaseCamera?.setOnboardStyle(this.onboardStyle);
    }

    /**
     * Halo centre pillar in the cockpit view (HUD setting). Works before the
     * start and in replays: the TV director's onboard shot uses the same camera.
     *
     * @param {'shown'|'ghost'|'hidden'|null} mode null follows the onboard style
     */
    setHaloColumn(mode) {
        this.chaseCamera?.setHaloColumn(mode);
    }

    /**
     * @returns {'shown'|'ghost'|'hidden'} The halo column mode in effect
     */
    getHaloColumn() {
        return this.chaseCamera?.getHaloColumn() ?? ONBOARD_STYLES[this.onboardStyle].haloColumn;
    }

    /**
     * Onboard horizontal field of view (HUD slider).
     *
     * @param {number|null} degrees 70..105; null (or any non-number) = the onboard style's
     */
    setOnboardFov(degrees) {
        this.chaseCamera?.setOnboardFov(Number.isFinite(degrees) ? degrees : null);
    }

    /**
     * @returns {number} The onboard horizontal FOV in effect, degrees
     */
    getOnboardFov() {
        return this.chaseCamera?.getOnboardFov()
            ?? (this.onboardStyle === 'pilot' ? CHASE_TUNING.onboardFovPilot : CHASE_TUNING.onboardFovH);
    }

    /**
     * „Ефекти по визьора“ (HUD): dirt, beads and the film change on the
     * visor. While they are off the visor draws nothing (grade and overlay),
     * never pulls a film by itself and ignores T and gamepad Y; dirt keeps
     * building, so turning them back on shows the real film.
     *
     * @param {boolean} enabled
     */
    setVisorEffects(enabled) {
        this.visorEffects = enabled !== false;
        this.visor?.setEnabled(this.visorEffects);
    }

    /**
     * The visor's tint: 'auto' (smoke by day, clear at night and in rain) or
     * 'clear' (always clear); anything else is 'auto'.
     *
     * @param {'auto'|'clear'} mode
     */
    setVisorTint(mode) {
        this.visorTint = mode === 'clear' ? 'clear' : 'auto';
        this.visor?.setTint(this.visorTint);
    }

    /**
     * A manual tear-off (T, gamepad Y): the visor answers it on its next
     * update, when its gates allow (never on the grid past the clutch bite,
     * never with the effects off). Only from the cockpit view of the live
     * car: in chase or a replay a press would spend the once-a-session
     * "no films left" notice, or leave a request pending that a switch to the
     * cockpit then pulls. Nothing without the cockpit or a visor.
     */
    tearOff() {
        if (!this.cockpitAllowed || this.disposed || this.replay || this.halo?.visible !== true) {
            return;
        }
        this.visor?.requestTearOff();
    }

    /**
     * The page's timing references (Index.vue pushTimingReferences): the
     * track record and the personal best, ms, null where there is none. May
     * arrive at any time, mid-lap too; the values are copied, the page's
     * object is never kept. The wheel colours laps and sectors against them
     * by the HUD's own rule (format.js timingState).
     *
     * @param {{recordLapMs?: number|null, recordSectorsMs?: Array<number|null>,
     *          personalLapMs?: number|null, personalSectorsMs?: Array<number|null>}|null} refs
     */
    setTimingReferences(refs) {
        const target = this.timingRefs;
        const read = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
        const source = refs !== null && typeof refs === 'object' ? refs : {};
        target.recordLapMs = read(source.recordLapMs);
        target.personalLapMs = read(source.personalLapMs);
        for (let i = 0; i < 3; i++) {
            target.recordSectorsMs[i] = Array.isArray(source.recordSectorsMs) ? read(source.recordSectorsMs[i]) : null;
            target.personalSectorsMs[i] = Array.isArray(source.personalSectorsMs) ? read(source.personalSectorsMs[i]) : null;
        }
        this.feed.setTimingReferences(target);
    }

    /**
     * Steering-wheel framing in the cockpit view (HUD setting "Волан"):
     * 'full' shows the whole wheel and widens the view on screens wider than
     * 16:9, 'close' is the instrument view.
     *
     * @param {'full'|'close'|null} framing null (or garbage) restores this device's default
     */
    setWheelFraming(framing) {
        this.wheelFraming = WHEEL_FRAMINGS.includes(framing) ? framing : this.wheelFramingDefault;
        this.#applyWheelFraming();
    }

    /**
     * @returns {'full'|'close'} The configured wheel framing (this device's default until set)
     */
    getWheelFraming() {
        return this.wheelFraming;
    }

    /** The framing reaches the cockpit through K2; Hor+ belongs to 'full' only. */
    #applyWheelFraming() {
        this.cockpitTelemetry.framing = this.wheelFraming;
        this.chaseCamera?.setOnboardHorPlus(this.wheelFraming === 'full');
    }

    /**
     * Camera-motion setting: scales the onboard head model, look-to-apex and
     * impacts, and the chase shake. Garbage is ignored.
     *
     * @param {number} amount 0..1, 1 = the default motion
     */
    setCameraMotion(amount) {
        if (!Number.isFinite(amount)) {
            return;
        }
        this.cameraMotion = clamp01(amount);
        this.#applyCameraMotion();
    }

    /**
     * „Без мигащи ефекти“ (ultra O11, D10) from the page: true or false, or
     * null to follow prefers-reduced-motion (the default), with or without
     * visualsV2 (LD-3 (a)).
     *
     * @param {boolean|null} value
     */
    setFlickerSafe(value) {
        this.flickerSafeSetting = value === true || value === false ? value : null;
        this.#applyFlickerSafe();
    }

    /**
     * „Отблясъци от слънцето“ from the page (default on): off, the lens has
     * nothing to show (no veil, no ghosts, no visibility pass). Uniforms only.
     *
     * @param {boolean} enabled
     */
    setLensFlare(enabled) {
        this.lensFlareEnabled = enabled !== false;
    }

    /**
     * prefers-reduced-motion from the page; it keeps REDUCED_MOTION_SCALE of
     * whatever the camera-motion setting asks for.
     *
     * @param {boolean} reduced
     */
    setReducedMotion(reduced) {
        this.reducedMotion = reduced === true;
        this.rivalTags?.setReducedMotion(this.reducedMotion);
        this.#applyCameraMotion();
        this.#applyFlickerSafe();
        // Reduced motion picks the default style: a player who never chose one follows it.
        this.#applyOnboardStyle();
    }

    /**
     * The replay's shots from the car: off under reduced motion and „Без мигащи ефекти". Between street fences the wire
     * beside that lens flashes in the rain (8 changes a second at Baku) and, dry, on every quality below High (14 on
     * Medium, 2 on High): there the slot films from the trackside.
     */
    #applyCarShots() {
        const wire = this.circuit.streetWalls === true && (this.weather === 'wet' || !realWorldFor(this));
        this.tvDirector?.setCarShots(!this.reducedMotion && this.flickerSafeSetting !== true && !wire);
    }

    /**
     * „Без мигащи ефекти" (ultra-plan O11), driven by prefers-reduced-motion
     * until the page has its own toggle: forest and bush shadows stop casting
     * (their wind-blown cut-outs flash 2–40 Hz over the cockpit at speed) and
     * the kerb fades from 3 Hz of colour cycles (KERB_FLICKER; on the desktop
     * tiers to its grey, also without visualsV2).
     * castShadow and uniforms only, so nothing recompiles. With or without
     * FEATURE_GAME_VISUALS_V2 (LD-3 (a)); what exists only with it (the v2
     * sparks, race life, wet streaks) has nothing to calm without it.
     */
    #applyFlickerSafe() {
        const flickerSafe = (this.flickerSafeSetting ?? this.reducedMotion === true) === true;
        // W3a KRB (LD-3 a): the kerb's flicker-safe fade (KERB_FLICKER: B/H/U with or without visualsV2,
        // P with S2, R none) follows the page's setting, else reduced motion, with or without visualsV2,
        // before the early return. The next setMotion writes it; uniforms only, nothing recompiles.
        this.surfaceController?.setFlickerSafe((this.flickerSafeSetting ?? this.reducedMotion === true) === true);
        // TV car shots (car wave 5): off under reduced motion (W5-8) and whenever the page asks for no
        // flashing, with or without visualsV2 (the kerb's fade has a v2-off path on the desktop tiers). Before
        // the early return: setReducedMotion reaches the director through here.
        this.#applyCarShots();
        // W3a TVD (LD-3 a, LD-A16): the director's flicker-safe level, fixed trackside cameras and no car shot,
        // follows the page's setting (else reduced motion), with or without visualsV2.
        this.tvDirector?.setFlickerSafe((this.flickerSafeSetting ?? this.reducedMotion === true) === true);
        // The wheel's shift lights (15 LEDs toggled at 8 Hz, inside the 3–30 Hz band) turn steady on
        // the same terms (step 6 r2: „Без мигане" left them flashing at every upshift).
        this.cockpitTelemetry.reducedMotion = this.reducedMotion || this.flickerSafeSetting === true;
        // W3a FOL (LD-3 a): the foliage guard follows the page's setting with visualsV2 off too: no
        // guard-band trees and no foliage casters. Instance counts and castShadow only, no recompile.
        // Before the early return.
        const foliageFlickerSafe = (this.flickerSafeSetting ?? this.reducedMotion === true) === true;
        if (this.trackGroup && foliageFlickerSafe !== this.foliageFlickerSafe) {
            this.foliageFlickerSafe = foliageFlickerSafe;
            setFlickerSafeFoliage(this.trackGroup, foliageFlickerSafe);
            this.cascadedShadows?.invalidate();
        }
        // U-SHADOW: the shade probe's guard is this flicker-safe (the page's
        // setting, else reduced motion), with or without visualsV2 (LD-3 (a)).
        // Before the early return.
        this.shadeProbe?.setFlickerSafe(flickerSafe);
        // W3a STR (RB-FLASH structures guard): the Strip neon dimmed (LD-3 (b)) and Monaco's street
        // fences on their rail-only texture (STRUCTURE_GUARD.streetFenceUnderToggle; LD-A73 item 7 (a));
        // with and without visualsV2, before the early return (LD-3 (a)).
        if (this.trackGroup) {
            setFlickerSafeStructures(this.trackGroup, (this.flickerSafeSetting ?? this.reducedMotion === true) === true);
        }
        if (flickerSafe === this.flickerSafe) {
            return;
        }
        this.flickerSafe = flickerSafe;
        // The real city's fronts give way earlier along the wall (cityMaterial.js CALM).
        this.trackGroup?.userData.setCityFlickerSafe?.(flickerSafe);
        setGradeFlickerSafe(this.gradePass, flickerSafe);
        this.atmosphere?.setFlickerSafe(flickerSafe);
        // Ultra U2 (U-RIG): spark bursts ×0.5, the lamps' streaks and glow on their mean, the streaks' drift held.
        this.particles.setFlickerSafe(flickerSafe);
        this.raceLife?.setFlickerSafe(flickerSafe);
        this.wetStreaks?.setFlickerSafe(flickerSafe);
        this.cascadedShadows?.invalidate();
    }

    #applyCameraMotion() {
        this.chaseCamera?.setMotionScale(this.cameraMotion * (this.reducedMotion ? REDUCED_MOTION_SCALE : 1));
    }

    /**
     * Заглушава/пуска звука — и в ТВ реплея (W1.14): там звучат прелитанията
     * и публиката (setBroadcast), а моделът се движи от реплея на всеки кадър.
     *
     * @param {boolean} muted
     */
    setMuted(muted) {
        this.sound.setMuted(muted);
    }

    /**
     * Освобождава WebGL ресурсите. Задължително при unmount. Between two
     * construction phases too (Отказ, step 7 W5.3): whatever stands is freed
     * and no later phase runs (#construct).
     */
    dispose() {
        this.disposed = true;
        // Gathered while the scene, the rigs and the composer still hold them;
        // released from the renderer at the end (see below).
        const uploaded = this.#uploadedResources();
        if (import.meta.env.DEV) {
            this.gpuTimer?.detach();
            this.gpuTimer = null;
        }
        this.stop();
        if (this.stillFrameId !== null) {
            cancelAnimationFrame(this.stillFrameId);
            this.stillFrameId = null;
        }
        this.tvDirector?.dispose();
        this.chaseCamera?.dispose();
        // Removes and frees its lamp mesh and the wear's patches (their
        // resources were gathered in `uploaded` above, so they are detached too).
        this.raceLife?.dispose();
        this.raceLife = null;
        // Ultra U2 (U-RIG): its mesh leaves the scene, its buffers are freed.
        this.wetStreaks?.dispose();
        this.wetStreaks = null;
        // Off the camera, its geometry, material and atlas freed (gathered in
        // `uploaded` too). The visor itself is plain numbers.
        this.visorOverlay?.dispose();
        this.visorOverlay = null;
        this.visor = null;
        this.cockpit?.dispose();
        this.shadeProbe?.dispose();
        this.shadeProbe = null;
        this.carEffects?.dispose();
        this.#clearOpponents();
        this.rivalTags?.dispose();
        this.rivalTags = null;
        if (this.carLinks) {
            this.scene.remove(this.carLinks.mesh);
            this.carLinks.dispose();
            this.carLinks = null;
        }
        this.playerSkidWriter?.end();
        this.cascadedShadows?.dispose();
        this.nightLights?.dispose();
        this.surfaceController?.dispose();
        // Off the road in rescue, where the scene traversal below cannot reach them.
        for (const texture of Object.values(this.asphaltTextures ?? {})) {
            texture?.dispose();
        }
        this.skyClouds?.dispose();
        this.atmosphere?.dispose();
        this.skyEnv?.dispose();
        this.skyEnv = null;
        this.trackGroup?.userData.dispose?.();
        this.sound.dispose();
        this.particles?.dispose();
        this.skidMarks?.dispose();
        this.#unbindEvents();

        // Риговете имат споделени GLB геометрии; собственият им dispose знае
        // кои ресурси са кеширани и кои принадлежат на конкретната игра.
        this.scene.remove(this.carRig?.root, this.ghostRig?.root);
        this.carRig?.dispose?.();
        this.ghostRig?.dispose?.();

        this.scene.traverse((object) => {
            if (object.geometry && !object.geometry.userData?.shared) {
                object.geometry.dispose();
            }

            if (object.material) {
                const materials = Array.isArray(object.material)
                    ? object.material
                    : [object.material];

                for (const material of materials) {
                    // material.dispose() НЕ чисти картите — освобождаваме ги ръчно,
                    // иначе canvas текстурите (публика/бордове/флаг) и текстурите на
                    // GLB болида текат GPU памет при всеки quit/restart.
                    for (const key of DISPOSABLE_MAPS) {
                        material[key]?.dispose?.();
                    }
                    material.dispose();
                }
            }

            // geometry.dispose() НЕ чисти instanceMatrix буферите — трибуните,
            // ориентирите и дърветата са InstancedMesh (а BatchedMesh държи
            // и собствени текстури с матрици); освобождаваме ги изрично.
            if (object.isInstancedMesh || object.isBatchedMesh) {
                object.dispose();
            }
        });

        this.#disposeComposer();
        this.cubeRT?.dispose();
        this.envRT?.dispose();
        this.hdrBackground?.dispose();
        // Shadow map-ът на слънцето е отделен render target — нито traverse-ът,
        // нито renderer.dispose() го чистят (~4 MB GPU на рестарт).
        this.sun?.shadow?.dispose?.();
        // The shared resources (the car template's geometry and maps, the
        // wheel-blur and blob textures, the noise cache) outlive this Game in
        // module caches, and the traversal above and the rigs' dispose() skip
        // them. Each still carried three's 'dispose' listener from this
        // renderer, and through it the renderer and the whole Game stayed
        // reachable for the page's life: ~27 MB for every quit or rebuild.
        // The event detaches them from this renderer only; their CPU data
        // stays, and the next renderer uploads them to its own new context,
        // as it always had to. Already-freed resources have no listener left.
        for (const resource of uploaded) {
            resource.dispatchEvent({ type: 'dispose' });
        }
        this.renderer.dispose();
        // renderer.dispose() пуска кешовете на three, но НЕ контекста: всяка
        // писта е нов canvas + renderer (Index.vue) и контекстите се трупат до
        // GC. Chrome пази ~16 живи и гаси НАЙ-СТАРИЯ — след достатъчно
        // рестарти това е текущата игра. Губим го изрично. A context the
        // browser already took has nothing left to release (three would only
        // warn that WEBGL_lose_context is unavailable on it).
        if (!this.renderer.getContext().isContextLost()) {
            this.renderer.forceContextLoss();
        }
        this.#releasePageHandles();
    }

    /**
     * Every geometry, material and texture the renderer may hold, as far as
     * it is reachable now: the scene (rigs, rivals, backdrop), the camera's
     * children (halo, cockpit) and the composer's passes, plus every shared
     * resource of the P26 template, reachable or not (carModel
     * templateResources). Textures come from material slots, ShaderMaterial
     * uniforms and materialPatch uniforms.
     *
     * @returns {Set<THREE.EventDispatcher>}
     */
    #uploadedResources() {
        const resources = new Set();
        const addTexture = (value) => {
            if (value?.isTexture) {
                resources.add(value);
            }
        };
        const addUniforms = (uniforms) => {
            if (!uniforms || typeof uniforms !== 'object') {
                return;
            }
            for (const name in uniforms) {
                const value = uniforms[name]?.value;
                if (Array.isArray(value)) {
                    value.forEach(addTexture);
                } else {
                    addTexture(value);
                }
            }
        };
        const addMaterial = (material) => {
            if (!material?.isMaterial || resources.has(material)) {
                return;
            }
            resources.add(material);
            for (const key in material) {
                addTexture(material[key]);
            }
            addUniforms(material.uniforms);
            for (const patch of material.userData?.patches ?? []) {
                addUniforms(patch?.uniforms);
            }
        };
        const addObject = (object) => {
            if (object.geometry?.isBufferGeometry) {
                resources.add(object.geometry);
            }
            if (Array.isArray(object.material)) {
                object.material.forEach(addMaterial);
            } else {
                addMaterial(object.material);
            }
            addMaterial(object.customDepthMaterial);
            addMaterial(object.customDistanceMaterial);
        };
        this.scene?.traverse(addObject);
        this.camera?.traverse(addObject);
        addTexture(this.scene?.background);
        addTexture(this.scene?.environment);
        // The P26 template's shared geometries and atlas, all of them: some
        // are drawn only by rivals (desktop LOD2, their rescue colours), and
        // the rivals may have left the scene before this (setOpponents(0)).
        for (const resource of templateResources(this.carTemplate)) {
            resources.add(resource);
        }
        for (const pass of this.composer?.passes ?? []) {
            for (const key in pass) {
                addMaterial(pass[key]);
            }
            addMaterial(pass.fsQuad?.material);
            addUniforms(pass.uniforms);
        }

        return resources;
    }

    /**
     * After dispose nothing this Game handed out may keep it alive, or keep
     * the page alive through it: the renderer's shader hook (the renderer can
     * outlive us through a listener on a resource no traversal reached) and
     * the page's callbacks. No-ops, not null: a loader that settles late
     * still calls onProgress.
     */
    #releasePageHandles() {
        this.renderer.debug.onShaderError = null;
        this.onFatalError = noop;
        this.onTelemetry = noop;
        this.onFinish = noop;
        this.onProgress = noop;
        this.onAttemptStart = noop;
        this.onLapCompleted = noop;
        this.onPauseChange = noop;
        this.onReplayEnd = noop;
        this.onLaunch = noop;
        this.onRaceFinish = noop;
        this.onRaceClassification = noop;
        this.onRaceMessage = noop;
        this.onResultClear = noop;
        this.onTargetChange = noop;
        this.onQualityStage = noop;
        this.onLiteOffer = noop;
    }

    // ── Вътрешни ─────────────────────────────────────────────────────────

    /**
     * The procedural asphalt maps (U-ROAD W1). Before U1 they were set in
     * #loadTrackTextures, which runs before this.surfaceMaterials is
     * assigned, so no device ever got them (HEAD bug). It is a large look
     * change (road albedo about 0.036 → 0.10), so it ships behind
     * FEATURE_GAME_VISUALS_V2 on every device; asphaltMapsFor adds the phone
     * fetch rule and keeps rescue (R) on today's programs. Called from the
     * constructor, before the first #warmup, and from setQuality: entering
     * rescue mid-session takes the maps off again (M20: R compiles nothing
     * new) and leaving it puts them back. The textures are built once and
     * kept for the Game's life.
     *
     * @returns {boolean} Whether a material's maps changed (a new program variant: warm up)
     */
    #syncAsphaltTextures() {
        const { asphalt, runoff } = this.surfaceMaterials ?? {};
        if (!asphalt) {
            return false;
        }
        const wanted = this.visualsV2
            && asphaltMapsFor({ lowPower: this.lowPower, quality: this.quality, visualsV2: this.visualsV2 });
        // Phones keep the diffuse map only (see #loadTrackTextures) and at
        // most 8x anisotropy.
        const textures = wanted
            ? (this.asphaltTextures ??= createAsphaltTextures({
                detail: !this.lowPower,
                anisotropy: this.lowPower ? Math.min(8, this.maxAniso) : this.maxAniso,
                repeat: surfaceRepeat('asphalt'),
                // 256 while the Game is built, on a wide canvas too: every flash reading was made on that road.
                size: this.constructed && !this.lowPower && this.renderer.domElement.width >= 2400 ? 512 : 256,
            }))
            : null;
        // The untextured colours to return to (mesh.js, decor.js), taken
        // before the first change. White under the maps; the painted run-off
        // gets 1.08, the tone U-ROAD tuned in its harness.
        // At night the floodlight (nightFlood.js); mesh.js left the flat colour of a v2
        // session at its day level, 2.75 times under the maps (the run-off's 1.7 times): a drop to rescue keeps the level.
        const flood = nightFlood(this.circuit, this.visualsV2 && !this.rescueBuilt).road;
        const [flat, flatRunoff] = flood[0] > 1 ? [2.75, 1.7] : [1, 1];
        const road = new THREE.Color(...(this.nature?.road ?? (this.lightNature && this.lowPower ? roadTint(this.circuit) : [1, 1, 1])));
        this.asphaltColors ??= {
            asphalt: asphalt.color.clone().multiplyScalar(flat).multiply(new THREE.Color(...flood)),
            runoff: runoff?.color.clone().multiplyScalar(flatRunoff).multiply(new THREE.Color(...flood)) ?? null,
            // The real nature's road stands in the photographed wood's light.
            mapped: new THREE.Color(...flood).multiply(road),
            runoffMapped: new THREE.Color(...flood).multiplyScalar(1.08).multiply(this.nature ? new THREE.Color(1, 1, 1) : road),
        };
        const colors = this.asphaltColors;
        const setMaps = (material, maps, color) => {
            if (material.map === (maps?.map ?? null)) {
                return false;
            }
            material.map = maps?.map ?? null;
            material.normalMap = maps?.normalMap ?? null;
            material.roughnessMap = maps?.roughnessMap ?? null;
            material.color.copy(color);
            material.needsUpdate = true;
            return true;
        };
        let changed = setMaps(asphalt, textures, textures ? colors.mapped : colors.asphalt);
        // The painted run-off (O1) shares the maps wherever its surface patch runs.
        if (runoff) {
            const runoffMaps = this.surfaceController?.features.runoff ? textures : null;
            changed = setMaps(runoff, runoffMaps, runoffMaps ? colors.runoffMapped : colors.runoff) || changed;
        }
        return changed;
    }

    /**
     * Grass and gravel load PBR maps (the asphalt is baked by
     * #syncAsphaltTextures). The promise joins this.ready, so they are in
     * place before the first frame; one later than the 6 s cap (counted from
     * the construction's end) is dropped. The fetch starts after the car
     * GLB's (loadCarTemplate above).
     *
     * @returns {Promise<void>}
     */
    #loadTrackTextures() {
        const loader = new THREE.TextureLoader();
        const maxAniso = this.renderer.capabilities.getMaxAnisotropy?.() ?? 1;
        // Phones: at most 4x anisotropy on the ground maps (step 7 W2, lead
        // call B6). Past ~20 m the grass and the gravel then read coarser mips
        // and stop shimmering behind a moving camera at 30 Hz (the Monza T1 TV
        // car shot); close up the pebbles stay. Sampler state only.
        const groundAniso = this.lowPower ? Math.min(4, maxAniso) : maxAniso;

        // Зарежда една карта; резолвва с текстурата при успех или с null при
        // грешка (никога reject).
        const load = (url, srgb, repeat) => new Promise((resolve) => {
            // The light nature's pictures are under way since the constructor.
            const early = this.lightNature?.images.get(url);
            const texture = early ? new THREE.Texture() : loader.load(url, () => resolve(texture), undefined, () => resolve(null));
            void early?.then((image) => {
                texture.image = image;
                texture.needsUpdate = image !== null;
                resolve(image && texture);
            });
            texture.wrapS = THREE.RepeatWrapping;
            texture.wrapT = THREE.RepeatWrapping;
            texture.anisotropy = groundAniso;
            texture.repeat.set(repeat[0], repeat[1]);
            if (srgb) {
                texture.colorSpace = THREE.SRGBColorSpace;
            }
            return texture;
        });

        // Подменя процедурния материал на повърхността САМО при успешен diffuse
        // и само ако играта още не е тръгнала/освободена — иначе остава
        // процедурният цвят (без черно, без късен pop). repeat: u напречно (по
        // ширината), v по дължина на всеки 8 m (виж UV-то в ribbonMesh).
        // Телефон: само diffuse — normal/rough картите (≈1.1 MB) не се четат
        // на малък екран под движеща се камера, а тройният texture fetch на
        // фрагмент яде точно тесния мобилен bandwidth.
        const detail = !this.lowPower;
        // The light nature: one photograph for the open land and, on a phone, the verge; one for the floor under the trees.
        const grounds = this.lightNature?.line.ground;
        const turf = !detail && grounds ? grounds[0] : null;
        const tiles = { grass: turf ? UV_METRE_UNIT / (turf[1] * VERGE_SCALE) / surfaceRepeat('grass') : GROUND_MAP_TILES, gravel: GROUND_MAP_TILES };
        // Phones: the 256² diffuse (15–17 KB instead of 60–68 KB); a 512² map is
        // minified away on a phone screen anyway.
        const url = (dir, name) => `/game-textures/${dir}/${name}.jpg?v=${GROUND_TEXTURES_V}`;
        // Step 7 W1.3: a map that misses the 6 s cap is never applied. It
        // would flip USE_MAP / USE_NORMALMAP after the warm-up, a relink on a
        // live page (W1.9); the procedural surface stays instead.
        let late = false;
        const applyTo = (name, dir, repeat) => Promise.all([
            load(turf && name === 'grass' ? groundUrl(turf) : url(dir, detail ? 'diff' : 'diff-256'), true, repeat),
            detail ? load(url(dir, 'nor'), false, repeat) : Promise.resolve(null),
            detail ? load(url(dir, 'rough'), false, repeat) : Promise.resolve(null),
        ]).then(async ([map, normalMap, roughnessMap]) => {
            await this.#landing();
            const material = this.surfaceMaterials?.[name];
            if (!map || late || this.started || this.disposed || !material) {
                for (const texture of [map, normalMap, roughnessMap]) {
                    texture?.dispose?.();
                }
                return;
            }
            // Чакълът тръгва с процедурна canvas карта — освобождаваме я, преди
            // да я подменим, иначе стои в GPU паметта до края на сесията.
            material.map?.dispose?.();
            material.map = map;
            material.normalMap = normalMap;
            material.roughnessMap = roughnessMap;
            // One set per file (GROUND_MAP_TILES): the S2 travel follows its UV.
            this.surfaceController?.setMapTiles(name, tiles[name]);
            // Геометричната вариация е неутрална около 1.0 и разбива
            // повторението на тайла; запазваме я и след идването на PBR картите.
            material.vertexColors = true;
            // Тревата се тонира според пистата (сламена в Бахрейн, сочна в
            // Ардените) — текстурата е обща, характерът идва от тона.
            material.color.set((name === 'grass' ? this.circuit.grassTint : this.circuit.gravelTint) ?? 0xffffff);
            if (turf && name === 'grass') {
                // Another picture, the same verge: as bright and as green as grassTint made the old one.
                const old = new THREE.Color(GRASS_TEXTURE_MEAN);
                material.color.r *= old.r / turf[2][0];
                material.color.g *= old.g / turf[2][1];
                material.color.b *= old.b / turf[2][2];
            }
            material.needsUpdate = true;

            return map;
        });
        const repeatOf = (name) => [tiles[name] * surfaceRepeat(name), tiles[name] * surfaceRepeat(name)];
        // The baked clouds of a phone's day (a desktop has a photographed sky). Linear: no mip of a sky that is magnified.
        const clouds = async () => {
            const cover = detail ? undefined : this.lightNature?.line.sky;
            if (cover === undefined) {
                return;
            }
            const picture = await load(skyUrl(this.track.slug), true, [1, 1]);
            await this.#landing();
            if (!picture || late || this.disposed) {
                picture?.dispose();
                return;
            }
            picture.generateMipmaps = false;
            picture.minFilter = THREE.LinearFilter;
            this.atmosphere.wearClouds(picture, cover);
            this.natureMaps.clouds = picture;
        };
        const land = async (verge) => {
            const [open, wood] = grounds
                ? await Promise.all([turf ? verge : load(groundUrl(grounds[0]), true, [1, 1]), load(groundUrl(grounds[1]), true, [1, 1])])
                : [];
            await this.#landing();
            if (open && wood && !late && !this.disposed) {
                this.layLand(open, wood, grounds);
                this.trackGroup.userData.disposables.push(open, wood);
                Object.assign(this.natureMaps, { open, wood });
            } else {
                wood?.dispose();
            }
        };

        const fronts = async () => {
            // Not where a real city stands, and not on the rescue look.
            if (this.renderTier.tier === 'R' || !frontsFor(this.circuit, this)) {
                return;
            }
            const { slug } = this.track;
            const [front, lit = null] = await Promise.all(frontUrls(slug, this.circuit.atmosphere.night === true).map((address) => load(address, true, [1 / 32, 1 / 16])));
            await this.#landing();
            if (!front || late || this.disposed) {
                front?.dispose();
                lit?.dispose();
                return;
            }
            wearFronts(this.trackGroup, this.circuit, slug, front, lit);
            this.trackGroup.userData.disposables.push(front, ...(lit ? [lit] : []));
            Object.assign(this.natureMaps, { front, lit });
        };

        // Бавна мрежа да не държи loading екрана безкрайно. The 6 s run from
        // the construction's end: the track build after this call took the
        // whole cap on a CPU-bound phone, and the grass map was dropped over
        // 4G (W1 lens).
        const verge = applyTo('grass', 'grass', repeatOf('grass'));

        return Promise.race([
            Promise.all([
                verge,
                applyTo('gravel', 'gravel', repeatOf('gravel')),
                land(verge),
                clouds(),
                fronts(),
            ]),
            this.built.then(() => new Promise((resolve) => setTimeout(resolve, 6000))),
        ]).then(() => {
            late = true;
        });
    }

    /**
     * The sky, the light and the sun, in two phases (#phases): the cube with
     * the haze that samples it, then what the PMREM links and draws.
     *
     * @returns {Generator<string, Promise<void>>} The photographed sky's arrival
     */
    *#setupEnvironment() {
        // Посока на слънцето от азимут/елевация — част от атмосферата на
        // пистата (ниското златно слънце на Монца, високото на Монако).
        const atmosphere = this.circuit.atmosphere;
        const night = atmosphere.night === true;
        const elevation = atmosphere.sunElevation;
        const azimuth = atmosphere.sunAzimuth;
        const phi = THREE.MathUtils.degToRad(90 - elevation);
        const theta = THREE.MathUtils.degToRad(azimuth);
        const sunDir = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);

        // Атмосферно небе, рендирано в кубмап → фон (винаги на хоризонта,
        // независимо от позицията) + environment map за IBL. U-ATMOS
        // (weatherSky.js): the circuit's own Preetham preset, the overcast dome
        // in the rain and on overcast circuits, R's overcast Preetham (no new
        // program); visualsV2 off renders the pre-wave cube exactly (day
        // uniforms, the night sky's sun at −12°).
        const rescue = isRescueTier({ renderTier: this.renderTier });
        const wet = this.visualsV2 && this.weather === 'wet';
        this.skyWet = wet;
        this.skySwap = 0;
        // The volume clouds (roomDesktop.js syncClouds): the controller, whether the tier wants them, their load.
        this.skyClouds = null;
        this.skyCloudsWanted = false;
        this.skyCloudsLoad = null;
        // The PMREM generator a weather switch reuses (and on desktop both
        // skies, drawn once below), so the switch links and compiles nothing
        // (weatherSky createSkyEnvironment). Not on R or at night: their sky
        // never changes.
        this.skyEnv = this.visualsV2 && !rescue && !night ? createSkyEnvironment(this.renderer, { keepSkies: !this.lowPower }) : null;

        // HalfFloat: слънчевият диск на Sky (~130× след pow-компресията в
        // края на шейдъра) и хоризонтът над 1.0 оцеляват до PMREM-а и bloom-а.
        // В 8-битов куб се режеха на 1.0 → плоско IBL по боята и bloom, който
        // никога не вижда слънцето. Това е ЕДИНСТВЕНОТО небе на телефоните и
        // на нощните писти. 6×512² half-float = 6 MB, еднократно.
        // Телефон: 256. HalfFloat-ът е това, което спасява слънцето и
        // хоризонта; размерът на стената решава само остротата на диска, а
        // на 6" 3-texel диск не се чете. PMREM-ът се оразмерява по стената
        // (3·N × 4·N HalfFloat RGBA) и стои жив цял сезон като environment:
        // 25 MB при 512 срещу 6 MB при 256, плюс 4× по-дълъг blur при
        // зареждане — без видима полза на малкия екран.
        const cubeRT = new THREE.WebGLCubeRenderTarget(this.lowPower ? 256 : 512, { type: THREE.HalfFloatType });
        this.cubeRT = cubeRT; // from here on dispose() frees it, at the seam below too
        const skyPlan = renderSkyCube(this.renderer, cubeRT, this.circuit, { wet, rescue, legacy: !this.visualsV2 });

        // Композируемият атмосферен слой семплира същото процедурно небе,
        // добавя височинна мъгла, слънчев/лунен диск, облаци, вятър и общите
        // облачни сенки за настилките. Семплирането е синхронно, преди
        // desktop кубът да бъде освободен по-долу.
        this.atmosphere = createAtmosphere({
            renderer: this.renderer,
            scene: this.scene,
            circuit: this.circuit,
            lowPower: this.lowPower,
            quality: this.quality,
            cubeRT,
            sunDir,
            track: this.track,
            slug: this.track.slug,
            visualsV2: this.visualsV2,
            rescue,
            drawnFog: this.lightNature !== null && !this.renderTier.composer,
            wet,
            // Remembered, so a weather switch back to this sky reads nothing back.
            skyKey: skyKey(skyPlan),
        });
        // One lighting snapshot a frame for every consumer (#applyLightingSnapshot).
        this.lightingSnap = createLightingSnapshot();
        this.lightingSnapWet = -1;

        yield 'light';
        const pmrem = this.skyEnv ?? new THREE.PMREMGenerator(this.renderer);
        this.envRT = pmrem.fromCubemap(cubeRT.texture);
        this.scene.environment = this.envRT.texture;
        if (this.lowPower) {
            // Телефон: суровият куб — един samplerCube fetch на пиксел небе.
            // Замъгленият вариант отдолу минава през CubeUV (2×4 fetch-а +
            // клонове) върху ~40% от екрана, а на 6" назъбеният 3-texel
            // слънчев диск не се чете. Кубът остава жив до dispose().
            this.scene.background = cubeRT.texture;
            this.scene.backgroundBlurriness = 0;
        } else {
            // Десктоп: фонът е САМИЯТ PMREM (CubeUV), не суровият куб —
            // backgroundBlurriness > 0 иначе би накарал three да генерира
            // ВТОРИ вътрешен PMREM само за фона. 0.05 → roughnessToMip =
            // −2·log2(1.16·0.05) ≈ 8.2, т.е. ~256-px ниво на 512 куб: колкото
            // днешната резолюция, но HDR, гладко и без назъбен ръб на
            // слънчевия диск. Нулира се, когато HDRI-то стане фон. Кубът
            // вече не трябва на никого (6 MB) — освобождава се веднага.
            this.scene.background = this.envRT.texture;
            this.scene.backgroundBlurriness = 0.05;
            cubeRT.dispose();
            this.cubeRT = null;
        }
        // Същата сила като при HDRI-то → няма скок в осветлението, ако HDRI-то
        // се приложи по-късно или изобщо липсва. Нощем env-ът е блед здрач.
        this.scene.environmentIntensity = night ? 0.25 : 0.5;

        // Звезди над нощните писти — статичен Points купол. Радиусът стои ПОД
        // far плана на камерата (2200): точка извън клип обема се реже изцяло
        // от GPU-то (frustumCulled=false спира само CPU cull-а). Seed-ът е
        // детерминиран по пистата — небето не се разбърква при рестарт.
        // circuits.js atmosphere.stars: none over a city sky, half over the floodlit desert.
        const starCount = night ? Math.round(450 * (atmosphere.stars ?? 1)) : 0;
        if (starCount > 0) {
            const positions = new Float32Array(starCount * 3);
            const rand = mulberry32(hashString(this.track.slug));
            for (let i = 0; i < starCount; i++) {
                // Горна полусфера, равномерно по площ.
                const azimuthAngle = rand() * Math.PI * 2;
                const y = 0.12 + rand() * 0.88;
                const r = Math.sqrt(1 - y * y);
                positions[i * 3] = Math.cos(azimuthAngle) * r * 1800;
                positions[i * 3 + 1] = y * 1800;
                positions[i * 3 + 2] = Math.sin(azimuthAngle) * r * 1800;
            }
            const starGeometry = new THREE.BufferGeometry();
            starGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
            const stars = new THREE.Points(
                starGeometry,
                new THREE.PointsMaterial({
                    color: 0xdfe8ff,
                    size: 2.0,
                    sizeAttenuation: false,
                    transparent: true,
                    opacity: 0.8,
                    depthWrite: false,
                    fog: false,
                })
            );
            stars.frustumCulled = false;
            this.scene.add(stars);
            // Куполът следва камерата в #render (skybox трик): пистите не са
            // центрирани в origin-а (Джеда стига ~1.4 km встрани) и статичен
            // купол пак би излязъл извън far плана на отсрещния ръб.
            this.stars = stars;
        }
        if (pmrem !== this.skyEnv) {
            pmrem.dispose();
        }
        // Desktop: both skies link and draw once behind the loading screen.
        this.skyEnv?.warm(this.circuit);

        // Небесен fill: малък ОСТАТЪК над env картата (тя вече носи небето;
        // двете околни светлини се сумираха и сенчестият асфалт беше едва
        // по-тъмен от огрения), с цветовете на пистата: небе = мъглата,
        // повдигната 20%, земя = основният тон на терена. Нощем студен и слаб.
        const hemisphere = night
            ? new THREE.HemisphereLight(0x27324a, 0x0b0d12, 0.35)
            : new THREE.HemisphereLight(
                new THREE.Color(atmosphere.fogColor).lerp(new THREE.Color(0xffffff), 0.2),
                this.circuit.terrain.base,
                0.3
            );
        this.scene.add(hemisphere);
        this.hemisphere = hemisphere;
        this.atmosphere.setHemisphere(hemisphere);

        const sun = new THREE.DirectionalLight(atmosphere.sunColor, atmosphere.sunIntensity);
        sun.castShadow = this.quality.shadows !== 'off';
        // Bias в световни метри, ~1 texel от кутията (виж #applyShadowSize).
        // Старите 0.6 m бяха ~10 texel-а: точката на сянката се вдигаше над
        // колелата и дъното, а отпечатъкът се местеше към слънцето с
        // 0.6/tan(24°) ≈ 1.35 m на Монца — сянката не докосваше гумите.
        // Малкият bias е коректен, защото болидът е FrontSide (затворен меш;
        // #assertCarFrontSide го проверява в dev): сенчестият pass рисува само гърбовете.
        sun.shadow.bias = -0.0002;
        this.#applyShadowSize(sun, this.quality.shadows);
        // Само болидът и близкият декор хвърлят сянка и сенчестата камера
        // следва колата — затова стягаме кутията до ~60 m около нея. 1024
        // върху 60 m е остро (~17 texel/m), докато 170 m разпиляваха картата
        // по празен терен. По-малка кутия = по-остра сянка И по-евтино.
        const s = SHADOW_HALF_SIZE;
        Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: 900 });
        sun.shadow.camera.updateProjectionMatrix();
        this.scene.add(sun);
        this.scene.add(sun.target);

        this.sun = sun;
        this.sunDir = sunDir;
        // Базисът на светлинното пространство — същият, който
        // DirectionalLightShadow строи с lookAt от слънцето към target-а
        // (z = sunDir, up = Y). Центърът на кутията се закръгля до texel в
        // него (#followSun), така че решетката на сенчестата карта стои
        // неподвижна в света и сянката не пълзи по ръбовете при движение.
        this._sunBasis = new THREE.Matrix4().lookAt(sunDir, new THREE.Vector3(), THREE.Object3D.DEFAULT_UP);
        this._sunBasisInverse = this._sunBasis.clone().transpose();
        this._sunCenter = new THREE.Vector3();

        // ── Фаза 2: истински HDRI за околната среда ──────────────────────────
        // Отраженията по clearcoat боята и по мокрия асфалт идват от снимано
        // небе (Poly Haven CC0), не от процедурното — оттам „реалният" вид.
        //
        // Процедурното небе горе е само мигновен placeholder. HDRI-то се
        // ЗАРЕЖДА ПРЕДИ старта (Game.start го чака през this.ready), за да не
        // подменя фон/светлина по средата на играта („смяна на климата").
        // PMREM се смята веднъж → нулев per-frame разход. Никога не reject-ва:
        // при липсващ файл или бавна мрежа остава процедурното небе.
        // Нощем HDRI (дневно небе) няма работа — процедурният здрач остава.
        // На телефон — също: 4.5 MB заради отражения, нечетими на 6" екран.
        // U-ATMOS: the overcast photograph in the rain (weatherSky hdriFor).
        const hdriName = this.visualsV2 ? hdriFor(this.circuit, wet) : night ? null : atmosphere.hdri ?? 'sky_2k';
        // Step 7 W5.2: the photograph is the room's (roomDesktop.js setupHdri,
        // decoded once per page, W5.7); a phone and a desktop without its room
        // keep the procedural sky.
        if (hdriName === null || this.room === null) {
            return Promise.resolve();
        }

        // Небето е част от идентичността: мрачното на Спа не е това на
        // Монако. Файлът идва от atmosphere.hdri (по подразбиране общото).
        // Step 7 W5.3: the download and the decode start now; the photograph
        // goes into the scene once the rest is built, and its wait (6 s, like
        // the ground maps') runs from there.
        const hdriUrl = `/game-hdri/${hdriName}.hdr?v=${HDRI_V[hdriName]}`;
        this.room.loadHdri(hdriUrl).catch(noop);

        return this.#landing().then(() => {
            return this.room.setupHdri(this, hdriName, hdriUrl, wet, () => this.#pointCarsAtEnvironment());
        });
    }

    /**
     * U-ATMOS (plan v2 D6): the weather's sky and light, behind visualsV2.
     * The scalar look eases over 2 s from now (at once before the start).
     * The sky swaps once, when it is ready: the weather's procedural sky
     * (phones link it off the main thread first, weatherSky prepare; desktop
     * keeps both skies warm), on desktop too (decoding a photograph costs
     * 0.4–0.74 s of main thread mid-session; the race's first sky keeps its
     * photograph). Night and R keep their sky.
     *
     * @param {boolean} wet
     */
    #applyWeatherSky(wet) {
        const atmosphere = this.atmosphere;
        if (!this.visualsV2 || !atmosphere || this.disposed) {
            return;
        }
        atmosphere.setWeather(wet, { immediate: !this.started });
        void this.room?.syncClouds(this);
        if (this.skyWet === wet || !this.skyEnv) {
            return;
        }
        this.skyWet = wet;
        const swap = ++this.skySwap;
        this.skyEnv.prepare(this.circuit, { wet })
            .then((plan) => {
                // Superseded (the weather flipped again), disposed, or rescued to R since.
                if (plan !== null && swap === this.skySwap && !this.disposed && this.skyEnv && !isRescueTier({ renderTier: this.renderTier })) {
                    this.#swapSky(wet);
                }
            })
            .catch((error) => this.#fail(error));
    }

    /**
     * The switch's one sky swap: the prepared sky is rendered into the cube
     * and becomes the IBL (and the background) through the kept PMREM
     * generator, linking nothing. The fog resamples it without a GPU
     * readback where it can (the dome's CPU twin, a Preetham sky sampled
     * before).
     *
     * @param {boolean} wet
     */
    #swapSky(wet) {
        const env = this.skyEnv;
        // Phones keep their sky cube as the background; desktop renders into
        // a cube of the setup size (the PMREM's, so no material re-links).
        const cubeRT = this.cubeRT ?? new THREE.WebGLCubeRenderTarget(512, { type: THREE.HalfFloatType });
        const plan = env.render(cubeRT, this.circuit, { wet });
        this.atmosphere.sampleSky(plan.mode === 'dome'
            ? { bands: domeBands(this.circuit, cubeRT.width, { horizon: new THREE.Color(), zenith: new THREE.Color() }) }
            : { cubeRT, cacheKey: skyKey(plan) });
        const envRT = env.fromCubemap(cubeRT.texture);
        if (cubeRT !== this.cubeRT) {
            cubeRT.dispose();
        }
        this.envRT?.dispose();
        this.envRT = envRT;
        this.scene.environment = envRT.texture;
        // The procedural sky already has its sun where the light is.
        this.scene.environmentRotation.y = 0;
        this.scene.backgroundRotation.y = 0;
        if (!this.cubeRT) {
            this.scene.background = envRT.texture;
            this.scene.backgroundBlurriness = 0.05;
        }
        this.hdrBackground?.dispose();
        this.hdrBackground = null;
        this.#pointCarsAtEnvironment();
        // One hitch: the governor's cadence window restarts so it is not
        // counted, and a running game links any new variant behind it.
        restartCadenceWindow(this);
        if (this.started) {
            void this.#warmup().catch((error) => this.#fail(error));
        }
    }

    /**
     * Points every car material that carries its own envMap (carPaint
     * userData.ownEnv: the player's P26 and every rival already built) at the
     * scene's current IBL and its rotation. Call it wherever
     * scene.environment changes (the HDRI, a weather sky): an explicit envMap
     * left on a disposed PMREM target samples black, so the car would lose
     * all of its image-based light for the session. The ghost's hologram and
     * the helmet read the scene's own environment and need nothing.
     */
    #pointCarsAtEnvironment() {
        const texture = this.scene.environment;
        const rotation = this.scene.environmentRotation;
        this.carRig?.setEnvironment(texture, rotation);
        for (const opp of this.opponents ?? []) {
            opp.rig?.setEnvironment?.(texture, rotation);
        }
    }

    /**
     * Размер на сенчестата карта по качество + bias ≈ 1 texel в метри
     * (60 m / 1024 = 5.9 cm → 0.05; 60 m / 512 = 11.7 cm → 0.08). three
     * създава map-а само когато е null — при смяна го освобождаваме.
     * Phones (W1.8, cars-11) take 1024 too: the same 60 m box (it also
     * frames the overhead structures' shadows SUN_BOX_AHEAD ahead, so it
     * cannot shrink), 5.9 cm texels instead of a stair-stepped 11.7 cm. A
     * uniform size: no program changes; desktop Low keeps 512.
     *
     * @param {THREE.DirectionalLight} sun
     * @param {'low'|'high'} level
     */
    #applyShadowSize(sun, level) {
        sun.castShadow = level !== 'off';
        this.renderer.shadowMap.enabled = level !== 'off';
        if (level === 'off') {
            return;
        }
        const size = level === 'high' || this.lowPower ? 1024 : 512;
        sun.shadow.mapSize.set(size, size);
        sun.shadow.normalBias = size >= 1024 ? 0.05 : 0.08;
        this.shadowTexel = (2 * SHADOW_HALF_SIZE) / size;
        if (sun.shadow.map) {
            sun.shadow.map.dispose();
            sun.shadow.map = null;
        }
    }

    /**
     * The P26 car's opaque materials are FrontSide by construction (the mesh
     * is closed; carModel / carPaint build them). The sun's small shadow bias
     * relies on it: three draws FrontSide casters into the shadow map with
     * their back faces only (no acne at ~1 texel of bias), while a DoubleSide
     * one draws both and needs the large normalBias that lifted the shadow
     * off the tyres. Dev builds only: warns once per car material that is
     * neither FrontSide nor transparent; production does nothing (Vite folds
     * import.meta.env.DEV and drops the walk).
     */
    #assertCarFrontSide() {
        if (!import.meta.env.DEV) {
            return;
        }
        const warned = new Set();
        this.carRig.root.traverse((object) => {
            // The effects hung on the body (brake glow, exhaust, the shadow proxy) are not the car's surface.
            if (!object.isMesh || object.userData.carLight === true) {
                return;
            }
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            for (const material of materials) {
                if (material && material.side !== THREE.FrontSide && material.transparent !== true && !warned.has(material)) {
                    warned.add(material);
                    console.warn(`Car material "${material.name}" on "${object.name}" is not FrontSide: the sun's shadow bias assumes it.`);
                }
            }
        });
    }

    #setupComposer() {
        const generation = ++this.composerGeneration;
        this.composerReady = COMPOSER_READY;
        this.gtaoPass = null;

        // Native MSAA keeps the mobile/initial-Low path direct. A desktop
        // context created for the full composer cannot gain native MSAA later;
        // its lightweight fallback preserves edges when Auto sheds effects.
        if (this.lowPower || this.quality.postFx === false) {
            this.composer = null;
            this.composerTarget = null;
            this.bloomPass = null;
            this.gradePass = null;
            this.onboardCarMask = null;
            this.particles?.setDepth(null);
            // Not in the rescue look (shadows 'off'): its context has no MSAA
            // on purpose, and tier R must stay free of new shader code.
            if (!this.lowPower
                && this.quality.shadows !== 'off'
                && this.renderer.getContext().getContextAttributes()?.antialias === false
                && this.renderer.extensions.has('EXT_color_buffer_float')
                && this.room !== null) {
                this.lightweightAa = this.room.createLightweightAa(this.renderer);
                this.lightweightAa.setSize(this.canvas.clientWidth || 1, this.canvas.clientHeight || 1, this.renderer.getPixelRatio());
            }
            this.#applyCoverageMask();
            return;
        }

        // The targets, the passes and their fields (composer, composerTarget,
        // bloomPass, gradePass, onboardCarMask, lensGhostPass) come from the room.
        this.room.createDesktopComposer(this, BLOOM, TONE_PRESETS[TONE_MAPPING].saturationScale);
        this.#applyCoverageMask();
        this.particles?.setDepth(() => this.composerTarget?.depthTexture ?? null);

        // Само изрично Ultra (ao === true) заявява този chunk. Auto/High/Medium/
        // Low и мобилният early return по-горе не парсват модула и не създават
        // targets, материали или кадърна работа. AO влиза преди bloom/grade.
        if (this.quality.ao === true) {
            this.composerReady = this.room.installUltraGtao(this);
        }
        // After GTAO (Ultra) when both arrive: the meter goes before bloom either way.
        this.composerReady = Promise.all([this.composerReady, this.#setupExposureMeter(this.composer, generation)]);
    }

    /**
     * The exposure meter (ultra §5.10, U-POST cameraExposure.js), visualsV2
     * only, on every composer tier (M/H/U): lazy (its own chunk), inserted
     * right before bloom (after GTAO on Ultra). U-ATMOS's rows set its view
     * and feed its poll() to atmosphere.setMeteredReading every frame, and
     * pick the 'metered' exposure model while it exists. The warm-up awaits
     * it like the Ultra chunk.
     *
     * @param {EffectComposer} composer
     * @param {number} generation
     */
    #setupExposureMeter(composer, generation) {
        this.cameraExposure = null;
        if (!this.visualsV2) {
            return COMPOSER_READY;
        }
        return import('./cameraExposure.js').then(({ createExposureMeter }) => {
            if (this.disposed || generation !== this.composerGeneration || composer !== this.composer) {
                return;
            }
            const meter = createExposureMeter({ renderer: this.renderer });
            meter.setView({ camera: this.camera, depthTexture: this.composerTarget.depthTexture });
            composer.insertPass(meter, composer.passes.indexOf(this.bloomPass));
            this.cameraExposure = meter;
        }).catch((error) => {
            if (!this.disposed && generation === this.composerGeneration) {
                console.warn('Exposure meter failed to load; continuing without it.', error);
            }
        });
    }

    /**
     * The cockpit's coverage mask (cockpitShared COVERAGE_BLENDING) feeds
     * the composer's grade pass only. On the direct and lightweightAa paths
     * (phones, desktop Low, rescue) the layers keep destination alpha instead,
     * so the canvas and canvas.toBlob photos stay opaque. Blend state only:
     * no program changes, so no warm-up.
     */
    #applyCoverageMask() {
        setCoverageMask(this.cockpit?.group, Boolean(this.composer));
    }

    /** Освобождава composer-а с всичките му проходи и targets. */
    #disposeComposer() {
        // Обезсилва евентуален import още преди early return-а. Callback-ът му
        // ще види различен generation и няма да създаде никакъв GPU ресурс.
        this.composerGeneration += 1;
        this.composerReady = COMPOSER_READY;
        this.gtaoPass = null;
        this.lightweightAa?.dispose();
        this.lightweightAa = null;
        if (!this.composer) {
            return;
        }
        // EffectComposer.dispose() не чисти passes-ите — Bloom/Output държат
        // собствени render targets, които иначе текат при всеки quit/rebuild.
        for (const pass of this.composer.passes) {
            pass.dispose?.();
        }
        this.composer.dispose(); // renderTarget1 + renderTarget2 (= composerTarget)
        this.composerTarget.depthTexture?.dispose();
        this.composer = null;
        this.composerTarget = null;
        this.bloomPass = null;
        this.gradePass = null;
        // Disposed with the passes above.
        this.onboardCarMask = null;
        this.gtaoPass = null;
        this.lensGhostPass = null;
        this.cameraExposure = null;
    }

    /** Loading прогрес към Vue: болидът е ~70% от реалните байтове. */
    #reportProgress() {
        const landed = this.loadParts.car * 0.7 + this.loadParts.env * 0.15 + this.loadParts.tex * 0.15;
        this.#report('loads', landed * (PROGRESS.compile - PROGRESS.loads));
    }

    /**
     * Step 7 W5.3: the page's load bar over the whole construction: `done` of a
     * fixed `total`, never backwards, silent once the Game is ready.
     *
     * @param {string} phase A key of PROGRESS
     * @param {number} [more] What the phase has done of its own share
     * @param {boolean} [indeterminate] One long task without steps of its own follows
     */
    #report(phase, more = 0, indeterminate = false) {
        if (this.warmedUp) {
            return;
        }
        this.#progress = Math.max(this.#progress, PROGRESS[phase] + more);
        this.onProgress({ phase, done: this.#progress, total: PROGRESS.ready, indeterminate });
    }

    /**
     * Holds renderScale at 1 during the admin creative capture, so the canvas
     * is exactly cssWidth × baseDpr (1080 px wide): the governor lowers
     * renderScale even with quality.adaptive off, which would soften a shot
     * mid-take. Unpinning hands the resolution back to the governor with a
     * fresh cadence window.
     *
     * @param {boolean} pinned
     */
    setResolutionPinned(pinned) {
        const next = pinned === true;
        if (this.disposed || next === this.resolutionPinned) {
            return;
        }
        this.resolutionPinned = next;
        Object.assign(this, createCadenceState());
        this.frameAvgMs = 0;
        // The governor stops while pinned: no lever of the phone ladder stays down.
        setLadderRung(this, 0);
        this.#applyLevers();
        if (next && this.renderScale !== 1) {
            this.renderScale = 1;
            this.#applyRenderScale();
        }
        restartCadenceWindow(this);
    }

    /** Adapt presentation to sustained load, preserving clarity before expensive effects. */
    #governResolution(rawDt) {
        if (this.resolutionPinned) {
            return;
        }
        const wasLocked = this.lockedCadenceMs > 0;
        const options = this.governorOptions;
        options.adaptive = this.quality.adaptive === true;
        options.lowPower = this.lowPower;
        // Светлините и реплеят рисуват друга сцена: кадрите им хранят
        // средното, но не решават за каденцата.
        options.racing = !this.launch && !this.replay;
        // Step 7 W5.5: the phone tier outside the rescue look.
        options.ladder = this.lowPower && this.renderTier?.tier !== 'R';
        const change = advanceQualityGovernor(this, rawDt, options);
        if (wasLocked && this.lockedCadenceMs === 0) {
            this.cadenceReleases++;
        }
        if (change.stageChanged) {
            // Step 7, W1.9: Auto stage 1. clampAdaptiveQuality (setQuality
            // re-applies it) is the whole patch, and it relinks nothing.
            this.setQuality();
        }
        // Step 7 W5.2: a session without its room draws a lighter look than
        // this device's own: only the resolution follows. It reports no stage
        // and teaches the device's memory nothing.
        if (this.roomFallback !== null) {
            if (change.scaleChanged) {
                this.#applyRenderScale();
            }
            return;
        }
        if (change.leversChanged) {
            this.#applyLevers();
        }
        if (change.stageChanged || change.stageDeferred || change.leversChanged) {
            // What this device needs and what draws now. A learnt stage 2
            // relinks: the next Game is built at it, this one goes on at
            // stage 1 on resolution (never applied mid-run or at a restart).
            this.#notify(this.onQualityStage, { stage: this.autoQualityLearned, applied: this.autoQualityStage, rung: this.ladderRung });
        }
        if (change.offerLite) {
            this.#notify(this.onLiteOffer);
        }
        if (this.qualityMemoryDirty) {
            this.qualityMemory.save(this);
        }
        if (change.scaleChanged) {
            this.#applyRenderScale();
        }
    }

    /**
     * Step 7 W5.5: the phone ladder's levers as they stand (all up elsewhere):
     * counts and castShadow only, nothing recompiles. The rivals' LOD bias is
     * read where their level is picked.
     */
    #applyLevers() {
        const levers = this.levers;
        this.particles.setDensity(this.quality.particles, levers.particleDensity);
        this.skidMarks.setDensity(levers.skidDensity);
        for (const caster of this.overheadCasters) {
            caster.castShadow = levers.overheadShadow;
        }
    }

    #applyRenderScale() {
        this.renderer.setPixelRatio(this.baseDpr * this.renderScale);
        // EffectComposer кешира pixel ratio-то при конструкция — без изричния
        // setPixelRatio неговите render targets (RenderPass/Bloom/SMAA, т.е.
        // основната GPU цена) остават на пълна резолюция и governor-ът само
        // замъглява картината, без да печели кадри.
        this.composer?.setPixelRatio(this.baseDpr * this.renderScale);
        // Частиците са оразмерени в буферни пиксели — подаваме новия мащаб,
        // за да не подскачат спрямо колата при стъпка на governor-а.
        this.particles.setScale(this.baseDpr * this.renderScale);
        this.nightLights?.setPixelScale(this.baseDpr * this.renderScale);
        this.resize();
    }

    /** Рендер през composer-а (десктоп) или директно (телефон). */
    #render(dt = 0) {
        // Step 7 W3a D7-7: the wheel's overtake state and the ERS stand-in run
        // whatever the camera from the start, before a lazy cockpit is built
        // too, so its first onboard frame shows the charge the lap has built.
        // An eager cockpit exists on every timed frame: unchanged for it.
        if (this.cockpitAllowed) {
            this.#refreshCockpitOvertake();
            this.#advanceCockpitErs(dt);
        }
        // Step 7 W3a CKP-2 (LD-A31): a lazy or retried cockpit's first draw,
        // hidden, before this frame's own (#uploadCockpit). Never eager.
        if (this.cockpit && this.cockpitLoad.stage === COCKPIT_COMPILED) {
            this.#uploadCockpit();
        }
        if (this.cockpit) {
            if (this.halo.visible) {
                this.#updateCockpit(dt);
            }
            this.#updateVisorOverlay();
        }
        // Звездите (нощ) висят на фиксиран радиус ОКОЛО камерата — така
        // никога не опират far плана, а без паралакс изглеждат безкрайно далеч.
        this.stars?.position.copy(this.camera.position);
        if (this.composer) {
            this.composer.render();
            // Инвариант: RenderPass рисува в readBuffer, а всеки проход с
            // needsSwap разменя буферите — при нечетен брой размени следващият
            // кадър би рисувал сцената в ping-pong партньора без MSAA/depth.
            // Връщаме ролите, за да може всеки пакет да добавя проходи свободно.
            if (this.composer.readBuffer !== this.composerTarget) {
                this.composer.swapBuffers();
            }
        } else if (this.lightweightAa) {
            this.lightweightAa.render(this.scene, this.camera);
        } else {
            this.renderer.render(this.scene, this.camera);
        }
        if (this.shadeProbe) {
            this.#renderShadeProbe();
        }
        // W4.8: the clip's burn-in copies this frame now, while the canvas holds it.
        this.clip?.paint();
    }

    /**
     * The cockpit's per-frame inputs (contracts K1 and K2), from the live sim
     * or from the replay car. Presentation only: sim state is read, never
     * written. Allocation-free.
     *
     * @param {number} dt
     */
    #updateCockpit(dt) {
        const replay = Boolean(this.replay && this.tvDirector?.active);
        const state = replay ? this.tvDirector.car : this.sim.state;
        const drivetrain = replay ? this.tvDirector.drivetrain : this.drivetrain;
        const launching = !replay && this.launch !== null;
        const telemetry = this.cockpitTelemetry;
        telemetry.speedKph = displaySpeedKph(state);
        telemetry.gear = drivetrain?.gear ?? 1;
        // On the grid the sim is frozen: the shift lights follow the revs the
        // sound plays (#launchFrame), not an idling drivetrain.
        telemetry.rpm = launching ? this.launchRpm : (drivetrain?.visualRpm ?? 4000);
        telemetry.manual = drivetrain?.manual === true;
        telemetry.limiter = drivetrain?.limiter === true;
        // The manual box has no shift of its own: its lights run to the top of the working range.
        telemetry.upshiftRpm = telemetry.manual ? SHIFT_RPM : UPSHIFT;
        telemetry.launch = launching;
        telemetry.overtake = !replay && this.race ? this.cockpitOvertake : null;
        telemetry.delta = replay ? null : this.cockpitDelta;
        telemetry.lapLabel = replay ? null : this.cockpitLapLabel;
        telemetry.night = this.cockpitLightRig.night;
        // bloom picks the LED palette that blooms; hdr says OutputPass tone-maps the screen.
        telemetry.bloom = Boolean(this.composer && this.bloomPass);
        telemetry.hdr = Boolean(this.composer || this.lightweightAa);
        telemetry.aspect = this.camera.aspect;
        telemetry.fov = this.camera.fov;
        telemetry.hasModel = Boolean(this.carRig.model);
        telemetry.gLong = this.chaseCamera.gLong;
        telemetry.gLat = this.chaseCamera.gLat;
        telemetry.ers = replay ? this.cockpitReplayErs : this.cockpitErs;
        // Living cockpit (plan v2 §6 row 28). `events` is the feed's record,
        // set once; the latches write it from #step, #launchFrame and
        // #replayFrame whatever the camera, so a camera switch changes nothing.
        telemetry.time = this.effectTime;
        telemetry.speedMs = Math.abs(state.vForward);
        telemetry.throttle = state.throttlePedal ?? (replay ? state.throttle : this.input.throttle) ?? 0;
        telemetry.brake = state.brakePedal ?? (replay ? state.brake : this.input.brake) ?? 0;
        telemetry.replay = replay;
        telemetry.launchLit = launching ? this.launch.prevLit : 0;
        // #step writes the live estimate; the grid and the replay have none.
        if (replay || launching) {
            telemetry.shiftEta = -1;
        }
        telemetry.radio = replay ? 0 : this.feed.radioLevel(this.radioVoice?.speaking(), this.effectTime, this.radioUntil);
        // The flags are the live run's (flagZones, stepped in #step): off in replay.
        const zones = this.flagZones;
        telemetry.flagYellow = replay ? 0 : zones.yellow;
        telemetry.flagBlue = replay ? 0 : zones.blue;
        telemetry.flagOnset = zones.onset;
        telemetry.attackBehind = replay ? 0 : zones.attackBehind;
        this.devFx?.frame(this, telemetry);
        this.#updateCockpitLightRig();
        this.cockpit.update(telemetry, dt);
    }

    /**
     * The wheel's overtake state (OT ring, pill, cap light, the ERS stand-in),
     * read from the race every frame whatever the camera; the HUD keeps its
     * own 30 Hz copy. Allocation-free.
     */
    #refreshCockpitOvertake() {
        const overtake = this.cockpitOvertake;
        const entry = this.race ? this.race.playerLaps : null;
        if (entry === null) {
            overtake.available = false;
            overtake.active = false;
            overtake.charge = 0;
            return;
        }
        const charge = overtakeCharge(entry);
        overtake.available = charge > 0;
        overtake.active = entry.overtakeActive === true;
        overtake.charge = charge;
    }

    /**
     * The display's MGU-K stand-in until the sim models ERS: an estimate from
     * the pedals the car shows (the replay's are on/off), read-only like the
     * rest of K2. It runs every frame whatever the camera, so switching to the
     * cockpit mid-lap shows the charge the lap has built. Allocation-free.
     *
     * @param {number} dt
     */
    #advanceCockpitErs(dt) {
        // Warm-up and snapshot renders pass no time: nothing to integrate.
        if (!(dt > 0)) {
            return;
        }
        const replay = Boolean(this.replay && this.tvDirector?.active);
        const state = replay ? this.tvDirector.car : this.sim.state;
        advanceErsEstimate(
            replay ? this.cockpitReplayErs : this.cockpitErs,
            state.throttlePedal ?? state.throttle ?? 0,
            state.brakePedal ?? state.brake ?? 0,
            state.vForward,
            CAR.maxSpeed,
            dt,
            !replay && Boolean(this.race) && this.cockpitOvertake.active === true
        );
    }

    /**
     * Refills the cockpit light rig (K1) from the world's lights. Colours are
     * linear and pre-multiplied by intensity; the atmosphere and the night
     * lighting retune them live.
     */
    #updateCockpitLightRig() {
        const rig = this.cockpitLightRig;
        rig.sunColor.copy(this.sun.color).multiplyScalar(this.sun.intensity);
        rig.hemisphereSky.copy(this.hemisphere.color).multiplyScalar(this.hemisphere.intensity);
        rig.hemisphereGround.copy(this.hemisphere.groundColor).multiplyScalar(this.hemisphere.intensity);
        const fill = this.nightLights?.fillLight ?? null;
        if (fill && rig.fillColor) {
            rig.fillColor.copy(fill.color).multiplyScalar(fill.intensity);
        }
        rig.environmentIntensity = this.scene.environmentIntensity;
        // The level the exposure settles at (CM T5): in the broadcast style's
        // camera AE the wheel's screen washes out and darkens with the frame,
        // as one filmed through a camera does; otherwise the exposure on screen.
        rig.exposure = this.atmosphere ? this.atmosphere.exposureSteady() : this.renderer.toneMappingExposure;
        rig.tunnel = this.cockpitTunnel;
        rig.wet = this.weather === 'wet' ? 1 : 0;
        // U-ATMOS: the sun above is already dimmed for the rain; the cockpit
        // must not take its own wet key loss on top (U-SHADOW reads this).
        rig.weatherLit = this.atmosphere?.weatherLit === true;
    }

    /**
     * Eases the cockpit's tunnel light towards the portal flag, held at
     * least TUNNEL_FLAG_HOLD in each state (a scrubbed replay cannot strobe
     * it). Runs every live and replay frame, whichever camera is up, so
     * switching to the cockpit inside the tunnel starts in the tunnel light.
     * Allocation-free.
     *
     * @param {boolean} inTunnel
     * @param {number} dt
     */
    #followCockpitTunnel(inTunnel, dt) {
        const want = inTunnel ? 1 : 0;
        this.cockpitTunnelFlagAge += dt;
        if (want !== this.cockpitTunnelFlag && this.cockpitTunnelFlagAge >= TUNNEL_FLAG_HOLD) {
            this.cockpitTunnelFlag = want;
            this.cockpitTunnelFlagAge = 0;
        }
        this.cockpitTunnel = THREE.MathUtils.damp(this.cockpitTunnel, this.cockpitTunnelFlag, COCKPIT_TUNNEL_RATE, dt);
        // The mirror glass mirrors the open-sky environment map (MIRROR), which is not
        // what lies behind a car in a tunnel, lit (D5) or not: its reflection dims with
        // the eased tunnel light, to dark glass deep inside. (The car-light k left the
        // lit bore's glass at 0.7 of the open sky on screen once the exposure lifted
        // the scene: the brightest panel in the cockpit, step 5 QA.) A value write.
        // The rain's environment factor too (carFinish's weather adapter, carWeatherEnv): at dry
        // strength the glass mirrored the overcast sky as the brightest panel onboard (step 6 r2).
        // Written only when it changes: the field is boxed, so a write allocates.
        const glass = this.carRig?.carMaterials?.glass;
        if (glass) {
            const glassEnv = MIRROR.envIntensity * (this.lowPower ? MIRROR.phoneEnv : MIRROR.desktopEnv) * this.carWeatherEnv * (1 - this.cockpitTunnel);
            if (glass.envMapIntensity !== glassEnv) {
                glass.envMapIntensity = glassEnv;
            }
        }
    }

    /**
     * Ultra 1.2 (U-RIG): the camera's motion for the particles' streaks.
     * Onboard the chassis velocity (the followed car's: the replay director's
     * car in a replay), computed here: #updatePostFx's _eyeVelocity is written
     * only where a grade pass exists, so on L and P it stays 0. Elsewhere
     * Δpos/dt; a cut (the chase camera's, the TV director's, a jump over
     * 40 m or dt ≤ 0) holds last frame's; the shutter is the camera model's
     * particle shutter for this view. Frame paths only, after the camera is
     * placed (camera.js refreshes the rig's world matrix while placing the eye).
     *
     * @param {'chase'|'onboard'|'tv'} view
     * @param {number} dt
     */
    #feedParticleMotion(view, dt) {
        if (!this.visualsV2) {
            return;
        }
        const motion = this.particles.cameraMotion;
        const position = this.camera.position;
        const last = this.particleCameraPrev;
        const dx = position.x - last.x;
        const dy = position.y - last.y;
        const dz = position.z - last.z;
        if (view === 'onboard' && this.halo.visible === true) {
            const state = this.replay && this.tvDirector?.active ? this.tvDirector.car : this.sim.state;
            const eye = chassisVelocity(this.particleEyeVelocity, this.carRig.root.matrixWorld, state.vForward, state.vLateral ?? 0);
            motion[0] = eye.x;
            motion[1] = eye.y;
            motion[2] = eye.z;
        } else if (dt > 0 && dx * dx + dy * dy + dz * dz <= 1600) {
            motion[0] = dx / dt;
            motion[1] = dy / dt;
            motion[2] = dz / dt;
        } else {
            this.particleCut++;
        }
        last.copy(position);
        motion[3] = this.chaseCamera.cut + this.tvDirector.cutSerial + this.particleCut;
        const conditions = this.particleCameraConditions;
        conditions.preset = (this.atmosphere?.look ?? this.circuit.look)?.preset ?? 'day';
        conditions.wet = this.weather === 'wet';
        const profile = view === 'onboard' ? ONBOARD_STYLES[this.onboardStyle].cameraProfile : SURFACE_CAMERA_PROFILE[view] ?? 'chase';
        motion[4] = particleShutter(cameraFrame(profile, conditions, this.particleCameraFrame).shutter);
        this.particles.commitCameraMotion();
    }

    /**
     * Ultra §5.8 (U-RIG): the wet streaks' sources this frame: raceLife's lit
     * rain and endplate lamps, plus U-ROAD's floodlight heads
     * (nightLights.emitters: WET_STREAK_FLOATS records with the head's height
     * and candela, which wetStreaks lays at their specular point). Frame
     * paths only.
     *
     * @param {number} dt
     */
    #updateWetStreaks(dt) {
        const streaks = this.wetStreaks;
        if (!streaks || streaks.mesh === null) {
            return;
        }
        const wet = this.weather === 'wet' ? 1 : 0;
        // The road under the eye: the followed car's (live, grid and replay all move carRig).
        streaks.ground[0] = this.carRig.root.position.y;
        const lamps = wet > 0 ? this.raceLife.lampEmitters(this.streakSources) : 0;
        let road = wet > 0 && typeof this.nightLights?.emitters === 'function' ? this.nightLights.emitters(this.roadStreakSources) : 0;
        // The start gantry's five columns (U-ROAD decor.js), after the floodlights.
        road += wet > 0 ? this.trackGroup?.userData.gantryEmitters?.(this.roadStreakSources, road) ?? 0 : 0;
        streaks.update(dt, this.camera, wet, this.streakSources, lamps, this.roadStreakSources, road);
    }

    /**
     * S2 road motion pre-filter (U-ROAD): the road's travel during the
     * camera's exposure widens the texture footprint, and the kerb fades to
     * its block average (the desktop tiers: its grey) near its strobing
     * speed. Behind FEATURE_GAME_VISUALS_V2: without it uSurfMotion stays 0,
     * as before, and phones do not compile the filter at all; only the
     * desktop gravel's travel (step 7 W2, surfaceShader GRAVEL_MOTION: the
     * CC0 gravel flashed 4 times a second past the chase camera at Monza T1)
     * and the desktop kerb's fade (step 7 W3a, KERB_DESKTOP, RB-FLASH) take
     * it then. Frame paths only, never the warm-up or photo renders, and
     * after #updatePostFx: onboard it subtracts the shutter the grade applies
     * this very frame. No objects per frame: of the uniform doubles setMotion
     * writes only one boxes (16 B, the road's) with visuals v2; the ground's
     * travel and the kerb's fade are FloatUniforms (strobe-model-selftest
     * pins the bytes per state).
     *
     * @param {'chase'|'onboard'|'tv'} view
     * @param {number} speed m/s of the car the camera follows
     */
    #feedSurfaceMotion(view, speed) {
        if (!this.surfaceController) {
            return;
        }
        const conditions = this.surfaceCameraConditions;
        conditions.preset = (this.atmosphere?.look ?? this.circuit.look)?.preset ?? 'day';
        conditions.wet = this.weather === 'wet';
        // Onboard the profile follows the style (broadcast: the helmet cam's
        // 1/400 s by day; pilot: the eye).
        const onboard = view === 'onboard';
        const profile = onboard ? ONBOARD_STYLES[this.onboardStyle].cameraProfile : SURFACE_CAMERA_PROFILE[view] ?? 'chase';
        const frame = cameraFrame(profile, conditions, this.surfaceCameraFrame);
        // TV shots hold still while the car passes: no road travel under them. A car
        // shot rides along (tvDirector.onCar), and so does a heli on the orbit that
        // follows the car (W3a TVD-2: tvDirector.shot.follow; never the scenery's
        // helicopter): the road travels, the kerb fades engage. The stand-in has no
        // shot, so a replay still waiting for the chunk reads 0.
        const alongSpeed = view === 'tv' && !this.tvDirector.onCar && this.tvDirector.shot?.follow !== true ? 0 : Math.abs(speed);
        // The broadcast grade's shutter reprojection (T7) already smears the
        // road by gradePass.postShutter this frame (0 on a cut, a fallback
        // frame and in every other view): the road's own pre-filter keeps
        // only the rest (plan X26).
        const postShutter = onboard && this.gradePass ? this.gradePass.postShutter : 0;
        this.surfaceController.setMotion(alongSpeed, this.presentedFps, residualShutter(frame.shutter, postShutter), this.visualsV2);
    }

    /**
     * Plants the light nature's wood (vegetation.js landed), or the drawn one where the picture did not come. It has as
     * long as the ground maps have: 6 s from the construction's end (#loadTrackTextures).
     */
    async #plantWood() {
        const landed = this.trackGroup?.userData.woodLanded;
        if (!landed || this.disposed) {
            return;
        }
        const files = await this.lightNature.settled;
        if (!this.warmedUp) {
            await nextTask();
        }
        this.plantWood(files);
        await landed;
        const { terrain, sampler, vegetation } = this.trackGroup.userData;
        if (files && !this.disposed) {
            shadeFloor(terrain.mesh.geometry, sampler, [...vegetation.places.near, ...vegetation.places.far]);
        }
        // The first frame would send every picture to the GPU in one task: here each has its own.
        for (const map of [files?.map, ...Object.values(this.natureMaps)]) {
            if (!this.warmedUp) {
                await nextTask();
            }
            if (map && !this.disposed) {
                this.renderer.initTexture(map);
            }
        }
        if (!this.disposed) {
            if (files && this.lowPower) {
                const plants = new Set();
                this.trackGroup.traverse(({ name, material }) => /^(forest-cards|verge-tufts)$/.test(name) && plants.add(material));
                this.atmosphere.setPlants([...plants], rainTint(this.circuit));
            }
            setFlickerSafeFoliage(this.trackGroup, this.foliageFlickerSafe);
            setRescueFoliage(this.trackGroup, this.renderTier.tier === 'R');
        }
    }

    /**
     * Компилира шейдърите ПРЕДИ старта, докато loading екранът е горе
     * (this.ready чака). renderer.compile пуска линковането (паралелно, ако
     * има KHR_parallel_shader_compile), а ние изчакваме програмите да са
     * готови, преди двата реални кадъра, които топлят post passes-ите — иначе
     * първият composer.render() блокира главната нишка за 100–500 ms точно
     * при „Карай". Собствен poll вместо renderer.compileAsync: неговият цикъл
     * не знае за dispose и при напускане по време на зареждане би се въртял
     * вечно върху загубен контекст.
     */
    async #warmup() {
        // Ultra pass-ът е lazy, но трябва да е закачен и компилиран преди
        // loading екранът да изчезне. При жива смяна старият warm-up се отказва.
        const composerGeneration = this.composerGeneration;
        await this.composerReady;
        // Car life and the streaks (their own chunk with visualsV2): their programs link here too.
        await this.raceLifeReady;
        // The falling rain of a wet start (null in the dry; it never rejects).
        await this.raceLife?.rainReady;
        await this.carLinksReady;
        await this.tracksideReady;
        await this.dressingReady;
        await this.natureReady;
        await this.cityReady;
        // Step 7 W2.1: the cockpit chunk (never rejects): its programs link here.
        await this.cockpitReady;
        // Step 7 W7: the car's lazy parts on a desktop (the night picture, the driver); it never rejects.
        await this.finishModule?.loading;
        this.buildStands();
        await this.standsReady;
        await this.pitsReady;
        // The phone's wood: last of what lands, so the scene is the same whether its picture came early or late.
        await this.#plantWood();
        // Step 7 W5.3: behind the loading screen the compile and the first
        // frames are tasks of their own, apart from what landed last. Never
        // mid-session: a frame in between would link the new programs itself.
        if (!this.warmedUp) {
            this.#report('compile', 0, true);
            await nextTask();
            await this.#gpuCaughtUp();
        }
        if (this.disposed || composerGeneration !== this.composerGeneration) {
            return;
        }
        this.#followSun(this.sim.state.x, this.sim.surface.height, this.sim.state.z);
        this.cascadedShadows?.refreshMaterials();
        this.cascadedShadows?.update(this.carRig.root.position);
        // Soft particles take the depth texture before the compile, so their
        // SOFT programs link now, not on the race's first smoke puff or spark.
        this.particles?.syncDepthTexture();
        const materials = this.#compileScene();
        for (const material of this.shadeProbe?.compile() ?? []) {
            materials.add(material);
        }
        // The grade's onboard programs link behind the loading screen too, so
        // the first onboard frames never show a stand-in finish (postfx.js
        // compileGradePrograms). Once per pass: a warmed pass has them.
        if (this.gradePass?.onboardMaterial && this.gradePass.warmed !== true) {
            for (const material of this.room.compileGradePrograms(this.gradePass, this.renderer)) {
                materials.add(material);
            }
        }
        if (this.cameraExposure && this.cameraExposure.warmed !== true) {
            this.cameraExposure.warmed = true;
            for (const material of this.cameraExposure.compilePrograms(this.renderer)) {
                materials.add(material);
            }
        }
        if (this.onboardCarMask) {
            for (const material of this.onboardCarMask.compile(this.renderer, this.camera)) {
                materials.add(material);
            }
        }
        await this.#awaitPrograms(materials);
        if (!this.warmedUp) {
            this.#report('frames', 0, true);
            await nextTask();
            // Without the extension (Android, Firefox) three calls a program ready at once, and the first picture would
            // hold the page until the last one is linked. This fence opens when they all are, and the page stays free.
            if (!this.renderer.extensions.has('KHR_parallel_shader_compile')) {
                await this.#gpuCaughtUp(20000);
            }
        }
        if (this.disposed || composerGeneration !== this.composerGeneration) {
            return;
        }
        // renderer.compile не топли post passes-ите — трябват реални кадри.
        // They also draw the cockpit when the player may pick it, so its
        // textures and buffers upload now instead of on the first C press.
        // Visibility is only touched around these synchronous renders: the
        // loop draws between awaits and #warmup also runs mid-session.
        // Not while there is neither a cockpit (a chase start builds it later) nor a grade for its view (a phone has none):
        // then nothing below would change but one more picture, an eighth of the longest task of a phone's load.
        const warmCockpit = this.cockpitAllowed && !this.halo.visible && (this.cockpit !== null || this.composer !== null);
        if (warmCockpit) {
            this.halo.visible = true;
        }
        // Every particle pool draws in these frames too (empty ones invisibly),
        // so the driver's first-draw work on their programs happens here.
        this.particles?.setWarmDraw(true);
        const unculledCasters = this.#unculledShadowCasters();
        try {
            this.#render();
            this.#render();
            // The mask's target storage and first draw, behind the loading screen too.
            this.onboardCarMask?.warm(this.renderer, this.camera);
        } finally {
            for (const object of unculledCasters) {
                object.frustumCulled = true;
            }
            this.particles?.setWarmDraw(false);
            if (warmCockpit) {
                this.halo.visible = false;
            }
        }
        if (GOVERNOR_DIAG_FORCE !== null) {
            // After the frames above, which link what a shipped Game links (every lever up).
            this.#applyLevers();
        }
        if (warmCockpit && !this.running && this.attractId === null) {
            // Nothing will redraw a paused or not-yet-started canvas: leave a
            // frame without the warm-up cockpit on it. A running loop (or the
            // attract demo) overwrites it on its next frame anyway, and a third
            // full render would only lengthen the hitch the governor just saw.
            this.#render();
        }
    }

    /**
     * renderer.compile links no shadow-depth program, and the shadow pass
     * draws only the casters inside a cascade. So a depth variant whose
     * casters all stand outside the start's cascades linked mid-run, after
     * КАРАЙ: decor's instanced-colour casters under the short 'low' CSM of a
     * Game built at a learnt stage 2 (W1.9 review). For the warm-up frames
     * one visible caster per variant (its depth material, object kind and
     * the material state three's getDepthMaterial reads) is left unculled,
     * so every variant links behind the loading screen.
     *
     * @returns {THREE.Object3D[]} The casters #warmup culls again
     */
    #unculledShadowCasters() {
        const casters = [];
        if (!this.renderer.shadowMap.enabled) {
            return casters;
        }
        const variants = new Set();
        this.scene.traverseVisible((object) => {
            if (!object.isMesh || !object.castShadow || !object.frustumCulled) {
                return;
            }
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            const variant = [
                object.customDepthMaterial?.id ?? '-',
                object.isBatchedMesh === true,
                object.isInstancedMesh === true,
                Boolean(object.instanceColor),
                object.isSkinnedMesh === true,
                Boolean(object.morphTargetInfluences),
                ...materials.map((material) => `${material?.side}/${material?.shadowSide}/${Boolean(material?.alphaTest > 0 && (material.map || material.alphaMap))}/${Boolean(material?.displacementMap)}`),
            ].join('|');
            if (!variants.has(variant)) {
                variants.add(variant);
                object.frustumCulled = false;
                casters.push(object);
            }
        });

        return casters;
    }

    /**
     * renderer.compile for the target the scene is really drawn into. The
     * composer and lightweightAa draw it into a linear HalfFloat target, whose
     * programs (no tone mapping, linear output) differ from the canvas ones;
     * three picks the variant only from whether a non-XR target is bound, not
     * from its size. compile walks hidden meshes too, so the chase-hidden
     * cockpit, its early-Z mask and the halo ghost are included.
     * Step 7 W3a D7-7: `root` compiles a part of the scene, with the
     * scene's lights (the lazy cockpit: the camera's subtree).
     *
     * @param {THREE.Object3D} [root]
     * @returns {Set<THREE.Material>}
     */
    #compileScene(root = this.scene) {
        const previousTarget = this.renderer.getRenderTarget();
        const target = this.composerTarget
            ?? (this.lightweightAa ? new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }) : null);
        try {
            this.renderer.setRenderTarget(target);
            return this.renderer.compile(root, this.camera, this.scene);
        } finally {
            this.renderer.setRenderTarget(previousTarget);
            if (target !== null && target !== this.composerTarget) {
                target.dispose();
            }
        }
    }

    /**
     * Step 7 W5.3: resolves when the browser's GPU process has come through what it was given. After the last phase it
     * still paints the phases' 2D canvases (0.1 s of it at a first start, 0.35 s with a forest), and programs sent to it
     * meanwhile hold their task until it is done. A fence tells when, looked at between tasks, so the page stays free.
     * One that never opens holds the load for `limit` ms and no longer; a lost context gives none.
     *
     * @param {number} [limit]
     * @returns {Promise<void>}
     */
    async #gpuCaughtUp(limit = 2000) {
        if (this.disposed) {
            return;
        }
        const gl = this.renderer.getContext();
        const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const end = performance.now() + limit;
        do {
            await new Promise((resolve) => {
                setTimeout(resolve, 10);
            });
            if (this.disposed) {
                return;
            }
        } while (fence !== null && gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED && performance.now() < end);
        gl.deleteSync(fence);
    }

    /**
     * @param {Set<THREE.Material>} materials Върнати от renderer.compile
     * @returns {Promise<void>}
     */
    #awaitPrograms(materials) {
        const all = materials.size;
        let waiting = all;

        return new Promise((resolve) => {
            const check = () => {
                if (this.disposed) {
                    resolve();
                    return;
                }
                for (const material of materials) {
                    const program = this.renderer.properties.get(material).currentProgram;
                    if (!program || program.isReady()) {
                        materials.delete(material);
                    }
                }
                if (materials.size < waiting) {
                    waiting = materials.size;
                    this.#report('programs', (1 - waiting / all) * (PROGRESS.frames - PROGRESS.programs));
                }
                if (materials.size === 0) {
                    resolve();
                    return;
                }
                setTimeout(check, 10);
            };
            check();
        });
    }

    /**
     * Духът от localStorage: {frames, lapTicks, sectorsMs} или null.
     */
    #loadGhost() {
        try {
            const raw = localStorage.getItem(ghostKey(this.track.slug));
            if (!raw) {
                return null;
            }
            const parsed = JSON.parse(raw);
            if (parsed.v !== SIM_VERSION) {
                return null; // стар запис от друга физика — не е честен съперник
            }
            const lapTicks = parsed.lapTicks;
            if (!Number.isInteger(lapTicks) || lapTicks <= 0) {
                return null;
            }
            const frames = decodeFrames(parsed.frames);
            if (!frames) {
                return null;
            }
            return {
                frames,
                lapTicks,
                // Saved with the ghost since the split chip; derived once for an older save.
                sectorsMs: validSectors(parsed.sectorsMs, ticksToMs(lapTicks))
                    ?? sectorsFromFrames(this.track, frames, FRAME_EVERY, lapTicks),
            };
        } catch {
            return null;
        }
    }

    /**
     * Официалният дух на Падок (public/game-ghosts, scripts/game/build-ghosts.mjs):
     * еталонна обиколка на автопилота — показва се, докато нямаш собствена.
     */
    async #loadOfficialGhost() {
        try {
            // The address has no version and the server gives it no lifetime, so a browser may keep a ghost of the old
            // physics for weeks; the version check below would then drop it without a word. 'no-cache' asks every time.
            // Without a network (a laptop that wakes up on a lost context) the browser's own copy will do. Low priority:
            // `ready` does not wait for it, but on six connections it went ahead of a ground map that `ready` waits for.
            const response = await fetch(`/game-ghosts/${this.track.slug}.json`, { cache: 'no-cache', priority: 'low' })
                .catch(() => fetch(`/game-ghosts/${this.track.slug}.json`, { cache: 'force-cache' }));
            if (!response.ok) {
                return;
            }
            const parsed = await response.json();
            await this.built;
            // Междувременно играчът може да е направил своя обиколка — тя печели.
            if (parsed.v !== SIM_VERSION || this.disposed || this.ghost) {
                return;
            }
            const frames = decodeFrames(parsed.frames);
            if (!frames || !Number.isInteger(parsed.lapTicks) || parsed.lapTicks <= 0) {
                return;
            }
            this.ghost = {
                frames,
                lapTicks: parsed.lapTicks,
                // build-ghosts.mjs writes the sim's own sector times.
                sectorsMs: validSectors(parsed.sectorsMs, ticksToMs(parsed.lapTicks))
                    ?? sectorsFromFrames(this.track, frames, FRAME_EVERY, parsed.lapTicks),
                // Бронз / Сребро / Злато (C3, build-ghosts): the page reads them
                // (lapTiers.js officialTiers); the ghost's own lap is Сребро.
                tiers: parsed.tiers !== null && typeof parsed.tiers === 'object' ? parsed.tiers : null,
                official: true,
            };
            if (!this.rivalGhost && !this.raceRival) {
                tintGhostRig(this.ghostRig, GHOST_TINTS.official); // златист = официалният
            }
            this.#emitTarget();
            // Ако pre-start екранът още стои — духът тръгва като демо.
            this.#startDemo();
        } catch {
            // Няма официален дух за тази писта — нищо страшно.
        }
    }

    /** Подменя процедурния дух с холограмата на P26 (LOD1, без шлем и сянка). */
    #upgradeGhostRig(template) {
        if (!template || this.disposed || !this.ghostRig) {
            return;
        }
        const tint = this.rivalGhost || this.raceRival ? GHOST_TINTS.rival : this.ghost?.official ? GHOST_TINTS.official : GHOST_TINTS.personal;
        const previous = this.ghostRig;
        let next;
        try {
            next = buildGhostRigFromTemplate(template, tint);
        } catch (error) {
            // The stand-in hologram keeps driving: a ghost is never worth a failed game.
            console.error('Падок P26: the ghost car could not be built; the stand-in stays.', error);
            return;
        }
        next.root.visible = previous.root.visible;
        next.root.position.copy(previous.root.position);
        next.root.quaternion.copy(previous.root.quaternion);
        this.scene.add(next.root);
        this.scene.remove(previous.root);
        previous.dispose?.();
        this.ghostRig = next;
    }

    /**
     * Пази новия рекорден дух (тихо — квотата на localStorage не е гарантирана).
     *
     * @param {Float32Array} frames
     * @param {number} lapTicks
     * @param {Array<number|null>|null} [sectorsMs] The lap's sector times (sim event)
     */
    #saveGhost(frames, lapTicks, sectorsMs = null) {
        // Духът в паметта се обновява ВИНАГИ — квотата на localStorage може
        // да провали само персистирането, не тазсесийния съперник.
        if (this.ghost?.official && !this.rivalGhost && !this.raceRival) {
            tintGhostRig(this.ghostRig, GHOST_TINTS.personal); // вече е личният, син
        }
        const sectors = validSectors(sectorsMs, ticksToMs(lapTicks))
            ?? sectorsFromFrames(this.track, frames, FRAME_EVERY, lapTicks);
        this.ghost = { frames, lapTicks, sectorsMs: sectors };
        this.ghostDriver?.reset();
        this.#emitTarget();

        try {
            localStorage.setItem(
                ghostKey(this.track.slug),
                JSON.stringify({ v: SIM_VERSION, lapTicks, sectorsMs: sectors, frames: encodeFrames(frames) })
            );
        } catch {
            // Пълно/блокирано хранилище — духът просто не се запазва за после.
        }
    }

    /**
     * The lap the player is measured against, in the order the ghost car
     * shows it: a rival's from the leaderboard, else the personal best on
     * this device, else the official ghost. A race has none (its reference
     * is the field). Sector times are the sim's own, or derived from the
     * frames (ghostSectors.js); null when neither is known.
     *
     * The official ghost is „Чичо Падок“ (owner answer D7-4) and carries its
     * targets from its JSON (C6: Бронз / Сребро / Злато; its own lap is Сребро).
     *
     * @returns {{kind: 'official'|'personal'|'rival', lapMs: number,
     *            sectorsMs: number[]|null, name: string|null,
     *            tiers?: object|null}|null}
     */
    getTarget() {
        if (this.race || this.disposed) {
            return null;
        }
        const rival = this.rivalGhost;
        if (rival) {
            return {
                kind: 'rival',
                lapMs: rival.lapMs,
                sectorsMs: rival.sectorsMs ? [...rival.sectorsMs] : null,
                name: typeof rival.name === 'string' && rival.name !== '' ? rival.name : null,
            };
        }
        const ghost = this.ghost;
        if (!ghost) {
            return null;
        }

        return {
            kind: ghost.official ? 'official' : 'personal',
            lapMs: ticksToMs(ghost.lapTicks),
            sectorsMs: ghost.sectorsMs ? [...ghost.sectorsMs] : null,
            name: ghost.official ? 'Чичо Падок' : null,
            tiers: ghost.official ? ghost.tiers ?? null : null,
        };
    }

    /** Tells the page the target changed (a ghost loaded, a new PB, a rival, a mode). */
    #emitTarget() {
        this.#notify(this.onTargetChange, this.getTarget());
    }

    #placeCameraBehindCar() {
        const state = this.sim.state;
        if (this.chaseCamera) {
            this.chaseCamera.setMode(this.cameraMode);
            this.chaseCamera.snap(state, this.sim.surface);
            return;
        }
        const forwardX = Math.sin(state.heading);
        const forwardZ = Math.cos(state.heading);

        this.camera.position.set(
            state.x - forwardX * CAMERA.distance,
            this.sim.surface.height + CAMERA.height,
            state.z - forwardZ * CAMERA.distance
        );
        this.camera.lookAt(state.x, this.sim.surface.height + 0.6, state.z);
    }

    #bindEvents() {
        this.onKeyDown = (event) => {
            // A failed game (lost context, refused shader) may still sit under
            // its result screen until the page rebuilds it: R must not restart
            // a run on a dead canvas.
            if (this.failed) {
                return;
            }
            if (!shouldCaptureGameKey(event, this.started)) {
                this.keys.delete(event.code);
                return;
            }
            if (INTERESTING_KEYS.has(event.code)) {
                event.preventDefault();
                this.keys.add(event.code);
            }

            // R преди старта би убил attract демото зад pre-start екрана
            // (reset → stopReplay нулира replay и цикълът му умира на място) —
            // рестартът има смисъл само след „Карай".
            if (event.code === 'KeyR' && this.started) {
                this.reset(true);
            }

            // C превключва chase ↔ бордова (halo) камера (не и в ТВ реплей).
            if (event.code === 'KeyC' && !event.repeat && this.cockpitAllowed) {
                this.setCameraMode(this.cameraMode === 'chase' && !this.cockpitLoad.wanted ? 'onboard' : 'chase');
            }

            // M заглушава/пуска звука (и в реплея).
            if (event.code === 'KeyM' && !event.repeat) {
                this.setMuted(!this.sound.muted());
            }

            // T: a visor tear-off (the cockpit view only, tearOff checks it;
            // the visor applies its gates). V, the onboard style, belongs to the page.
            if (event.code === 'KeyT' && !event.repeat && this.cockpitAllowed) {
                this.tearOff();
            }

            // Ръчна трансмисия: W = нагоре, S = надолу (веднъж на натискане —
            // event.repeat спира повтарянето при задържане).
            if (this.manualTransmission && !event.repeat) {
                if (event.code === 'KeyW') {
                    shiftUp(this.drivetrain);
                } else if (event.code === 'KeyS') {
                    shiftDown(this.drivetrain);
                }
            }
        };

        this.onKeyUp = (event) => {
            this.keys.delete(event.code);
        };

        // Alt-Tab по време на завой оставя клавиша „натиснат" завинаги.
        // Звукът също спира: за разлика от visibilitychange, blur хваща и
        // фокус към ДРУГО приложение при все още видим браузър (Windows) —
        // иначе двигателят бучи, докато човекът си гледа пощата.
        this.onBlur = () => {
            this.keys.clear();
            this.touch.throttle = 0;
            this.touch.brake = 0;
            this.touch.steer = 0;
            this.pause();
        };
        this.onFocus = () => {
            if (!document.hidden && !this.pauseHeld) {
                this.resume();
            }
        };

        // В скрит таб rAF спира, но Web Audio продължава — двигателят би
        // бучал на замразени обороти до безкрай. Спираме/пускаме със скриването.
        // pauseHeld: the page's pause sheet holds the run (W1.11); only its
        // „Продължи“ resumes, after a 3-2-1.
        this.onVisibility = () => {
            if (document.hidden) {
                this.keys.clear();
                this.pause();
            } else if (!this.pauseHeld) {
                this.resume();
            }
        };

        window.addEventListener('keydown', this.onKeyDown);
        window.addEventListener('keyup', this.onKeyUp);
        window.addEventListener('blur', this.onBlur);
        window.addEventListener('focus', this.onFocus);
        document.addEventListener('visibilitychange', this.onVisibility);
    }

    #unbindEvents() {
        window.removeEventListener('keydown', this.onKeyDown);
        window.removeEventListener('keyup', this.onKeyUp);
        window.removeEventListener('blur', this.onBlur);
        window.removeEventListener('focus', this.onFocus);
        document.removeEventListener('visibilitychange', this.onVisibility);
        this.canvas.removeEventListener('webglcontextlost', this.onContextLostEvent);
    }

    /**
     * The run is decided: the solo lap is in, or the race flag has fallen
     * (raceResult is set by #finishRace on the flag, before the field is
     * classified). Auto-throttle and the braking cue stop driving then.
     *
     * @returns {boolean}
     */
    #isRunOver() {
        return this.race ? this.raceResult !== null : this.sim.phase === 'finished';
    }

    /** @param {number} dt Frame time, s (the steering assist's ramp) */
    #readInput(dt) {
        // Директни проверки, без closure/rest-масиви — извиква се на всеки кадър.
        // При ръчна трансмисия W/S са за смяна на предавка → само стрелките карат.
        const keys = this.keys;
        const ws = !this.manualTransmission;
        const throttle = keys.has('ArrowUp') || (ws && keys.has('KeyW')) ? 1 : 0;
        const brake = keys.has('ArrowDown') || keys.has('Space') || (ws && keys.has('KeyS')) ? 1 : 0;
        const steer =
            (keys.has('ArrowLeft') || keys.has('KeyA') ? -1 : 0) +
            (keys.has('ArrowRight') || keys.has('KeyD') ? 1 : 0);

        this.input.brake = Math.max(brake, this.touch.brake);
        // The automatic throttle's inputs: the brake, and while racing the lap
        // and the nearest car ahead in the lane (also the braking cue's
        // traffic), once per frame on the state the last frame left.
        const inputs = this.autoThrottleInputs;
        const race = this.raceResult === null ? this.race : null;
        inputs.brake = this.input.brake;
        inputs.raceLap = race ? Math.max(1, race.playerLaps.laps) : 0;
        if (race) {
            laneTrafficAhead(this.sim, race.opponents, inputs);
        } else {
            inputs.aheadGapM = Infinity;
        }
        inputs.lift = needsLift(this.sim, this.autoThrottlePlan);
        // Авто-газ: пълна газ, освен когато спираш (спирачката вдига газта), в
        // първата обиколка на състезание колата отпред те доближава бързо, или с
        // помощта при завиване колата е на плана или на границата на предните
        // гуми (autoThrottle.js). Иначе нормалната газ от клавиатура/тъч. It drives
        // only the run: once the solo lap is in (or the race is over) the car
        // coasts under the result screen instead of flooring it into the first
        // wall. The trace is closed by then; either way it records the input as
        // played.
        const runOver = this.#isRunOver();
        this.input.throttle = this.autoThrottle && !runOver
            ? this.autoThrottlePolicy.throttle(inputs)
            : Math.max(throttle, this.touch.throttle);

        // Дясноориентирана three.js сцена + chase камера зад колата → физическото
        // „надясно" (+x) се РЕНДЕРИРА вляво на екрана. Обръщаме тук (клавиатура и
        // тъч наведнъж), за да съвпада натиснатата посока с видяната. Физиката
        // (physics.js) остава недокосната — тя е чиста функция за replay.
        const merged = steer !== 0 ? steer : this.touch.steer;
        // „Помощ при завиване“: the digital steering (keys, the steering zone) on
        // the car's speed, the steering zone's sideways speed (the shaper's slide
        // rule; a key press gets none: it cost the keyboard more than it gave,
        // a late one above all, W3b INPUT r1) and this frame's time, recorded as
        // played; the stick below writes over it and is never shaped. The
        // sideways speed is negated with the steer, so a press into the slide is
        // the counter-steer of physics.js.
        this.input.steer = -(this.steerAssist ? this.steerShaper.shape(merged, this.sim.state.vForward, dt, steer !== 0 ? 0 : -this.sim.state.vLateral) : merged);

        // Аналогов стик + тригери. Модулът пише само при реален вход, така че
        // неутрален включен контролер не изтрива клавиатурата или тъча.
        readGamepad(this.input);
        // Y: a visor tear-off (presentation only; the visor applies its gates).
        if (consumeTearOff()) {
            this.tearOff();
        }
        if (this.manualTransmission) {
            const shift = consumeShift();
            if (shift > 0) {
                shiftUp(this.drivetrain);
            } else if (shift < 0) {
                shiftDown(this.drivetrain);
            }
        } else {
            consumeShift();
        }
    }

    /**
     * Летящата обиколка завърши: духът се обновява при рекорд, кадрите остават
     * за ТВ реплея, а трейсът тръгва към UI-а (и оттам — към сървъра).
     *
     * @param {object} event Събитието от sim.tick
     */
    #onLapFinished(event) {
        this.#notify(this.onLapCompleted, { lapMs: event.lapMs, valid: event.valid, untimed: false });
        // Състезание: няма резултатен екран по средата — race.js вече е
        // въоръжил следващата обиколка в същия тик. Кадрите на ПОСЛЕДНАТА
        // обиколка хранят ТВ реплея на подиума; финалът идва от #finishRace.
        if (this.race) {
            if (event.frames) {
                this.lastLapFrames = event.frames;
                this.lastLapMs = event.lapMs;
            }
            return;
        }

        // What this lap was driven against, before a new personal best below
        // becomes the target of the next one.
        const target = this.getTarget();

        if (event.frames) {
            this.lastLapFrames = event.frames;
            this.lastLapMs = event.lapMs;

            // Духът е еталонът за СОЛО атака — обиколка, „подпомогната" от
            // удари/драфт в състезание, не бива да го замърсява. Официалният
            // дух е само заместител: ПЪРВАТА ти валидна обиколка го измества,
            // дори да е по-бавна — иначе личният рекорд изобщо не се записва,
            // докато не биеш автопилота.
            if (
                event.valid &&
                this.opponents.length === 0 &&
                (this.ghost === null || this.ghost.official || event.lapTicks < this.ghost.lapTicks)
            ) {
                // Камбанка само за истинско подобрение (не за първата/официалния).
                if (this.ghost !== null && !this.ghost.official && event.lapTicks < this.ghost.lapTicks) {
                    this.sound.recordChime();
                    // W4.15: the stands cheer a personal best.
                    this.sound.cheer(0.6);
                }
                this.#saveGhost(event.frames, event.lapTicks, event.sectorsMs);
            }
        }

        // Дотук стигат само соло обиколки (състезанието излезе по-горе) —
        // затова времето е възпроизводимо и може да върви към класацията.
        this.onFinish({
            lapMs: event.lapMs,
            sectorsMs: event.sectorsMs,
            valid: event.valid,
            // Where and why an invalid lap was lost ({progress, reason}), for
            // the close-out; null for a valid lap.
            invalidation: event.invalidation ?? null,
            // The lap it was driven against (the result's „Цел“ line).
            target,
            // Записът на входа — доказателството на обиколката за сървъра.
            trace: event.trace ? encodeTrace(event.trace) : null,
            simVersion: SIM_VERSION,
        });
    }

    /**
     * Една стъпка на цялото поле през race.js — същата функция, която
     * сървърът преиграва. Тук остава само презентацията: предишните позиции
     * за интерполация и най-силният удар с участие на играча (искри + звук).
     *
     * @returns {object|null} Завършена хронометрирана обиколка на играча
     */
    #stepRaceTick() {
        for (const opp of this.opponents) {
            const os = opp.sim.state;
            opp.prevX = os.x;
            opp.prevZ = os.z;
            opp.prevHeading = os.heading;
        }

        // The player's best lap as it was: race.js folds a finishing lap in inside the tick.
        this.feed.beforeRaceStep(this.race);
        const step = stepRace(this.race, this.input);
        const state = this.sim.state;

        for (const event of this.race.events) {
            this.#radioEvent(event);
        }
        if (step.classified) {
            const classification = this.#raceClassificationView();
            this.#notify(this.onRaceClassification, {
                position: this.race.result.finalPosition,
                classification,
                standings: standingsOf(classification),
            });
        }

        for (const contact of this.race.contacts) {
            if (contact.a !== state && contact.b !== state) {
                continue;
            }
            if (contact.impulse < 1.2) {
                continue;
            }
            if (this.pendingImpact === null || contact.impulse > this.pendingImpact.impulse) {
                this.pendingImpact = contact;
            }
        }

        return step.playerEvent;
    }

    /** Броячът на обиколките на играча: в състезание е този на race.js. */
    #resetPlayerRace() {
        this.playerRace = this.race ? this.race.playerLaps : { laps: 0, lastProgress: this.sim.lastProgress };
        this.outLapReported = false;
        // The wheel's race fields start empty until the next HUD tick fills them.
        this.cockpitOvertake.available = false;
        this.cockpitOvertake.active = false;
        this.cockpitOvertake.charge = 0;
        this.cockpitDelta = null;
        this.cockpitLap = -1;
        this.cockpitLapLabel = null;
        resetErsEstimate(this.cockpitErs);
        // Every caller puts the car on the race grid or the solo spawn on the
        // final straight: never in a tunnel (solo-spawn-selftest proves the
        // spawn for every circuit).
        this.cockpitTunnel = 0;
        this.cockpitTunnelFlag = 0;
        this.cockpitTunnelFlagAge = TUNNEL_FLAG_HOLD;
        this.radio = createRadioState();
        this.radioVoice?.clear();
        this.#resetRaceRivalTiming();
        // A new run for the wheel: running envelopes, latches, the radio
        // light and the flags start over (the flag posts are stowed now, as
        // the grid renders no #step).
        this.cockpitEvents.generation++;
        this.feed.reset();
        this.radioUntil = -1;
        this.attackBehindGap = null;
        this.teleportFrame = false;
        this.lastGuardedShift = 0;
        this.flagZones.reset();
        this.#waveFlagPosts();
        // The car's life starts over (its transients on the next frame), with
        // full batteries, dark lamps, a clean car and no haze or veil.
        this.playerLifeSnap = true;
        this.raceLife?.reset();
        // A fresh stack of films (a race grid's is a little dustier), and the
        // exposure opens on the new place instead of easing over from the last.
        this.visor?.reset(this.race !== null);
        this.exposureSnapPending = true;
    }

    /**
     * The marshal posts flagZones names wave their flag as they always have
     * (FLAG_POST) and light their LED panel; a post dropped from the set is
     * stowed and dark again. Changes are applied when the set's serial
     * moves, the wave every frame. Allocation-free.
     */
    #waveFlagPosts() {
        const zones = this.flagZones;
        const posts = this.marshalPosts;
        const lit = this.litPosts;
        if (zones.postSerial !== this.flagPostSerial) {
            this.flagPostSerial = zones.postSerial;
            for (let q = 0; q < this.litPostCount; q++) {
                const post = posts[lit[q]];
                if (post && !zones.hasPost(lit[q])) {
                    post.pivot.rotation.z = FLAG_POST.stowed;
                    post.panel.emissiveIntensity = 0;
                }
            }
            this.litPostCount = 0;
            for (let q = 0; q < zones.postCount; q++) {
                const post = posts[zones.posts[q]];
                if (!post) {
                    continue;
                }
                lit[this.litPostCount++] = zones.posts[q];
                if (post.panel.emissiveIntensity !== FLAG_POST.panel) {
                    post.panel.emissiveIntensity = FLAG_POST.panel;
                }
            }
        }
        if (this.litPostCount === 0) {
            return;
        }
        const wave = FLAG_POST.rest + Math.sin(this.effectTime * FLAG_POST.rate) * FLAG_POST.amp;
        for (let q = 0; q < this.litPostCount; q++) {
            posts[lit[q]].pivot.rotation.z = wave;
        }
    }

    /**
     * Stows every lit marshal post (flag down, LED panel dark) for a TV
     * replay or the attract demo: #waveFlagPosts runs only from live frames,
     * so a yellow zone still active at the flag would otherwise keep its
     * panel lit and its flag frozen mid-wave through the replay. The serial
     * is invalidated, so the next live frame re-lights whatever flagZones
     * still names.
     */
    #stowFlagPosts() {
        const posts = this.marshalPosts;
        for (let q = 0; q < this.litPostCount; q++) {
            const post = posts[this.litPosts[q]];
            if (post) {
                post.pivot.rotation.z = FLAG_POST.stowed;
                post.panel.emissiveIntensity = 0;
            }
        }
        this.litPostCount = 0;
        this.flagPostSerial = -1;
    }

    /** Хронометражът на задочния съперник тръгва от слота на играча. */
    #resetRaceRivalTiming() {
        if (!this.raceRival) {
            return;
        }
        if (!this.race) {
            this.raceRival.timing = null;
            return;
        }
        this.raceRival.timing = {
            laps: 0,
            lastProgress: gridSlot(this.track, this.race.playerLaps.gridIndex).progress,
            timingPoint: -1,
            passTicks: new Float64Array(this.race.timingPoints).fill(-1),
            finished: false,
        };
        this.ghostDriver?.reset();
    }

    /**
     * Радар за кола отстрани: колко близо е най-близката кола отляво и отдясно
     * на ЕКРАНА (0..1). Страничната ос на физиката (cos h, −sin h) се рендерира
     * наляво — виж бележката при vLateral в physics.js.
     *
     * @returns {{left: number, right: number}}
     */
    #radar() {
        const state = this.sim.state;
        const sin = Math.sin(state.heading);
        const cos = Math.cos(state.heading);
        let left = 0;
        let right = 0;

        for (const opp of this.opponents) {
            if (opp.sim.recovering) {
                continue;
            }
            const dx = opp.sim.state.x - state.x;
            const dz = opp.sim.state.z - state.z;
            const along = dx * sin + dz * cos;
            const lateral = dx * cos - dz * sin;
            const side = Math.abs(lateral);
            if (Math.abs(along) > RADAR_ALONG || side > RADAR_LATERAL || side < 0.6) {
                continue;
            }
            const closeness = Math.min(1, (RADAR_LATERAL - side) / 3) * Math.min(1, (RADAR_ALONG - Math.abs(along)) / 2);
            if (lateral > 0) {
                left = Math.max(left, closeness);
            } else {
                right = Math.max(right, closeness);
            }
        }

        return { left, right };
    }

    /**
     * Радиото: кратко съобщение + глас (или сигнал, ако гласът е изключен
     * или клиповете не са генерирани). Наказанията минават винаги,
     * останалото — най-много едно на RADIO_GAP_TICKS.
     *
     * @param {string} text Текстът на екрана (с точните секунди)
     * @param {'info'|'good'|'bad'} tone
     * @param {boolean} [priority]
     * @param {string[]} [voice] Клиповете от radioPhrases.json, по ред
     */
    #say(text, tone, priority = false, voice = []) {
        const clock = this.race?.clock ?? 0;
        if (!priority && clock - this.radio.lastSaid < RADIO_GAP_TICKS) {
            return;
        }
        this.radio.lastSaid = clock;
        this.radio.sequence++;
        if (this.radioVoiceEnabled && voice.length > 0 && this.radioVoice?.available()) {
            // The tone comes back through onMissingClip if a clip is not there.
            this.radioVoice.say(voice, priority, tone);
        } else {
            this.#radioFallback(tone);
        }
        this.#notify(this.onRaceMessage, { id: this.radio.sequence, text, tone });
    }

    /**
     * Радио без глас: сигнал (нисък за лоша новина) и светлината РАДИО на
     * волана за дължината на един клип. И когато гласът е изключен, и когато
     * клип на съобщението липсва (W4.15).
     *
     * @param {'info'|'good'|'bad'} tone
     */
    #radioFallback(tone) {
        this.sound.beep(tone === 'bad' ? 560 : 1320, 0.05);
        // No voice to follow: the wheel's RADIO light runs for a clip's length.
        this.radioUntil = this.effectTime + RADIO_TEXT_SECONDS;
    }

    /** Събития от race.js (наказания, грешки, режим за изпреварване) → радио. */
    #radioEvent(event) {
        const race = this.race;
        const me = race.playerLaps;
        const name = (entry) => BOT_NAMES[entry.opponentIndex % BOT_NAMES.length];
        const clip = (entry, phrase) => `bot-${entry.opponentIndex % BOT_NAMES.length}-${phrase}`;

        if (event.type === 'penalty' && event.entry === me) {
            const contact = event.reason === 'contact';
            this.#say(
                // SIM v4: only a cut that gained time costs +5 s. The clip
                // („…Излезе от пистата.“) stays true, so its id is kept.
                contact ? '+5 с — удар отзад' : '+5 с — срязан завой',
                'bad',
                true,
                [contact ? 'penalty-contact' : 'penalty-track']
            );
        } else if (event.type === 'penalty' && event.reason === 'contact' && event.victim === me) {
            this.#say(`${name(event.entry)}: +5 с за удара в теб`, 'good', true, [clip(event.entry, 'penalty')]);
        } else if (event.type === 'mistake' && race.result === null) {
            let along = event.entry.sim.lastProgress - me.lastProgress;
            if (along < -0.5) along += 1;
            if (along > 0.5) along -= 1;
            if (Math.abs(along * this.track.length) <= RADIO_MISTAKE_RANGE) {
                this.#say(
                    event.big ? `${name(event.entry)} излезе от пистата!` : `${name(event.entry)} изпусна спирането`,
                    'info',
                    false,
                    [clip(event.entry, event.big ? 'off' : 'mistake')]
                );
            }
        } else if (event.type === 'overtake' && event.entry === me) {
            // The energy is armed at a detection point whether or not the radio speaks.
            this.feed.otArmed(this.effectTime);
            this.#say('Изпреварване: +0,5 МДж', 'good', false, ['overtake']);
        }
    }

    /**
     * Радио от състоянието на полето (30 Hz): смяна на позиция, атака отзад,
     * последна обиколка, разлика до задочния съперник на линията.
     */
    #radioTelemetry(rows, position) {
        const race = this.race;
        const radio = this.radio;
        const me = race.playerLaps;
        // The wheel's attack chevron (flagZones attackBehind) reads the gap, cooldown or not.
        this.attackBehindGap = null;
        if (race.result !== null || race.clock < RADIO_POSITION_SETTLE_TICKS * 5) {
            radio.position = position;
            return;
        }

        const field = rows.filter((row) => !row.isRival);
        const mine = field.findIndex((row) => row.isPlayer);

        if (radio.position === null) {
            radio.position = position;
        } else if (position !== radio.position) {
            if (radio.pendingPosition !== position) {
                radio.pendingPosition = position;
                radio.pendingSince = race.clock;
            } else if (race.clock - radio.pendingSince >= RADIO_POSITION_SETTLE_TICKS) {
                const gained = position < radio.position;
                const other = field[gained ? mine + 1 : mine - 1];
                if (other?.name) {
                    const bot = other.entry.opponentIndex % BOT_NAMES.length;
                    this.#say(
                        gained ? `П${position}! Изпревари ${other.name}` : `${other.name} те изпревари — П${position}`,
                        gained ? 'good' : 'bad',
                        false,
                        gained
                            ? [`bot-${bot}-passed`, `gained-p${position}`]
                            : [`bot-${bot}-passes`, `lost-p${position}`]
                    );
                }
                radio.position = position;
                radio.pendingPosition = null;
            }
        } else {
            radio.pendingPosition = null;
        }

        if (!radio.lastLapSaid && race.totalLaps > 1 && me.laps === race.totalLaps) {
            radio.lastLapSaid = true;
            this.#say('Последна обиколка!', 'info', true, ['last-lap']);
        }

        const behind = field[mine + 1];
        if (behind && behind.name) {
            const gap = raceGap(race, behind.entry, me);
            const seconds = gap.ticks === null ? null : gap.ticks * FIXED_DT;
            this.attackBehindGap = seconds;
            const lastWarned = radio.attackSaid.get(behind.name) ?? -Infinity;
            if (seconds !== null && seconds <= RADIO_ATTACK_GAP && race.clock - lastWarned >= RADIO_ATTACK_COOLDOWN_TICKS) {
                radio.attackSaid.set(behind.name, race.clock);
                this.#say(`${behind.name} е на ${bgSeconds(seconds * 1000, 1)} зад теб`, 'info', false, [
                    `bot-${behind.entry.opponentIndex % BOT_NAMES.length}-attack`,
                ]);
            }
        }

        const rival = this.raceRival?.timing;
        if (rival && me.laps >= 2 && me.laps !== radio.rivalLapSaid && me.laps <= race.totalLaps) {
            radio.rivalLapSaid = me.laps;
            const rivalAhead = rival.laps + rival.lastProgress > me.laps + me.lastProgress;
            const gap = rivalAhead ? raceGap(race, me, rival) : raceGap(race, rival, me);
            if (gap.ticks !== null) {
                const gapMs = gap.ticks * FIXED_DT * 1000;
                this.#say(
                    `Спрямо ${this.raceRival.name}: ${bgSignedSeconds(rivalAhead ? gapMs : -gapMs, 1)}`,
                    rivalAhead ? 'bad' : 'good',
                    false,
                    [rivalAhead ? 'rival-ahead' : 'rival-behind']
                );
            }
        }
    }

    /**
     * Класирането за подиума (временно при флага, окончателно след полето).
     *
     * @returns {Array<object>}
     */
    #raceClassificationView() {
        const rows = classifyRace(this.race);
        const winner = rows[0];

        return rows.map((row, i) => ({
            position: i + 1,
            name: row.opponentIndex === null ? null : BOT_NAMES[row.opponentIndex % BOT_NAMES.length],
            isPlayer: row.opponentIndex === null,
            finished: row.finished,
            totalMs: row.totalMs,
            gapMs: i > 0 && row.finished && winner.finished ? row.totalMs - winner.totalMs : null,
            lapsDown: row.lapsDown,
            penalties: row.penalties,
            bestLapMs: row.bestLapMs,
            fastestLap: row.fastestLap,
        }));
    }

    #frame = (now) => {
        if (!this.running) {
            return;
        }

        this.rafId = requestAnimationFrame(this.#frame);

        // Граница за изключения: rAF е презареден по-горе, така че без нея
        // гръмнал кадър се повтаря вечно (виж #frameFailed / #fail).
        try {
            this.#step(now);
            this.frameErrors = 0;
        } catch (error) {
            this.#frameFailed(error);
        }
    };

    /**
     * Един жив кадър: вход → фиксирани стъпки на симулацията → риг/камера/
     * ефекти → рендер → телеметрия към HUD-а (30 Hz).
     *
     * @param {number} now performance.now() от rAF
     */
    #step(now) {
        const rawDt = (now - this.lastFrame) / 1000;
        const dt = Math.min(rawDt, MAX_FRAME_TIME);
        this.lastFrame = now;
        this.longestFrameMs = Math.max(this.longestFrameMs, rawDt * 1000);
        if (rawDt > 0) {
            const fps = clamp(1 / rawDt, PRESENTED_FPS.min, PRESENTED_FPS.max);
            this.presentedFps += (fps - this.presentedFps) * PRESENTED_FPS.alpha;
        }

        // Динамична резолюция: реалният кадър (преди клампата) управлява
        // мащаба — хваща и слаби устройства, и thermal throttling.
        this.#governResolution(rawDt);

        // ── ТВ реплей: симулацията е замразена, кадрите се превъртат ────────
        if (this.replay) {
            this.#quietBrakeCue();
            this.#replayFrame(dt);
            return;
        }

        // ── Стартова процедура: решетката чака светлините да угаснат ───────
        if (this.launch) {
            this.#quietBrakeCue();
            this.#launchFrame(dt);
            return;
        }

        this.#readInput(dt);

        this.accumulator += dt;

        const sim = this.sim;
        const state = sim.state;

        // Снапшот ПРЕДИ стъпките от този кадър. Ако не се завърти стъпка (висок
        // FPS), prev == state и рендерът стои неподвижен — без трептене.
        let prevX = state.x;
        let prevZ = state.z;
        let prevHeading = state.heading;

        // За бойната обиколка на състезанието (виж под цикъла).
        const lapsBefore = this.playerRace.laps;
        let timedLapFinished = false;
        // The shift latch's recovery-release guard: the release sets the speed in one tick.
        const wasRecovering = sim.recovering;

        while (this.accumulator >= FIXED_DT) {
            prevX = state.x;
            prevZ = state.z;
            prevHeading = state.heading;

            const phaseBefore = sim.phase;
            const event = this.race ? this.#stepRaceTick() : sim.tick(this.input);
            if (phaseBefore !== 'flying' && sim.phase === 'flying') {
                this.lapAnalysis.reset();
            }
            if (phaseBefore === 'flying' || sim.phase === 'flying') {
                this.lapAnalysis.record(sim.lastProgress, state, this.input);
            }
            if (event?.type === 'finished') {
                timedLapFinished = true;
                // The wheel's lap card and S3, coloured before the page hears of
                // the lap (it pushes new references after it).
                this.feed.lapFinished(this.effectTime, event, this.race, this.timingRefs);
                const reference = this.rivalGhost ?? this.ghost;
                this.lastLapAnalysis = this.lapAnalysis.finish(reference?.frames ?? null);
                this.#onLapFinished(event);
            }

            this.accumulator -= FIXED_DT;
        }

        // Изминат път за позицията П1..Пn — в състезание race.js го брои на
        // всеки тик; соло праговете хващат пресичане и телепорт назад.
        if (!this.race) {
            trackWrap(this.playerRace, sim.lastProgress);
        }

        // Първата обиколка на състезанието е бойна (симът я не хронометрира —
        // виж gridRace), но за играча тя е обиколка 1/3 и телеметрията я
        // брои като завършена без време. Пресичане №1 е потеглянето от
        // решетката, №2 е краят ѝ. Флагът пази срещу повторно броене при
        // връщане назад през линията; ако симът все пак е хронометрирал
        // тази обиколка (recovery преди линията), тя вече мина през
        // #onLapFinished и не се брои втори път.
        if (
            this.race &&
            !this.outLapReported &&
            lapsBefore === 1 &&
            this.playerRace.laps === 2
        ) {
            this.outLapReported = true;
            if (!timedLapFinished) {
                this.feed.outLap(this.effectTime, this.playerRace.laps, this.race.totalLaps);
                this.#notify(this.onLapCompleted, { lapMs: null, valid: true, untimed: true });
            }
        }

        // The wheel's live splits and the overtake deploy edges, after the
        // fixed steps and before the snap block (whose mark the shift latch
        // below consumes).
        this.feed.sectorPoll(this.effectTime, sim, this.timingRefs, this.race);
        this.#playEarcons();
        this.feed.otPoll(
            this.effectTime,
            this.race !== null && this.race.playerLaps.overtakeActive === true,
            this.race !== null && this.playerRace.laps !== lapsBefore
        );

        // Карираният флаг падна в някой тик от този кадър (race.js).
        if (this.race?.result && !this.raceResult) {
            this.#finishRace();
        }

        // „СПИРАЙ“: once per rendered frame, on this frame's dt (the cue
        // measures the car's acceleration across consecutive calls). Dark
        // and forgotten while a recovery, the page switch it off or the run
        // is over: the solo lap is in, or the race flag has fallen (race.js
        // re-arms the player's flying lap at the line, so the phase stays
        // 'flying' while the car coasts under the podium — no buzz there).
        // A phone buzzes once per braking zone (buzzed()).
        if (this.brakeCueEnabled && this.started && !sim.recovering && !this.#isRunOver()) {
            // Lap 1 of a race (race.js counts the run from the grid as lap 1).
            this.cueOptions.traffic = null;
            if (this.race && this.playerRace.laps <= 1) {
                this.cueTraffic.gapM = this.autoThrottleInputs.aheadGapM;
                this.cueTraffic.closingMs = this.autoThrottleInputs.closingMs;
                this.cueOptions.traffic = this.cueTraffic;
            }
            this.brakeCueState = this.brakeCue.update(sim.trackIndexHint ?? 0, state.vForward, dt, this.cueOptions);
            if (this.brakeCueVibrates && this.brakeCue.buzzed()) {
                navigator.vibrate?.(35);
            }
        } else {
            this.#quietBrakeCue();
        }

        // След телепорт (връщане на пистата) не интерполираме от старото място —
        // иначе колата „прелита" през картата за един кадър. Камерата се залепя
        // наново, шейкът от старото място се нулира.
        if (sim.snapRender) {
            prevX = state.x;
            prevZ = state.z;
            prevHeading = state.heading;
            sim.snapRender = false;
            this.ghostDriver.reset();
            this.#placeCameraBehindCar();
            // The gearbox catches up with the new speed: no shift for the wheel, the head or the ear.
            this.teleportFrame = true;
            this.feed.onSnap();
            // And a cut for the exposure, which opens where the car now is.
            this.exposureSnapPending = true;
        }

        // Интерполация между последните две стъпки. Физиката тиктака на 120 Hz,
        // но кадрите идват на променлива честота — без това колата и камерата
        // подскачат/дърпат, особено щом FPS-ът се разклати. alpha е остатъкът от
        // акумулатора: 0 = точно на стъпка, →1 = почти на следващата.
        let dHeading = state.heading - prevHeading;
        // Пази срещу евентуален wrap на heading в [-π, π].
        if (dHeading > Math.PI) dHeading -= 2 * Math.PI;
        else if (dHeading < -Math.PI) dHeading += 2 * Math.PI;

        // Преизползван обект вместо spread на всеки кадър — нула алокации.
        const alpha = this.accumulator / FIXED_DT;
        const render = this._render;
        Object.assign(render, state);
        render.x = prevX + (state.x - prevX) * alpha;
        render.z = prevZ + (state.z - prevZ) * alpha;
        render.heading = prevHeading + dHeading * alpha;

        const dyn = this._carDyn;
        dyn.gLong = state.out?.ax ?? this.gLong;
        dyn.gLat = state.out?.ay ?? state.yawRate * state.vForward;
        dyn.brake = state.brakePedal ?? this.input.brake;
        dyn.throttle = state.throttlePedal ?? this.input.throttle;
        dyn.lockF = state.out?.lockF ?? 0;
        dyn.lockR = state.out?.lockR ?? 0;
        dyn.spin = state.out?.spin ?? 0;
        dyn.kerbSide = state.out?.kerbSide ?? (sim.onKerb ? 1 : 0);
        dyn.rumble = this.chaseCamera.rumble;
        if (this.visualsV2) {
            // The car's life (CL F1/F2). `shifted` is the previous frame's
            // guarded shift (the drivetrain updates below), as for the sound.
            const life = this.playerLife;
            life.rpm = this.drivetrain.visualRpm;
            life.motionScale = this.cameraMotion * (this.reducedMotion ? REDUCED_MOTION_SCALE : 1);
            life.shifted = this.lastGuardedShift;
            life.gear = this.drivetrain.gear;
            life.snap = (this.teleportFrame && !this.gridSnapPending) || this.playerLifeSnap;
            life.recovering = sim.recovering === true;
            this.playerLifeSnap = false;
            dyn.life = life;
        } else {
            dyn.life = null;
        }
        updateCarRig(this.carRig, render, sim.surface, dt, dyn);

        // Камерата следва вектора на движение, апекса и релефа; сама добавя
        // G-наклон, кербов heave, ударен kick и FOV по скоростта.
        this.effectTime += dt;
        // Slipstream strength drives the onboard wind buffet.
        this.chaseCamera.setDraft(this.race ? this.race.playerDraft : 0);
        this.chaseCamera.update(dt, render, sim, state.out);
        this.gLong = this.chaseCamera.gLong;
        this.gLat = this.chaseCamera.gLat;
        dyn.rumble = this.chaseCamera.rumble;

        // Духът: полупрозрачният съперник повтаря рекордната обиколка, тик
        // по тик срещу твоя хронометър — вижда се само на летящата обиколка.
        this.#updateGhost(dt);

        // Съперниците: интерполация като при играча.
        this.#updateOpponents(alpha, dt);

        // Един и същ набор tyre сигнали храни осветения дим/прах/искри и
        // четирите независими следи от гумите.
        this.playerEmitter.emit(dt, render, sim.surface, sim, this.input, state.out);
        this.playerSkidWriter.write(dt, render, sim.surface, sim, this.input, state.out);
        this.particles.update(dt, this.camera);
        this.skidMarks.update(dt, this.camera);
        // Lamps, ERS, haze target, wear and wheel dust: after every rig and the particles.
        this.raceLife?.frame(dt, this.#raceLifeContext(true));
        this.#updateWetStreaks(dt);

        // Once the run is decided the result or the podium is up and the car
        // coasts on with no input: a scrape, a tap from a bot or a kerb is not
        // the player's any more, so no buzz in the hand and no pad rumble
        // under the result screen (Baku's walls gave a dozen after the flag).
        // Sparks and sound stay: the scene behind the dialog still lives.
        const feelsContact = !this.#isRunOver();

        const wallHit = state.out?.wallHit ?? null;
        if (wallHit && wallHit.tick !== this.lastWallHitTick) {
            this.lastWallHitTick = wallHit.tick;
            const strength = clamp01(wallHit.impulse / 10);
            this.particles.impactSparks(
                render.x,
                sim.surface.height + 0.3,
                render.z,
                wallHit.nx,
                wallHit.nz,
                strength
            );
            this.sound.impact(strength);
            this.chaseCamera.kick(strength, wallHit.nx, wallHit.nz);
            if (feelsContact) {
                hapticPulse('impact', strength);
                navigator.vibrate?.(Math.round(20 + strength * 45));
            }
        }

        const locking = (state.out?.lockF ?? 0) > 0.3 || (state.out?.lockR ?? 0) > 0.3;
        if (locking && !this.wasLocking) {
            hapticPulse('lock', Math.max(state.out?.lockF ?? 0, state.out?.lockR ?? 0));
        }
        this.wasLocking = locking;

        // Удар от този кадър: искри + звук + вибрация (Android).
        if (this.pendingImpact !== null) {
            const impact = this.pendingImpact;
            this.pendingImpact = null;
            const strength = Math.min(1, impact.impulse / 6);
            this.particles.burst(impact.x, sim.surface.height + 0.4, impact.z, strength);
            this.sound.impact(strength);
            if (feelsContact) {
                navigator.vibrate?.(30);
                hapticPulse('impact', strength);
            }
            this.chaseCamera.kickFrom(strength, impact.x, impact.z);
        }

        // Кратък тактилен тик при качване на керб (Android; iOS няма API).
        if (feelsContact && sim.onKerb && !this.wasOnKerb) {
            navigator.vibrate?.(8);
            hapticPulse('kerb');
        }
        this.wasOnKerb = sim.onKerb;

        // Маршалът вее карирания флаг само на летящата (финалната) обиколка.
        if (this.marshalFlag) {
            if (sim.phase === 'flying') {
                this.flagWave += dt * FLAG_WAVE_SPEED;
                this.marshalFlag.rotation.z = Math.sin(this.flagWave) * FLAG_WAVE_AMP;
            } else if (this.marshalFlag.rotation.z !== 0) {
                this.marshalFlag.rotation.z = 0; // в покой прътът е изправен
            }
        }

        // Декор анимации (виенското колело на Сузука се върти бавно).
        for (const animate of this.decorAnimations) {
            animate(dt);
        }

        // Жълт флаг: най-близкият маршалски пост вее, докато тече връщането
        // (and until the car is past it), plus incidents ahead and the blue
        // flag in a race (flagZones.js). The wheel's lens rows read the same.
        const flagCtx = this.flagCtx;
        flagCtx.sim = sim;
        flagCtx.race = this.race;
        flagCtx.attackGap = this.attackBehindGap;
        this.flagZones.step(dt, flagCtx);
        this.#waveFlagPosts();

        // Петте светлини на гантрито: в соло — червени през загряващата,
        // гаснат на летящата. В състезание ги командва #launchFrame, а след
        // потеглянето стоят угаснали („lights out and away we go").
        if (this.startLights) {
            const target = sim.phase === 'formation' && this.opponents.length === 0 ? 3.2 : 0;
            for (const material of this.startLights) {
                if (material.emissiveIntensity !== target) {
                    material.emissiveIntensity = target;
                }
            }
        }

        // Трансмисия (обороти/предавка за HUD) — гладко, всеки кадър.
        const gearBefore = this.drivetrain.gear;
        updateDrivetrain(this.drivetrain, state.vForward, this.input.throttle, dt);
        const pedalThrottle = state.throttlePedal ?? this.input.throttle;

        // Смяната на предавка: one guarded latch (presentationLatches.js)
        // decides for the fingers and paddles, the head's kick and the
        // sound's „крак"/blip. A snapped frame and the recovery release are
        // the gearbox catching up with a new speed, not a shift.
        const shiftDir = this.drivetrain.shifted;
        const shifted = this.feed.shiftLatched(
            this.effectTime,
            shiftDir,
            this.drivetrain.gear,
            gearBefore,
            Math.abs(state.vForward),
            pedalThrottle,
            wasRecovering,
            sim.recovering,
            this.teleportFrame
        );
        if (shifted) {
            this.sound.shift(shiftDir > 0 ? 1 : -1);
            this.chaseCamera.shiftKick(shiftDir, this.drivetrain.gear - shiftDir, this.cockpitEvents.shift.load);
        }
        this.lastGuardedShift = shifted ? shiftDir : 0;
        this.teleportFrame = false;
        this.gridSnapPending = false;
        // Seconds to the automatic box's next upshift, for the shift-light flash.
        this.cockpitTelemetry.shiftEta = shiftEta(this.drivetrain, state.vForward, this.gLong);

        // The crackle on lifting off. The pedal falls by at most 8 a second (physics.js throttleRateDown), so
        // no single frame sees it go from 0.8 to 0.1: what counts is that it was down 0.2 s ago.
        if (pedalThrottle > 0.8) {
            this.fullThrottleAt = this.effectTime;
        } else if (
            pedalThrottle < 0.1 &&
            this.effectTime - this.fullThrottleAt < 0.2 &&
            this.drivetrain.visualRpm > SHIFT_RPM * 0.77
        ) {
            this.fullThrottleAt = -1;
            this.carEffects?.pops(this.sound.overrun(this.drivetrain.visualRpm / SHIFT_RPM));
        }

        // Спирачно греене, contact blob, clearcoat dirt и синхронизиран
        // ауспух върху реалния GLB/процедурния резерв.
        this.carEffects?.update(dt, render, this.input, this.drivetrain, sim, {
            cameraMode: this.cameraMode,
            flickerSafe: this.flickerSafe,
        });

        // Звукът следва реалните обороти + повърхността под колата.
        // Тълпата се чува при трибуните на старт-финала; тунелът (Монако)
        // включва риверба.
        const progressMeters = sim.lastProgress * this.track.length;
        const startDistance = Math.min(progressMeters, this.track.length - progressMeters);
        const tunnel = this.circuit.tunnel;

        const soundExtras = this._soundExtras;
        soundExtras.kerb = sim.onKerb;
        soundExtras.gravel = sim.offSurface === 'gravel';
        soundExtras.speed = Math.abs(state.vForward);
        soundExtras.slip = state.slip;
        soundExtras.brake = this.input.brake;
        soundExtras.cameraMode = this.cameraMode;
        soundExtras.limiter = this.drivetrain.limiter;
        soundExtras.spin = state.out?.spin ?? 0;
        soundExtras.wet = this.weather === 'wet';
        soundExtras.wallHit = state.out?.wallHit ?? null;
        soundExtras.crowd = this.circuit.startGrandstands ? Math.max(0, 1 - startDistance / 220) : 0;
        soundExtras.tunnel = tunnel !== undefined && progressMeters >= tunnel.from && progressMeters <= tunnel.to;
        // W4.15: the surfaces, the tyres' saturation and lock, the gear (0 = R),
        // the kerb's side and the crowd's index; W4.17: the run is decided.
        soundExtras.grass = sim.offSurface === 'grass';
        soundExtras.runoff = sim.offSurface === 'asphalt';
        soundExtras.satF = state.out?.rhoF ?? 0;
        soundExtras.satR = state.out?.rhoR ?? 0;
        soundExtras.lockF = state.out?.lockF ?? 0;
        soundExtras.lockR = state.out?.lockR ?? 0;
        soundExtras.gear = this.drivetrain.gear;
        soundExtras.kerbSide = state.out?.kerbSide ?? 0;
        soundExtras.trackIndex = sim.trackIndexHint ?? -1;
        soundExtras.runOver = this.#isRunOver();
        this.carLightDistance[0] = progressMeters;
        this.#followCockpitTunnel(soundExtras.tunnel, dt);
        this.sound.update(this.drivetrain.visualRpm, state.throttlePedal ?? this.input.throttle, soundExtras);
        this.#updateRivalSound(render);

        this.trackGroup.userData.update?.(dt, this.camera, this.effectTime);
        this.#updateExposure(dt, soundExtras.tunnel);
        this.surfaceLighting.sunIntensity = this.sun.intensity;
        this.surfaceLighting.hemiIntensity = this.hemisphere.intensity;
        this.surfaceController?.setLighting(this.surfaceLighting);
        this.surfaceController?.update(dt, this.camera, this.sunDir);
        this.nightLights?.update(dt, render, this.camera, sim.trackIndexHint);

        this.#followSun(render.x, sim.surface.height, render.z);
        this.cascadedShadows?.update(this.carRig.root.position);
        // Onboard the blur flows from where the car is going (flowTarget), not
        // where the nose or the head points.
        this.#updatePostFx(
            dt,
            clamp01(Math.abs(state.vForward) / CAR.maxSpeed),
            this.cameraMode === 'onboard' ? this.chaseCamera.flowTarget : this.carRig.root.position
        );
        // U-SHADOW: the cloud at the car, the car-light scalars, the probe's step
        // (its passes run in #render, after the frame).
        this.#stepShadows(dt, Math.abs(state.vForward));
        // After the grade: it subtracts the shutter the grade applies this frame.
        this.#feedSurfaceMotion(this.cameraMode, state.vForward);
        this.#feedParticleMotion(this.cameraMode, dt);
        this.#presentCars();

        this.#render(dt);

        // HUD телеметрия — не по-често от 30 Hz (виж TELEMETRY_INTERVAL): Vue
        // реактивността на всеки кадър е излишен diff/patch + GC натиск, а
        // рендерът вече е нарисуван. Таймерът остава гладък.
        this.telemetryAccum += dt;
        if (this.telemetryAccum < TELEMETRY_INTERVAL) {
            return;
        }
        this.telemetryAccum = 0;

        // Позиция в „състезанието": по МЯСТО на пистата (обиколки + прогрес).
        // Гридът стартира пред теб → тръгваш последен и гониш; изпревариш ли
        // кола физически, позицията пада веднага.
        let position = 1;
        let tower = null;
        let radar = null;
        let overtake = null;
        if (this.race) {
            const race = this.race;
            const rows = race.entries.map((entry) => ({
                entry,
                name: entry.opponentIndex === null ? null : BOT_NAMES[entry.opponentIndex % BOT_NAMES.length],
                isPlayer: entry.opponentIndex === null,
                isRival: false,
                covered: entry.laps + entry.lastProgress,
            }));
            const rivalTiming = this.raceRival?.timing;
            if (rivalTiming) {
                rows.push({
                    entry: rivalTiming,
                    name: this.raceRival.name,
                    isPlayer: false,
                    isRival: true,
                    covered: rivalTiming.laps + rivalTiming.lastProgress,
                });
            }
            rows.sort((a, b) => b.covered - a.covered);

            // The rival tags' places: the tower's order without the race rival (not on track).
            let place = 0;
            for (const row of rows) {
                if (row.isRival) {
                    continue;
                }
                place += 1;
                if (!row.isPlayer) {
                    this.rivalTags?.setPosition(row.entry.opponentIndex, place);
                }
            }

            // Задочният съперник е в кулата, но не и в позицията — не е на пистата.
            position = rows.filter((row) => !row.isRival).findIndex((row) => row.isPlayer) + 1;

            // Кулата: интервал до колата ОТПРЕД, в секунди (точките на race.js).
            tower = rows.map((row, idx) => {
                const gap = idx === 0 ? { ticks: 0, lapped: 0 } : raceGap(race, row.entry, rows[idx - 1].entry);

                return {
                    name: row.name,
                    isPlayer: row.isPlayer,
                    isRival: row.isRival,
                    gapS: gap.ticks === null ? null : Math.round(gap.ticks * FIXED_DT * 10) / 10,
                    lapped: gap.lapped,
                };
            });

            radar = this.#radar();
            const charge = overtakeCharge(race.playerLaps);
            overtake = charge > 0 || race.playerLaps.overtakeActive ? { charge, active: race.playerLaps.overtakeActive } : null;
            // The wheel reads the same state every frame (#refreshCockpitOvertake).
            this.#radioTelemetry(rows, position);
        }

        // Живата делта срещу духа (соло/дуел) — зелено/червено в HUD-а.
        const ghostDelta = this.#ghostDelta();
        // The wheel's info row: the delta solo, the lap in a race (the same
        // text as the HUD, rebuilt only when the lap changes).
        this.cockpitDelta = this.race ? null : ghostDelta;
        const raceLap = this.race ? this.playerRace.laps : 0;
        if (raceLap !== this.cockpitLap) {
            this.cockpitLap = raceLap;
            this.cockpitLapLabel = raceLap > 0 ? `Обиколка ${Math.min(raceLap, this.race.totalLaps)}/${this.race.totalLaps}` : null;
        }

        // Мини-картата: нормализирани точки на колите (30 Hz е достатъчно).
        const mapDots = [{ ...this.minimap.project(state.x, state.z), t: 0 }];
        for (const opp of this.opponents) {
            mapDots.push({ ...this.minimap.project(opp.sim.state.x, opp.sim.state.z), t: 1 });
        }
        if (this.ghostRig.root.visible) {
            const g = this.ghostRig.root.position;
            // Типът оцветява точката като 3D духа: официален златист (2),
            // личен син (3), дуелен корал (4) — виж DOT_COLORS в Index.vue.
            const t = this.rivalGhost || (this.race && this.raceRival) ? 4 : this.ghost?.official ? 2 : 3;
            mapDots.push({ ...this.minimap.project(g.x, g.z), t });
        }

        this.onTelemetry({
            speed: Math.round(speedKmh(state)),
            // What the wheel display shows: the phone cockpit pill must agree
            // with it, and in a slide the two differ by up to ~15%.
            speedForward: Math.round(displaySpeedKph(state)),
            speedRatio: this.chaseCamera.speedRatio,
            rpm: Math.round(this.drivetrain.visualRpm),
            gear: this.drivetrain.gear,
            pedals: {
                throttle: state.throttlePedal ?? this.input.throttle,
                brake: state.brakePedal ?? this.input.brake,
            },
            throttle: state.throttlePedal ?? this.input.throttle,
            brake: state.brakePedal ?? this.input.brake,
            slip: state.slip,
            ax: state.out?.ax ?? this.chaseCamera.gLong,
            ay: state.out?.ay ?? this.chaseCamera.gLat,
            gEff: Math.max(9.81, (CAR.baseGrip + CAR.downforceCoef * state.vForward * state.vForward) * (state.out?.loadFactor ?? 1)),
            lockF: state.out?.lockF ?? 0,
            lockR: state.out?.lockR ?? 0,
            satF: state.out?.rhoF ?? 0,
            satR: state.out?.rhoR ?? 0,
            gamepadConnected: gamepadConnected(),
            position,
            fieldSize: this.opponents.length + 1,
            raceLap: this.playerRace.laps,
            raceTotalLaps: this.race ? this.race.totalLaps : 0,
            raceLevel: this.race ? this.race.level : null,
            // Излизания дотук в състезанието — всяко е +RACE_PENALTY_MS.
            racePenalties: this.race ? racePenalties(this.race) : 0,
            // Слипстрийм зад кола отпред, 0..1 (race.js).
            draft: this.race ? this.race.playerDraft : 0,
            // Режим за изпреварване на играча: остатък 0..1 и пуска ли се сега.
            overtake,
            // Кола отстрани: 0..1 отляво/отдясно на екрана.
            radar,
            tower,
            ghostDelta,
            delta: ghostDelta,
            mapDots,
            lapTime: sim.phase === 'flying' ? sim.lapTicks * FIXED_DT : null,
            lastLap: sim.lastLapTicks === null ? null : sim.lastLapTicks * FIXED_DT,
            bestLap: sim.bestLapTicks === null ? null : sim.bestLapTicks * FIXED_DT,
            sector: sim.currentSector + 1,
            sectors: sim.lastSectors.map((t) => (t === null ? null : t * FIXED_DT)),
            // The lap's live splits: cumulative seconds, null past the current
            // sector, in one reused array (the page reads it at once).
            splits: fillSplits(sim, this.splitsOut),
            lapValid: sim.lapValid,
            // Why the lap is invalid ('cut'|'limits'|'start'|'runup'), for the
            // HUD's short line; null while it counts.
            invalidReason: sim.lapValid ? null : (sim.invalidation?.reason ?? null),
            // Past the forgiving track-limits margin this tick (the amber chip).
            beyondLimits: sim.beyondLimits === true,
            // Stuck at a wall for 0.5 s (sim.js WALL_PINNED_TICKS) until the car
            // gets going or the recovery starts: FLOW's one-time wall hint.
            // Client-only.
            wallPinned: sim.wallPinned === true,
            // „СПИРАЙ“ lit (0|1), already dark when the setting is off.
            brakeCue: this.brakeCueState,
            trackProgress: sim.lastProgress,
            started: sim.phase === 'flying',
            phase: sim.phase,
            recovering: sim.recovering,
            recoverCount: sim.recovering ? Math.ceil(sim.recoverTicks / 120) : 0,
            gated: sim.phase === 'flying' && sim.timerGated,
            warnings: sim.warnings,
            maxWarnings: MAX_WARNINGS,
            // За бързите настройки на HUD-а: коя камера е активна (и C я сменя)
            // и докъде е слязъл governor-ът (индикатор за качество).
            cameraMode: this.cameraMode,
            // The key M mutes past the page: its icon and its saved setting follow this.
            muted: this.sound.muted(),
            // Step 7 W3a D7-7: cockpit false once the cockpit failed for good
            // (#dropCockpit): the page hides its onboard controls and keeps
            // the saved camera; cockpitHold while chase stands in for an
            // onboard choice (the lazy cockpit loads, or its retry waits).
            cockpit: this.cockpitAllowed,
            cockpitHold: this.cockpitAllowed && this.cockpitLoad.wanted && this.cameraMode !== 'onboard',
            renderScale: this.renderScale,
            frameMs: Math.round(this.frameAvgMs * 10) / 10,
            qualityTier: this.lowPower
                ? 'low-power'
                : this.quality.adaptive === true
                    ? ['auto-full', 'auto-balanced', 'auto-safe'][this.autoQualityStage]
                    : 'manual',
            cadenceReleases: this.cadenceReleases,
        });
    }

    /**
     * Сенчестата кутия следва колата: посоката на слънцето е фиксирана, движи
     * се само центърът, за да е острата сянка около играча. Центърът се
     * закръгля до texel в базиса на светлината (_sunBasis) — иначе всяко
     * субпикселно преместване преизчислява ръбовете и сянката трепти/пълзи,
     * най-зле на 512 карта. Реплеят и живият кадър минават оттук.
     *
     * @param {number} x
     * @param {number} y
     * @param {number} z
     */
    #followSun(x, y, z) {
        // Ahead for the cameras that ride with the car (live, onboard, chase);
        // a TV shot looks back at it from the trackside, so the box stays centred.
        // The replay's car shots (forward-looking) ride with the car too (tvDirector.onCar).
        const director = this.tvDirector;
        if (this.sunBoxAhead && !(this.replay && director?.active && this.replayView === 'tv' && !director.onCar)) {
            const heading = this.carRig.root.rotation.y;
            x += Math.sin(heading) * SUN_BOX_AHEAD;
            z += Math.cos(heading) * SUN_BOX_AHEAD;
        }
        const c = this._sunCenter.set(x, y, z).applyMatrix4(this._sunBasisInverse);
        const t = this.shadowTexel;
        c.x = Math.round(c.x / t) * t;
        c.y = Math.round(c.y / t) * t;
        c.applyMatrix4(this._sunBasis);
        this.sun.target.position.copy(c);
        this.sun.position.set(
            c.x + this.sunDir.x * SUN_DISTANCE,
            c.y + this.sunDir.y * SUN_DISTANCE,
            c.z + this.sunDir.z * SUN_DISTANCE
        );
    }

    /**
     * The frame's post-processing inputs. The visor steps first, on every
     * tier (#updateVisor), so the grade, the overlay and the hand (#render)
     * all show this frame's film. Where there is a grade pass the room then
     * writes its uniforms (roomDesktop.js updatePostFx): the speed blur and
     * its centre, the onboard style's finish, the lens, the bloom's scale and
     * the spray veil's hand-over. The replay passes the replay car's speed;
     * the start grid passes 0. prefers-reduced-motion keeps
     * REDUCED_MOTION_SCALE of the blur, like the camera motion.
     * Allocation-free.
     *
     * @param {number} dt
     * @param {number} speedRatio 0..1
     * @param {THREE.Vector3|null} focus Световна точка, която остава остра
     */
    #updatePostFx(dt, speedRatio, focus) {
        this.#updateVisor(dt);
        if (!this.gradePass) {
            return;
        }
        // P4: the pilot's near-field defocus is for High/Ultra and Auto at its
        // full stage only (renderTier.js tier H mirrors this line). The room
        // puts the style's radius in where the gate is open and onboard draws.
        const view = this._gradeView;
        view.defocusPx = this.quality.shadows === 'high' && this.autoQualityStage === 0 ? 1 : 0;
        this.room.updatePostFx(this, dt, speedRatio, focus, REDUCED_MOTION_SCALE);
    }

    /**
     * One visor step (visor.js, plan v2 row 16), at the top of every frame
     * path's #updatePostFx: it fills the visor's input from the car the view
     * shows (the replay car in replay: the visor then only holds its film)
     * and dispatches its events: the peel's sound, the tug on the head, and
     * „Фолиата на визьора свършиха“ once the stack is empty. dt = 0 advances
     * nothing. Presentation only: under DEV it checks that the sim, its
     * state and the player's input came out of the step untouched.
     * Allocation-free.
     *
     * @param {number} dt
     */
    #updateVisor(dt) {
        const visor = this.visor;
        if (visor === null) {
            return;
        }
        const input = this.visorInput;
        const replay = Boolean(this.replay && this.tvDirector.active);
        const sim = this.sim;
        const state = replay ? this.tvDirector.car : sim.state;
        const launch = replay ? null : this.launch;
        input.speed = Math.abs(state.vForward);
        input.offSurface = replay ? null : sim.offSurface ?? null;
        input.sandTerrain = this.particles.terrainKind === 'sand';
        input.onKerb = !replay && sim.onKerb === true;
        input.throttle = state.throttlePedal ?? (replay ? state.throttle : this.input.throttle) ?? 0;
        input.brake = state.brakePedal ?? (replay ? state.brake : this.input.brake) ?? 0;
        input.gLat = this.gLat;
        input.wheelAngle = this.steeringWheel !== null ? this.steeringWheel.rotation.z : 0;
        input.trackIndex = replay ? null : sim.trackIndexHint;
        input.draft = replay || this.race === null ? 0 : this.race.playerDraft;
        const life = this.raceLife;
        // The rivals' spray (plan X12) when raceLife runs (visualsV2), else the draft.
        input.spray = !replay && life !== null && life.enabled === true ? life.veil : Number.NaN;
        input.wheelsOff = replay || life === null ? 0 : life.playerWheelsOff;
        // Per-wheel surfaces (raceWear's probe, visualsV2); without them the
        // visor counts wheelsOff against the circuit's run-off.
        input.wheelSurface = replay || life === null ? null : life.playerWheelSurface ?? null;
        input.tunnel = this.cockpitTunnel;
        input.night = this.cockpitLightRig.night;
        input.onboard = this.halo.visible === true;
        input.replay = replay;
        input.launch = launch !== null;
        // Plan X10: a grid request runs only if the pull ends before the clutch bite.
        input.launchBiteEta = launch !== null ? Math.max(0, LAUNCH_BITE_AT - launch.elapsed) : Infinity;
        input.recovering = !replay && sim.recovering === true;
        input.finished = !replay && (sim.phase === 'finished' || this.raceResult !== null);
        input.aspect = this.camera.aspect;
        input.fovV = this.camera.fov;
        input.renderScale = this.renderScale;
        input.gradePath = this.#gradeDrawsVisor();

        const guard = this.visorGuard;
        if (import.meta.env.DEV) {
            // ?visor=: forced film levels and pulls (presentation state only).
            this.devFx?.visorFrame(this, visor, input);
        }
        if (import.meta.env.DEV && guard !== null) {
            guard[0] = sim.state.x;
            guard[1] = sim.state.z;
            guard[2] = sim.state.heading;
            guard[3] = sim.state.vForward;
            guard[4] = sim.trackIndexHint ?? -1;
            guard[5] = this.input.throttle;
            guard[6] = this.input.brake;
            guard[7] = this.input.steer;
        }
        visor.update(input, dt);
        if (import.meta.env.DEV && guard !== null) {
            if (!Object.is(guard[0], sim.state.x) || !Object.is(guard[1], sim.state.z)
                || !Object.is(guard[2], sim.state.heading) || !Object.is(guard[3], sim.state.vForward)
                || !Object.is(guard[4], sim.trackIndexHint ?? -1) || !Object.is(guard[5], this.input.throttle)
                || !Object.is(guard[6], this.input.brake) || !Object.is(guard[7], this.input.steer)) {
                throw new Error('visor.update wrote the sim or the input (presentation purity, plan v2 row 16)');
            }
        }

        const events = visor.output.events;
        if (events !== 0) {
            if ((events & VISOR_EVENTS.PEEL_START) !== 0) {
                this.sound.tearOff(this.halo.visible === true);
            }
            if ((events & VISOR_EVENTS.TUG) !== 0) {
                this.chaseCamera.nudgeHead('tearOff');
            }
            if ((events & VISOR_EVENTS.DENIED) !== 0) {
                // Once per visor, as the answer to T or Y. The driver's own
                // visor, not a radio call: the message strip only (radio:
                // false drops its „Радио“ label), no beep, no RADIO light, and
                // the engineer's next call is not held back by the radio's gap.
                this.radio.sequence++;
                this.#notify(this.onRaceMessage, { id: this.radio.sequence, text: 'Фолиата на визьора свършиха', tone: 'info', radio: false });
            }
        }
    }

    /**
     * Whether the onboard grade draws the visor this frame: its onboard
     * program runs (not the chase fallback of a depth-feedback frame or of a
     * program still linking). Otherwise the overlay does.
     *
     * @returns {boolean}
     */
    #gradeDrawsVisor() {
        const pass = this.gradePass ?? null;

        return pass !== null && pass.onboardMaterial !== null && pass.uniforms.uOnboard.value > 0 && pass.onboardFallback !== true;
    }

    /**
     * Builds the visor overlay (visorOverlay.js, a ShaderMaterial of its own)
     * once the render tier allows new shader code: never on the rescue tier
     * (renderTier.js R, frozen to the pre-wave programs), whose players'
     * drivers have already failed once. three's renderer.compile() links every
     * material in the scene graph, hidden meshes included, and the overlay
     * hangs under the camera, which is in the scene. So rescue simply has no
     * visor effects on phones and Low; leaving it (setQuality) builds the
     * overlay, and the tier change's warm-up links it.
     */
    #ensureVisorOverlay() {
        if (this.visorOverlay !== null || !this.visor || this.disposed || isRescueTier({ renderTier: this.renderTier })) {
            return;
        }
        this.visorOverlay = this.cockpitModule.createVisorOverlay({ lowPower: this.lowPower });
        this.camera.add(this.visorOverlay.object3D);
    }

    /**
     * The visor overlay (visorOverlay.js) on every frame the helmet view is
     * up and the grade cannot draw the visor: phones, desktop Low, the
     * governor's composer-off stage and the grade's fallback frames. Hidden
     * otherwise. Runs in #render after the cockpit's light rig was refilled.
     */
    #updateVisorOverlay() {
        const overlay = this.visorOverlay;
        if (overlay === null) {
            return;
        }
        const show = this.halo.visible === true && !this.#gradeDrawsVisor();
        overlay.update(show ? this.visor.output : null, this.cockpitLightRig, this.camera.aspect);
    }

    /**
     * atmosphere.js's exposure model for the view (CM T5): the broadcast
     * style's onboard camera meters like a camera ('camera'); the pilot's eye
     * is 'eye-adaptive', which stays today's 'eye' while P5 is off; chase and
     * TV are 'eye'.
     *
     * @returns {'eye'|'camera'|'eye-adaptive'}
     */
    #exposureModel() {
        const onboard = this.halo.visible === true;
        const broadcast = onboard && ONBOARD_STYLES[this.onboardStyle].exposure === 'camera';
        if (!this.visualsV2) {
            return onboard ? (broadcast ? 'camera' : 'eye-adaptive') : 'eye';
        }
        // U-ATMOS (plan v2 O1): the pilot's eye stays 'eye' (living D10).
        if (onboard && !broadcast) {
            return 'eye-adaptive';
        }
        const view = onboard ? 'onboard' : this.#exposureView();
        // M/H/U meter the scene once U-POST's meter runs; L/P (and M/H/U
        // until then) script the broadcast and TV cameras; chase is an eye there.
        const tier = this.renderTier?.tier;
        if (this.cameraExposure && (tier === 'M' || tier === 'H' || tier === 'U')) {
            return 'metered';
        }

        return view === 'chase' ? 'eye' : 'camera';
    }

    /**
     * Per frame, after every rig, the camera and the replay director moved
     * and before the render: the player's LOD (onboard LOD0; the replay /
     * TV / attract subject on the phone table phoneSubject; a desktop player
     * has LOD0 only), the LOD0 cars' suspension links and the rival tags
     * (chase and TV only). Allocation-free: one reused view object.
     */
    #presentCars() {
        const view = this.#exposureView();
        const lod = this.playerLodView;
        lod.onboard = view === 'onboard';
        lod.subject = view !== 'onboard' && Boolean(this.replay && this.tvDirector?.active);
        updatePlayerLod(this.carRig, this.camera, lod);
        this.carLinks?.update(this.carRig, this.opponents);
        // Phones hide the tags through the start lights (the grid stacked them into the lights panel and
        // the minimap); in chase the rivals beside or behind the followed car show none.
        this.rivalTags?.update(this.camera, view !== 'onboard' && !(this.lowPower && this.launch !== null), view === 'chase' ? this.carRig : null);
    }

    /**
     * Which camera the exposure is for: 'onboard', 'tv' or 'chase' (the
     * replay director's shot, else the live camera mode).
     *
     * @returns {'onboard'|'tv'|'chase'}
     */
    #exposureView() {
        if (this.halo.visible === true) {
            return 'onboard';
        }
        const replay = Boolean(this.replay && this.tvDirector?.active);
        const mode = replay ? this.replayView : this.cameraMode;

        return mode === 'tv' ? 'tv' : mode === 'onboard' ? 'onboard' : 'chase';
    }

    /**
     * The camera's lap metres while it is in the track's bore, −1 when it is
     * off the track (a TV post, the helicopter), NaN on circuits without a
     * tunnel (the car's flag is used there). Read-only on the track.
     *
     * @returns {number}
     */
    #cameraProgress() {
        if (!this.circuit.tunnel) {
            return Number.NaN;
        }
        const position = this.camera.position;
        const projection = projectOnTrack(this.track, position.x, position.z, this.cameraTrackHint ?? null, this.cameraProjection ??= {});
        this.cameraTrackHint = projection.index;
        const onTrack = Math.abs(projection.lateral) <= 9 && Math.abs(position.y - projection.height) <= 8;

        return onTrack ? projection.distance : -1;
    }

    /**
     * The lighting snapshot's consumers (plan v2 §5.9): the sun's intensity,
     * colour and shadow, the road's cloud shadows, the particles' sun. Frame
     * paths only (#updateExposure), visualsV2 only.
     */
    #applyLightingSnapshot() {
        if (!this.visualsV2 || !this.atmosphere) {
            return;
        }
        const snap = this.atmosphere.lightingSnapshot(this.lightingSnap);
        this.sun.intensity = this.sunBaseIntensity * snap.sunScale;
        if (!snap.night) {
            this.sun.color.copy(snap.sunColor);
        }
        this.sun.shadow.intensity = snap.shadowStrength;
        this.surfaceLighting.sunSpecular = snap.sunSpecular;
        // trackWear wetEnvFactor, inline (a returned double would box): the wet film mirrors the sky drawn.
        // Its excess fades with the followed car's eased tunnel state: no sky is drawn over a bore, and
        // on a phone (D5 off, nothing else dims it) the wet tunnel road read silver (step 6 r2).
        this.surfaceLighting.wetEnv = snap.night || !(snap.wet > 0)
            ? 1
            : 1 + (snap.backgroundIntensity / snap.envIntensity - 1) * Math.min(snap.wet, 1) * (1 - this.cockpitTunnel);
        // The rescue tier has no wet film of its own (its road is the pre-wave one): it keeps the
        // pre-wave environment in the rain, so its wet road does not read dry either (plan: R untouched).
        this.scene.environmentIntensity = snap.night || this.renderTier?.tier !== 'R' ? snap.envIntensity : ENV_INTENSITY.day;
        this.scene.backgroundIntensity = snap.backgroundIntensity;
        if (snap.wet !== this.lightingSnapWet) {
            // Only while the weather eases: these walk every pool and material.
            this.lightingSnapWet = snap.wet;
            this.surfaceController?.setCloudStrength(snap.cloudStrength);
            this.particles?.setSun(snap.sunDir, this.sun.color, this.sun.intensity);
            if (this.stars) {
                this.stars.visible = snap.overcast < 0.5;
            }
            // Flat 6,500 K rain has no golden warmth: the grade follows in
            // 1/16 steps (setGrade allocates; a step is under 0.03 of saturation).
            const gradeStep = Math.round(snap.wet * 16);
            if (this.gradePass && gradeStep !== this.gradeWetStep) {
                this.gradeWetStep = gradeStep;
                this.room.setWeatherGrade(this, TONE_PRESETS[TONE_MAPPING].saturationScale);
            }
        }
    }

    /**
     * The exposure of this frame (atmosphere.update with the view's model).
     * On a cut (a new run on the grid, a respawn, back from a replay) the view
     * first opens already adapted to where the camera now is
     * (atmosphere.snapExposure); the replay's own cuts snap in #replayFrame.
     *
     * @param {number} dt
     * @param {boolean} inTunnel
     */
    #updateExposure(dt, inTunnel) {
        const atmosphere = this.atmosphere;
        if (!atmosphere) {
            this.exposureSnapPending = false;
            this.exposureSnapRetry = false;
            return;
        }
        const model = this.#exposureModel();
        // U-ATMOS: the camera's own tunnel and profile (visualsV2); off, the car's flag as before.
        if (this.exposureSnapPending) {
            // A cut moved the camera past projectOnTrack's ±10-point window:
            // search the whole track once rather than walk from a stale hint.
            this.cameraTrackHint = null;
        }
        const progress = this.visualsV2 ? this.#cameraProgress() : Number.NaN;
        if (this.visualsV2) {
            const view = this.#exposureView();
            atmosphere.setCameraProfile(view === 'onboard' ? ONBOARD_STYLES[this.onboardStyle].cameraProfile : view);
        }
        // U-POST's meter (this.cameraExposure, placed by #setupExposureMeter):
        // what it meters this frame (the view, the profile's sky weight, the
        // onboard near fade, the metering centre, the live depth target),
        // then the newest finished reading, or null (the view holds). A cut
        // drops the readings in flight: they measured the shot before it.
        let meter = this.visualsV2 ? this.cameraExposure ?? null : null;
        if (meter !== null) {
            // Only the 'metered' model reads the meter (the pilot's eye does
            // not): elsewhere its draws and readbacks are skipped. Back on, the
            // samples in flight and the atmosphere's filter are from an old
            // shot, so both start over (the integrator takes over without a jump).
            const metering = model === 'metered';
            if (metering && !meter.active) {
                meter.reset();
                atmosphere.dropMeterReadings();
            }
            meter.active = metering;
            if (!metering) {
                meter = null;
            }
        }
        if (meter !== null) {
            const view = this.#exposureView();
            const mv = this.meterView;
            mv.camera = this.camera;
            mv.onboard = view === 'onboard';
            mv.profile = view;
            mv.night = this.atmosphere?.night === true;
            const flow = view === 'onboard' ? this.gradePass?.uniforms?.uFlowCenter?.value ?? null : null;
            mv.centreU = flow !== null ? flow.x : 0.5;
            mv.centreV = flow !== null ? flow.y : 0.5;
            mv.depthTexture = this.composerTarget?.depthTexture ?? null;
            meter.setView(mv);
        }
        if (meter !== null && this.exposureSnapPending) {
            meter.reset();
        }
        const reading = meter !== null ? meter.poll() : null;
        if (reading !== null) {
            this.lastMeterReading = reading;
        }
        atmosphere.setMeteredReading(reading);
        // W3a O3 (LD-A41 item 3, LD-A36.4's route): after a seek or a switch to the
        // TV camera under „Без мигащи ефекти“ (exposureSnapRetry), a snap that the
        // photosensitivity hold refuses (TUNNEL_FLAG_HOLD: the tunnel flag flipped
        // less than 0.34 s ago, as a seek through the bore just before the cut leaves
        // it) is tried again after this frame's update and then on each frame until
        // the hold lets it through: the view opens adapted instead of settling from a
        // stale tunnel step at the toggle's half rate, which stays as it is. Only
        // snapExposure writes the exposure, and it keeps the hold; 'eye' never snaps,
        // so it is never retried. Toggle off: one try per cut, as before.
        const retry = this.exposureSnapRetry === true && this.flickerSafe === true && (model === 'camera' || model === 'metered');
        let refused = false;
        if (this.exposureSnapPending) {
            this.exposureSnapPending = false;
            refused = !atmosphere.snapExposure(inTunnel, model, progress) && retry;
        }
        atmosphere.update(dt, this.camera.position, inTunnel, model, progress);
        if (refused) {
            this.exposureSnapPending = !atmosphere.snapExposure(inTunnel, model, progress);
        }
        if (!this.exposureSnapPending) {
            this.exposureSnapRetry = false;
        }
        this.#applyLightingSnapshot();
    }

    /**
     * Карираният флаг: класирането се снима в момента на финала на играча
     * (по място на пистата — изпреварилите ботове са легитимно напред).
     * Резултатът и записът идват от race.js — същото, което сървърът преиграва.
     */
    #finishRace() {
        const result = this.race.result;
        const classification = this.#raceClassificationView();
        const rival = this.raceRival;

        this.raceResult = {
            // Временна позиция: ботовете зад теб още финишират (виж
            // onRaceClassification за окончателната).
            position: result.position,
            final: false,
            standings: standingsOf(classification),
            classification,
            rival: rival ? { name: rival.name, totalMs: rival.totalMs, deltaMs: result.totalMs - rival.totalMs } : null,
            raceMs: result.raceMs,
            penalties: result.penalties,
            trackLimits: result.trackLimits,
            contactFaults: result.contactFaults,
            penaltyMs: result.penalties * RACE_PENALTY_MS,
            totalMs: result.totalMs,
            // Записът на входа за класацията „Състезание" (null при преливане).
            trace: encodeRaceTrace(this.race),
            // The board the race goes to (the trace header carries the same).
            level: this.race.level,
            laps: this.race.totalLaps,
            simVersion: SIM_VERSION,
            raceVersion: RACE_VERSION,
        };
        this.sound.fanfare(this.raceResult.position);
        this.sound.cheer(this.raceResult.position === 1 ? 1 : this.raceResult.position <= 3 ? 0.8 : 0.5);
        this.onRaceFinish(this.raceResult);
    }

    /**
     * Живата делта срещу духа: времето, на което духът е бил на ТОВА място,
     * срещу текущия хронометър. Търсенето в кадрите е локално около указател.
     *
     * @returns {number|null} Секунди (+ = изоставаш), null когато няма дуел
     */
    #ghostDelta() {
        const ghost = this.rivalGhost ?? this.ghost;
        const sim = this.sim;

        if (
            !ghost?.frames ||
            sim.phase !== 'flying' ||
            sim.timerGated ||
            this.opponents.length > 0
        ) {
            return null;
        }

        const frames = ghost.frames;
        const count = Math.floor(frames.length / 3);
        if (count < 2) {
            return null;
        }

        // Нова обиколка → указателят се връща на старта.
        if (sim.lapTicks < 10) {
            this.ghostDeltaHint = 0;
        }

        const x = sim.state.x;
        const z = sim.state.z;
        let best = this.ghostDeltaHint;
        let bestD = Infinity;
        const window = 150;

        // Кадрите са ЕДНА обиколка, не цикъл — клампваме търсенето вместо
        // модулно увиване: на линията увиването залепва за отсрещния край и
        // делтата проблясва ±цяла обиколка за един телеметричен кадър.
        const from = Math.max(0, this.ghostDeltaHint - 20);
        const to = Math.min(count - 1, this.ghostDeltaHint + window);
        for (let k = from; k <= to; k++) {
            const dx = x - frames[k * 3];
            const dz = z - frames[k * 3 + 1];
            const d = dx * dx + dz * dz;
            if (d < bestD) {
                bestD = d;
                best = k;
            }
        }

        this.ghostDeltaHint = best;

        // Далеч от линията на духа (излизане/recovery) — делтата лъже.
        if (bestD > 35 * 35) {
            return null;
        }

        // Същият -1 кадър като #updateGhost: frames[k] е състоянието СЛЕД
        // тик (k+1)·FRAME_EVERY — без корекцията делтата постоянно надписва
        // ~17 ms изоставане и спори с рендерирания дух.
        return (sim.lapTicks - (best + 1) * FRAME_EVERY) * FIXED_DT;
    }

    /** Маха съперниците от сцената и освобождава ресурсите им. */
    #clearOpponents() {
        for (const opp of this.opponents) {
            this.scene.remove(opp.rig.root);
            opp.effects?.dispose();
            if (opp.emitter) {
                this.particles.removeEmitter(opp.emitter);
            }
            if (opp.skidWriter) {
                this.skidMarks.removeWriter(opp.skidWriter);
            }
            this.raceLife?.detachRival(opp);
            opp.rig.dispose?.();
        }
        this.opponents = [];
        this.sound.setDopplerRefs(null, null);
        this.rivalTags?.setEntries([]);
        this.race = null;
        this.cascadedShadows?.refreshMaterials();
    }

    /** The rival tags for the current opponents (their rigs and codes); a no-op until the tags' chunk lands. */
    #tagOpponents() {
        this.rivalTags?.setEntries(this.opponents.map((opp, i) => ({ rig: opp.rig, code: BOT_CODES[i % BOT_CODES.length] })));
    }

    /**
     * Ботовете вече стоят на решетката (gridRace в race.js) — тук само
     * риговете и интерполацията се залепват за слотовете им.
     */
    #gridOpponents() {
        for (const opp of this.opponents) {
            const s = opp.sim.state;
            opp.prevX = s.x;
            opp.prevZ = s.z;
            opp.prevHeading = s.heading;

            opp.rig.root.visible = true;
            updateCarRig(opp.rig, s, opp.sim.surface, 1);
            resetCarAero(opp.rig);
            // A new grid slot: the car's life restarts on its next frame.
            const life = opp._dyn.life;
            if (life !== null) {
                life.snap = true;
            }
        }
        // The tags' grid places (gridRace: each rival on its box, the player
        // on its level's) until the tower's first tick: the launch frames send none.
        for (let i = 0; i < this.opponents.length; i++) {
            this.rivalTags?.setPosition(i, this.opponents[i].gridIndex + 1);
        }
    }

    /**
     * Играчът вече е в кутията на нивото си (gridRace в race.js) —
     * тук се залепват ригът и камерата за слота.
     */
    #gridPlayer() {
        if (!this.race) {
            return;
        }

        const sim = this.sim;
        const s = sim.state;
        // Ригът се синхронизира веднага (както при ботовете): по време на
        // стартовата процедура сим стъпки няма, а камерата вече гледа слота —
        // иначе болидът стои на старт-финала, извън кадър, докато светят светлините.
        updateCarRig(this.carRig, s, sim.surface, 1);
        this.#placeCameraBehindCar();
    }

    /** Въоръжава стартовата процедура (само в състезание). */
    #armLaunch() {
        this.launch =
            this.opponents.length > 0
                ? { elapsed: 0, hold: 0.6 + Math.random() * 0.9, prevLit: 0 }
                : null;
        // A render before the first #launchFrame (the grid warm-up) must not
        // show the previous race's lights-out revs on the shift lights.
        this.launchRpm = LAUNCH_BASE_RPM;
        if (this.launch) {
            // The wheel's grid page and the drivers' clutch fingers.
            this.feed.launchPhase(this.effectTime, LAUNCH_PHASE.ARMED);
        }
        // One read here tells #launchFrame whether there is a Y to poll at all.
        this.launchPad = this.launch !== null && pollTearOffButton();
        this.onLaunch(this.launch ? 0 : null);
    }

    /**
     * Кадър от стартовата процедура: света е замръзнал, петте светлини се
     * палят една по една, произволна пауза — и гаснат: старт. Двигателят
     * реве все по-високо с всяка светлина.
     *
     * @param {number} dt
     */
    #launchFrame(dt) {
        const launch = this.launch;
        launch.elapsed += dt;
        // No readGamepad on the grid (the sim is frozen): Y alone, so a press
        // here reaches the visor's grid rule (plan X10) and one still held at
        // lights out is no fresh press. Only while a controller connected at
        // #armLaunch stays connected: getGamepads() allocates an array a
        // call. A pad whose very first press comes on the grid is read from
        // lights out on (readGamepad).
        if (this.launchPad) {
            this.launchPad = pollTearOffButton();
        }
        if (consumeTearOff()) {
            this.tearOff();
        }

        const lit = Math.min(5, Math.floor(launch.elapsed / LAUNCH_LIGHT_INTERVAL) + 1);
        const outAt = 4 * LAUNCH_LIGHT_INTERVAL + launch.hold;

        // Бийп на всяка нова светлина; по-висок и дълъг при гасенето.
        if (lit !== launch.prevLit) {
            launch.prevLit = lit;
            this.sound.beep(600 + lit * 40);
            if (lit === 3) {
                // The last phase of the lights: the bite point is set.
                this.feed.launchPhase(this.effectTime, LAUNCH_PHASE.BITE);
            }
        }

        if (launch.elapsed >= outAt) {
            // Гаснат — и потегляме.
            this.feed.launchPhase(this.effectTime, LAUNCH_PHASE.GO);
            // gridRace left the player's snapRender set, and the first driving
            // frame consumes it. The car has not moved since the grid posed
            // it, so for the car's life it is no teleport: a restart there
            // would disarm the launch edge (the nose-up of CL F2).
            this.gridSnapPending = this.sim.snapRender === true;
            if (this.startLights) {
                for (const material of this.startLights) {
                    material.emissiveIntensity = 0;
                }
            }
            this.sound.beep(980, 0.28);
            this.sound.cheer(0.7);
            navigator.vibrate?.(40);
            hapticPulse('launch');
            // Carry the grid revs into the drive, so neither the note nor the
            // shift lights drop to idle for a frame at lights-out.
            this.drivetrain.visualRpm = this.launchRpm;
            this.launch = null;
            this.accumulator = 0;
            this.onLaunch(null);
            return;
        }

        if (this.startLights) {
            for (let i = 0; i < this.startLights.length; i++) {
                const target = i < lit ? 3.2 : 0;
                if (this.startLights[i].emissiveIntensity !== target) {
                    this.startLights[i].emissiveIntensity = target;
                }
            }
        }

        // Решетката по правилата от 2026 г.: без MGU-H турбото се завърта само
        // с газове, затова пилотите държат високи, неспокойни обороти през
        // цялата процедура. Козметично — светлините не пипат симулацията.
        const wave = 0.6 * Math.sin(launch.elapsed * 5.3) + 0.4 * Math.sin(launch.elapsed * 1.9 + 1);
        this.launchRpm = LAUNCH_BASE_RPM + lit * 350 + wave * 1100;
        // W4.15 grid audio: the camera, the rain and the start grandstands
        // (the stands of setTrackData where they are known), and the nearest
        // grid car revving in the player's ear.
        const launchExtras = this._launchSoundExtras;
        launchExtras.cameraMode = this.cameraMode;
        launchExtras.wet = this.weather === 'wet';
        launchExtras.crowd = this.circuit.startGrandstands ? 1 : 0;
        launchExtras.trackIndex = this.sim.trackIndexHint ?? -1;
        this.sound.update(this.launchRpm, 0.55 + 0.1 * wave, launchExtras);
        this.#updateRivalSound(this.sim.state, launch.elapsed, lit);

        for (const animate of this.decorAnimations) {
            animate(dt);
        }

        this.effectTime += dt;
        // The parked cars rev and buzz (car life, visualsV2), the onboard eye
        // settles on the posed body (holdParked; no-op in chase), then the
        // lamps and the haze target read this frame's rigs and camera.
        if (this.visualsV2) {
            this.#poseGridRigs(dt, lit, launch.elapsed);
        }
        this.chaseCamera.holdParked(dt);
        const lifeContext = this.#raceLifeContext(false);
        lifeContext.lit = lit;
        lifeContext.elapsed = launch.elapsed;
        this.raceLife?.gridFrame(dt, lifeContext);
        this.#updateWetStreaks(dt);
        this.trackGroup.userData.update?.(dt, this.camera, this.effectTime);
        // The grid is never in a tunnel: ease out whatever a replay left.
        this.carLightDistance[0] = Number.NaN;
        this.#followCockpitTunnel(false, dt);
        this.#updateExposure(dt, false);
        this.surfaceLighting.sunIntensity = this.sun.intensity;
        this.surfaceLighting.hemiIntensity = this.hemisphere.intensity;
        this.surfaceController?.setLighting(this.surfaceLighting);
        this.surfaceController?.update(dt, this.camera, this.sunDir);
        this.nightLights?.update(dt, this.sim.state, this.camera, this.sim.trackIndexHint);
        this.#followSun(this.sim.state.x, this.sim.surface.height, this.sim.state.z);
        this.cascadedShadows?.update(this.carRig.root.position);

        this.onLaunch(lit);
        this.#updatePostFx(dt, 0, null);
        this.#stepShadows(dt, 0);
        // Parked on the grid: no road travel under the camera.
        this.#feedSurfaceMotion(this.cameraMode, 0);
        this.#feedParticleMotion(this.cameraMode, dt);
        this.#presentCars();
        this.#render(dt);
    }

    /**
     * Car life and the wet streaks, once their chunk has loaded (visualsV2
     * only; U-RIG hand-off §8). Replays what the constructor and the session
     * gave them so far: the player, the rivals already built, the weather,
     * flicker-safe, and the grade view's references. The tier is read now,
     * so a fall to rescue before the chunk arrived builds no lamp mesh.
     *
     * @param {(options: object) => object} createRaceLife
     * @param {(options: object) => object} createWetStreaks
     */
    async #attachRaceLife(createRaceLife, createWetStreaks) {
        await this.#landing();
        if (this.disposed) {
            return;
        }
        const life = createRaceLife({
            scene: this.scene,
            track: this.track,
            circuit: this.circuit,
            particles: this.particles,
            atmosphere: this.atmosphere,
            lowPower: this.lowPower,
            quality: this.quality,
            renderTier: this.renderTier,
            visualsV2: this.visualsV2,
        });
        this.raceLife = life;
        // Lamps and ERS at once, GLB or not; the wear waits for the GLB (attachPlayerEffects).
        life.attachPlayer(this.carRig);
        for (let i = 0; i < this.opponents.length; i++) {
            life.attachRival(this.opponents[i], i);
        }
        life.setWet(this.weather === 'wet');
        life.setFlickerSafe(this.flickerSafe);
        // Ultra U2 (U-RIG, §5.8): the wet road's streaks under rain lights, floodlights and gantries.
        // Inert (no mesh) on the rescue tier; hidden while dry. Night: the night gain.
        this.wetStreaks = createWetStreaks({ scene: this.scene, lowPower: this.lowPower, renderTier: this.renderTier, visualsV2: this.visualsV2, night: this.atmosphere?.night === true });
        this.wetStreaks.setFlickerSafe(this.flickerSafe);
        // The grade view was built while raceLife was null (R10's fields).
        const view = this._gradeView;
        view.hazeAhead = life.hazeAhead ?? null;
        view.hazeSlots = life.hazeSlots ?? null;
        view.hazeBox = life.hazeBox ?? null;
        view.sprayTau = life.sprayTau ?? null;
        view.sprayGlow = life.sprayGlow ?? null;
        view.sprayTop = life.sprayTop ?? 0;
        view.rigidCars = life.rigidCars ?? null;
    }

    /**
     * raceLife's one context object (plan v2 §4.9), refilled for this frame.
     * The grid sets `lit` and `elapsed` on top. `wet` carries the weather
     * this frame is drawn in; raceLife and raceWear also keep their own flag,
     * which setWeather sets through setWet (plan v2 row 13).
     *
     * @param {boolean} racing The player drives a live session (a #step frame)
     * @returns {object}
     */
    #raceLifeContext(racing) {
        const ctx = this.raceLifeCtx;
        ctx.race = this.race;
        ctx.sim = this.sim;
        ctx.state = this.sim.state;
        ctx.camera = this.camera;
        ctx.racing = racing;
        ctx.reducedMotion = this.reducedMotion === true;
        ctx.motionScale = this.cameraMotion * (this.reducedMotion ? REDUCED_MOTION_SCALE : 1);
        // The cockpit view is up: the player's own lamps are not drawn.
        ctx.onboard = this.halo.visible;
        // raceLife and raceWear also keep their own flag from setWet; the
        // context carries the weather the frame is drawn in (plan §4.9).
        // `night` is the circuit's, set once in the constructor.
        ctx.wet = this.weather === 'wet';
        ctx.cutSerial = this.tvDirector.cutSerial;
        ctx.viewportHeight = this.renderer.domElement.height;
        return ctx;
    }

    /**
     * The start procedure's car life (visualsV2, plan v2 row 37): no sim step
     * runs on the grid, so each rig is posed from its sim state with an idle
     * dyn (no G; no pedals, the clutch is in) and its life at the grid revs:
     * the player's launchRpm, each rival's own seeded wave (carLife gridRevs,
     * the same revs raceLife's haze reads).
     *
     * @param {number} dt
     * @param {number} lit Start lights on
     * @param {number} elapsed Launch time, s
     */
    #poseGridRigs(dt, lit, elapsed) {
        const sim = this.sim;
        const dyn = this._carDyn;
        idleDyn(dyn);
        const life = this.playerLife;
        life.rpm = this.launchRpm;
        life.motionScale = this.cameraMotion * (this.reducedMotion ? REDUCED_MOTION_SCALE : 1);
        life.shifted = 0;
        life.gear = this.drivetrain.gear;
        life.snap = this.playerLifeSnap;
        life.recovering = false;
        this.playerLifeSnap = false;
        dyn.life = life;
        updateCarRig(this.carRig, sim.state, sim.surface, dt, dyn);

        const revs = this.gridRpm;
        for (let i = 0; i < this.opponents.length; i++) {
            const opp = this.opponents[i];
            const oppDyn = opp._dyn;
            idleDyn(oppDyn);
            const oppLife = oppDyn.life;
            if (oppLife !== null) {
                revs[0] = elapsed;
                gridRevsInto(revs, 0, i, lit);
                oppLife.rpm = revs[0];
                oppLife.shifted = 0;
                oppLife.gear = opp.drivetrain.gear;
                oppLife.recovering = false;
            }
            updateCarRig(opp.rig, opp.sim.state, opp.sim.surface, dt, oppDyn);
            if (oppLife !== null) {
                oppLife.snap = false;
            }
        }
    }

    /**
     * Рендер на съперниците: същата интерполация между стъпките като при играча.
     *
     * @param {number} alpha Остатък от акумулатора, [0..1)
     * @param {number} dt
     */
    #updateOpponents(alpha, dt) {
        const heroWeights = this.raceLife !== null ? this.raceLife.heroes.weight : null;
        for (let index = 0; index < this.opponents.length; index++) {
            const opp = this.opponents[index];
            const s = opp.sim.state;

            const dyn = opp._dyn;
            const life = dyn.life;

            // Телепорт (recovery) — без интерполация през картата.
            if (opp.sim.snapRender) {
                opp.prevX = s.x;
                opp.prevZ = s.z;
                opp.prevHeading = s.heading;
                opp.sim.snapRender = false;
                // The car's life drops its transients (and guards its next upshift kick).
                if (life !== null) {
                    life.snap = true;
                }
            }

            let dH = s.heading - opp.prevHeading;
            if (dH > Math.PI) dH -= 2 * Math.PI;
            else if (dH < -Math.PI) dH += 2 * Math.PI;

            const render = opp._render;
            Object.assign(render, s);
            render.x = opp.prevX + (s.x - opp.prevX) * alpha;
            render.z = opp.prevZ + (s.z - opp.prevZ) * alpha;
            render.heading = opp.prevHeading + dH * alpha;

            dyn.gLong = s.out?.ax ?? 0;
            dyn.gLat = s.out?.ay ?? s.yawRate * s.vForward;
            dyn.brake = s.brakePedal ?? opp.input.brake;
            dyn.throttle = s.throttlePedal ?? opp.input.throttle;
            dyn.lockF = s.out?.lockF ?? 0;
            dyn.lockR = s.out?.lockR ?? 0;
            dyn.spin = s.out?.spin ?? 0;
            dyn.kerbSide = s.out?.kerbSide ?? (opp.sim.onKerb ? 1 : 0);
            dyn.rumble = 0;
            if (life !== null) {
                // Rivals: motion scale 1 and carLife's own guard after a snap
                // or a recovery release. `shifted` is the previous frame's
                // (the drivetrain updates below), as for the player.
                life.rpm = opp.drivetrain.visualRpm;
                life.shifted = opp.drivetrain.shifted;
                life.gear = opp.drivetrain.gear;
                life.recovering = opp.sim.recovering === true;
            }
            updateCarRig(opp.rig, render, opp.sim.surface, dt, dyn);
            // Ultra D4: the LOD from the camera on the rig's own table (P26: projected distance; desktop
            // [15, 80], phone rivals [0, 60] = never LOD0), heroes finer to 2× with visualsV2.
            updateRigLod(opp.rig, this.camera, heroWeights !== null && index < heroWeights.length ? heroWeights[index] : 0, this.visualsV2, this.levers.rivalLodBias);
            if (opp.carLight !== null) {
                // D7: its own openness from its own lap metres (a read of the sim).
                this.shadowModule.updateCarLightFrame(opp.carLight, false, this.carLightFrame, opp.sim);
            }
            if (life !== null) {
                life.snap = false;
            }
            if (this.visualsV2) {
                // The frame's dt and the ramped pedal (car spec CL A.15; the
                // rival's drivetrain is presentation only). Behind the flag
                // with the rest of R2, so the flag off keeps every rival as it was.
                updateDrivetrain(opp.drivetrain, s.vForward, s.throttlePedal ?? opp.input.throttle, dt);
            } else {
                updateDrivetrain(opp.drivetrain, s.vForward, opp.input.throttle);
            }
            opp.emitter?.emit(dt, render, opp.sim.surface, opp.sim, opp.input, s.out);
            opp.skidWriter?.write(dt, render, opp.sim.surface, opp.sim, opp.input, s.out);
            opp.effects?.update(dt, render, opp.input, opp.drivetrain, opp.sim, {
                cameraMode: this.cameraMode,
                flickerSafe: this.flickerSafe,
            });
        }
    }

    /**
     * Най-близкият съперник в ухото: сила по разстоянието, панорама по
     * страната спрямо камерата. W4.15: the distance from the interpolated
     * states (#updateOpponents ran earlier this frame), the Doppler in the
     * sound from the refs of setDopplerRefs (the nearest one's index); on the
     * grid the posed states, and the nearest car revs as its rig does.
     *
     * @param {object} render Интерполираното състояние на играча
     * @param {number} [gridElapsed] The launch's elapsed time on the grid, else −1
     * @param {number} [gridLit] The start lights on (the grid's revs)
     */
    #updateRivalSound(render, gridElapsed = -1, gridLit = 0) {
        if (this.opponents.length === 0) {
            // Без съперници (соло след състезание) гласът не бива да остане
            // на нивото от последния кадър с бот.
            this.sound.updateRival(Infinity, 0, 0);
            return;
        }

        const grid = gridElapsed >= 0;
        let nearest = Infinity;
        let speed = 0;
        let nx = 0;
        let nz = 0;
        let index = -1;

        for (let i = 0; i < this.opponents.length; i++) {
            const opp = this.opponents[i];
            const s = grid ? opp.sim.state : opp._render;
            const d = Math.hypot(s.x - render.x, s.z - render.z);
            if (d < nearest) {
                nearest = d;
                speed = Math.abs(s.vForward);
                nx = s.x;
                nz = s.z;
                index = i;
            }
        }
        const closest = index >= 0 ? this.opponents[index] : null;

        // Панорама: проекция върху дясната ос на камерата (матрицата е от
        // предния кадър — закъснение от 1 кадър, нечуто).
        let pan = 0;
        if (Number.isFinite(nearest) && nearest > 0.001) {
            const e = this.camera.matrixWorld.elements;
            pan = ((nx - this.camera.position.x) * e[0] + (nz - this.camera.position.z) * e[2]) / 25;
        }

        // Обороти, смяна и газ на бота — физическият модел звучи като неговия
        // двигател, не като псевдо-обороти от скоростта.
        const train = closest?.drivetrain;
        let rpm = train?.visualRpm;
        let throttle = closest?.sim.state.throttlePedal ?? closest?.input?.throttle;
        if (grid && closest !== null) {
            const revs = this.gridRpm;
            revs[0] = gridElapsed;
            gridRevsInto(revs, 0, index, gridLit);
            rpm = revs[0];
            throttle = 0.55;
        }
        this.sound.updateRival(nearest, speed, pan, 0, rpm, grid ? 0 : train?.shifted ?? 0, throttle, index);
    }

    /**
     * W4.15 solo earcons from the feed's events of this frame: a sector best
     * (purple or green), and at the line the lap's own earcon (it stands for
     * that lap's S3 too): invalid, the first valid lap of the session, or a
     * completed lap. The race keeps its radio and cards.
     */
    #playEarcons() {
        const { lap, sector } = this.feed.events;
        if (!this.race && lap.seq !== this.earconLapSeq) {
            if (lap.lapNo === 1) {
                this.earconValidHeard = false;
            }
            if (lap.valid !== 1) {
                this.sound.earcon('invalid');
            } else if (!this.earconValidHeard) {
                this.earconValidHeard = true;
                this.sound.earcon('firstValid');
            } else {
                this.sound.earcon('lap');
            }
        } else if (!this.race && sector.seq !== this.earconSectorSeq && (sector.state === LAP_STATE.PURPLE || sector.state === LAP_STATE.GREEN)) {
            this.sound.earcon('sector');
        }
        this.earconLapSeq = lap.seq;
        this.earconSectorSeq = sector.seq;
    }

    /**
     * Духът: интерполира кадрите на рекордната обиколка спрямо ТЕКУЩИЯ
     * хронометър — истинска задочна битка, паузите (гейт) спират и двамата.
     */
    #updateGhost(dt) {
        if (this.race && this.raceRival?.timing) {
            this.#updateRaceRival(dt);
            return;
        }

        const sim = this.sim;
        // Дуелният дух (класацията) има предимство пред личния/официалния.
        const ghost = this.rivalGhost ?? this.ghost;

        // Духът е СОЛО фийчър: в състезание позлатеният официален дух би
        // карал „през" полето като седми, недосегаем съперник — объркващо,
        // при това в цвят близък до жълтата ливрея.
        if (!ghost || sim.phase !== 'flying' || this.opponents.length > 0) {
            if (this.ghostRig.root.visible) {
                this.ghostDriver.reset();
            }
            this.ghostRig.root.visible = false;
            return;
        }

        const frames = ghost.frames;
        // -1 кадър: frames[k] е състоянието СЛЕД отброен тик 2(k+1) — без
        // корекцията духът върви ~17 ms пред реалната си позиция и „бие"
        // играч, който точно изравнява рекорда.
        const position = Math.max(0, sim.lapTicks / FRAME_EVERY - 1);
        if (position >= this.ghostDriver.frameCount(frames) - 1) {
            // Духът вече е финиширал — прибира се.
            this.ghostRig.root.visible = false;
            return;
        }

        this.ghostDriver.sample(frames, position, this.ghostOut);
        this.ghostDriver.applyToRig(this.ghostRig, this.ghostOut, dt);
        this.ghostRig.root.visible = true;
    }

    /**
     * Задочният съперник в състезание: кадрите му по часовника на
     * състезанието (гасенето = кадър 0), плюс хронометраж за кулата.
     *
     * @param {number} dt
     */
    #updateRaceRival(dt) {
        const rival = this.raceRival;
        const timing = rival.timing;
        const frames = rival.frames;
        // -1 кадър: frames[k] е състоянието СЛЕД тик 2(k+1) (виж #updateGhost).
        const position = Math.max(0, this.race.clock / FRAME_EVERY - 1);

        if (position >= this.ghostDriver.frameCount(frames) - 1) {
            // Съперникът финишира — прибира се; остава в кулата на линията.
            if (!timing.finished) {
                timing.finished = true;
                timing.laps = this.race.totalLaps + 1;
                timing.lastProgress = 0;
            }
            this.ghostRig.root.visible = false;
            return;
        }

        this.ghostDriver.sample(frames, position, this.ghostOut);
        this.ghostDriver.applyToRig(this.ghostRig, this.ghostOut, dt);
        this.ghostRig.root.visible = true;

        if (this.race.clock > 0) {
            trackWrap(timing, this.ghostOut.lastProgress);
            recordTimingAt(this.race, timing, Math.round((position + 1) * FRAME_EVERY));
        }
    }

    /**
     * Кадър от ТВ реплея: колата повтаря записа, камерата снима от крайпътни
     * постове с телевизионна режисура (задръж докато отмине, режи напред).
     *
     * @param {number} dt
     */
    #replayFrame(dt) {
        const director = this.tvDirector;
        if (!director.active) {
            return;
        }
        // The recording has no slipstream: no wind buffet on the replay's onboard shots.
        this.chaseCamera.setDraft(0);
        // Y asks nothing in a replay (the visor holds its film) and is not
        // polled here; stopReplay reads it once.
        const gearBefore = director.drivetrain.gear;
        if (director.update(dt) && this.clip) {
            this.clip.lapMs = this.replay.lapMs;
        }
        const car = director.car;
        // T-cam and pod are car shots and heli a TV shot: Game's camera readers
        // know 'tv', 'chase' and 'onboard' (onCar still tells a car shot apart).
        // onTelemetry's replayCamera keeps the director's own mode (the picker).
        const mode = director.cameraMode();
        this.replayView = mode === 'tcam' || mode === 'pod' || mode === 'heli' ? 'tv' : mode;
        // A paused replay (speed 0) holds its frame: the director holds the car,
        // and the particles, skid marks and exposure get dt 0.
        const held = director.playbackSpeed() === 0 ? 0 : dt;
        // The particles live in the replay's own time, as its car does (0.5×, 2×). In the frame's, the wake, 0.65 of the car's own speed, overtook
        // a car shown at half of it. Their streaks need the camera's speed in the same time (#feedParticleMotion below).
        const aged = this.visualsV2 ? dt * director.playbackSpeed() : held;
        // A start, seek, loop wrap or TV cut this frame: the director's scratch
        // gearbox has caught up with a new speed, which is not a shift.
        const cut = director.cutSerial !== this.lastCutSerial;
        this.lastCutSerial = director.cutSerial;

        this.effectTime += dt;
        // The replay's shifts through the same guarded latch as the live run:
        // the paddles, fingers and head kick, and the broadcast sound's blip.
        const replayDir = director.drivetrain.shifted;
        const replayShift = this.feed.shiftLatched(
            this.effectTime,
            replayDir,
            director.drivetrain.gear,
            gearBefore,
            Math.abs(car.vForward),
            car.throttlePedal ?? car.throttle ?? 0,
            false,
            false,
            cut
        );
        if (replayShift) {
            this.chaseCamera.shiftKick(replayDir, director.drivetrain.gear - replayDir, this.cockpitEvents.shift.load);
        }
        this.playerEmitter.emit(aged, car, car.surface, car, car, car);
        this.playerSkidWriter.write(held, car, car.surface, car, car, car);
        this.particles.update(aged, this.camera);
        this.skidMarks.update(held, this.camera);
        // The player's lamps from the replay car (its ERS restarts on a cut or seek).
        this.raceLife?.replayFrame(dt, car, this.#raceLifeContext(false));
        this.#updateWetStreaks(dt);
        this.carEffects?.update(dt, car, car, director.drivetrain, car, {
            cameraMode: this.replayView,
            replay: true,
            flickerSafe: this.flickerSafe,
        });

        for (const animate of this.decorAnimations) {
            animate(dt);
        }
        this.trackGroup.userData.update?.(dt, this.camera, this.effectTime);

        const tunnel = this.circuit.tunnel;
        const inTunnel = Boolean(tunnel) && car.distance >= tunnel.from && car.distance <= tunnel.to;
        this.carLightDistance[0] = car.distance;
        this.#followCockpitTunnel(inTunnel, dt);
        // A start, seek, loop wrap or TV cut opens the exposure already
        // adapted, as a broadcast cut does (the photosensitivity hold applies).
        if (cut) {
            this.exposureSnapPending = true;
        }
        this.#updateExposure(held, inTunnel);
        this.surfaceLighting.sunIntensity = this.sun.intensity;
        this.surfaceLighting.hemiIntensity = this.hemisphere.intensity;
        this.surfaceController?.setLighting(this.surfaceLighting);
        this.surfaceController?.update(dt, this.camera, this.sunDir);
        this.nightLights?.update(dt, car, this.camera, car.trackIndexHint);

        // W4.15 TV mix: a car shot plays the onboard mix (the sound switches
        // only when cutSerial changes); the tunnel's reverb in the replay too.
        const view = this._broadcastView;
        view.onCar = director.onCar === true;
        view.cutSerial = director.cutSerial;
        view.tunnel = inTunnel;
        this.sound.updateBroadcast(
            director.shot.distance,
            Math.abs(car.vForward),
            director.shot.pan,
            director.shot.closing,
            director.drivetrain.visualRpm,
            replayShift ? replayDir : 0,
            view
        );
        this.#followSun(car.x, car.y, car.z);
        this.cascadedShadows?.update(this.carRig.root.position);
        // A car shot keeps its own bodywork in frame and has no car mask: no radial
        // streaks (uSpeed 0); the near scenery and the road's pre-filter carry the speed.
        this.#updatePostFx(
            dt,
            director.onCar ? 0 : clamp01(Math.abs(car.vForward) / CAR.maxSpeed),
            this.replayView === 'onboard' ? this.chaseCamera.flowTarget : this.carRig.root.position
        );
        this.#stepShadows(dt, Math.abs(car.vForward));
        this.#feedSurfaceMotion(this.replayView, car.vForward);
        this.#feedParticleMotion(this.replayView, aged);
        this.#presentCars();
        this.#render(dt);

        if (!this.replay?.attract) {
            this.telemetryAccum += dt;
            if (this.telemetryAccum >= TELEMETRY_INTERVAL) {
                this.telemetryAccum = 0;
                this.onTelemetry({
                    replayProgress: director.progress(),
                    replaySpeed: director.playbackSpeed(),
                    replayCamera: mode,
                    speed: Math.round(displaySpeedKph(car)),
                    rpm: Math.round(director.drivetrain.visualRpm),
                    gear: director.drivetrain.gear,
                    muted: this.sound.muted(),
                });
            }
        }
    }

}

/**
 * Step 7 W5.3: what the page may set while the Game is still being built. The
 * calls wait for the last phase and are made there in the page's order, so no
 * phase meets a setting half-way and the Game ends as it did when the
 * constructor was one task. These need no wait: setRivalGhost, setRaceRival,
 * setTouchInput, setMuted, getTarget, dispose. The rest (start, setOpponents,
 * reset, replays, photos) is for after `ready`.
 */
const DEFERRED_CALLS = [
    'resize',
    'setQuality',
    'setWeather',
    'setCameraMode',
    'setReducedMotion',
    'setFlickerSafe',
    'setLensFlare',
    'setOnboardStyle',
    'setHaloColumn',
    'setOnboardFov',
    'setWheelFraming',
    'setVisorEffects',
    'setVisorTint',
    'setCameraMotion',
    'setTimingReferences',
    'setRadioVoice',
    'setBrakeCue',
    'setSteerAssist',
    'setTransmission',
    'setCaptureFraming',
    'setResolutionPinned',
];
for (const name of DEFERRED_CALLS) {
    const method = Game.prototype[name];
    Game.prototype[name] = function whenBuilt(...values) {
        if (this.constructed) {
            method.apply(this, values);
        } else {
            this.deferredCalls.push([method, values]);
        }
    };
}

const INTERESTING_KEYS = new Set([
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'KeyW',
    'KeyA',
    'KeyS',
    'KeyD',
    'Space',
]);

/**
 * A parked car's updateCarRig input (the grid): no G, no pedals, no kerb.
 * Keeps `life`, which the caller sets.
 *
 * @param {object} dyn A rig's fixed-shape dyn (Game's _carDyn, opp._dyn)
 */
function idleDyn(dyn) {
    dyn.gLong = 0;
    dyn.gLat = 0;
    dyn.brake = 0;
    dyn.throttle = 0;
    dyn.lockF = 0;
    dyn.lockR = 0;
    dyn.spin = 0;
    dyn.kerbSide = 0;
    dyn.rumble = 0;
}

/**
 * Духът: процедурният болид, полупрозрачен и без сянка — рекордната обиколка,
 * каращa редом. The stand-in until the P26 template arrives: #upgradeGhostRig
 * then swaps in its LOD1 hologram (buildGhostRigFromTemplate).
 *
 * @returns {ReturnType<typeof buildCar>}
 */
function buildGhostRig() {
    const rig = buildCar();
    rig.tintables = [];

    rig.root.traverse((object) => {
        if (object.isMesh) {
            const material = object.material.clone();
            material.transparent = true;
            material.opacity = 0.35;
            material.depthWrite = false;
            if (material.color) {
                // Базовият цвят се пази — тонът се сменя (личен син ↔
                // официален златист) без да се наслагват lerp-ове.
                rig.tintables.push({ material, base: material.color.clone() });
            }
            object.material = material;
            object.castShadow = false;
        }
    });

    tintGhostRig(rig, GHOST_TINTS.personal); // призрачно-син = личният рекорд
    // Per-mesh clones: the descriptors' tyre handles pointed at the originals.
    refreshTyreMaterials(rig);

    return rig;
}

/**
 * Тонира духа: личен (син) или официалният на Падок (златист).
 *
 * @param {ReturnType<typeof buildGhostRig>} rig
 * @param {number} tint
 */
function tintGhostRig(rig, tint) {
    if (rig === null) {
        return; // a duel's ghost landed before its rig: #phases tints it
    }
    if (typeof rig.setTint === 'function') {
        rig.setTint(tint);
        return;
    }
    const color = new THREE.Color(tint);
    for (const { material, base } of rig.tintables) {
        material.color.copy(base).lerp(color, 0.7);
    }
}

/**
 * Съперник: процедурният болид с генерична ливрея (само боята се сменя —
 * никакви реални отбори). Материалите са клонирани per-кола, за да може
 * изсветляването при близост да не пипа другите.
 *
 * @param {number} color
 * @param {boolean} castShadow Телефонът ги маха от сенчестия pass
 * @returns {ReturnType<typeof buildCar> & {materials: THREE.Material[]}}
 */
function buildOpponentRig(color, castShadow) {
    const rig = buildCar();
    const materials = [];
    const cloned = new Map();

    rig.root.traverse((object) => {
        if (!object.isMesh) {
            return;
        }

        let material = cloned.get(object.material);
        if (!material) {
            material = object.material.clone();
            // Боядисва се само боята (MeshPhysical) — гуми/тъмни части остават.
            if (material.isMeshPhysicalMaterial) {
                material.color.set(color);
            }
            cloned.set(object.material, material);
            materials.push(material);
        }
        object.material = material;
        object.castShadow = castShadow;
    });

    rig.materials = materials;
    // The paint and tyre lists name the drawn clones, not buildCar()'s originals: the patches,
    // the environment and the wet switch go through them. The descriptors' tyre handles too.
    rig.paintMaterials = rig.paintMaterials.map((material) => cloned.get(material) ?? material);
    rig.wheelMaterials = rig.wheelMaterials.map((material) => cloned.get(material) ?? material);
    refreshTyreMaterials(rig, cloned);

    return rig;
}

/** Нулево състояние на радиото за ново състезание. */
function createRadioState() {
    return {
        sequence: 0,
        lastSaid: -Infinity,
        position: null,
        pendingPosition: null,
        pendingSince: 0,
        lastLapSaid: false,
        attackSaid: new Map(),
        rivalLapSaid: 0,
    };
}

/**
 * Подредбата за подиума (2-1-3 блоковете) от класирането.
 *
 * @param {Array<{position: number, name: string|null, isPlayer: boolean}>} classification
 */
function standingsOf(classification) {
    return classification.map((row) => ({ position: row.position, name: row.name, isPlayer: row.isPlayer }));
}

/**
 * Събира телеметрията на летящата обиколка в равномерни 10-метрови бинове.
 * Пази само суми и първо време на достигане, затова няма алокации в sim тика.
 */
function createLapAnalysisRecorder(track) {
    const bins = Math.max(2, Math.ceil(track.length / 10));
    const speedSum = new Float64Array(bins);
    const brakeSum = new Float64Array(bins);
    const throttleSum = new Float64Array(bins);
    const samples = new Uint16Array(bins);
    const firstTime = new Float64Array(bins);
    let elapsed = 0;

    const reset = () => {
        speedSum.fill(0);
        brakeSum.fill(0);
        throttleSum.fill(0);
        samples.fill(0);
        firstTime.fill(Number.NaN);
        elapsed = 0;
    };

    const record = (progress, state, input) => {
        elapsed += FIXED_DT;
        const distance = clamp(progress, 0, 1 - Number.EPSILON) * track.length;
        const index = Math.min(bins - 1, Math.floor(distance / track.length * bins));
        speedSum[index] += Math.abs(state.vForward) * 3.6;
        brakeSum[index] += state.brakePedal ?? input.brake ?? 0;
        throttleSum[index] += state.throttlePedal ?? input.throttle ?? 0;
        samples[index]++;
        if (!Number.isFinite(firstTime[index])) {
            firstTime[index] = elapsed;
        }
    };

    const finish = (ghostFrames) => {
        const speed = new Float64Array(bins);
        const brake = new Float64Array(bins);
        const throttle = new Float64Array(bins);
        for (let i = 0; i < bins; i++) {
            if (samples[i] > 0) {
                speed[i] = speedSum[i] / samples[i];
                brake[i] = brakeSum[i] / samples[i];
                throttle[i] = throttleSum[i] / samples[i];
            } else {
                speed[i] = Number.NaN;
                brake[i] = Number.NaN;
                throttle[i] = Number.NaN;
            }
        }
        fillAnalysisGaps(speed, 0);
        fillAnalysisGaps(brake, 0);
        fillAnalysisGaps(throttle, 0);
        const playerTime = Float64Array.from(firstTime);
        fillAnalysisGaps(playerTime, 0);

        const ghost = ghostFrames?.length >= 6 ? analysisProfileFromFrames(track, ghostFrames, bins) : null;
        const delta = ghost
            ? Array.from(playerTime, (value, i) => value - ghost.time[i])
            : null;
        const speeds = Array.from(speed);
        const avgSpeed = speeds.reduce((sum, value) => sum + value, 0) / speeds.length;
        const brakingBins = Array.from(brake).filter((value) => value > 0.5).length;

        return {
            length: track.length,
            binMetres: track.length / bins,
            speed: speeds,
            throttle: Array.from(throttle),
            brake: Array.from(brake),
            ghostSpeed: ghost ? Array.from(ghost.speed) : null,
            delta,
            sectors: [1 / 3, 2 / 3],
            summary: {
                topSpeed: Math.max(...speeds),
                averageSpeed: avgSpeed,
                brakingPercent: (brakingBins / bins) * 100,
                finalDelta: delta ? delta[delta.length - 1] : null,
            },
        };
    };

    reset();
    return { reset, record, finish };
}

/** Извежда скорост и време по дистанция от 60 Hz ghost кадрите [x,z,heading]. */
function analysisProfileFromFrames(track, frames, bins) {
    const speedSum = new Float64Array(bins);
    const samples = new Uint16Array(bins);
    const time = new Float64Array(bins);
    time.fill(Number.NaN);
    let hint = null;
    const projection = {};
    const frameCount = Math.floor(frames.length / 3);
    const frameDt = FIXED_DT * FRAME_EVERY;

    for (let frame = 0; frame < frameCount - 1; frame++) {
        const at = frame * 3;
        const next = at + 3;
        const x = frames[at];
        const z = frames[at + 1];
        projectOnTrack(track, x, z, hint, projection);
        hint = projection.index;
        const index = Math.min(bins - 1, Math.floor(clamp(projection.distance / track.length, 0, 1 - Number.EPSILON) * bins));
        const metres = Math.hypot(frames[next] - x, frames[next + 1] - z);
        // Recovery/сеек скок не е скорост; оставяме съседните бинове да го запълнят.
        if (metres < 8) {
            speedSum[index] += (metres / frameDt) * 3.6;
            samples[index]++;
        }
        if (!Number.isFinite(time[index])) {
            time[index] = frame * frameDt;
        }
    }

    const speed = new Float64Array(bins);
    for (let i = 0; i < bins; i++) {
        speed[i] = samples[i] > 0 ? speedSum[i] / samples[i] : Number.NaN;
    }
    fillAnalysisGaps(speed, 0);
    fillAnalysisGaps(time, 0);
    return { speed, time };
}

/** Линейно запълва празните бинове между най-близките измерени съседи. */
function fillAnalysisGaps(values, fallback) {
    let first = -1;
    for (let i = 0; i < values.length; i++) {
        if (Number.isFinite(values[i])) {
            first = i;
            break;
        }
    }
    if (first < 0) {
        values.fill(fallback);
        return;
    }
    for (let i = 0; i < first; i++) {
        values[i] = values[first];
    }
    let left = first;
    for (let right = first + 1; right < values.length; right++) {
        if (!Number.isFinite(values[right])) {
            continue;
        }
        const a = values[left];
        const b = values[right];
        const width = right - left;
        for (let i = left + 1; i < right; i++) {
            values[i] = a + (b - a) * ((i - left) / width);
        }
        left = right;
    }
    for (let i = left + 1; i < values.length; i++) {
        values[i] = values[left];
    }
}

/**
 * Мини-картата: нормализира трасето в квадрат [0,1]² (центрирано) и дава
 * project() за живите точки. Строи се веднъж; Vue рисува по canvas.
 *
 * @param {import('./track.js').Track} track
 * @returns {{path: Array<[number, number]>, project: (x: number, z: number) => {x: number, y: number}}}
 */
function buildMinimap(track) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < track.count; i++) {
        minX = Math.min(minX, track.xs[i]);
        maxX = Math.max(maxX, track.xs[i]);
        minZ = Math.min(minZ, track.zs[i]);
        maxZ = Math.max(maxZ, track.zs[i]);
    }

    const size = Math.max(maxX - minX, maxZ - minZ) || 1;
    const padX = (size - (maxX - minX)) / 2;
    const padZ = (size - (maxZ - minZ)) / 2;

    const project = (x, z) => ({
        x: (x - minX + padX) / size,
        y: (z - minZ + padZ) / size,
    });

    const path = [];
    const step = Math.max(1, Math.floor(track.count / 220));
    for (let i = 0; i < track.count; i += step) {
        const p = project(track.xs[i], track.zs[i]);
        path.push([p.x, p.y]);
    }

    return { path, project };
}

/**
 * Един нискополигонален mesh хвърля сянката на болида. Така GLB детайлът не
 * се рисува отново във всяка CSM каскада, а мобилният единичен shadow pass
 * също остава евтин.
 *
 * @param {import('./car.js').CarRig} rig
 * @param {THREE.Mesh} proxy
 */
function configureCarShadowCasters(rig, proxy) {
    rig.root.traverse((object) => {
        if (object.isMesh) {
            object.castShadow = object === proxy;
        }
    });
    proxy.castShadow = true;
}

/**
 * Картите, които material.dispose() не чисти (виж Game.dispose). envMap не е
 * тук: това е споделеният scene.environment, освобождаван отделно.
 */
const DISPOSABLE_MAPS = [
    'map',
    'normalMap',
    'roughnessMap',
    'metalnessMap',
    'aoMap',
    'emissiveMap',
    'alphaMap',
    'bumpMap',
    'clearcoatMap',
    'clearcoatRoughnessMap',
    'clearcoatNormalMap',
];

/** What a disposed Game's callbacks become (see #releasePageHandles). */
const noop = () => {};

/**
 * The engine sound until its lazy chunk (sound.js) arrives, and for good when
 * the chunk cannot load: the game then runs silent (step 7, W2.3). It answers
 * every method of sound.js's object with the same return shapes (overrun →
 * [], tearOff → false, decodeClip → null) and records what has to outlive
 * the swap: mute and volume (written to sound.js's storage keys as well), the
 * rain, the TV picture and whether the sound runs. engine-sound-selftest runs
 * this function against the real sound.
 *
 * iOS, as in sound.js: start() asks for the 'playback' audio session unless
 * muted, and creates the AudioContext synchronously, inside the „Карай“
 * gesture; the real sound adopts it (createEngineSound({ context })). Without
 * the chunk, dispose() closes it and gives the session back ('auto'). W4.16:
 * a muted start() suspends that context instead of running it; W4.15: the
 * track's sound data and the Doppler refs follow the swap.
 *
 * @returns {object} sound.js's createEngineSound object, silent, plus handOver
 */
function createSoundStub() {
    const MUTE_KEY = 'padok-game-muted';
    const VOLUME_KEY = 'padok-game-volume';
    const stored = (key) => {
        try {
            return localStorage.getItem(key);
        } catch {
            return null;
        }
    };
    const store = (key, value) => {
        try {
            localStorage.setItem(key, value);
        } catch {
            // Blocked storage (private mode): handOver still carries the choice.
        }
    };
    const requestSession = (type) => {
        try {
            const session = navigator.audioSession;
            if (session && session.type !== type) {
                session.type = type;
            }
        } catch {
            // Refused, or an old implementation: the default stays.
        }
    };
    const storedVolume = Number.parseFloat(stored(VOLUME_KEY) ?? '1');
    let muted = stored(MUTE_KEY) === '1';
    let volume = Number.isFinite(storedVolume) ? clamp01(storedVolume) : 1;
    let rain = 0;
    let broadcast = false;
    let started = false;
    let released = false;
    let context = null;
    let trackData = null;
    let dopplerListener = null;
    let dopplerRivals = null;

    return {
        start() {
            if (released) {
                return;
            }
            started = true;
            if (!muted) {
                requestSession('playback');
            }
            try {
                context ??= new (window.AudioContext || window.webkitAudioContext)();
                // Made inside the gesture either way; muted it does not run
                // (unmute is a gesture of its own and resumes it then).
                if (muted) {
                    context.suspend?.()?.catch?.(noop);
                } else {
                    context.resume?.()?.catch?.(noop);
                }
            } catch {
                // No Web Audio: the real sound finds none either and stays silent.
                context = null;
            }
        },
        stop() {
            started = false;
            requestSession('auto');
            context?.suspend?.()?.catch?.(noop);
        },
        setMuted(value) {
            muted = value;
            store(MUTE_KEY, value ? '1' : '0');
            requestSession(value || !started ? 'auto' : 'playback');
        },
        muted: () => muted,
        setVolume(value) {
            volume = clamp01(Number.isFinite(value) ? value : 1);
            store(VOLUME_KEY, String(volume));
        },
        volume: () => volume,
        setRain(level) {
            rain = level;
        },
        setBroadcast(on) {
            broadcast = Boolean(on);
        },
        broadcasting: () => broadcast,
        update: noop,
        shift: noop,
        overrun: () => [],
        decodeClip: async () => null,
        playRadio: async () => {},
        beep: noop,
        impact: noop,
        tearOff: () => false,
        wallScrape: noop,
        fanfare: noop,
        recordChime: noop,
        cheer: noop,
        updateRival: noop,
        updateBroadcast: noop,
        earcon: noop,
        tapStream: () => null,
        releaseTap: noop,
        setTrackData(data) {
            trackData = data ?? null;
        },
        setDopplerRefs(listener, rivals) {
            dopplerListener = listener ?? null;
            dopplerRivals = rivals ?? null;
        },
        audioStatus: () => ({ state: 'none', model: 'none' }),
        dispose() {
            released = true;
            started = false;
            requestSession('auto');
            const closing = context?.close?.();
            context = null;
            return Promise.resolve(closing).catch(noop);
        },
        /**
         * The swap: make(context) builds the real sound on the context this
         * stub made inside the gesture (null when start() never ran), and the
         * recorded state follows. Mute and volume are set only where storage
         * did not carry them (private mode), so a normal swap never toggles
         * the iOS session. A make() that throws leaves the stub as it was.
         *
         * @param {(context: AudioContext|null) => object} make
         * @returns {object} The real sound
         */
        handOver(make) {
            const sound = make(context);
            context = null;
            released = true;
            if (sound.muted() !== muted) {
                sound.setMuted(muted);
            }
            if (sound.volume() !== volume) {
                sound.setVolume(volume);
            }
            sound.setRain(rain);
            // Before start(), so the tunnel's reverb is built with the graph.
            if (trackData !== null) {
                sound.setTrackData(trackData);
            }
            if (dopplerListener !== null) {
                sound.setDopplerRefs(dopplerListener, dopplerRivals);
            }
            if (started) {
                sound.start();
            }
            if (broadcast) {
                sound.setBroadcast(true);
            }
            return sound;
        },
    };
}

/**
 * The speed the driver's own readouts show (wheel display, phone cockpit
 * pill, replay HUD): along the car's nose, like a wheel-speed speedometer.
 * The HUD's `speed` stays physics' speedKmh (with the slide's sideways part):
 * the chase readout and the session tracker's max_speed keep their meaning.
 *
 * @param {{vForward: number}} state Sim state or replay car
 * @returns {number} km/h
 */
function displaySpeedKph(state) {
    return Math.abs(state.vForward) * 3.6;
}

/**
 * @param {number} v
 * @returns {number}
 */
function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * @param {number} v
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
}

/**
 * A lap's length in ms, rounded the way sim.js reports lapMs.
 *
 * @param {number} ticks
 * @returns {number}
 */
function ticksToMs(ticks) {
    return Math.round(ticks * FIXED_DT * 1000);
}

/**
 * Sector times read back from a ghost file or localStorage: three positive
 * whole ms adding up to the lap (±3 ms of per-sector rounding), else null so
 * the caller derives them from the frames.
 *
 * @param {unknown} value
 * @param {number} lapMs
 * @returns {number[]|null}
 */
function validSectors(value, lapMs) {
    if (!Array.isArray(value) || value.length !== 3) {
        return null;
    }
    let sum = 0;
    for (const ms of value) {
        if (!Number.isInteger(ms) || ms <= 0) {
            return null;
        }
        sum += ms;
    }

    return Math.abs(sum - lapMs) <= 3 ? [value[0], value[1], value[2]] : null;
}
