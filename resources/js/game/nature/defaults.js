/**
 * What a circuit of the real nature has when its line (wood.js, broad.js,
 * palm.js, dry.js, sand.js) does not say otherwise. Numbers of the trial at
 * Spa (realNature.js, natureGround.js, side 9).
 */
export const NATURE_DEFAULTS = Object.freeze({
    /** Metres from the centreline up to which a tree keeps today's height within a tenth: the road's shade and the director's sight lines hang on it. */
    keepHeight: 88,
    /** Kinds that never turn, and go from blue to olive where leaves go from green to yellow. */
    evergreen: ['spruce', 'sugi', 'aleppo', 'stone-pine', 'austrian-pine', 'cypress', 'juniper', 'date', 'royal', 'coco', 'fan'],
    /** Who stands at a place that vegetation.js calls conifer, deciduous or shrub: nobody in particular, the shares decide. */
    old: {},
    /** Metres from the centreline: every branch up to `near`, a few to `far`, beyond it two pictures. */
    detail: { near: 66, far: 235 },
    /** Trees with the closed crown up to `closed` metres; `light`: how much of the sun comes through their leaves; `tone`: how light the leaves are. */
    beside: { closed: 45, light: 0.2, tone: 1 },
    /** Metres behind the wall up to which bushes are round clumps; beyond, two crossed cards. */
    round: 26,
    /** New trees round [a far one, a near one]; none of them nearer the road than fillFrom. */
    fill: [0, 0],
    fillFrom: 88,
    /** Stretches where the wood closes nearer to the road, so that no bright sky stands between single trees: { at: metres, side, from: metres from the centreline, fill: new trees round one, tall: the share of their height that its trees keep }. */
    thick: [],
    /** Slopes between two parts of the lap where young trees stand under the road above (realNature.js slopePlaces). */
    slopes: [],
    /** Outline of what the real city paints as water on the track file's land (cityKits.js SEAS), [x, z]: nothing grows there. */
    sea: null,
    /** Trees on steep banks, where the drawn wood stops: { kind, share } takes a share for one kind, null plants none. */
    banks: {},
    /** Stretches where nothing new may stand high, houses of the map under the bank they stand in. */
    clear: [],
    sink: [],
    /** Full flash windows, metres. */
    full: [],
    /** Places of scenery.js and nearGround.js that the pack plays: none. */
    rows: {},
    /** Strength of the verge's mowing stripes. */
    mown: 0.04,
    /** Share of the mirrored light that the dry verge keeps, 0..1 */
    sheen: 1,
    /** People from pictures (realPeople.js) in the crowds beside the road and in the stands. */
    people: { beside: true, stands: true },
    /** Inside of a crown, foot of a tree, light through the leaves, what is left of the sky's gloss. */
    light: [0.55, 0.78, 0.5, 0.35],
    /** Greatest share, from metre, growth in metres; a night circuit has none. */
    mist: [0, 0, 1],
    keyShift: 0,
    /** What the farthest trees and the land under them are multiplied with; left out: the light of the mountains behind them, by day and where there are any. */
    hills: null,
    /** Brightness of the stems against the wood behind them. */
    stem: 1,
    /** The light of kerbs and their run-off. */
    kerb: 1,
    /** Today's painted fields of nearGround.js: 0 = gone, 1 = as they are. */
    parcels: 0,
    /** The rule beside the road (nearGround.js) without its painted grass, scrub and thickets: real ones grow there. `g`, the painted tufts at the rail's foot (tip, foot, thousandths), left out: 0.92 and 0.62 of the verge's middle. */
    near: {
        l: [114, 105, 86, 100, 93, 76],
        b: 200,
        c: [],
        p: [],
        /** Lowest and highest of every painted body: under the ground. Where a slope lets one through it wears `paint` (top, foot), left out: the open land's own colour. */
        k: [-0.3, -0.3, 0],
    },
    /** Laid under the line's `look.grade`: photographed twigs against the sky need the finer speed blur and less colour at its edges (postfx.js). */
    grade: { aberration: 0.0015, fineBlur: true },
    /** Low plants: metres behind the wall, plants a 4 m row on one side at density 1, the highest that may stand there, how bright. */
    bands: [
        { from: 2, to: 5, plants: 5, tall: 0.6, tone: 0.78 },
        { from: 5, to: 8, plants: 5, tall: 0.6, tone: 0.85 },
        { from: 8, to: 16, plants: 14, tall: 1.2, tone: 1 },
        { from: 16, to: 30, plants: 16, tall: 1.2, tone: 1 },
        { from: 30, to: 52, plants: 13, tall: 1.2, tone: 1 },
        { from: 52, to: 84, plants: 8, tall: 1.2, tone: 1 },
    ],
    /** Beside a flash window that is full nothing taller than `tall` stands within `within` metres of the centreline, trees that stood there apart. */
    quiet: { tall: 1.2, within: 60, window: 500 },
});
