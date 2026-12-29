import * as THREE from 'three';
import { FLAG_BLINK } from './cockpitActions.js';
import { INFO_MODE, LAP_STATE, LED_MODE, PILL } from './cockpitEvents.js';
import { COCKPIT_LAYOUT } from './cockpitLayout.js';
import { PALETTE, createCockpitMaterials, makeCanvas, roundedRect, textureFromCanvas } from './cockpitMaterials.js';
import { REDLINE, SHIFT_RPM } from './drivetrain.js';

/**
 * Wheel-local screen plane: the 95 x 54 mm 16:9 glass of a 2026 wheel. The
 * wheel's housing opening (0.174 x 0.0996 around the same centre) frames it
 * with a 2 mm dark border. The canvas keeps its aspect.
 */
export const DISPLAY_SCREEN = Object.freeze({ width: 0.170, height: 0.0956, x: 0, y: 0.0465, z: 0.047 });
const SCREEN = DISPLAY_SCREEN;

/**
 * Where the emissive pieces sit on the wheel face, in wheel-local metres.
 * Exported so the wheel can keep its printed face clear underneath them;
 * the display selftest mirrors the wheel's buttons and housing against them.
 */
export const DISPLAY_LIGHTS = Object.freeze({
    /**
     * Smoked lens housing of the shift lights (K3: y 0.105..0.125). It sits
     * inside the wheel's recessed LED tray (x ±0.099, y 0.1035..0.1215) and
     * clears the display housing's rolled top edge (y ~0.1011: flat front
     * 0.0995 plus the 1.6 mm bevel) by about 5 mm. Kept 1.5 mm
     * off the face: the eye looks down on the wheel, so any more depth would
     * slide it off the painted tray.
     */
    strip: Object.freeze({ halfWidth: 0.0975, bottom: 0.1062, top: 0.1205, chamfer: 0.004, z: 0.0325 }),
    /** Fifteen lenses: five green, five red, five blue, filled left to right. */
    led: Object.freeze({ count: 15, pitch: 0.0128, width: 0.0096, height: 0.0072, chamfer: 0.002, glow: 0.002, y: 0.11335, z: 0.033 }),
    /**
     * Marshalling-light repeaters (FIA C8.11) in the housing's 14 mm side
     * bezels, one column at each ±x: red, yellow, blue from the top. The top
     * pair glows steady red on the launch grid; with the driver's actions
     * (living cockpit, plan X22) the yellow and blue rows show the track's
     * yellow zone and blue flag on both sides. The lens size is an estimate;
     * C8.11 only asks for the lights to be in the line of sight. No glow
     * band: bloom carries the glow on desktop.
     */
    flags: Object.freeze({ x: 0.094, y: Object.freeze([0.0800, 0.0465, 0.0130]), radius: 0.0045, z: 0.0462, segments: 12 }),
    /**
     * Segmented light ring in the well of the OT hero button (cockpitWheel
     * R2: cap r 0.0100, bezel lip r 0.0130, well floor z 0.0335): 2.4 mm wide
     * between cap and lip. The cap rises above it, so the ring is its own
     * mesh painted under the caps (see RING_ORDER).
     */
    overtake: Object.freeze({ x: 0.148, y: 0.030, z: 0.0338, inner: 0.0104, outer: 0.0128, glow: 0.0150, segments: 16 }),
    /**
     * Ring around the RAIN button (L4: cap r 0.0088, bezel crest r 0.0108),
     * lit while the track is wet. lowPower drops it (spec §8: 586 / 522
     * triangles); panelTier never decides it.
     */
    rain: Object.freeze({ x: -0.148, y: -0.038, z: 0.034, inner: 0.0090, outer: 0.0106, glow: 0.0122, segments: 16 }),
});

/**
 * Face lights of the living cockpit (plan v2 §5 DISPLAY; living spec I, H):
 * a backlit disc on the cap of every COCKPIT_LAYOUT button and a glow over
 * each rotary pointer, all in the light mesh (no new draw). They sit on the
 * controls beside and under the screen, so they crop with the face like
 * their buttons, never with the instrument (faceLightAt).
 */
export const FACE_LIGHTS = Object.freeze({
    /** The disc: this share of the cap radius, `lift` over the cap's top, ringed by a `halo` band at haloAlpha. */
    capShare: 0.85,
    lift: 0.0001,
    halo: 0.002,
    haloAlpha: 0.3,
    segments: 10,
    /**
     * cockpitWheel.js ROTARY (pointerOffset, pointerLength, sweep, CLICK_TIME)
     * and the pointer's width per tier ([desktop, lowPower]). The glow is
     * `margin` larger all round and `lift` above the pointer, and turns with
     * the knob's detent as the wheel turns it.
     */
    pointer: Object.freeze({
        offset: 0.0105, length: 0.008, width: Object.freeze([0.0022, 0.0032]), margin: 0.0003, lift: 0.0001, sweep: 270, clickTime: 0.05,
    }),
});

/**
 * Owner decision D5 (living plan v2 X32): the caps glow in their own hue at
 * night and in tunnels. Real F1 wheels have no backlit buttons (night races
 * are floodlit) and the PDK-26 wheel spec the owner approved said none; this
 * one constant turns it off. The functional lights (OT, BOOST, RADIO) stay.
 */
export const NIGHT_CAP_BACKLIGHT = true;

/**
 * Whether a wheel-local point lies on a face light: a cap disc with its glow
 * band, or a rotary pointer glow (which never leaves its knob). Framing
 * checks that keep the instrument on screen leave these out, as they leave
 * out the RAIN ring.
 *
 * @param {{x: number, y: number}} point
 * @returns {boolean}
 */
export function faceLightAt(point) {
    const x = point?.x;
    const y = point?.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    for (const button of COCKPIT_LAYOUT.buttons) {
        if (Math.hypot(x - button.x, y - button.y) <= button.capRadius * FACE_LIGHTS.capShare + FACE_LIGHTS.halo + 1e-6) return true;
    }
    for (const rotary of COCKPIT_LAYOUT.rotaries) {
        if (Math.hypot(x - rotary.x, y - rotary.y) <= rotary.knobRadius + 1e-6) return true;
    }
    return false;
}

/** Number of shift lights on the wheel; the DOM strip may mirror it. */
export const SHIFT_LIGHT_COUNT = DISPLAY_LIGHTS.led.count;

// Painter's slots (depth testing is off in the cockpit). The rings sit in the
// button wells: after the wheel's alloy bezels (103.5), before its caps (104),
// so a cap seen obliquely covers the ring's near edge instead of wearing it
// as a decal. The LEDs, the bleed and the face lights paint after the screen
// (105) and before the gloves (106): a tie would let them paint over a glove.
const RING_ORDER = 103.75;
const LIGHTS_ORDER = 105.5;

// The strip sweeps the top ~14% of the rev range below the shift point, the
// common race setting (an upshift lands at about 9 150-10 580 rpm, so every
// gear starts it low).
const SHIFT_LIGHT_SPAN = 1700;
// visualRpm trails the geometric rpm by VISUAL_TAU (30 ms) plus one frame, up
// to ~400 rpm in first gear at 30 Hz. Filling this early means the full bar
// is always seen before the automatic box shifts; its 50 ms ignition-cut hold
// then keeps it lit through the shift.
const SHIFT_LIGHT_LEAD = 400;
const LIGHTS_PER_RPM = (SHIFT_LIGHT_COUNT - 1) / (SHIFT_LIGHT_SPAN - SHIFT_LIGHT_LEAD);
// 8 Hz, a real shift-light flash: at 30 Hz it runs two frames on, two off.
// Small and on the wheel, never a full-screen flicker.
const FLASH_PERIOD = 0.125;
/**
 * Braking steps the box down up to six times a second and every blip lights
 * the first LEDs again (W7.5). From a downshift to the next upshift an LED
 * that goes dark therefore rests this long (s), so none lights more than
 * three times in any second. With the flashes off (frame.reducedMotion) the
 * rest runs from the downshift itself, past its blip: braking lights none.
 */
const LED_REST = 0.35;

const DISPLAY_INTERVAL = 0.1;
// Logical canvas units. 512:288 matches the 0.170:0.0956 plane, so glyphs are
// not squashed; lowPower draws the same layout at half resolution.
const CANVAS = Object.freeze({ width: 512, height: 288 });
const FONT_STACK = '"Exo 2", "Arial Narrow", Arial, sans-serif';
// MGU-K bar: signed steps a side. 40 keeps one step >= 6 canvas px on both
// layouts, so the smallest fill still reads.
const POWER_STEPS = 40;
const POWER_HIDDEN = POWER_STEPS + 1;
const SOC_SEGMENTS = 10;
const SOC_HIDDEN = -1;
/** Two segments or fewer (<= 20%) turn the SOC bar amber. */
const SOC_LOW = 2;
/** The zero tick of the MGU-K bar: 2 px, and never under 2 texels on lowPower. */
const TICK_TEXELS = 2;

/**
 * The two screen layouts, chosen by device class (cockpit.js passes the
 * wheel's panel tier). Both keep the 2026 order: info row, then the two-way
 * MGU-K bar above the gear, gear left, speed right over the SOC bar. Phones
 * see an ~86 px tall screen under 'close' framing, so every field grows.
 * Measured in Exo 2 800: 'N' is 0.73 em and a digit 0.64 em; the gear field
 * keeps ~16 px either side of 'N', three speed digits clear it by ~100 px.
 *
 * With the driver's actions (living cockpit) the speed drops to its
 * `speedBaseline` and the free field above it, right of the gear, becomes
 * the status band (`band`: sector chips and one pill, or the launch rev
 * bar); during the start the speed field shows the revs (`rpmSize`, five
 * digits) and the SOC row the clutch. Exo 2 800 digits stand 0.71 em, so
 * the speed's cap top clears the band by 8.5 px (wide) and 6 px (compact).
 *
 * Compact's info row is 66 px (X15): on an 812x375 phone at the 105° end of
 * the FOV slider its screen is ~56 CSS px tall under the P26's 'close'
 * framing (the wheel's top edge 14.5° under the eye), and 66 px keeps the
 * info text's cap height >= 9 CSS px (64 px did under the old car's ~58).
 */
const LAYOUTS = Object.freeze({
    wide: displayLayout({
        infoPanel: { x: 12, y: 8, width: 488, height: 50, radius: 12 },
        deltaPanel: { x: 256, y: 8, width: 244, height: 50, radius: 12 },
        infoSize: 44,
        mguKBar: { x: 12, y: 64, width: 488, height: 14, radius: 4, centreX: 256 },
        gearPanel: { x: 12, y: 86, width: 160, height: 194, radius: 16 },
        gearCentreX: 92,
        gearSize: 176,
        speedRight: 500,
        speedSize: 112,
        speedBaseline: 236,
        socBar: { x: 184, y: 244, width: 316, height: 32, gap: 4 },
        band: { x: 184, y: 86, width: 316, height: 62 },
        bandSize: 36,
        rpmSize: 92,
    }),
    compact: displayLayout({
        infoPanel: { x: 8, y: 6, width: 496, height: 62, radius: 14 },
        deltaPanel: { x: 256, y: 6, width: 248, height: 62, radius: 14 },
        infoSize: 66,
        mguKBar: { x: 8, y: 74, width: 496, height: 10, radius: 3, centreX: 256 },
        gearPanel: { x: 8, y: 90, width: 168, height: 192, radius: 16 },
        gearCentreX: 92,
        gearSize: 184,
        speedRight: 504,
        speedSize: 124,
        speedBaseline: 240,
        socBar: { x: 188, y: 248, width: 316, height: 30, gap: 4 },
        band: { x: 188, y: 90, width: 316, height: 56 },
        bandSize: 36,
        rpmSize: 96,
    }),
});
/**
 * The status band's parts, in canvas px: three sector chips from the band's
 * left edge, then the pill slot to its right edge (a 26 px headset glyph
 * beside РАДИО; OT/BOOST over a five-segment charge bar), or across the
 * whole band the launch rev bar with its target window framed `frame` px.
 */
const BAND = Object.freeze({
    chipWidth: 38, chipHeight: 44, chipGap: 6, chipRadius: 6, pillGap: 10, pillRadius: 10,
    padX: 10, padY: 7, bar: 6, segmentGap: 4, glyph: 26, glyphGap: 6, revHeight: 26, revRadius: 4, frame: 4,
});
/** The HUD's display face; loading it late only costs one extra redraw. */
const FONT_PROBE = `800 ${LAYOUTS.wide.infoSize}px "Exo 2"`;
/**
 * Every glyph the screen draws. The face is served in unicode-range subsets:
 * FontFaceSet.load() without text fetches only the one covering a space, so
 * 'СТАРТ' could stay in the fallback face through a whole launch.
 */
const FONT_SAMPLE = 'СТАРТ Обиколка 0123456789 +−./:RN РАДИО ЖЪЛТ СИН ФЛАГ НЕВАЛИДНА OT BOOST S1 S2 S3';
// Fallback metrics (em) when measureText is unavailable.
const DIGIT_EM = 0.6;
const POINT_EM = 0.28;
const SIGN_EM = 0.58;
const COLON_EM = 0.27;
const SPACE_EM = 0.21;
const LETTER_EM = 0.6;
const DIGIT_HEIGHT_EM = 0.72;
/**
 * Cover glass: a constant dark veil over the whole canvas (sRGB level,
 * alpha). Reflections belong to the lighting pass, not to paint.
 */
const VEIL = Object.freeze({ level: 8, alpha: 0.06 });
/**
 * Canvas inks (sRGB) as the untonemapped direct path shows them. The screen
 * is content on LCD black; the brightest ink (text, luma 0.876 linear) times
 * BACKLIGHT.max stays below the 1.08 bloom threshold, so digits never bloom
 * into a smear. Blacks and fields are neutral: Neutral tone mapping's toe
 * subtracts the smallest channel from near-black, so any tint there comes out
 * as saturated navy. The timing inks are the HUD's (Index.vue) plus a blue
 * for the blue flag; each has a dark field, pre-lifted for the toe too.
 */
const INK = Object.freeze({
    /** Backlight leaking through black pixels: about 0.01 linear under the veil. */
    lcd: '#1b1b1b',
    field: '#2a2a2a',
    text: '#eef1f5',
    caution: '#ffb020',
    ahead: '#35f07c',
    aheadField: '#10281b',
    behind: '#ff4b3e',
    behindField: '#2e1214',
    launchField: '#2f2208',
    /** MGU-K bar, after the McLaren MCL40 screen: deploy grows right, harvest left. */
    deploy: '#35f07c',
    harvest: '#3fc3ff',
    zeroTick: '#8a8f96',
    /** Battery state: neutral, so it never reads as deploy or harvest. */
    soc: '#cfd6de',
    /** Timing colours (lap card, sector chips and splits), flag cards, and their dark fields. */
    purple: '#e879f9',
    green: '#34d399',
    yellow: '#fbbf24',
    blue: '#4aa3ff',
    grey: '#aeb4bb',
    purpleField: '#2a0f33',
    greenField: '#10281b',
    yellowField: '#2e2608',
    blueField: '#0b1a33',
    radioField: '#0f2a1a',
    veil: `rgba(${VEIL.level}, ${VEIL.level}, ${VEIL.level}, ${VEIL.alpha})`,
    /** 1x1 texture where no canvas exists (SSR, tests). */
    fallback: Object.freeze([27, 27, 27, 255]),
});
const LAUNCH_LABEL = 'СТАРТ';
const INVALID_LABEL = 'НЕВАЛИДНА';
const FLAG_LABELS = Object.freeze(['ЖЪЛТ ФЛАГ', 'СИН ФЛАГ']);
const OT_LABEL = 'OT';
const BOOST_LABEL = 'BOOST';
const RADIO_LABEL = 'РАДИО';
const SECTOR_LETTER = 'S';
const DIGITS = Object.freeze(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
const POWERS = Object.freeze([1, 10, 100]);
const RPM_POWERS = Object.freeze([1, 10, 100, 1000, 10000]);
// Tens and hundreds digit of 0..999. The cards and the RPM page are drawn a
// few times per event, too rarely for V8 to optimise their code: there a
// division that is not exact boxes its result on the heap, a table lookup
// never does.
const TENS_OF = Int8Array.from({ length: 1000 }, (_, value) => ((value / 10) | 0) % 10);
const HUNDREDS_OF = Int8Array.from({ length: 1000 }, (_, value) => (value / 100) | 0);
const GEAR_REVERSE = 0;
const GEAR_NEUTRAL = 9;
const GEAR_GLYPHS = Object.freeze(['R', '1', '2', '3', '4', '5', '6', '7', '8', 'N']);
const INFO_NONE = 0;
const INFO_DELTA = 1;
const INFO_LAP = 2;
const INFO_LAUNCH = 3;
// Living info cards (the actions' INFO_MODE, drawn from frame.events): the
// lap card's bright and dark fields, the flag onsets, a sector split.
const INFO_CARD = 4;
const INFO_CARD_DARK = 5;
const INFO_FLAG_YELLOW = 6;
const INFO_FLAG_BLUE = 7;
const INFO_SPLIT = 8;
// The delta's side, packed with its hundredths into one integer change key
// (hundredths * DELTA_SIDES + side). The HUD's rule (formatGap, liveDelta):
// '+' at zero or above, red only above zero.
const DELTA_AHEAD = 0;
const DELTA_EVEN = 1;
const DELTA_BEHIND = 2;
const DELTA_SIDES = 3;
const DELTA_MAX = 9999;
/** Timing values the cards can show (ms): 9:59.999 a lap, 99.999 s a split. */
const LAP_MS_MAX = 599999;
const SPLIT_MS_MAX = 99999;
const SPLIT_LABEL = 0;
const SPLIT_SIGNED = 1;
const SPLIT_ABSOLUTE = 2;
const SPLIT_SLOTS = 10;
/**
 * Ink keys per LAP_STATE (NONE, PURPLE, GREEN, YELLOW, INVALID): the state's
 * bright ink, its dark field, and the bright field of a card's opening or a
 * lit chip (dark text on it). An invalid lap is grey, a state-less one white.
 */
const STATE_INK = Object.freeze(['text', 'purple', 'green', 'yellow', 'grey']);
const STATE_FIELD = Object.freeze(['field', 'purpleField', 'greenField', 'yellowField', 'field']);
const STATE_BRIGHT = Object.freeze(['grey', 'purple', 'green', 'yellow', 'grey']);
const STATE_COUNT = STATE_INK.length;
const CHIP_LABELS = Object.freeze(['1', '2', '3']);
const OT_PILL_SEGMENTS = 5;
/** The launch rev bar (spec L): 8-12k with the target window framed green. */
const REV_BAR = Object.freeze({ from: 8000, to: 12000, windowLow: 10200, windowHigh: 10900 });
const RPM_STEP = 50;
const REV_STEPS = (REV_BAR.to - REV_BAR.from) / RPM_STEP;
const REV_FROM_STEP = REV_BAR.from / RPM_STEP;
const WINDOW_LOW_STEP = REV_BAR.windowLow / RPM_STEP;
const WINDOW_HIGH_STEP = REV_BAR.windowHigh / RPM_STEP;
const RPM50_MAX = REDLINE / RPM_STEP;
/** The RPM page's digits per rpm / 50 step, units first, and how many places each shows. */
const RPM_DIGITS = Int8Array.from({ length: (RPM50_MAX + 1) * RPM_POWERS.length }, (_, index) => {
    const value = Math.floor(index / RPM_POWERS.length) * RPM_STEP;
    return Math.floor(value / RPM_POWERS[index % RPM_POWERS.length]) % 10;
});
const RPM_PLACES = Int8Array.from({ length: RPM50_MAX + 1 }, (_, step) => Math.max(1, String(step * RPM_STEP).length));
/** The clutch bar in the SOC row: 20 steps, the bite marker at 45% (spec K). */
const CLUTCH_STEPS = 20;
const CLUTCH_BITE = 0.45;
const BITE_WIDTH = 6;

/**
 * Screen gain against exposure (ultra plan v2 O10). OutputPass applies
 * exposure to the screen on the tone-mapped paths; target/exposure^exponent
 * keeps it near its nominal brightness from Monza (0.69) to the Monaco
 * tunnel while a camera's auto-exposure still visibly brightens it (a real
 * LCD filmed through AE does: above the law's floor `min` the screen washes
 * out with the frame). The ceiling `max` keeps the text below bloom.
 * `maxShown` caps what the screen may show (gain × exposure): past about
 * +3 EV of AE the floor alone would wash the digits into their lifted
 * field (under 4.5:1 at +4 EV), and readability wins (camera spec §2.7).
 * At night the team dims the screen to `night` of its day gain, so it reads
 * without glaring in a dark cockpit; the LEDs keep their level.
 */
export const BACKLIGHT = Object.freeze({ target: 0.9, exponent: 0.75, min: 0.35, max: 1.2, maxShown: 3, night: 0.25 });

/**
 * The backlight's day gain on a tone-mapped path for an exposure (before
 * the night dimming). Pure.
 *
 * @param {number} exposure  renderer exposure the screen is shown at (clamped 0.05..64; NaN is 1)
 * @returns {number}
 */
export function backlightGain(exposure) {
    const clamped = Number.isFinite(exposure) ? Math.min(Math.max(exposure, 0.05), 64) : 1;
    const law = Math.min(Math.max(BACKLIGHT.target / clamped ** BACKLIGHT.exponent, BACKLIGHT.min), BACKLIGHT.max);

    return Math.min(law, BACKLIGHT.maxShown / clamped);
}
/**
 * The inks for a tone-mapped screen (composer, lightweightAa). Neutral's toe
 * squares near-black (6.25 x^2 below 0.08): the LCD black would land at
 * 2/255 and the gear field at 7/255, invisible. These darks are pre-lifted so
 * both tiers show the same screen; the bright inks sit above the toe.
 */
const TONE_MAPPED_INK = Object.freeze({
    ...INK,
    lcd: toeCompensated(INK.lcd),
    field: toeCompensated(INK.field),
    aheadField: toeCompensated(INK.aheadField),
    behindField: toeCompensated(INK.behindField),
    launchField: toeCompensated(INK.launchField),
    purpleField: toeCompensated(INK.purpleField),
    greenField: toeCompensated(INK.greenField),
    yellowField: toeCompensated(INK.yellowField),
    blueField: toeCompensated(INK.blueField),
    radioField: toeCompensated(INK.radioField),
});

/** Linear-light hues; buildPalette normalises them per render path. */
const HUE = Object.freeze({
    green: Object.freeze([0.03, 1, 0.16]),
    red: Object.freeze([1, 0.035, 0.02]),
    yellow: Object.freeze([1, 0.54, 0.01]),
    blue: Object.freeze([0.05, 0.22, 1]),
    overtake: Object.freeze([0.05, 1, 0.45]),
    rain: Object.freeze([0.078, 0.238, 1]),
});
const LED_HUES = Object.freeze([HUE.green, HUE.red, HUE.blue]);
/** Hue index per LED, left to right: five green, five red, five blue. */
const LED_HUE_OF = Object.freeze(Array.from({ length: SHIFT_LIGHT_COUNT },
    (_, index) => Math.floor(index * LED_HUES.length / SHIFT_LIGHT_COUNT)));
const GREEN_HUE = 0;
const FLASH_HUE = 2;
/** Flag lens hue per row, top to bottom. */
const FLAG_HUES = Object.freeze([HUE.red, HUE.yellow, HUE.blue]);
/**
 * Emission levels. hdr (only with a bloom pass): luminance, so every hue
 * clears the 1.08 bloom threshold equally (red needs ~x6.6, blue ~x6.7, green
 * ~x2.2); without the bloom halo those cores would only read as pastel. ldr
 * (every other path): the brightest channel, never above 1, because an 8-bit
 * target clips per channel and would turn red LEDs salmon, blue ones cyan.
 * The flag LEDs take the shift lights' levels, the RAIN ring the OT ring's
 * steady one.
 */
const EMISSION = Object.freeze({
    hdr: Object.freeze({ led: 1.6, ledRim: 0.72, ledGlow: 0.3, otIdle: 0.5, otLow: 1.25, otHigh: 2, otGlowIdle: 0.1, otGlowActive: 0.28 }),
    ldr: Object.freeze({ led: 1, ledRim: 0.8, ledGlow: 0.5, otIdle: 0.55, otLow: 0.65, otHigh: 1, otGlowIdle: 0.2, otGlowActive: 0.5 }),
});
/**
 * Face-light levels, per path as EMISSION (hdr: luminance, ldr: brightest
 * channel), always under the 1.08 bloom threshold: `night` is the full-night
 * cap backlight in the cap's own hue (spec I: 0.22 / 0.18), `level` a
 * functional light at 1 (OT, BOOST, RADIO), `pointer` the rotary pointers'
 * white at full night. Every face light is drawn at its full colour and
 * blended in by alpha (see writeCap).
 */
const CAP_EMISSION = Object.freeze({
    hdr: Object.freeze({ night: 0.22, level: 1.05, pointer: 0.25 }),
    ldr: Object.freeze({ night: 0.18, level: 1, pointer: 0.25 }),
});
/** Functional levels arrive in these steps (0.6 and 1.0 are exact). */
const CAP_LEVEL_STEPS = 40;
/** Cap keys at or above this are functional (CAP_FUNCTION + steps); below it the night level 0..BLEED.steps. */
const CAP_FUNCTION = 1000;
/** The RADIO cap breathes between low and high at 1.5 Hz while team radio plays (spec H), peak first. */
const RADIO_GLOW = Object.freeze({ period: 1 / 1.5, low: 0.6, high: 1 });
/** Unlit lenses: dark glass with a hint of their colour, about 0.012-0.02. */
const DARK_GLASS = Object.freeze({ tint: 0.01, floor: 0.006, rim: 0.75 });
const STRIP_RGB = Object.freeze([0.0035, 0.004, 0.0048]);
/**
 * Night spill of the backlight onto the bezel and carbon. At full night the
 * inner edge adds about (0.02, 0.04, 0.05); by day it is exactly zero. The
 * emissive kind blends alpha-over, so the spill is a low alpha carrying a
 * bright colour: it adds light while hiding only 8% of a floodlit bezel,
 * where a thicker film would darken and tint it. Channels stay <= 1, so the
 * lowPower clamp leaves it alone. Its level, max(night, tunnelShare x
 * tunnel), is the caps' night backlight level too.
 */
const BLEED = Object.freeze({ spread: 0.009, rgb: Object.freeze([0.25, 0.5, 0.625]), alpha: 0.08, tunnelShare: 0.5, steps: 64 });
const OVERTAKE = Object.freeze({ gap: 0.09, pulsePeriod: 0.5, pulseSteps: 12, chargeSteps: 64 });
const OT_OFF = 0;
const OT_READY = 1;
const OT_ACTIVE = 2;
// Charge steps per ring segment (64 / 16): each segment is empty, full or
// lit in quarters, so every segment state is a precomputed colour block.
const OT_FILL_STEPS = OVERTAKE.chargeSteps / DISPLAY_LIGHTS.overtake.segments;
// Brightness rows per fill step: one per pulse level while deploying, then idle.
const OT_LEVELS = OVERTAKE.pulseSteps + 2;
const OT_IDLE_LEVEL = OVERTAKE.pulseSteps + 1;
/** The RAIN ring lights above this light-rig wetness (the rig sends 0 or 1); the wheel's MODE knob turns at the same one. */
const RAIN_WET = 0.3;
// Flag rows as bits of one key: 1 red (the grid), 2 yellow, 4 blue.
const FLAGS_OFF = 0;
const FLAGS_LAUNCH = 1;
const FLAGS_YELLOW = 2;
const FLAGS_BLUE = 4;
/**
 * How long a yellow or blue row follows the actions' onset blink after it
 * lit (s): the actions' three blinks plus a margin. The actions keep one
 * blink clock for both rows, so a blue flag's onset restarts it while a
 * yellow zone is already steady; a row lit longer than this ignores the
 * blink's dark phases, and only the new onset blinks (spec J).
 */
const ROW_BLINK_WINDOW = FLAG_BLINK.blinks * FLAG_BLINK.period + 0.1;
/** The launch LED fill's colour turns blue above the target window (spec L). */
const LAUNCH_WINDOW_HIGH = REV_BAR.windowHigh;

// Vertex layouts: the light mesh (bleed, housing, LEDs, flag LEDs, cap
// discs, pointer glows) and the ring mesh (OT ring, its glow, then on desktop
// the RAIN ring and its glow). Each state change recolours its own slice on
// the CPU; the upload is the whole attribute (12.8 KB and 4 KB): three's
// ranged path re-allocates the range list and a sort comparator on every
// upload.
const BLEED_VERTICES = 16;
const BLEED_INNER = 4;
const STRIP_VERTICES = 9;
const LED_VERTICES = 25;
const FLAG_ROWS = DISPLAY_LIGHTS.flags.y.length;
const FLAG_VERTICES = DISPLAY_LIGHTS.flags.segments + 1;
const SEGMENT_VERTICES = 4;
const LED_START = BLEED_VERTICES + STRIP_VERTICES;
const FLAG_START = LED_START + SHIFT_LIGHT_COUNT * LED_VERTICES;
const CAP_BUTTONS = COCKPIT_LAYOUT.buttons;
const CAP_COUNT = CAP_BUTTONS.length;
const CAP_SEGMENTS = FACE_LIGHTS.segments;
// Per cap: disc centre, disc rim, glow band inner edge, glow band outer edge.
const CAP_VERTICES = 1 + 3 * CAP_SEGMENTS;
const CAP_START = FLAG_START + FLAG_ROWS * 2 * FLAG_VERTICES;
const ROTARIES = COCKPIT_LAYOUT.rotaries;
const ROTARY_COUNT = ROTARIES.length;
const POINTER_VERTICES = 4;
const POINTER_START = CAP_START + CAP_COUNT * CAP_VERTICES;
const LIGHT_VERTICES = POINTER_START + ROTARY_COUNT * POINTER_VERTICES;
const OT_GLOW_START = DISPLAY_LIGHTS.overtake.segments * SEGMENT_VERTICES;
const RAIN_START = OT_GLOW_START * 2;
const RAIN_GLOW_START = RAIN_START + DISPLAY_LIGHTS.rain.segments * SEGMENT_VERTICES;
const RING_VERTICES = RAIN_START;
const RING_VERTICES_WITH_RAIN = RAIN_GLOW_START + DISPLAY_LIGHTS.rain.segments * SEGMENT_VERTICES;
const LED_FLASH_ON = SHIFT_LIGHT_COUNT + 1;
const LED_FLASH_OFF = SHIFT_LIGHT_COUNT + 2;
// Launch fill keys: LED_LAUNCH + half-width * 2 (+1 when blue). A half-width
// of k lights the LEDs less than k from the centre: 1, 3, ... 15 lenses.
const LED_LAUNCH = SHIFT_LIGHT_COUNT + 3;
const LED_CENTRE = (SHIFT_LIGHT_COUNT - 1) / 2;
const LAUNCH_HALVES = (SHIFT_LIGHT_COUNT + 1) / 2;
/** The COCKPIT_LAYOUT button that carries team radio (L1), and each rotary's binding: 1 the gearbox mode, 2 the wet. */
const RADIO_BUTTON = CAP_BUTTONS.findIndex(button => button.role === 'radio');
const POINTER_BOUND = Int8Array.from(ROTARIES, rotary => (rotary.bound === 'manual' ? 1 : rotary.bound === 'wet' ? 2 : 0));
const POINTER_STEP = Float64Array.from(ROTARIES, rotary => THREE.MathUtils.degToRad(FACE_LIGHTS.pointer.sweep / (rotary.detents - 1)));
/** Detents the wheel turns a bound knob to (cockpitWheel.js update): STRAT one for the manual box, MODE two back in the wet. */
const MANUAL_DETENT = 1;
const WET_DETENT = -2;
/** Pointer glows turn in steps of 1/POINTER_QUANTUM detent (3.4°), each a ready position block. */
const POINTER_QUANTUM = 8;
const POINTER_KEYS = (MANUAL_DETENT - WET_DETENT) * POINTER_QUANTUM + 1;
// Time slots of the living state (one Float64Array; see update()).
const T_NOW = 0;
const T_OWN = 1;
const T_RADIO = 2;
const T_POINTERS = 3; // [ROTARY_COUNT x 4]: detent, from, goal, time
const POINTER_DETENT = 0;
const POINTER_FROM = 1;
const POINTER_GOAL = 2;
const POINTER_TIME = 3;
const T_ROW_LIT = T_POINTERS + ROTARY_COUNT * 4; // [2]: when the yellow row, the blue row lit
const TIME_SLOTS = T_ROW_LIT + 2;
const EMPTY = Object.freeze({});
/**
 * Colours of the four bleed corners per level step. Colour scales with the
 * level as well as alpha: never a tint by day, whatever the blend.
 */
const BLEED_BLOCKS = Object.freeze(Array.from({ length: BLEED.steps + 1 }, (_, key) => {
    const level = key / BLEED.steps;
    const block = new Float32Array(BLEED_INNER * 4);
    for (let k = 0; k < BLEED_INNER; k++) block.set([...BLEED.rgb.map(channel => channel * level), BLEED.alpha * level], k * 4);
    return block;
}));

/**
 * How many shift lights are lit at an rpm: none below upshift - 2000, the
 * first at that point and all fifteen from upshift - 400 (see
 * SHIFT_LIGHT_LEAD). Pure, so the DOM strip can reuse the same rule.
 *
 * @param {number} rpm Visual rpm.
 * @param {number} [upshiftRpm] Shift point of the active box.
 * @returns {number} 0..SHIFT_LIGHT_COUNT
 */
export function shiftLightCount(rpm, upshiftRpm = SHIFT_RPM) {
    const first = upshiftOf(upshiftRpm) - SHIFT_LIGHT_SPAN;
    // Same formula as the display's per-frame path (updateShiftLights), which
    // inlines it; the selftest holds the two together.
    return rpm >= first
        ? Math.min(SHIFT_LIGHT_COUNT, 1 + Math.floor((rpm - first) * LIGHTS_PER_RPM + 1e-9))
        : 0;
}

/**
 * Whether the whole strip flashes: on the limiter, or on the manual box at or
 * above its shift point. The automatic box shifts by itself; its shift-point
 * flash is the driver's actions' decision (LED_MODE.FLASH).
 *
 * @param {number} rpm
 * @param {number} [upshiftRpm]
 * @param {boolean} [manual]
 * @param {boolean} [limiter]
 * @returns {boolean}
 */
export function shiftLightFlash(rpm, upshiftRpm = SHIFT_RPM, manual = false, limiter = false) {
    return limiter === true || (manual === true && rpm >= upshiftOf(upshiftRpm));
}

/**
 * @typedef {object} DisplayTelemetry Contract K2 subset; every field is optional.
 * @property {number} [speedKph]
 * @property {number} [gear] 1..8 forward, 0 reverse; anything else shows N.
 * @property {number} [rpm] Visual rpm.
 * @property {number} [upshiftRpm] Shift point of the active box (defaults to SHIFT_RPM).
 * @property {boolean} [manual]
 * @property {boolean} [limiter]
 * @property {{available?: boolean, active?: boolean, charge?: number}|null} [overtake]
 * @property {{power?: number, soc?: number}|null} [ers] The 2026 energy
 *   store (Game fills it from cockpitShared.js's advanceErsEstimate). power: -1..1
 *   (deploy +, harvest -), the two-way MGU-K bar; shown as given, so the
 *   producer smooths it (~0.1 s): the screen samples it at 10 Hz and a raw
 *   pedal signal would alias. soc: 0..1, the ten-segment SOC bar. Each bar
 *   shows only while its field is a finite number; without `ers` the screen
 *   has no bars.
 * @property {string|null} [lapLabel] Race info row, e.g. 'Обиколка 2/3'.
 * @property {number|null} [delta] Seconds against the ghost, + = slower.
 * @property {boolean} [launch] Start procedure: the info row shows 'СТАРТ'
 *   and the top pair of flag LEDs glows steady red; both go out at the start.
 * @property {number} [night] 0..1; falls back to the light rig's night.
 * @property {boolean} [bloom] The frame has a bloom pass (the desktop
 *   composer): the LEDs switch to the luminance-normalised HDR palette so
 *   every hue blooms. Default false, ignored on lowPower: a missing field
 *   never sends HDR colours to a path that would clip or desaturate them.
 * @property {boolean} [hdr] The frame is tone-mapped by OutputPass (composer
 *   or lightweightAa): the screen compensates exposure and Neutral's toe.
 *   Defaults to `bloom`.
 * @property {import('./cockpitEvents.js').CockpitEvents} [events] Living
 *   cockpit: the cards' data (lap: ms, valid, state; sector: index, ms,
 *   deltaMs, state). A sector's deltaMs is shown signed when finite; NaN
 *   (no personal best and no record) shows the absolute time.
 * @property {number} [time] Game's effectTime (s): the RADIO cap's breathing clock.
 * @property {boolean} [replay] The replay: the yellow and blue flag rows stay dark.
 */

/**
 * Steering-wheel display, the brightest thing in the cockpit: a 16:9 canvas
 * screen redrawn only when its content changes (gear at once, the rest at
 * most at 10 Hz), a merged emissive mesh with fifteen shift lights, six flag
 * LEDs, a night backlight bleed, the cap discs and the rotary pointer glows,
 * and the segmented button rings (OT, and RAIN on desktop) as their own
 * emissive mesh painted under the button caps. Lights are recoloured per
 * frame only where their state changed. The light rig's `wet` lights the
 * RAIN ring.
 *
 * With the driver's actions (cockpitActions.js outputs, the living cockpit)
 * it renders what they decide, never deciding itself: the info row's cards
 * (INFO_MODE, data from telemetry.events), the status band (sector chips,
 * one pill; on the grid the rev bar, the RPM page and the clutch bar), the
 * LED modes (rev count with the downshift echo, the automatic box's flash or
 * its steady reduced-motion form, the centre-out launch fill), the flag rows
 * and the functional cap lights. Its own are the RADIO cap's breathing, the
 * night cap backlight and the pointer glows. A card or row change redraws in
 * the same frame, once per event; the canvas itself never blinks.
 *
 * `object` is a THREE.Group: keep its renderOrder 0. three.js sorts a Group's
 * whole subtree by the Group's renderOrder before each mesh's own. The caller
 * parents it to the rotating steering group.
 *
 * The light meshes use RGBA vertex colours (linear radiance, HDR with a bloom
 * pass): the materials' 'emissive' kind must honour vertex alpha (three
 * defines USE_COLOR_ALPHA for 4-component colours) with a blend that scales
 * the source by its alpha. The display owns the colour of its screen
 * material as the backlight gain.
 *
 * @param {{
 *   lowPower?: boolean,
 *   materials?: import('./cockpitMaterials.js').CockpitMaterials,
 *   panelTier?: 'wide'|'compact',
 * }} [options] Without materials the display owns a private set. panelTier
 *   picks the screen layout by device class ('wide' laptops and desktops,
 *   the default; 'compact' phones), fixed for the display's life. It never
 *   follows lowPower, which only halves the canvas resolution.
 * @returns {{object: THREE.Group, update: (telemetry?: DisplayTelemetry|null, dt?: number,
 *   actions?: import('./cockpitEvents.js').ActionOutputs|null) => void, dispose: () => void}}
 */
export function createCockpitDisplay({ lowPower = false, materials, panelTier = 'wide' } = {}) {
    const object = new THREE.Group();
    object.name = 'cockpit-display';
    const privateMaterials = materials ? null : createCockpitMaterials({ lowPower });
    const surfaces = materials ?? privateMaterials;
    const layout = panelTier === 'compact' ? LAYOUTS.compact : LAYOUTS.wide;
    const hasRain = !lowPower;

    const canvasScale = lowPower ? 0.5 : 1;
    const displayCanvas = makeCanvas(CANVAS.width * canvasScale, Math.round(CANVAS.height * canvasScale));
    const displayTexture = textureFromCanvas(displayCanvas?.canvas, INK.fallback);
    displayTexture.name = 'cockpit-display';
    // The screen is minified 2-3x (DPR-1 desktops, governor-scaled phones);
    // without mipmaps the digits shimmer as the wheel turns. three rebuilds the
    // chain on each upload, and uploads happen only on a redraw.
    displayTexture.generateMipmaps = true;
    displayTexture.minFilter = THREE.LinearMipmapLinearFilter;
    const screenGeometry = new THREE.PlaneGeometry(SCREEN.width, SCREEN.height);
    const screenMaterial = surfaces.map('display', displayTexture);
    const screen = new THREE.Mesh(screenGeometry, screenMaterial);
    screen.name = 'cockpit-telemetry';
    screen.position.set(SCREEN.x, SCREEN.y, SCREEN.z);
    screen.renderOrder = 105;
    screen.frustumCulled = false;
    object.add(screen);

    const emissive = surfaces.get('emissive');
    const ringGeometry = buildRingGeometry(hasRain);
    const ringColors = ringGeometry.attributes.color;
    const ringArray = ringColors.array;
    const ring = new THREE.Mesh(ringGeometry, emissive);
    ring.name = 'cockpit-overtake-ring';
    ring.renderOrder = RING_ORDER;
    ring.frustumCulled = false;
    object.add(ring);

    const lightGeometry = buildLightGeometry(lowPower);
    const lightColors = lightGeometry.attributes.color;
    const lightArray = lightColors.array;
    // Only the pointer glows move (with their knobs' detents), rarely.
    const lightPositions = lightGeometry.attributes.position.setUsage(THREE.DynamicDrawUsage);
    const lightPositionArray = lightPositions.array;
    const pointerBlocks = buildPointerBlocks(lowPower);
    const lights = new THREE.Mesh(lightGeometry, emissive);
    lights.name = 'cockpit-display-lights';
    lights.renderOrder = LIGHTS_ORDER;
    lights.frustumCulled = false;
    object.add(lights);

    // lowPower never has a bloom pass: its HDR palette is never built.
    const bloomPalette = lowPower ? null : buildPalette(true);
    const plainPalette = buildPalette(false);
    let bloom = false;
    let palette = plainPalette;
    let screenToneMapped = false;
    // The per-frame path allocates nothing once optimised: doubles live in
    // these fields (updated in place) or the `times` array, telemetry is read
    // inside the helper that uses it, helpers exchange only objects and small
    // integers (a double crossing a call that is not inlined gets boxed on
    // the heap), and colours are copied from ready blocks.
    const clock = { step: 0, elapsed: DISPLAY_INTERVAL, flash: 0, rest: 0, pulse: 0, gain: 1, night: 0 };
    const times = new Float64Array(TIME_SLOTS);
    const pointerShown = new Int32Array(ROTARY_COUNT).fill(-1);
    const capKeys = new Int32Array(CAP_COUNT);
    const glyphs = createGlyphLayout(canvasScale, layout);
    let ledKey = -1;
    let flashing = false;
    let ledGear = 0;
    let steppedDown = false;
    let overtakeKey = -1;
    let overtakeMode = OT_OFF;
    let flagKey = -1;
    // The yellow and blue rows the actions ask for (FLAGS_* bits), before the blink.
    let flagRows = FLAGS_OFF;
    let rainKey = -1;
    let bleedKey = -1;
    let pointerKey = 0;
    let capsStale = false;
    let faceLit = false;
    let pointersPrimed = false;
    let radioOn = false;
    let powerKey = POWER_HIDDEN;
    let socKey = SOC_HIDDEN;
    let shownGear = -1;
    let shownSpeed = -1;
    let shownInfo = -1;
    let shownDelta = 0;
    let shownLap = null;
    let shownPower = POWER_HIDDEN;
    let shownSoc = SOC_HIDDEN;
    // What the canvas shows of the living state; the values a screen without
    // actions has, so that screen redraws exactly as it always did.
    let shownLiving = false;
    let shownMode = INFO_MODE.DEFAULT;
    let shownKey = 0;
    let shownBand = 0;
    let shownPill = PILL.NONE;
    let shownCharge = 0;
    let shownRpm50 = 0;
    let shownClutch = 0;
    let liveEvents = null;
    let layoutStale = true;
    let forceRedraw = false;
    let disposed = false;
    /**
     * What the living screen draws, all small integers: the status band
     * (sanitised copies of the actions' chips, pill, charge; the launch
     * page's rpm / 50, 0 = off, and clutch) and the cards' data, read from
     * telemetry.events every living frame (readCards).
     */
    const live = {
        chips: new Int8Array(3), pill: PILL.NONE, charge: 0, rpm50: 0, clutch: 0,
        lapState: LAP_STATE.NONE, lapMinutes: 0, lapSeconds: 0, lapThousandths: 0,
        splitIndex: 0, splitKind: SPLIT_LABEL, splitNegative: 0, splitWhole: 0, splitThousandths: 0, splitState: LAP_STATE.NONE,
    };

    lightArray.set(palette.strip, BLEED_VERTICES * 4);
    writeShiftLights(0);
    writeOvertake(OT_OFF, 0, 0);
    writeFlags(FLAGS_OFF);
    if (hasRain) writeRain(0);
    writeBleed(0);
    if (displayCanvas) {
        redraw(GEAR_NEUTRAL, 0, INFO_NONE, 0, null, false);
        // The first telemetry frame may repaint at once.
        clock.elapsed = DISPLAY_INTERVAL;
        const fontFaces = typeof document === 'undefined' ? null : document.fonts;
        if (typeof fontFaces?.load === 'function') {
            fontFaces.load(FONT_PROBE, FONT_SAMPLE).then(() => {
                if (disposed) return;
                layoutStale = true;
                forceRedraw = true;
            }, () => {});
        }
    }

    /**
     * Per frame, allocation-free. Lights react every frame; the canvas only
     * when its content changes.
     *
     * @param {DisplayTelemetry|null} [telemetry]
     * @param {number} [dt]
     * @param {import('./cockpitEvents.js').ActionOutputs|null} [actions] The
     *   driver's actions of this frame (cockpitActions.js, living cockpit).
     *   Without them the display behaves exactly as before the living
     *   cockpit: no status band, cards, LED modes or face lights.
     */
    function update(telemetry, dt = 1 / 60, actions = null) {
        if (disposed) return;
        const frame = typeof telemetry === 'object' && telemetry !== null ? telemetry : EMPTY;
        const act = typeof actions === 'object' && actions !== null ? actions : null;
        clock.step = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), 0.25) : 0;
        const frameBloom = bloomPalette !== null && frame.bloom === true;
        if (frameBloom !== bloom) {
            bloom = frameBloom;
            palette = bloom ? bloomPalette : plainPalette;
            ledKey = -1;
            overtakeKey = -1;
            flagKey = -1;
            rainKey = -1;
            capsStale = true;
        }
        const frameHdr = typeof frame.hdr === 'boolean' ? frame.hdr : frameBloom;
        const toneMapped = frameHdr || screenMaterial.toneMapped === true;
        if (toneMapped !== screenToneMapped) {
            // The dark inks change with the path: repaint within the throttle.
            screenToneMapped = toneMapped;
            forceRedraw = true;
        }
        const rig = surfaces.lightRig ?? EMPTY;
        if (act !== null) advanceClock(frame);
        updateShiftLights(frame, act);
        const rawOvertake = frame.overtake;
        updateOvertake(typeof rawOvertake === 'object' ? rawOvertake : null);
        const flags = act !== null ? livingFlags(frame, act.flags) : frame.launch === true ? FLAGS_LAUNCH : FLAGS_OFF;
        if (flags !== flagKey) writeFlags(flags);
        if (hasRain) updateRain(rig);
        updateBleed(frame, rig);
        if (act !== null) {
            updateCaps(act);
            updatePointers(frame, rig);
        } else if (faceLit) {
            clearFaceLights();
        }
        updateBacklight(rig);
        const rawErs = frame.ers;
        updateErs(typeof rawErs === 'object' ? rawErs : null);
        updateScreen(frame, act);
    }

    /** The living clock: Game's effectTime, or dt summed without one. */
    function advanceClock(frame) {
        times[T_OWN] += clock.step;
        const time = frame.time;
        times[T_NOW] = Number.isFinite(time) ? time : times[T_OWN];
        const events = frame.events;
        liveEvents = typeof events === 'object' && events !== null ? events : null;
    }

    function updateShiftLights(frame, act) {
        const rawRpm = frame.rpm;
        const rpm = Number.isFinite(rawRpm) ? Math.min(Math.max(rawRpm, 0), REDLINE) : 0;
        const rawUpshift = frame.upshiftRpm;
        const upshift = Number.isFinite(rawUpshift) && rawUpshift > SHIFT_LIGHT_SPAN ? Math.min(rawUpshift, REDLINE) : SHIFT_RPM;
        const flash = frame.limiter === true || (frame.manual === true && rpm >= upshift);
        // prefers-reduced-motion or „Без мигащи ефекти“ (Game writes both into
        // frame.reducedMotion): every flash of the strip (the manual box's
        // shift point, the limiter, the automatic box's D flash) is a steady
        // all-blue bar instead: 15 LEDs toggling at 8 Hz sit inside the
        // 3–30 Hz band (living spec D).
        const steady = frame.reducedMotion === true;
        const first = upshift - SHIFT_LIGHT_SPAN;
        let key;
        if (act === null) {
            if (flash && steady) {
                key = LED_FLASH_ON;
            } else if (flash) {
                // A new flash starts lit, so the cue is never late.
                clock.flash = flashing ? (clock.flash + clock.step) % FLASH_PERIOD : 0;
                key = clock.flash < FLASH_PERIOD / 2 ? LED_FLASH_ON : LED_FLASH_OFF;
            } else {
                key = rpm >= first ? Math.min(SHIFT_LIGHT_COUNT, 1 + Math.floor((rpm - first) * LIGHTS_PER_RPM + 1e-9)) : 0;
            }
            flashing = flash && !steady;
            if (key !== ledKey) writeShiftLights(key);
            return;
        }
        clock.rest -= clock.step;
        const gear = frame.gear;
        if (gear !== ledGear) {
            steppedDown = gear < ledGear;
            if (steppedDown && steady) clock.rest = LED_REST;
            ledGear = gear;
        }
        // The actions' LED mode; the manual box and the limiter keep this
        // display's own flash in rev mode, exactly as without actions.
        const led = act.led;
        const hasLed = typeof led === 'object' && led !== null;
        const mode = hasLed ? led.mode : LED_MODE.REV;
        let flashNow = false;
        if (mode === LED_MODE.LAUNCH && !flash) {
            // Centre out, green up to the target window's top, blue above.
            const fill = led.launchFill;
            const half = fill > 0 ? (fill >= 1 ? LAUNCH_HALVES : Math.round(fill * LAUNCH_HALVES)) : 0;
            key = half === 0 ? 0 : LED_LAUNCH + half * 2 + (rpm > LAUNCH_WINDOW_HIGH ? 1 : 0);
        } else if ((mode === LED_MODE.STEADY && !flash) || (steady && (flash || mode === LED_MODE.FLASH))) {
            // A flash under reduced motion (the actions' D flash, the manual
            // box, the limiter): all blue, steady.
            key = LED_FLASH_ON;
        } else if (flash || mode === LED_MODE.FLASH) {
            clock.flash = flashing ? (clock.flash + clock.step) % FLASH_PERIOD : 0;
            key = clock.flash < FLASH_PERIOD / 2 ? LED_FLASH_ON : LED_FLASH_OFF;
            flashNow = true;
        } else {
            const count = rpm >= first ? Math.min(SHIFT_LIGHT_COUNT, 1 + Math.floor((rpm - first) * LIGHTS_PER_RPM + 1e-9)) : 0;
            const rawEcho = hasLed ? led.echo : 0;
            const echo = rawEcho > 0 ? Math.min(Math.round(rawEcho), SHIFT_LIGHT_COUNT) | 0 : 0;
            key = echo > count ? echo : count;
            // LED_REST (a flash or the launch fill before this frame has no count to hold).
            if (steppedDown && ledKey >= 0 && ledKey <= SHIFT_LIGHT_COUNT) {
                if (key < ledKey) clock.rest = LED_REST;
                else if (clock.rest > 0) key = ledKey;
            }
        }
        flashing = flashNow;
        if (key !== ledKey) writeShiftLights(key);
    }

    function writeShiftLights(key) {
        const previous = ledKey;
        ledKey = key;
        // Between two counts only the LEDs in between change.
        const partial = previous >= 0 && previous <= SHIFT_LIGHT_COUNT && key <= SHIFT_LIGHT_COUNT;
        const from = partial ? Math.min(previous, key) : 0;
        const to = partial ? Math.max(previous, key) : SHIFT_LIGHT_COUNT;
        const fill = key - LED_LAUNCH;
        for (let i = from; i < to; i++) {
            let block;
            if (fill >= 0) {
                const lit = Math.abs(i - LED_CENTRE) < fill >> 1;
                block = lit ? palette.ledLit[(fill & 1) === 1 ? FLASH_HUE : GREEN_HUE] : palette.ledOff[LED_HUE_OF[i]];
            } else {
                block = key === LED_FLASH_ON
                    ? palette.ledLit[FLASH_HUE]
                    : key <= SHIFT_LIGHT_COUNT && i < key ? palette.ledLit[LED_HUE_OF[i]] : palette.ledOff[LED_HUE_OF[i]];
            }
            lightArray.set(block, (LED_START + i * LED_VERTICES) * 4);
        }
        lightColors.needsUpdate = true;
    }

    /**
     * The actions' flag rows (plan X22): red on the grid, yellow and blue
     * gated by the onset blink, each only while its own onset is recent (see
     * ROW_BLINK_WINDOW); the replay never shows a race flag.
     */
    function livingFlags(frame, flags) {
        let key = frame.launch === true ? FLAGS_LAUNCH : FLAGS_OFF;
        if (typeof flags !== 'object' || flags === null) {
            flagRows = FLAGS_OFF;
            return key;
        }
        if (flags.red > 0) key |= FLAGS_LAUNCH;
        if (frame.replay === true) {
            flagRows = FLAGS_OFF;
            return key;
        }
        const rows = (flags.yellow > 0 ? FLAGS_YELLOW : FLAGS_OFF) | (flags.blue > 0 ? FLAGS_BLUE : FLAGS_OFF);
        const now = times[T_NOW];
        if ((rows & FLAGS_YELLOW) !== 0 && (flagRows & FLAGS_YELLOW) === 0) times[T_ROW_LIT] = now;
        if ((rows & FLAGS_BLUE) !== 0 && (flagRows & FLAGS_BLUE) === 0) times[T_ROW_LIT + 1] = now;
        flagRows = rows;
        const blinkOn = flags.blinkOn;
        if (blinkOn !== 0 && blinkOn !== false) return key | rows;
        // A dark phase: a row still in its own onset goes dark, a steady one stays lit.
        if ((rows & FLAGS_YELLOW) !== 0 && !(now - times[T_ROW_LIT] < ROW_BLINK_WINDOW)) key |= FLAGS_YELLOW;
        if ((rows & FLAGS_BLUE) !== 0 && !(now - times[T_ROW_LIT + 1] < ROW_BLINK_WINDOW)) key |= FLAGS_BLUE;
        return key;
    }

    /** Flags are laid out row by row (left, right), so the top pair is flags 0 and 1; `key` has a bit per row. */
    function writeFlags(key) {
        flagKey = key;
        for (let row = 0; row < FLAG_ROWS; row++) {
            const block = ((key >> row) & 1) === 1 ? palette.flagLit[row] : palette.flagOff[row];
            lightArray.set(block, (FLAG_START + row * 2 * FLAG_VERTICES) * 4);
            lightArray.set(block, (FLAG_START + (row * 2 + 1) * FLAG_VERTICES) * 4);
        }
        lightColors.needsUpdate = true;
    }

    /**
     * @param {{available?: unknown, active?: unknown, charge?: unknown}|null} overtake
     *   Only real overtake state reaches the property loads: a shared empty
     *   object there would make them polymorphic, and a polymorphic load of a
     *   double field (charge) boxes it on the heap every frame.
     */
    function updateOvertake(overtake) {
        let mode = OT_OFF;
        let level = 0;
        if (overtake !== null) {
            const active = overtake.active === true;
            const rawAvailable = overtake.available;
            const available = typeof rawAvailable === 'boolean' ? rawAvailable : true;
            const rawCharge = overtake.charge;
            const charge = Number.isFinite(rawCharge) ? Math.min(Math.max(rawCharge, 0), 1) : 1;
            mode = active ? OT_ACTIVE : available && charge > 0 ? OT_READY : OT_OFF;
            level = mode === OT_OFF ? 0 : Math.round(charge * OVERTAKE.chargeSteps);
        }
        // The pulse starts at its peak, so activation reads at once.
        clock.pulse = mode === OT_ACTIVE && overtakeMode === OT_ACTIVE
            ? (clock.pulse + clock.step) % OVERTAKE.pulsePeriod
            : 0;
        overtakeMode = mode;
        const pulse = mode === OT_ACTIVE
            ? Math.round((0.5 + 0.5 * Math.cos(clock.pulse / OVERTAKE.pulsePeriod * Math.PI * 2)) * OVERTAKE.pulseSteps)
            : 0;
        const key = (mode * (OVERTAKE.chargeSteps + 1) + level) * (OVERTAKE.pulseSteps + 1) + pulse;
        if (key === overtakeKey) return;
        overtakeKey = key;
        writeOvertake(mode, level, pulse);
    }

    /**
     * Levels arrive as integer steps (see OVERTAKE). Every segment state is a
     * ready block, so a pulse step costs thirty-two typed-array copies and no
     * arithmetic on doubles, whichever tier V8 runs this in.
     */
    function writeOvertake(mode, chargeLevel, pulseLevel) {
        const row = mode === OT_ACTIVE ? pulseLevel : OT_IDLE_LEVEL;
        for (let s = 0; s < DISPLAY_LIGHTS.overtake.segments; s++) {
            // The arc empties anticlockwise back to 12 o'clock; the last lit
            // segment dims with its share, so the arc drains smoothly.
            const fill = mode === OT_OFF ? 0 : Math.min(Math.max(chargeLevel - s * OT_FILL_STEPS, 0), OT_FILL_STEPS);
            const block = fill * OT_LEVELS + row;
            ringArray.set(palette.overtakeRing[block], s * SEGMENT_VERTICES * 4);
            ringArray.set(palette.overtakeGlow[block], (OT_GLOW_START + s * SEGMENT_VERTICES) * 4);
        }
        ringColors.needsUpdate = true;
    }

    function updateRain(rig) {
        const rawWet = rig.wet;
        const key = Number.isFinite(rawWet) && rawWet > RAIN_WET ? 1 : 0;
        if (key !== rainKey) writeRain(key);
    }

    /** A steady ring at the OT ring's ready level, or dark glass. */
    function writeRain(key) {
        rainKey = key;
        const ringBlock = palette.rainRing[key];
        const glowBlock = palette.rainGlow[key];
        for (let s = 0; s < DISPLAY_LIGHTS.rain.segments; s++) {
            ringArray.set(ringBlock, (RAIN_START + s * SEGMENT_VERTICES) * 4);
            ringArray.set(glowBlock, (RAIN_GLOW_START + s * SEGMENT_VERTICES) * 4);
        }
        ringColors.needsUpdate = true;
    }

    function updateBleed(frame, rig) {
        const telemetryNight = frame.night;
        const rawNight = Number.isFinite(telemetryNight) ? telemetryNight : rig.night;
        const night = Number.isFinite(rawNight) ? Math.min(Math.max(rawNight, 0), 1) : 0;
        clock.night = night;
        const rawTunnel = rig.tunnel;
        const tunnel = Number.isFinite(rawTunnel) ? Math.min(Math.max(rawTunnel, 0), 1) : 0;
        const key = Math.round(Math.max(night, tunnel * BLEED.tunnelShare) * BLEED.steps);
        if (key !== bleedKey) writeBleed(key);
    }

    function writeBleed(key) {
        bleedKey = key;
        lightArray.set(BLEED_BLOCKS[key], 0);
        lightColors.needsUpdate = true;
    }

    /**
     * Cap lights: the actions' functional level where a cap has one (the
     * RADIO cap breathing on top of it), else the night backlight at the
     * bleed's level, exactly 0 by day.
     */
    function updateCaps(act) {
        const nightKey = NIGHT_CAP_BACKLIGHT ? bleedKey : 0;
        const rawDisplay = act.display;
        const rawRadio = typeof rawDisplay === 'object' && rawDisplay !== null ? rawDisplay.radio : 0;
        const radio = rawRadio > 0 || rawRadio === true;
        if (radio && !radioOn) times[T_RADIO] = times[T_NOW];
        radioOn = radio;
        let glowSteps = 0;
        if (radio && RADIO_BUTTON >= 0) {
            // Peak first, so the glow answers the radio at once.
            const age = Math.max(0, times[T_NOW] - times[T_RADIO]);
            const wave = 0.5 + 0.5 * Math.cos(age / RADIO_GLOW.period * Math.PI * 2);
            glowSteps = Math.round((RADIO_GLOW.low + (RADIO_GLOW.high - RADIO_GLOW.low) * wave) * CAP_LEVEL_STEPS);
        }
        const rawButtons = act.buttons;
        const buttons = typeof rawButtons === 'object' && rawButtons !== null ? rawButtons : null;
        for (let i = 0; i < CAP_COUNT; i++) {
            let steps = 0;
            if (buttons !== null) {
                const level = buttons[i];
                if (level > 0) steps = level >= 1 ? CAP_LEVEL_STEPS : Math.max(1, Math.round(level * CAP_LEVEL_STEPS));
            }
            if (i === RADIO_BUTTON && glowSteps > steps) steps = glowSteps;
            const key = steps > 0 ? CAP_FUNCTION + steps : nightKey;
            if (key !== capKeys[i] || capsStale) writeCap(i, key);
        }
        if (capsStale) pointerKey = -1;
        capsStale = false;
        faceLit = true;
    }

    /**
     * One cap disc and its glow band, always its full colour (the full-night
     * level, or a functional light at 1) blended in by alpha = the level. The
     * light it adds is the same as an opaque disc at that level, but the lit
     * cap shows through the rest: by day a dim light only tints the sunlit
     * cap. An opaque dim disc painted it darker and flat instead: in a GPU
     * daylight render OT's 0.35 "energy left" came out 8-25% darker than the
     * sunlit cap; blended, it is 7-16% brighter. At night both are the same.
     */
    function writeCap(index, key) {
        capKeys[index] = key;
        const levels = palette.capLevels;
        let scale = 0;
        let alpha = 0;
        if (key >= CAP_FUNCTION) {
            scale = levels.level;
            alpha = (key - CAP_FUNCTION) / CAP_LEVEL_STEPS;
        } else if (key > 0) {
            scale = levels.night;
            alpha = key / BLEED.steps;
        }
        const unit = palette.capUnit;
        const red = unit[index * 3] * scale;
        const green = unit[index * 3 + 1] * scale;
        const blue = unit[index * 3 + 2] * scale;
        let offset = (CAP_START + index * CAP_VERTICES) * 4;
        for (let k = 0; k <= CAP_SEGMENTS; k++, offset += 4) {
            lightArray[offset] = red;
            lightArray[offset + 1] = green;
            lightArray[offset + 2] = blue;
            lightArray[offset + 3] = alpha;
        }
        // The glow band's inner edge; its outer edge stays transparent black.
        const glowAlpha = alpha * FACE_LIGHTS.haloAlpha;
        for (let k = 0; k < CAP_SEGMENTS; k++, offset += 4) {
            lightArray[offset] = red;
            lightArray[offset + 1] = green;
            lightArray[offset + 2] = blue;
            lightArray[offset + 3] = glowAlpha;
        }
        lightColors.needsUpdate = true;
    }

    /**
     * The pointer glows follow their knobs: STRAT one detent for the manual
     * box, MODE two back in the wet, over the wheel's 50 ms click (the same
     * ease as cockpitWheel.js update); the first frame shows the state as it
     * is. White at the night level, exactly 0 by day.
     */
    function updatePointers(frame, rig) {
        const rawWet = rig.wet;
        const wetGoal = Number.isFinite(rawWet) && rawWet > RAIN_WET ? WET_DETENT : 0;
        const manualGoal = frame.manual === true ? MANUAL_DETENT : 0;
        for (let r = 0; r < ROTARY_COUNT; r++) {
            const bound = POINTER_BOUND[r];
            const goal = bound === 1 ? manualGoal : bound === 2 ? wetGoal : 0;
            const slot = T_POINTERS + r * 4;
            if (!pointersPrimed) {
                times[slot + POINTER_DETENT] = goal;
                times[slot + POINTER_GOAL] = goal;
                times[slot + POINTER_TIME] = Number.POSITIVE_INFINITY;
            } else if (goal !== times[slot + POINTER_GOAL]) {
                times[slot + POINTER_FROM] = times[slot + POINTER_DETENT];
                times[slot + POINTER_GOAL] = goal;
                times[slot + POINTER_TIME] = 0;
            }
            if (times[slot + POINTER_TIME] !== Number.POSITIVE_INFINITY) {
                const time = times[slot + POINTER_TIME] + clock.step;
                const k = Math.min(1, time / FACE_LIGHTS.pointer.clickTime);
                const from = times[slot + POINTER_FROM];
                times[slot + POINTER_DETENT] = from + (times[slot + POINTER_GOAL] - from) * (1 - (1 - k) * (1 - k));
                times[slot + POINTER_TIME] = k >= 1 ? Number.POSITIVE_INFINITY : time;
            }
            const step = Math.round((times[slot + POINTER_DETENT] - WET_DETENT) * POINTER_QUANTUM);
            const key = step <= 0 ? 0 : step >= POINTER_KEYS - 1 ? POINTER_KEYS - 1 : step;
            if (key !== pointerShown[r]) writePointer(r, key);
        }
        pointersPrimed = true;
        const nightKey = NIGHT_CAP_BACKLIGHT ? bleedKey : 0;
        if (nightKey !== pointerKey) writePointerGlow(nightKey);
    }

    /** Turns rotary `r`'s glow quad to a ready position block (positions only). */
    function writePointer(r, key) {
        pointerShown[r] = key;
        lightPositionArray.set(pointerBlocks[r][key], (POINTER_START + r * POINTER_VERTICES) * 3);
        lightPositions.needsUpdate = true;
    }

    function writePointerGlow(key) {
        pointerKey = key;
        const value = key > 0 ? palette.capLevels.pointer : 0;
        const alpha = key / BLEED.steps;
        let offset = POINTER_START * 4;
        for (let k = 0; k < ROTARY_COUNT * POINTER_VERTICES; k++, offset += 4) {
            lightArray[offset] = value;
            lightArray[offset + 1] = value;
            lightArray[offset + 2] = value;
            lightArray[offset + 3] = alpha;
        }
        lightColors.needsUpdate = true;
    }

    /** Back to no actions: the face lights go dark, the knobs and flag rows resync on the next living frame. */
    function clearFaceLights() {
        for (let i = 0; i < CAP_COUNT; i++) writeCap(i, 0);
        writePointerGlow(0);
        faceLit = false;
        pointersPrimed = false;
        radioOn = false;
        flagRows = FLAGS_OFF;
    }

    function updateBacklight(rig) {
        const dimming = 1 - (1 - BACKLIGHT.night) * clock.night;
        const gain = (screenToneMapped ? backlightGain(rig.exposure) : 1) * dimming;
        if (Math.abs(gain - clock.gain) < 0.002) return;
        clock.gain = gain;
        const color = screenMaterial.color;
        color.r = gain;
        color.g = gain;
        color.b = gain;
    }

    /**
     * Energy store to integer bar keys; the screen samples them at its own
     * 10 Hz. Only a real `ers` object reaches the property loads (see
     * updateOvertake). `| 0` folds -0 into a small integer.
     *
     * @param {{power?: unknown, soc?: unknown}|null} ers
     */
    function updateErs(ers) {
        let power = POWER_HIDDEN;
        let soc = SOC_HIDDEN;
        if (ers !== null) {
            const rawPower = ers.power;
            if (Number.isFinite(rawPower)) power = Math.round(Math.min(Math.max(rawPower, -1), 1) * POWER_STEPS) | 0;
            const rawSoc = ers.soc;
            if (Number.isFinite(rawSoc)) soc = Math.round(Math.min(Math.max(rawSoc, 0), 1) * SOC_SEGMENTS) | 0;
        }
        powerKey = power;
        socKey = soc;
    }

    function updateScreen(frame, act) {
        clock.elapsed = Math.min(DISPLAY_INTERVAL, clock.elapsed + clock.step);
        if (!displayCanvas) return;
        const rawGear = frame.gear;
        const gear = Number.isFinite(rawGear)
            ? rawGear <= 0 ? GEAR_REVERSE : Math.min(8, Math.max(1, Math.round(rawGear)))
            : GEAR_NEUTRAL;
        const rawSpeed = frame.speedKph;
        const speed = Number.isFinite(rawSpeed) ? Math.round(Math.min(Math.max(rawSpeed, 0), 999)) : 0;
        const rawDelta = frame.delta;
        const lapLabel = frame.lapLabel;
        let info = INFO_NONE;
        let delta = 0;
        let lap = null;
        if (frame.launch === true) {
            info = INFO_LAUNCH;
        } else if (Number.isFinite(rawDelta)) {
            info = INFO_DELTA;
            // Side from the raw value, as the HUD decides it: +0.004 is a red
            // '+0.00', never a green one.
            const side = rawDelta > 0 ? DELTA_BEHIND : rawDelta < 0 ? DELTA_AHEAD : DELTA_EVEN;
            delta = Math.min(Math.round(Math.abs(rawDelta) * 100), DELTA_MAX) * DELTA_SIDES + side;
        } else if (typeof lapLabel === 'string' && lapLabel !== '') {
            info = INFO_LAP;
            lap = lapLabel;
        }
        const living = act !== null;
        let mode = INFO_MODE.DEFAULT;
        let key = 0;
        let band = 0;
        let pill = PILL.NONE;
        let charge = 0;
        let rpm50 = 0;
        let clutch = 0;
        const display = living ? act.display : null;
        if (living) readCards();
        if (typeof display === 'object' && display !== null) {
            const rawMode = display.infoMode;
            const rawKey = display.infoKey;
            mode = Number.isInteger(rawMode) ? rawMode : INFO_MODE.DEFAULT;
            key = Number.isInteger(rawKey) ? rawKey | 0 : 0;
            const rawRpm50 = display.launchRpm50;
            if (rawRpm50 > 0) {
                // The launch page: the revs and the clutch replace the band, speed and SOC.
                rpm50 = Math.min(Math.round(rawRpm50), RPM50_MAX) | 0;
                const rawClutch = display.clutch20;
                clutch = rawClutch > 0 ? Math.min(Math.round(rawClutch), CLUTCH_STEPS) | 0 : 0;
            } else {
                const chips = display.chips;
                if (typeof chips === 'object' && chips !== null) {
                    for (let k = 2; k >= 0; k--) {
                        const state = chips[k];
                        band = band * STATE_COUNT + (state >= LAP_STATE.NONE && state <= LAP_STATE.INVALID ? state | 0 : 0);
                    }
                }
                const rawPill = display.pill;
                pill = rawPill >= PILL.OT_ARMED && rawPill <= PILL.RADIO ? rawPill | 0 : PILL.NONE;
                const rawCharge = display.otCharge5;
                charge = pill === PILL.RADIO || pill === PILL.NONE || !(rawCharge > 0)
                    ? 0 : Math.min(Math.round(rawCharge), OT_PILL_SEGMENTS) | 0;
            }
            if (mode === INFO_MODE.LAP) {
                // infoKey is the lap's seq x 2, +1 once the bright opening is over.
                info = (key & 1) === 0 ? INFO_CARD : INFO_CARD_DARK;
            } else if (mode === INFO_MODE.OUT_LAP) {
                // The untimed lap's card is the race's lap label ('Обиколка 2/3').
                const label = typeof lapLabel === 'string' && lapLabel !== '';
                info = label ? INFO_LAP : INFO_NONE;
                lap = label ? lapLabel : null;
            } else if (mode === INFO_MODE.FLAG_YELLOW) {
                info = INFO_FLAG_YELLOW;
            } else if (mode === INFO_MODE.FLAG_BLUE) {
                info = INFO_FLAG_BLUE;
            } else if (mode === INFO_MODE.SECTOR) {
                info = INFO_SPLIT;
            } else if (mode === INFO_MODE.START) {
                info = INFO_LAUNCH;
            }
            if (info >= INFO_CARD) {
                delta = key;
                lap = null;
            } else if (mode !== INFO_MODE.DEFAULT) {
                delta = 0;
                if (info !== INFO_LAP) lap = null;
            }
        }
        const gearChanged = gear !== shownGear;
        if (!gearChanged && !forceRedraw && speed === shownSpeed && info === shownInfo
            && delta === shownDelta && lap === shownLap && powerKey === shownPower && socKey === shownSoc
            && living === shownLiving && mode === shownMode && key === shownKey && band === shownBand
            && pill === shownPill && charge === shownCharge && rpm50 === shownRpm50 && clutch === shownClutch) return;
        // A new gear is the one value a driver acts on: paint it this frame.
        // So is a new card or row (the actions' mode or key): one redraw per
        // event, never held back by the 10 Hz throttle.
        const cut = living && (mode !== shownMode || key !== shownKey);
        if (!gearChanged && !cut && clock.elapsed + 1e-6 < DISPLAY_INTERVAL) return;
        if (living) copyBand(display, pill, charge, rpm50, clutch);
        redraw(gear, speed, info, delta, lap, living);
        shownMode = mode;
        shownKey = key;
        shownBand = band;
        shownPill = pill;
        shownCharge = charge;
        shownRpm50 = rpm50;
        shownClutch = clutch;
    }

    /** The band as it is drawn: sanitised chips, the pill and the launch page. */
    function copyBand(display, pill, charge, rpm50, clutch) {
        const chips = typeof display === 'object' && display !== null ? display.chips : null;
        for (let k = 0; k < 3; k++) {
            const state = typeof chips === 'object' && chips !== null ? chips[k] : 0;
            live.chips[k] = state >= LAP_STATE.NONE && state <= LAP_STATE.INVALID ? state : LAP_STATE.NONE;
        }
        live.pill = pill;
        live.charge = charge;
        live.rpm50 = rpm50;
        live.clutch = clutch;
    }

    /**
     * The cards' data from telemetry.events as small integers, every living
     * frame: this path is hot and optimised, so reading the doubles here
     * allocates nothing, while the few redraws that show a card only look
     * the integers up.
     */
    function readCards() {
        const events = liveEvents;
        if (events === null) return;
        const lapEvent = events.lap;
        if (typeof lapEvent === 'object' && lapEvent !== null) {
            const state = lapEvent.state;
            const invalid = lapEvent.valid === 0 || lapEvent.valid === false || state === LAP_STATE.INVALID;
            live.lapState = invalid ? LAP_STATE.INVALID
                : state >= LAP_STATE.NONE && state < LAP_STATE.INVALID ? state | 0 : LAP_STATE.NONE;
            const ms = lapEvent.ms;
            const time = ms > 0 ? Math.min(Math.round(ms), LAP_MS_MAX) | 0 : 0;
            const minutes = (time / 60000) | 0;
            const rest = time - minutes * 60000;
            const seconds = (rest / 1000) | 0;
            live.lapMinutes = minutes;
            live.lapSeconds = seconds;
            live.lapThousandths = rest - seconds * 1000;
        }
        const sector = events.sector;
        if (typeof sector === 'object' && sector !== null) {
            const index = sector.index;
            live.splitIndex = index >= 0 && index <= 2 ? index | 0 : 0;
            const state = sector.state;
            live.splitState = state >= LAP_STATE.NONE && state <= LAP_STATE.INVALID ? state | 0 : LAP_STATE.NONE;
            const deltaMs = sector.deltaMs;
            const ms = sector.ms;
            let value = 0;
            if (Number.isFinite(deltaMs)) {
                live.splitKind = SPLIT_SIGNED;
                live.splitNegative = deltaMs < 0 ? 1 : 0;
                value = Math.min(Math.round(Math.abs(deltaMs)), SPLIT_MS_MAX) | 0;
            } else if (ms >= 0) {
                live.splitKind = SPLIT_ABSOLUTE;
                live.splitNegative = 0;
                value = Math.min(Math.round(ms), SPLIT_MS_MAX) | 0;
            } else {
                live.splitKind = SPLIT_LABEL;
                live.splitNegative = 0;
            }
            const whole = (value / 1000) | 0;
            live.splitWhole = whole;
            live.splitThousandths = value - whole * 1000;
        }
    }

    function redraw(gear, speed, info, delta, lap, living) {
        const ctx = displayCanvas.context;
        if (layoutStale) {
            measureGlyphLayout(ctx, glyphs);
            layoutStale = false;
        }
        drawDisplay(ctx, glyphs, screenToneMapped ? TONE_MAPPED_INK : INK, gear, speed, info, delta, lap, powerKey, socKey,
            living ? live : null);
        displayTexture.needsUpdate = true;
        shownGear = gear;
        shownSpeed = speed;
        shownInfo = info;
        shownDelta = delta;
        shownLap = lap;
        shownPower = powerKey;
        shownSoc = socKey;
        shownLiving = living;
        forceRedraw = false;
        clock.elapsed = 0;
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        object.removeFromParent();
        screenGeometry.dispose();
        lightGeometry.dispose();
        ringGeometry.dispose();
        displayTexture.dispose();
        privateMaterials?.dispose();
        object.clear();
    }

    return { object, update, dispose };
}

function upshiftOf(upshiftRpm) {
    return Number.isFinite(upshiftRpm) && upshiftRpm > SHIFT_LIGHT_SPAN ? Math.min(upshiftRpm, REDLINE) : SHIFT_RPM;
}

/** Freezes one layout and derives its fonts. */
function displayLayout(spec) {
    const frozen = {};
    for (const [key, value] of Object.entries(spec)) frozen[key] = typeof value === 'object' ? Object.freeze(value) : value;
    frozen.gearFont = `800 ${spec.gearSize}px ${FONT_STACK}`;
    frozen.speedFont = `800 ${spec.speedSize}px ${FONT_STACK}`;
    frozen.infoFont = `800 ${spec.infoSize}px ${FONT_STACK}`;
    frozen.bandFont = `800 ${spec.bandSize}px ${FONT_STACK}`;
    frozen.rpmFont = `800 ${spec.rpmSize}px ${FONT_STACK}`;
    return Object.freeze(frozen);
}

/**
 * The pointer glow's outline around its knob centre, unturned (pointer
 * straight up): anticlockwise corners as x, y pairs.
 */
function pointerOutline(lowPower) {
    const { offset, length, width, margin } = FACE_LIGHTS.pointer;
    const half = width[lowPower ? 1 : 0] / 2 + margin;
    const bottom = offset - length / 2 - margin;
    const top = offset + length / 2 + margin;
    return Float64Array.of(-half, bottom, half, bottom, half, top, -half, top);
}

/**
 * Every turned position of each rotary's glow quad: POINTER_KEYS blocks of
 * four vertices (x, y, z), from WET_DETENT to MANUAL_DETENT in steps of
 * 1/POINTER_QUANTUM detent, so a turn is one typed-array copy.
 */
function buildPointerBlocks(lowPower) {
    const outline = pointerOutline(lowPower);
    return ROTARIES.map((rotary, r) => Array.from({ length: POINTER_KEYS }, (_, key) => {
        // Detents run clockwise, the maths angle the other way.
        const angle = -(WET_DETENT + key / POINTER_QUANTUM) * POINTER_STEP[r];
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const block = new Float32Array(POINTER_VERTICES * 3);
        for (let k = 0; k < POINTER_VERTICES; k++) {
            const dx = outline[k * 2];
            const dy = outline[k * 2 + 1];
            block[k * 3] = rotary.x + dx * cos - dy * sin;
            block[k * 3 + 1] = rotary.y + dx * sin + dy * cos;
            block[k * 3 + 2] = rotary.pointerZ + FACE_LIGHTS.pointer.lift;
        }
        return block;
    }));
}

/** sRGB hex (0xrrggbb) to linear channels. */
function linearOf(hex) {
    const value = Number.isInteger(hex) ? hex : 0xffffff;
    return [16, 8, 0].map(shift => srgbToLinear(((value >> shift) & 255) / 255));
}

/**
 * Colours for one render path, built once: switching paths swaps the
 * reference and allocates nothing. Each LED state is a ready 25-vertex block
 * (lens centre, rim, glow inner, glow outer) that one typed-array copy writes;
 * each flag LED a 13-vertex fan (centre, rim). A cap's colour is its hue at
 * 1 (the brightest channel, or luminance with bloom) times the level.
 */
function buildPalette(hdr) {
    const levels = hdr ? EMISSION.hdr : EMISSION.ldr;
    const emit = (hue, level) => {
        const scale = hdr ? level / luminance(hue) : level / Math.max(...hue);
        return hue.map(channel => channel * scale);
    };
    const glass = (hue, factor) => {
        const peak = Math.max(...hue);
        return hue.map(channel => (channel / peak * DARK_GLASS.tint + DARK_GLASS.floor) * factor);
    };
    const ledBlock = (core, rim, glowRgb, glowAlpha) => {
        const block = new Float32Array(LED_VERTICES * 4);
        block.set([...core, 1], 0);
        for (let k = 1; k < 9; k++) block.set([...rim, 1], k * 4);
        // Glow band: its outer edge stays (0, 0, 0, 0), so colour and alpha
        // both fade out and the falloff is soft.
        for (let k = 9; k < 17; k++) block.set([...glowRgb, glowAlpha], k * 4);
        return block;
    };
    const flagBlock = (core, rim) => {
        const block = new Float32Array(FLAG_VERTICES * 4);
        block.set([...core, 1], 0);
        for (let k = 1; k < FLAG_VERTICES; k++) block.set([...rim, 1], k * 4);
        return block;
    };
    const strip = new Float32Array(STRIP_VERTICES * 4);
    for (let k = 0; k < STRIP_VERTICES; k++) strip.set([...STRIP_RGB, 1], k * 4);
    const capUnit = new Float32Array(CAP_COUNT * 3);
    CAP_BUTTONS.forEach((button, index) => capUnit.set(emit(linearOf(PALETTE.wheel[button.hue]), 1), index * 3));
    return {
        ledLit: LED_HUES.map(hue => {
            const rim = emit(hue, levels.led * levels.ledRim);
            return ledBlock(emit(hue, levels.led), rim, rim, levels.ledGlow);
        }),
        // An unlit LED is dark glass with no glow at all.
        ledOff: LED_HUES.map(hue => ledBlock(glass(hue, 1), glass(hue, DARK_GLASS.rim), [0, 0, 0], 0)),
        flagLit: FLAG_HUES.map(hue => flagBlock(emit(hue, levels.led), emit(hue, levels.led * levels.ledRim))),
        flagOff: FLAG_HUES.map(hue => flagBlock(glass(hue, 1), glass(hue, DARK_GLASS.rim))),
        strip,
        capUnit,
        capLevels: hdr ? CAP_EMISSION.hdr : CAP_EMISSION.ldr,
        ...overtakeBlocks(emit(HUE.overtake, 1), glass(HUE.overtake, DARK_GLASS.rim), levels),
        ...rainBlocks(emit(HUE.rain, levels.otIdle), glass(HUE.rain, DARK_GLASS.rim), levels.otGlowIdle),
    };
}

/**
 * Ring and glow blocks for every (fill quarter, brightness row) of one ring
 * segment: rows 0..pulseSteps follow the deploy pulse, the last row is the
 * steady ready state. Index = fill * OT_LEVELS + row.
 */
function overtakeBlocks(unit, off, levels) {
    const overtakeRing = [];
    const overtakeGlow = [];
    for (let fill = 0; fill <= OT_FILL_STEPS; fill++) {
        const share = fill / OT_FILL_STEPS;
        for (let row = 0; row < OT_LEVELS; row++) {
            const pulse = row / OVERTAKE.pulseSteps;
            const idle = row === OT_IDLE_LEVEL;
            const level = idle ? levels.otIdle : levels.otLow + (levels.otHigh - levels.otLow) * pulse;
            const glow = idle ? levels.otGlowIdle : levels.otGlowActive * (0.55 + 0.45 * pulse);
            const ring = new Float32Array(SEGMENT_VERTICES * 4);
            const halo = new Float32Array(SEGMENT_VERTICES * 4);
            for (let k = 0; k < SEGMENT_VERTICES; k++) {
                ring.set([...off.map((channel, c) => channel + (unit[c] * level - channel) * share), 1], k * 4);
            }
            // Glow quad: vertices 0 and 3 are its inner edge (see ringQuad);
            // the outer edge stays transparent black.
            for (const corner of [0, 3]) {
                halo.set([...unit.map(channel => channel * level * share), glow * share], corner * 4);
            }
            overtakeRing.push(ring);
            overtakeGlow.push(halo);
        }
    }
    return { overtakeRing, overtakeGlow };
}

/** RAIN ring segment blocks, [unlit, lit]: dark glass without glow, or a steady ring. */
function rainBlocks(lit, off, glowAlpha) {
    const segment = (rgb, glowRgb, alpha) => {
        const ring = new Float32Array(SEGMENT_VERTICES * 4);
        const halo = new Float32Array(SEGMENT_VERTICES * 4);
        for (let k = 0; k < SEGMENT_VERTICES; k++) ring.set([...rgb, 1], k * 4);
        for (const corner of [0, 3]) halo.set([...glowRgb, alpha], corner * 4);
        return [ring, halo];
    };
    const [offRing, offGlow] = segment(off, [0, 0, 0], 0);
    const [litRing, litGlow] = segment(lit, lit, glowAlpha);
    return { rainRing: [offRing, litRing], rainGlow: [offGlow, litGlow] };
}

/**
 * The light mesh, drawn in this order: night bleed around the screen, the
 * LED housing, every LED glow, every LED lens, the flag LEDs, every cap's
 * glow band, every cap disc, the pointer glows. Vertices are grouped per
 * element (see the *_START constants) so a state change rewrites one
 * contiguous colour slice.
 */
function buildLightGeometry(lowPower) {
    const positions = [];
    const add = (x, y, z) => positions.push(x, y, z) / 3 - 1;
    const bleed = [];
    const strip = [];
    const glows = [];
    const lenses = [];
    const flagLenses = [];
    const capGlows = [];
    const capDiscs = [];
    const pointers = [];

    // Bleed: the four screen corners first (the only vertices it recolours),
    // then three outer points per corner rounding the spill.
    const halfWidth = SCREEN.width / 2;
    const halfHeight = SCREEN.height / 2;
    const corners = [[halfWidth, halfHeight], [-halfWidth, halfHeight], [-halfWidth, -halfHeight], [halfWidth, -halfHeight]];
    const inner = corners.map(([x, y]) => add(SCREEN.x + x, SCREEN.y + y, SCREEN.z));
    const outer = corners.map(([x, y], corner) => [0, 1, 2].map(step => {
        const angle = (corner + step / 2) * Math.PI / 2;
        return add(SCREEN.x + x + Math.cos(angle) * BLEED.spread, SCREEN.y + y + Math.sin(angle) * BLEED.spread, SCREEN.z);
    }));
    for (let corner = 0; corner < 4; corner++) {
        const next = (corner + 1) % 4;
        const [first, middle, last] = outer[corner];
        bleed.push(inner[corner], first, middle, inner[corner], middle, last);
        bleed.push(inner[corner], last, outer[next][0], inner[corner], outer[next][0], inner[next]);
    }

    const { strip: housing, led, flags } = DISPLAY_LIGHTS;
    const stripHalfHeight = (housing.top - housing.bottom) / 2;
    fan(strip, add, 0, housing.bottom + stripHalfHeight, housing.z,
        octagon(housing.halfWidth, stripHalfHeight, housing.chamfer));

    const lens = octagon(led.width / 2, led.height / 2, led.chamfer);
    const halo = octagon(led.width / 2 + led.glow, led.height / 2 + led.glow, led.chamfer);
    for (let i = 0; i < led.count; i++) {
        const x = (i - (led.count - 1) / 2) * led.pitch;
        fan(lenses, add, x, led.y, led.z, lens);
        band(glows, lens.map(([dx, dy]) => add(x + dx, led.y + dy, led.z)),
            halo.map(([dx, dy]) => add(x + dx, led.y + dy, led.z)));
    }

    // Row by row, left then right (see writeFlags).
    const flagLens = Array.from({ length: flags.segments }, (_, k) => {
        const angle = k / flags.segments * Math.PI * 2;
        return [Math.cos(angle) * flags.radius, Math.sin(angle) * flags.radius];
    });
    for (const y of flags.y) {
        for (const side of [-1, 1]) fan(flagLenses, add, side * flags.x, y, flags.z, flagLens);
    }

    // Cap discs over the caps' tops (a flat disc on a domed cap shows ~0.5 mm
    // of parallax at the viewing angle), each ringed by its glow band.
    for (const button of CAP_BUTTONS) {
        const radius = button.capRadius * FACE_LIGHTS.capShare;
        const z = button.capTopZ + FACE_LIGHTS.lift;
        const disc = Array.from({ length: CAP_SEGMENTS }, (_, k) => {
            const angle = k / CAP_SEGMENTS * Math.PI * 2;
            return [Math.cos(angle), Math.sin(angle)];
        });
        fan(capDiscs, add, button.x, button.y, z, disc.map(([cos, sin]) => [cos * radius, sin * radius]));
        band(capGlows, disc.map(([cos, sin]) => add(button.x + cos * radius, button.y + sin * radius, z)),
            disc.map(([cos, sin]) => add(button.x + cos * (radius + FACE_LIGHTS.halo), button.y + sin * (radius + FACE_LIGHTS.halo), z)));
    }

    const outline = pointerOutline(lowPower);
    for (const rotary of ROTARIES) {
        const z = rotary.pointerZ + FACE_LIGHTS.pointer.lift;
        const first = add(rotary.x + outline[0], rotary.y + outline[1], z);
        for (let k = 1; k < POINTER_VERTICES; k++) add(rotary.x + outline[k * 2], rotary.y + outline[k * 2 + 1], z);
        pointers.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }

    return lightGeometryFrom(positions, [...bleed, ...strip, ...glows, ...lenses, ...flagLenses, ...capGlows, ...capDiscs, ...pointers],
        LIGHT_VERTICES, 'light');
}

/**
 * The button rings: the OT ring's sixteen segments (0..OT_GLOW_START), their
 * glow band (..RAIN_START), then with `withRain` the RAIN ring and its glow
 * in the same layout. Glows are drawn first.
 */
function buildRingGeometry(withRain) {
    const positions = [];
    const add = (x, y, z) => positions.push(x, y, z) / 3 - 1;
    const rings = [];
    const glows = [];
    segmentedRing(rings, glows, add, DISPLAY_LIGHTS.overtake);
    if (withRain) segmentedRing(rings, glows, add, DISPLAY_LIGHTS.rain);
    return lightGeometryFrom(positions, [...glows, ...rings], withRain ? RING_VERTICES_WITH_RAIN : RING_VERTICES, 'button ring');
}

/** One light's segments (clockwise from 12 o'clock, like a gauge), then its glow band. */
function segmentedRing(rings, glows, add, light) {
    const span = Math.PI * 2 / light.segments;
    const at = (angle, radius) => [light.x + Math.cos(angle) * radius, light.y + Math.sin(angle) * radius, light.z];
    for (let s = 0; s < light.segments; s++) {
        // Small gaps read as discrete LEDs.
        const start = Math.PI / 2 - s * span - OVERTAKE.gap / 2;
        const end = Math.PI / 2 - (s + 1) * span + OVERTAKE.gap / 2;
        ringQuad(rings, add, at, end, start, light.inner, light.outer);
    }
    for (let s = 0; s < light.segments; s++) {
        ringQuad(glows, add, at, Math.PI / 2 - (s + 1) * span, Math.PI / 2 - s * span, light.outer, light.glow);
    }
}

/** Indexed geometry with a dynamic RGBA colour attribute, recoloured in place. */
function lightGeometryFrom(positions, indices, expectedVertices, label) {
    const vertexCount = positions.length / 3;
    if (vertexCount !== expectedVertices) throw new Error(`Display ${label} layout drifted: ${vertexCount} vertices`);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vertexCount * 4), 4)
        .setUsage(THREE.DynamicDrawUsage));
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();
    return geometry;
}

/** Rounded rectangle as a chamfered octagon, anticlockwise from the right edge. */
function octagon(halfWidth, halfHeight, chamfer) {
    return [
        [halfWidth, halfHeight - chamfer], [halfWidth - chamfer, halfHeight],
        [-halfWidth + chamfer, halfHeight], [-halfWidth, halfHeight - chamfer],
        [-halfWidth, -halfHeight + chamfer], [-halfWidth + chamfer, -halfHeight],
        [halfWidth - chamfer, -halfHeight], [halfWidth, -halfHeight + chamfer],
    ];
}

/** Centre vertex plus the outline, as a triangle fan. */
function fan(indices, add, x, y, z, outline) {
    const centre = add(x, y, z);
    const rim = outline.map(([dx, dy]) => add(x + dx, y + dy, z));
    for (let k = 0; k < rim.length; k++) indices.push(centre, rim[k], rim[(k + 1) % rim.length]);
}

/** Closed band between two anticlockwise outlines of equal length. */
function band(indices, inner, outer) {
    for (let k = 0; k < inner.length; k++) {
        const next = (k + 1) % inner.length;
        indices.push(inner[k], outer[k], outer[next], inner[k], outer[next], inner[next]);
    }
}

/** Annulus segment from angle `from` anticlockwise to `to`: inner, outer, outer, inner. */
function ringQuad(indices, add, at, from, to, innerRadius, outerRadius) {
    const a = add(...at(from, innerRadius));
    const b = add(...at(from, outerRadius));
    const c = add(...at(to, outerRadius));
    const d = add(...at(to, innerRadius));
    indices.push(a, b, c, a, c, d);
}

// Slots per delta layout in GlyphLayout.delta: sign, two whole digits, point, two decimals.
const DELTA_SLOTS = 6;
// The lap card, M:SS.mmm: minutes, colon, two seconds, point, three thousandths.
const LAP_SLOTS = 8;
// Split layouts in GlyphLayout.split (SPLIT_SLOTS each): signed with one and
// two whole digits, then absolute with one and two; see splitLayout().
const SPLIT_LAYOUTS = 4;
// Integer geometry of the living screen (GlyphLayout.at). Its rarely drawn
// parts (the cards, the launch page) run unoptimised, and the layout rects'
// fields are doubles to V8 (their map tree starts at DISPLAY_LIGHTS'
// {x: 0.148}), so reading those there would box every value on the heap; an
// Int32Array element never is.
const AT_INFO_X = 0;
const AT_INFO_Y = 1;
const AT_INFO_WIDTH = 2;
const AT_INFO_HEIGHT = 3;
const AT_INFO_RADIUS = 4;
const AT_INFO_CENTRE = 5;
const AT_INFO_TEXT = 6;
const AT_INFO_BASELINE = 7;
const AT_BAND_X = 8;
const AT_BAND_Y = 9;
const AT_BAND_WIDTH = 10;
const AT_BAND_HEIGHT = 11;
const AT_SOC_X = 12;
const AT_SOC_Y = 13;
const AT_SOC_WIDTH = 14;
const AT_SOC_HEIGHT = 15;
const AT_SPEED_BASELINE = 16;
const AT_CHIP_Y = 17;
const AT_CHIP_BASELINE = 18;
const AT_PILL_X = 19;
const AT_PILL_WIDTH = 20;
const AT_PILL_CENTRE = 21;
const AT_PILL_BASELINE = 22;
const AT_PILL_MIDLINE = 23;
const AT_SEGMENT_Y = 24;
const AT_SEGMENT_WIDTH = 25;
const AT_RADIO_GLYPH_X = 26;
const AT_RADIO_GLYPH_Y = 27;
const AT_RADIO_TEXT_X = 28;
const AT_REV_Y = 29;
const AT_WINDOW_LEFT = 30;
const AT_WINDOW_RIGHT = 31;
const AT_BITE_X = 32;
const AT_SLOTS = 33;

/**
 * @typedef {object} GlyphLayout Whole-pixel positions in logical canvas
 *   units, measured once per font. Drawing only looks them up: the canvas
 *   path runs at up to 10 Hz, too rarely for V8 to fully optimise, and
 *   integer lookups never allocate where float layout maths would.
 * @property {number} scale Canvas resolution / logical units.
 * @property {object} layout One of LAYOUTS.
 * @property {number} baseline Gear baseline.
 * @property {number} speedBaseline
 * @property {Int32Array} speed Digit centres by place: units, tens, hundreds.
 * @property {number} infoBaseline
 * @property {Int32Array} delta Two layouts (one or two whole digits, always
 *   signed) of DELTA_SLOTS centres each; see deltaLayout().
 * @property {Int32Array} power MGU-K fill length per step, 0..POWER_STEPS.
 * @property {number} tickX Zero tick, left edge.
 * @property {number} tickWidth
 * @property {Int32Array} socX SOC segment left edges.
 * @property {number} socWidth
 * @property {Int32Array} at The living screen's integer geometry (AT_* slots):
 *   the info row, the status band and its chips, pill and rev bar, the SOC
 *   row, and the speed's living baseline.
 * @property {Int32Array} rpm The RPM page's digit centres by place (units first).
 * @property {Int32Array} lap The lap card's LAP_SLOTS glyph centres.
 * @property {Int32Array} split SPLIT_LAYOUTS layouts of SPLIT_SLOTS glyph centres.
 * @property {Int32Array} chipX Sector chips' left edges.
 * @property {Int32Array} segmentX The OT charge bar's segment left edges.
 * @property {Int32Array} revFill The launch rev bar's fill length per rpm / 50 step from REV_BAR.from.
 * @property {Int32Array} clutchFill The clutch bar's fill length per step.
 */

/** @returns {GlyphLayout} */
function createGlyphLayout(scale, layout) {
    const bar = layout.mguKBar;
    const half = Math.min(bar.centreX - bar.x, bar.x + bar.width - bar.centreX);
    const tickWidth = Math.max(TICK_TEXELS, Math.ceil(TICK_TEXELS / scale));
    const soc = layout.socBar;
    const socWidth = Math.round((soc.width - (SOC_SEGMENTS - 1) * soc.gap) / SOC_SEGMENTS);
    const info = layout.infoPanel;
    const band = layout.band;
    const pillX = band.x + 3 * BAND.chipWidth + 2 * BAND.chipGap + BAND.pillGap;
    const pillWidth = band.x + band.width - pillX;
    const segmentWidth = Math.floor((pillWidth - 2 * BAND.padX - (OT_PILL_SEGMENTS - 1) * BAND.segmentGap) / OT_PILL_SEGMENTS);
    const segmentLeft = pillX + Math.round((pillWidth - OT_PILL_SEGMENTS * segmentWidth - (OT_PILL_SEGMENTS - 1) * BAND.segmentGap) / 2);
    const revAt = rpm => band.x + Math.round((rpm - REV_BAR.from) / (REV_BAR.to - REV_BAR.from) * band.width);
    const at = new Int32Array(AT_SLOTS);
    at[AT_INFO_X] = info.x;
    at[AT_INFO_Y] = info.y;
    at[AT_INFO_WIDTH] = info.width;
    at[AT_INFO_HEIGHT] = info.height;
    at[AT_INFO_RADIUS] = info.radius;
    at[AT_INFO_CENTRE] = Math.round(info.x + info.width / 2);
    at[AT_INFO_TEXT] = info.width - 2 * info.radius;
    at[AT_BAND_X] = band.x;
    at[AT_BAND_Y] = band.y;
    at[AT_BAND_WIDTH] = band.width;
    at[AT_BAND_HEIGHT] = band.height;
    at[AT_SOC_X] = soc.x;
    at[AT_SOC_Y] = soc.y;
    at[AT_SOC_WIDTH] = soc.width;
    at[AT_SOC_HEIGHT] = soc.height;
    // With the status band above it the speed sits on its own baseline.
    at[AT_SPEED_BASELINE] = layout.speedBaseline;
    at[AT_CHIP_Y] = band.y + ((band.height - BAND.chipHeight) >> 1);
    at[AT_PILL_X] = pillX;
    at[AT_PILL_WIDTH] = pillWidth;
    at[AT_PILL_CENTRE] = pillX + (pillWidth >> 1);
    at[AT_SEGMENT_Y] = band.y + band.height - BAND.padY - BAND.bar;
    at[AT_SEGMENT_WIDTH] = segmentWidth;
    at[AT_RADIO_GLYPH_Y] = band.y + ((band.height - BAND.glyph) >> 1);
    at[AT_REV_Y] = band.y + ((band.height - BAND.revHeight) >> 1);
    at[AT_WINDOW_LEFT] = revAt(REV_BAR.windowLow);
    at[AT_WINDOW_RIGHT] = revAt(REV_BAR.windowHigh);
    at[AT_BITE_X] = soc.x + Math.round(CLUTCH_BITE * soc.width) - BITE_WIDTH / 2;
    return {
        scale,
        layout,
        baseline: 0,
        speedBaseline: 0,
        speed: new Int32Array(POWERS.length),
        infoBaseline: 0,
        delta: new Int32Array(2 * DELTA_SLOTS),
        power: Int32Array.from({ length: POWER_STEPS + 1 }, (_, step) => Math.round(step * half / POWER_STEPS)),
        tickX: Math.round(bar.centreX - tickWidth / 2),
        tickWidth,
        socX: Int32Array.from({ length: SOC_SEGMENTS }, (_, segment) => Math.round(soc.x + segment * (socWidth + soc.gap))),
        socWidth,
        at,
        rpm: new Int32Array(RPM_POWERS.length),
        lap: new Int32Array(LAP_SLOTS),
        split: new Int32Array(SPLIT_LAYOUTS * SPLIT_SLOTS),
        chipX: Int32Array.from({ length: 3 }, (_, chip) => band.x + chip * (BAND.chipWidth + BAND.chipGap)),
        segmentX: Int32Array.from({ length: OT_PILL_SEGMENTS }, (_, segment) => segmentLeft + segment * (segmentWidth + BAND.segmentGap)),
        revFill: Int32Array.from({ length: REV_STEPS + 1 }, (_, step) => revAt(REV_BAR.from + step * RPM_STEP) - band.x),
        clutchFill: Int32Array.from({ length: CLUTCH_STEPS + 1 }, (_, step) => Math.round(step / CLUTCH_STEPS * soc.width)),
    };
}

function deltaLayout(wholeDigits) {
    return (wholeDigits - 1) * DELTA_SLOTS;
}

/** The split layout's first slot: signed or absolute, one or two whole digits. */
function splitLayout(signed, wholeDigits) {
    return ((signed ? 0 : 2) + wholeDigits - 1) * SPLIT_SLOTS;
}

/**
 * Centres a row of cells (their widths) on `centre` and writes the centres
 * of the drawn ones (not the gaps) into `out` from `offset`.
 */
function centreCells(widths, drawn, centre, out, offset) {
    let x = centre - widths.reduce((sum, width) => sum + width, 0) / 2;
    let slot = offset;
    widths.forEach((width, cell) => {
        if (drawn[cell]) out[slot++] = Math.round(x + width / 2);
        x += width;
    });
}

/** Re-measured whenever the web font arrives; digits sit in fixed (tabular) cells. */
function measureGlyphLayout(ctx, glyphs) {
    const layout = glyphs.layout;
    const gearPanel = layout.gearPanel;
    const gearHeight = glyphHeight(ctx, layout.gearFont, layout.gearSize);
    glyphs.baseline = Math.round(gearPanel.y + gearPanel.height / 2 + gearHeight / 2);
    // The speed's cap top lines up with the gear's, and it never sinks into
    // the SOC bar below it.
    const speedHeight = glyphHeight(ctx, layout.speedFont, layout.speedSize);
    glyphs.speedBaseline = Math.min(layout.speedBaseline, Math.round(glyphs.baseline - gearHeight + speedHeight));
    const speedDigit = glyphAdvance(ctx, layout.speedFont, '0', layout.speedSize, DIGIT_EM);
    for (let place = 0; place < POWERS.length; place++) {
        glyphs.speed[place] = Math.round(layout.speedRight - (place + 0.5) * speedDigit);
    }
    const infoPanel = layout.infoPanel;
    const infoFont = layout.infoFont;
    const infoSize = layout.infoSize;
    glyphs.infoBaseline = Math.round(infoPanel.y + infoPanel.height / 2 + glyphHeight(ctx, infoFont, infoSize) / 2);
    const digit = glyphAdvance(ctx, infoFont, '0', infoSize, DIGIT_EM);
    const point = glyphAdvance(ctx, infoFont, '.', infoSize, POINT_EM);
    const sign = glyphAdvance(ctx, infoFont, '+', infoSize, SIGN_EM);
    const deltaPanel = layout.deltaPanel;
    const centre = deltaPanel.x + deltaPanel.width / 2;
    for (const wholeDigits of [1, 2]) {
        const slots = deltaLayout(wholeDigits);
        // The row is centred as a whole; each glyph sits in its own cell.
        const left = centre - (sign + (wholeDigits + 2) * digit + point) / 2;
        const wholeLeft = left + sign;
        const pointLeft = wholeLeft + wholeDigits * digit;
        glyphs.delta[slots] = Math.round(left + sign / 2);
        glyphs.delta[slots + 1] = Math.round(wholeLeft + digit / 2);
        glyphs.delta[slots + 2] = Math.round(wholeLeft + digit * 1.5);
        glyphs.delta[slots + 3] = Math.round(pointLeft + point / 2);
        glyphs.delta[slots + 4] = Math.round(pointLeft + point + digit / 2);
        glyphs.delta[slots + 5] = Math.round(pointLeft + point + digit * 1.5);
    }

    // Living cockpit. The RPM page: five digits in fixed cells, right-aligned
    // like the speed, on the speed's living baseline.
    const at = glyphs.at;
    at[AT_INFO_BASELINE] = glyphs.infoBaseline;
    const rpmDigit = glyphAdvance(ctx, layout.rpmFont, '0', layout.rpmSize, DIGIT_EM);
    for (let place = 0; place < RPM_POWERS.length; place++) {
        glyphs.rpm[place] = Math.round(layout.speedRight - (place + 0.5) * rpmDigit);
    }
    // The cards across the whole info row: M:SS.mmm, and 'S1 −0.123' (or the
    // absolute 'S1 28.456') with a space's gap after the sector.
    const panelCentre = infoPanel.x + infoPanel.width / 2;
    const colon = glyphAdvance(ctx, infoFont, ':', infoSize, COLON_EM);
    centreCells([digit, colon, digit, digit, point, digit, digit, digit], [1, 1, 1, 1, 1, 1, 1, 1], panelCentre, glyphs.lap, 0);
    const letter = glyphAdvance(ctx, infoFont, SECTOR_LETTER, infoSize, LETTER_EM);
    const space = glyphAdvance(ctx, infoFont, ' ', infoSize, SPACE_EM);
    const minus = Math.max(sign, glyphAdvance(ctx, infoFont, '−', infoSize, SIGN_EM));
    for (const signed of [true, false]) {
        for (const wholeDigits of [1, 2]) {
            const whole = Array(wholeDigits).fill(digit);
            const widths = [letter, digit, space, ...(signed ? [minus] : []), ...whole, point, digit, digit, digit];
            const drawn = widths.map((_, cell) => (cell === 2 ? 0 : 1));
            centreCells(widths, drawn, panelCentre, glyphs.split, splitLayout(signed, wholeDigits));
        }
    }
    // The status band: chip digits and the pill's words centred on their
    // cap height; РАДИО and its headset glyph centred as one group.
    const bandHeight = glyphHeight(ctx, layout.bandFont, layout.bandSize);
    const band = layout.band;
    at[AT_CHIP_BASELINE] = Math.round(at[AT_CHIP_Y] + BAND.chipHeight / 2 + bandHeight / 2);
    at[AT_PILL_BASELINE] = Math.round(band.y + BAND.padY + bandHeight);
    at[AT_PILL_MIDLINE] = Math.round(band.y + band.height / 2 + bandHeight / 2);
    ctx.font = layout.bandFont;
    const measuredRadio = ctx.measureText?.(RADIO_LABEL)?.width;
    const radioWidth = Number.isFinite(measuredRadio) && measuredRadio > 0 ? measuredRadio : RADIO_LABEL.length * 0.7 * layout.bandSize;
    const groupLeft = at[AT_PILL_X] + (at[AT_PILL_WIDTH] - BAND.glyph - BAND.glyphGap - radioWidth) / 2;
    at[AT_RADIO_GLYPH_X] = Math.round(groupLeft);
    at[AT_RADIO_TEXT_X] = Math.round(groupLeft + BAND.glyph + BAND.glyphGap);
}

function glyphAdvance(ctx, font, glyph, size, fallbackEm) {
    ctx.font = font;
    const width = ctx.measureText?.(glyph)?.width;
    return Number.isFinite(width) && width > 0 ? width : fallbackEm * size;
}

function glyphHeight(ctx, font, size) {
    ctx.font = font;
    const ascent = ctx.measureText?.('8')?.actualBoundingBoxAscent;
    return Number.isFinite(ascent) && ascent > 0 ? ascent : DIGIT_HEIGHT_EM * size;
}

/**
 * Fields on LCD black: one info row, the MGU-K bar, gear, speed and the SOC
 * bar; with the driver's actions (`live`) also the status band, and on the
 * grid the RPM page and the clutch bar. Digits sit in fixed cells (tabular),
 * so a changing number never shifts sideways. Nothing is thinner than 6
 * canvas px but the bar's zero tick (2 texels), the rev bar's window frame
 * and the headset glyph's strokes, and nothing is blurred or stroked;
 * everything lands on whole logical pixels.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {GlyphLayout} glyphs
 * @param {typeof INK} inks INK, or TONE_MAPPED_INK on a tone-mapped path.
 * @param {number} power MGU-K step, -POWER_STEPS..POWER_STEPS, or POWER_HIDDEN.
 * @param {number} soc Lit SOC segments, 0..SOC_SEGMENTS, or SOC_HIDDEN.
 * @param {object|null} live The living screen's state, or null for the screen without actions.
 */
function drawDisplay(ctx, glyphs, inks, gear, speed, info, delta, lap, power, soc, live) {
    const layout = glyphs.layout;
    ctx.save();
    ctx.scale(glyphs.scale, glyphs.scale);
    ctx.fillStyle = inks.lcd;
    ctx.fillRect(0, 0, CANVAS.width, CANVAS.height);
    ctx.textBaseline = 'alphabetic';
    if (info !== INFO_NONE) drawInfo(ctx, glyphs, inks, info, delta, lap, live);
    if (power !== POWER_HIDDEN) drawMguK(ctx, glyphs, inks, power);

    const panel = layout.gearPanel;
    ctx.fillStyle = inks.field;
    roundedRect(ctx, panel.x, panel.y, panel.width, panel.height, panel.radius);
    ctx.textAlign = 'center';
    ctx.font = layout.gearFont;
    ctx.fillStyle = gear === GEAR_REVERSE || gear === GEAR_NEUTRAL ? inks.caution : inks.text;
    ctx.fillText(GEAR_GLYPHS[gear], layout.gearCentreX, glyphs.baseline);

    if (live === null) {
        // Speed: right-aligned in fixed cells, its cap top level with the gear's.
        drawSpeed(ctx, glyphs, inks, speed, glyphs.speedBaseline);
        if (soc !== SOC_HIDDEN) drawSoc(ctx, glyphs, inks, soc);
    } else if (live.rpm50 > 0) {
        drawRevBar(ctx, glyphs, inks, live.rpm50);
        drawRpm(ctx, glyphs, inks, live.rpm50);
        drawClutch(ctx, glyphs, inks, live.clutch);
    } else {
        drawBand(ctx, glyphs, inks, live);
        drawSpeed(ctx, glyphs, inks, speed, glyphs.at[AT_SPEED_BASELINE]);
        if (soc !== SOC_HIDDEN) drawSoc(ctx, glyphs, inks, soc);
    }
    ctx.fillStyle = inks.veil;
    ctx.fillRect(0, 0, CANVAS.width, CANVAS.height);
    ctx.restore();
}

/** Speed in fixed cells, right-aligned at the layout's speedRight (each digit centred in its cell). */
function drawSpeed(ctx, glyphs, inks, speed, baseline) {
    // Set here: the band's РАДИО pill leaves the context left-aligned.
    ctx.textAlign = 'center';
    ctx.font = glyphs.layout.speedFont;
    ctx.fillStyle = inks.text;
    const places = speed >= 100 ? 3 : speed >= 10 ? 2 : 1;
    for (let place = places - 1; place >= 0; place--) {
        ctx.fillText(DIGITS[((speed / POWERS[place]) | 0) % 10], glyphs.speed[place], baseline);
    }
}

/**
 * The two-way MGU-K bar: deploy grows right from the centre, harvest left;
 * at idle only the zero tick shows on the track.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {GlyphLayout} glyphs
 * @param {typeof INK} inks
 * @param {number} power -POWER_STEPS..POWER_STEPS
 */
function drawMguK(ctx, glyphs, inks, power) {
    const bar = glyphs.layout.mguKBar;
    ctx.fillStyle = inks.field;
    roundedRect(ctx, bar.x, bar.y, bar.width, bar.height, bar.radius);
    if (power !== 0) {
        // Clip to the track just filled (still the current path), so a full
        // deploy or harvest keeps the track's rounded end instead of squaring it.
        ctx.save();
        ctx.clip();
        if (power > 0) {
            ctx.fillStyle = inks.deploy;
            ctx.fillRect(bar.centreX, bar.y, glyphs.power[power], bar.height);
        } else {
            const length = glyphs.power[-power];
            ctx.fillStyle = inks.harvest;
            ctx.fillRect(bar.centreX - length, bar.y, length, bar.height);
        }
        ctx.restore();
    }
    ctx.fillStyle = inks.zeroTick;
    ctx.fillRect(glyphs.tickX, bar.y, glyphs.tickWidth, bar.height);
}

/**
 * Ten-segment battery bar under the speed, filled left to right; amber at
 * SOC_LOW or below.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {GlyphLayout} glyphs
 * @param {typeof INK} inks
 * @param {number} soc Lit segments.
 */
function drawSoc(ctx, glyphs, inks, soc) {
    const bar = glyphs.layout.socBar;
    const lit = soc <= SOC_LOW ? inks.caution : inks.soc;
    for (let segment = 0; segment < SOC_SEGMENTS; segment++) {
        ctx.fillStyle = segment < soc ? lit : inks.field;
        ctx.fillRect(glyphs.socX[segment], bar.y, glyphs.socWidth, bar.height);
    }
}

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {GlyphLayout} glyphs
 * @param {typeof INK} inks
 * @param {number} delta Packed: hundredths * DELTA_SIDES + side.
 * @param {object|null} live
 */
function drawInfo(ctx, glyphs, inks, info, delta, lap, live) {
    if (info >= INFO_CARD) {
        drawCard(ctx, glyphs, inks, info, live);
        return;
    }
    const layout = glyphs.layout;
    const panel = info === INFO_DELTA ? layout.deltaPanel : layout.infoPanel;
    const side = delta % DELTA_SIDES;
    const behind = info === INFO_DELTA && side === DELTA_BEHIND;
    if (info === INFO_DELTA) {
        ctx.fillStyle = behind ? inks.behindField : inks.aheadField;
    } else {
        ctx.fillStyle = info === INFO_LAUNCH ? inks.launchField : inks.field;
    }
    roundedRect(ctx, panel.x, panel.y, panel.width, panel.height, panel.radius);
    ctx.font = layout.infoFont;
    ctx.textAlign = 'center';
    if (info !== INFO_DELTA) {
        ctx.fillStyle = info === INFO_LAUNCH ? inks.caution : inks.text;
        ctx.fillText(info === INFO_LAUNCH ? LAUNCH_LABEL : lap, panel.x + panel.width / 2, glyphs.infoBaseline,
            panel.width - panel.radius * 2);
        return;
    }
    // '+0.23' / '−0.23' in hundredths, the HUD's rule: always signed, '+' at
    // zero, red only when behind.
    ctx.fillStyle = behind ? inks.behind : inks.ahead;
    const magnitude = (delta - side) / DELTA_SIDES;
    const whole = (magnitude / 100) | 0;
    const fraction = magnitude % 100;
    const wholeDigits = whole >= 10 ? 2 : 1;
    const slots = deltaLayout(wholeDigits);
    const x = glyphs.delta;
    const baseline = glyphs.infoBaseline;
    ctx.fillText(side === DELTA_AHEAD ? '−' : '+', x[slots], baseline);
    if (wholeDigits === 2) {
        ctx.fillText(DIGITS[(whole / 10) | 0], x[slots + 1], baseline);
        ctx.fillText(DIGITS[whole % 10], x[slots + 2], baseline);
    } else {
        ctx.fillText(DIGITS[whole], x[slots + 1], baseline);
    }
    ctx.fillText('.', x[slots + 3], baseline);
    ctx.fillText(DIGITS[(fraction / 10) | 0], x[slots + 4], baseline);
    ctx.fillText(DIGITS[fraction % 10], x[slots + 5], baseline);
}

/**
 * The info row's event cards across the whole row: the lap time (its first
 * 0.25 s a bright state field with dark digits, then dark with bright
 * digits; НЕВАЛИДНА in grey for an invalid lap), a flag onset, a sector
 * split. One field, one ink, drawn once per state; integers only (see AT_*).
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {GlyphLayout} glyphs
 * @param {typeof INK} inks
 * @param {object} live
 */
function drawCard(ctx, glyphs, inks, info, live) {
    const at = glyphs.at;
    let field;
    let ink;
    if (info === INFO_CARD || info === INFO_CARD_DARK) {
        const state = live.lapState;
        field = inks[info === INFO_CARD ? STATE_BRIGHT[state] : STATE_FIELD[state]];
        ink = inks[info === INFO_CARD ? STATE_FIELD[state] : STATE_INK[state]];
    } else if (info === INFO_SPLIT) {
        field = inks[STATE_FIELD[live.splitState]];
        ink = inks[STATE_INK[live.splitState]];
    } else {
        field = info === INFO_FLAG_YELLOW ? inks.yellowField : inks.blueField;
        ink = info === INFO_FLAG_YELLOW ? inks.yellow : inks.blue;
    }
    ctx.fillStyle = field;
    roundedRect(ctx, at[AT_INFO_X], at[AT_INFO_Y], at[AT_INFO_WIDTH], at[AT_INFO_HEIGHT], at[AT_INFO_RADIUS]);
    ctx.font = glyphs.layout.infoFont;
    ctx.textAlign = 'center';
    ctx.fillStyle = ink;
    const baseline = at[AT_INFO_BASELINE];
    if (info === INFO_FLAG_YELLOW || info === INFO_FLAG_BLUE) {
        ctx.fillText(FLAG_LABELS[info === INFO_FLAG_YELLOW ? 0 : 1], at[AT_INFO_CENTRE], baseline, at[AT_INFO_TEXT]);
        return;
    }
    if (info === INFO_SPLIT) {
        drawSplit(ctx, glyphs, live, baseline);
        return;
    }
    if (live.lapState === LAP_STATE.INVALID) {
        ctx.fillText(INVALID_LABEL, at[AT_INFO_CENTRE], baseline, at[AT_INFO_TEXT]);
        return;
    }
    const seconds = live.lapSeconds;
    const thousandths = live.lapThousandths;
    const x = glyphs.lap;
    ctx.fillText(DIGITS[live.lapMinutes], x[0], baseline);
    ctx.fillText(':', x[1], baseline);
    ctx.fillText(DIGITS[TENS_OF[seconds]], x[2], baseline);
    ctx.fillText(DIGITS[seconds % 10], x[3], baseline);
    ctx.fillText('.', x[4], baseline);
    ctx.fillText(DIGITS[HUNDREDS_OF[thousandths]], x[5], baseline);
    ctx.fillText(DIGITS[TENS_OF[thousandths]], x[6], baseline);
    ctx.fillText(DIGITS[thousandths % 10], x[7], baseline);
}

/** 'S1 −0.123' against a best, 'S1 28.456' without one; the HUD's sign rule ('+' at zero). */
function drawSplit(ctx, glyphs, live, baseline) {
    const signed = live.splitKind === SPLIT_SIGNED;
    const whole = live.splitWhole;
    const thousandths = live.splitThousandths;
    const wholeDigits = whole >= 10 ? 2 : 1;
    const x = glyphs.split;
    let slot = splitLayout(signed, wholeDigits);
    ctx.fillText(SECTOR_LETTER, x[slot++], baseline);
    ctx.fillText(DIGITS[live.splitIndex + 1], x[slot++], baseline);
    if (live.splitKind === SPLIT_LABEL) return;
    if (signed) ctx.fillText(live.splitNegative === 1 ? '−' : '+', x[slot++], baseline);
    if (wholeDigits === 2) ctx.fillText(DIGITS[TENS_OF[whole]], x[slot++], baseline);
    ctx.fillText(DIGITS[whole % 10], x[slot++], baseline);
    ctx.fillText('.', x[slot++], baseline);
    ctx.fillText(DIGITS[HUNDREDS_OF[thousandths]], x[slot++], baseline);
    ctx.fillText(DIGITS[TENS_OF[thousandths]], x[slot++], baseline);
    ctx.fillText(DIGITS[thousandths % 10], x[slot], baseline);
}

/**
 * The status band: the three sector chips (a lit one is its state's bright
 * field with a dark digit) and one pill: OT/BOOST over a five-segment charge
 * bar (bright while deploying, dim while armed) or РАДИО beside a headset.
 */
function drawBand(ctx, glyphs, inks, live) {
    const at = glyphs.at;
    ctx.font = glyphs.layout.bandFont;
    ctx.textAlign = 'center';
    const chips = live.chips;
    for (let chip = 0; chip < 3; chip++) {
        const state = chips[chip];
        const left = glyphs.chipX[chip];
        ctx.fillStyle = state === LAP_STATE.NONE ? inks.field : inks[STATE_BRIGHT[state]];
        roundedRect(ctx, left, at[AT_CHIP_Y], BAND.chipWidth, BAND.chipHeight, BAND.chipRadius);
        ctx.fillStyle = state === LAP_STATE.NONE ? inks.zeroTick : inks[STATE_FIELD[state]];
        ctx.fillText(CHIP_LABELS[chip], left + (BAND.chipWidth >> 1), at[AT_CHIP_BASELINE]);
    }
    const pill = live.pill;
    if (pill === PILL.NONE) return;
    const radio = pill === PILL.RADIO;
    const deploying = pill === PILL.OT || pill === PILL.BOOST;
    ctx.fillStyle = radio ? inks.radioField : deploying ? inks.green : inks.greenField;
    roundedRect(ctx, at[AT_PILL_X], at[AT_BAND_Y], at[AT_PILL_WIDTH], at[AT_BAND_HEIGHT], BAND.pillRadius);
    const ink = radio ? inks.text : deploying ? inks.greenField : inks.green;
    ctx.fillStyle = ink;
    if (radio) {
        drawHeadset(ctx, at[AT_RADIO_GLYPH_X], at[AT_RADIO_GLYPH_Y]);
        ctx.textAlign = 'left';
        ctx.fillText(RADIO_LABEL, at[AT_RADIO_TEXT_X], at[AT_PILL_MIDLINE]);
        return;
    }
    ctx.fillText(pill === PILL.BOOST ? BOOST_LABEL : OT_LABEL, at[AT_PILL_CENTRE], at[AT_PILL_BASELINE]);
    // The charge: lit segments in the pill's ink; while armed the spent ones
    // show as empty slots, while deploying the bright field is the slot.
    for (let segment = 0; segment < OT_PILL_SEGMENTS; segment++) {
        if (segment >= live.charge) {
            if (deploying) break;
            ctx.fillStyle = inks.field;
        }
        ctx.fillRect(glyphs.segmentX[segment], at[AT_SEGMENT_Y], at[AT_SEGMENT_WIDTH], BAND.bar);
    }
}

/** A headset drawn as filled paths in a 26 px box: headband, two ear cups, a boom mic. */
function drawHeadset(ctx, x, y) {
    ctx.beginPath();
    ctx.moveTo(x + 2, y + 15);
    ctx.quadraticCurveTo(x + 2, y + 1, x + 13, y + 1);
    ctx.quadraticCurveTo(x + 24, y + 1, x + 24, y + 15);
    ctx.lineTo(x + 20, y + 15);
    ctx.quadraticCurveTo(x + 20, y + 5, x + 13, y + 5);
    ctx.quadraticCurveTo(x + 6, y + 5, x + 6, y + 15);
    ctx.closePath();
    ctx.fill();
    roundedRect(ctx, x, y + 12, 8, 12, 3);
    roundedRect(ctx, x + 18, y + 12, 8, 12, 3);
    ctx.beginPath();
    ctx.moveTo(x + 4, y + 21);
    ctx.lineTo(x + 14, y + 23);
    ctx.lineTo(x + 14, y + 26);
    ctx.lineTo(x + 4, y + 24);
    ctx.closePath();
    ctx.fill();
    roundedRect(ctx, x + 13, y + 21, 7, 5, 2);
}

/**
 * The launch rev bar across the band (spec L): 8-12k, the fill green inside
 * the 10.2-10.9k target window, white outside it (the driver cannot act on
 * the grid revs, so never red), the window framed in green.
 */
function drawRevBar(ctx, glyphs, inks, rpm50) {
    const at = glyphs.at;
    const left = at[AT_BAND_X];
    const top = at[AT_REV_Y];
    const height = BAND.revHeight;
    ctx.fillStyle = inks.field;
    roundedRect(ctx, left, top, at[AT_BAND_WIDTH], height, BAND.revRadius);
    const step = rpm50 - REV_FROM_STEP;
    const fill = glyphs.revFill[step <= 0 ? 0 : step >= REV_STEPS ? REV_STEPS : step];
    if (fill > 0) {
        const inWindow = rpm50 >= WINDOW_LOW_STEP && rpm50 <= WINDOW_HIGH_STEP;
        ctx.save();
        ctx.clip();
        ctx.fillStyle = inWindow ? inks.green : inks.text;
        ctx.fillRect(left, top, fill, height);
        ctx.restore();
    }
    // The frame is a filled ring (outer edge clockwise, inner anticlockwise), never a stroke.
    const frame = BAND.frame;
    const low = at[AT_WINDOW_LEFT];
    const high = at[AT_WINDOW_RIGHT];
    ctx.fillStyle = inks.green;
    ctx.beginPath();
    ctx.moveTo(low - frame, top - frame);
    ctx.lineTo(high + frame, top - frame);
    ctx.lineTo(high + frame, top + height + frame);
    ctx.lineTo(low - frame, top + height + frame);
    ctx.closePath();
    ctx.moveTo(low, top);
    ctx.lineTo(low, top + height);
    ctx.lineTo(high, top + height);
    ctx.lineTo(high, top);
    ctx.closePath();
    ctx.fill();
}

/** The RPM page in the speed field: rpm / 50 as five digits in fixed cells. */
function drawRpm(ctx, glyphs, inks, rpm50) {
    ctx.font = glyphs.layout.rpmFont;
    ctx.textAlign = 'center';
    ctx.fillStyle = inks.text;
    const digits = rpm50 * RPM_POWERS.length;
    const baseline = glyphs.at[AT_SPEED_BASELINE];
    for (let place = RPM_PLACES[rpm50] - 1; place >= 0; place--) {
        ctx.fillText(DIGITS[RPM_DIGITS[digits + place]], glyphs.rpm[place], baseline);
    }
}

/** The clutch in the SOC row: filled from the left, the bite point marked in amber. */
function drawClutch(ctx, glyphs, inks, clutch) {
    const at = glyphs.at;
    const left = at[AT_SOC_X];
    const top = at[AT_SOC_Y];
    const height = at[AT_SOC_HEIGHT];
    ctx.fillStyle = inks.field;
    ctx.fillRect(left, top, at[AT_SOC_WIDTH], height);
    const fill = glyphs.clutchFill[clutch];
    if (fill > 0) {
        ctx.fillStyle = inks.soc;
        ctx.fillRect(left, top, fill, height);
    }
    ctx.fillStyle = inks.caution;
    ctx.fillRect(at[AT_BITE_X], top, BITE_WIDTH, height);
}

function luminance([red, green, blue]) {
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/**
 * The sRGB ink that shows on a tone-mapped screen what `hex` shows on the
 * untonemapped direct path, both under the veil. At the nominal backlight
 * (gain x exposure = BACKLIGHT.target) three r180's Neutral toe maps the
 * smallest exposed channel x to 6.25 x^2 and lowers the others by the same
 * offset, x - 6.25 x^2. Only inks whose darkest channel stays in the toe can
 * be inverted this way, so anything brighter throws at module load.
 *
 * @param {string} hex '#rrggbb'
 * @returns {string} '#rrggbb'
 */
function toeCompensated(hex) {
    const veil = VEIL.level * VEIL.alpha;
    const shown = [1, 3, 5].map(offset => srgbToLinear(
        (parseInt(hex.slice(offset, offset + 2), 16) * (1 - VEIL.alpha) + veil) / 255));
    const floor = Math.min(...shown);
    if (!(floor < 0.04)) throw new Error(`Ink ${hex} is outside Neutral's toe`);
    const exposedFloor = Math.sqrt(floor / 6.25);
    return `#${shown.map(value => {
        const radiance = (value - floor + exposedFloor) / BACKLIGHT.target;
        const level = (linearToSrgb(radiance) * 255 - veil) / (1 - VEIL.alpha);
        return Math.round(Math.min(Math.max(level, 0), 255)).toString(16).padStart(2, '0');
    }).join('')}`;
}

function srgbToLinear(value) {
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(value) {
    return value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
}
