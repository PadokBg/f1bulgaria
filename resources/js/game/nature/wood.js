/**
 * The pack `wood` of the real nature (spruce, beech, ash, birch; fern, bracken, heather):
 * what grows on each of its circuits, how high, on which ground, under which sky.
 *
 * Loaded with the nature's own chunk (realNature.js), never by a session that
 * draws today's wood. Names are kinds, trees and grounds of the pack's
 * plants.json; colours are linear multipliers or linear albedo; metres.
 */
/** Where Spa's wood closes: here on every tier. */
const SPA_CLOSED = [{ at: [1180, 1480], side: 'left', from: 61, fill: 6 }, { at: [2250, 2520], side: 'right', from: 61, fill: 6 }];

export default {
    /**
     * Late August: the trial, to the last number. It says itself what the other lines leave to their shares: who takes
     * which ground (`odds`, `low.grow`, `under.mix`), and trees keep the proportions of today's (`by`).
     */
    spa: {
        pack: 'wood',
        trees: [
            { kind: 'beech', with: ['ash'], share: 18, odds: [0.05, 0.75, 0.2], by: 0.84 / 20.7, height: [18.5, 25.8], tint: [1.08, 0.94, 0.86], stand: 85, edge: 0.2 },
            { kind: 'birch', share: 8, odds: [0.045, 0, 0.195], by: 0.66 / 14.3, height: [14.5, 20.3], tint: [1.08, 0.94, 0.86], edge: 0.13 },
            // At the wood's edge spruces keep their skirts, inside it they are bare below.
            { kind: 'spruce', share: 73, by: 1 / 22, height: [22, 30.7], tint: [1.15, 1.12, 1.05], skirt: { share: 0.55, trees: [0, 2], first: 0.6 } },
            { kind: 'snag', share: 1, odds: [0.012], top: true, by: 0.62 / 17, height: [13.6, 19], tint: [1.08, 0.94, 0.86] },
        ],
        stood: [22, 26.3, 30.7],
        keepHeight: 0,
        fill: [5, 4],
        thick: SPA_CLOSED,
        // Half of the new trees are missing there, and single spruces passed the white sky at four more places.
        tier: {
            medium: {
                thick: [
                    SPA_CLOSED[0],
                    // The first that fits a tree has it: this one before the stretch it lies over.
                    { at: [2170, 2620], side: 'both', from: 61, fill: 8, tall: 0.7 },
                    SPA_CLOSED[1],
                    { at: [2862, 3060], side: 'left', from: 61, fill: 8, tall: 0.7 },
                    { at: [4290, 4460], side: 'left', from: 61, fill: 8, tall: 0.7 },
                    { at: [4530, 4760], side: 'right', from: 61, fill: 6 },
                ],
            },
        },
        // The bank between the fast left and the road under it: bare, it filled half a television picture.
        slopes: [{ at: [2636, 2872], side: 'right', from: 33, to: 60, keep: 50, clump: 13, kinds: [['spruce', 0.72], ['beech', 1.25]] }],
        banks: { kind: 'beech', share: 0.5 },
        // One broad crown in three has begun to turn, one in ten is rust; the turned ones wear the tint alone.
        turning: { share: 0.34, strong: [0.16, 0.1], tints: [[1.28, 0.98, 0.72], [1.6, 0.95, 0.48], [1.9, 0.7, 0.35]], whole: true },
        low: {
            density: 1,
            plants: [
                { name: 'straw', share: 35, tall: 1.2, tone: [1.05, 0.9, 0.62] },
                { name: 'turf', share: 25, tall: 1.2, tone: [1.45, 1.18, 0.9] },
                { name: 'reed', share: 20, tall: 1.2, tone: [1.25, 1.02, 0.82] },
                { name: 'fern', share: 6, tall: 1.2, tone: [1.25, 1.15, 0.9] },
                { name: 'bracken', share: 6, tall: 1.2, tone: [1.35, 1.05, 0.8] },
                { name: 'heather', share: 3, tall: 1.2, tone: [0.6, 0.6, 0.52] },
                { name: 'scrub', share: 2, tall: 1.2, tone: [0.62, 0.6, 0.5] },
                { name: 'bush', share: 2, tall: 1.2, tone: [0.98, 0.84, 0.72] },
                { name: 'nettle', share: 1, tall: 1.2, tone: [1, 0.95, 0.9] },
            ],
            /** Dark scrub is the bush's shape in another tone. */
            shapes: { scrub: 'bush' },
            grow: {
                open: [{ name: 'straw', to: 0.5, size: [1.05, 1.5] }, { name: 'turf', to: 0.62, size: [1.05, 1.5] }, { name: 'reed', to: 1, size: [1.05, 1.5] }],
                rim: [{ name: 'straw', to: 0.6, size: 0.7 }, { name: 'turf', to: 1, size: 0.7 }],
                steep: [{ name: 'scrub', to: 0.2, size: 1.3 }, { name: 'leafy', to: 0.32, size: 1.3 }, { name: 'young', to: 0.42, size: 1.3 }, { name: 'bracken', to: 0.55, size: 1.3 }],
                dark: { least: 0.1, most: 0.8, plants: [{ name: 'heather', to: 0.55, size: [0.95, 1.35] }, { name: 'scrub', to: 1, size: [0.95 * 0.62, 1.35 * 0.62] }] },
                damp: [{ name: 'bracken', to: 0.5, size: 0.95 }, { name: 'fern', to: 2, size: 0.95 }],
                single: [{ name: 'bush', over: 0.965, size: 0.8 }, { name: 'nettle', over: 0.94, size: 1.5 }],
                house: [{ name: 'scrub', to: 0.3, size: 0.8 }, { name: 'bush', to: 0.42, size: 0.8 }, { name: 'nettle', to: 0.6, size: 1.2 }, { name: 'reed', to: 0.8, size: 1.2 }, { name: 'straw', to: 1, size: 1.2 }],
            },
        },
        bands: [
            { from: 2, to: 5, plants: 5, tall: 0.6, tone: 0.78 },
            { from: 5, to: 8, plants: 5, tall: 0.6, tone: 0.85 },
            { from: 8, to: 16, plants: 17, tall: 1.2, tone: 1 },
            { from: 16, to: 30, plants: 19, tall: 1.2, tone: 1 },
            { from: 30, to: 52, plants: 13, tall: 1.2, tone: 1 },
            { from: 52, to: 84, plants: 5, tall: 1.2, tone: 1 },
        ],
        under: {
            count: [7, 5],
            plants: [
                { name: 'young', share: 6, tall: 4.2, tone: [0.95, 0.95, 1] },
                { name: 'leafy', share: 5, tall: 4.2, tone: [1, 0.95, 0.9] },
                { name: 'bush', share: 11, tall: 2.2, tone: [0.98, 0.84, 0.72] },
                { name: 'fern', share: 20, tall: 1.4, tone: [1.25, 1.15, 0.9] },
                { name: 'bracken', share: 19, tall: 1.4, tone: [1.35, 1.05, 0.8] },
                { name: 'straw', share: 17, tall: 0.8, tone: [1.05, 0.9, 0.62] },
                { name: 'turf', share: 22, tall: 0.8, tone: [1.45, 1.18, 0.9] },
            ],
            mix: [
                { name: 'leafy', or: 'young', in: 'patch', to: 0.1, tall: 4.2, size: [1.1, 1.7], round: true },
                { name: 'bush', to: 0.2, tall: 2.2, size: 1.1 },
                { name: 'bracken', or: 'fern', in: 'damp', to: 0.55, tall: 1.4, size: 1.1 },
                { name: 'straw', to: 0.7, tall: 0.8, size: 1.2, round: true },
                { name: 'turf', to: 0.9, tall: 0.8, size: 1.2, round: true },
            ],
            stones: 0.05,
            logs: 0.05,
        },
        ground: {
            open: 'meadow',
            wood: 'forest-floor',
            bank: 'forest-floor',
            join: false,
            palette: {
                green: [0.12, 0.112, 0.055],
                straw: [0.225, 0.177, 0.102],
                rust: [0.165, 0.103, 0.062],
                needles: [0.078, 0.06, 0.038],
                moss: [0.062, 0.077, 0.03],
            },
        },
        verge: [[0.098, 0.099, 0.046], [0.198, 0.156, 0.086]],
        grassTint: 0xfdd6f0,
        terrain: { base: 0x465029, accent: 0x52572f },
        full: [0, 500, 1000, 2000, 3000, 6500],
        sheen: 0.2,
        look: {
            fog: { density: 1.15, height: 0.9, sunScatter: 0.15 },
            grade: {
                sat: 0.97,
                warm: [1, 1, 1.005],
                lift: [0, 0.001, 0.003],
                splitHigh: [0, 0, 0],
                contrast: 1.04,
                vignette: 0.2,
                aberration: 0.0015,
                fineBlur: true,
            },
            backdrop: { type: 'mountains', colour: 0x55765a, crest: 0x6d8a70, height: 140, distance: 1300, mist: 26 },
        },
        mist: [0.52, 70, 220],
        keyShift: 0.35,
        sky: { mood: 'ceiling' },
        light: [0.25, 0.5, 0.6, 0.25],
        stem: 1.45,
        road: [1.75, 1.64, 1.5],
        kerb: 0.8,
        near: { g: [150, 122, 60, 92, 78, 38], paint: [[0.165, 0.135, 0.075], [0.15, 0.122, 0.068]] },
        sink: [[460, 875, 9]],
    },

    /** End of June. */
    red_bull_ring: {
        pack: 'wood',
        trees: [
            { kind: 'spruce', share: 74, height: [18, 30], tint: [1.8, 1.8, 1.74], stand: 85 },
            { kind: 'spruce-b', share: 10, height: [18, 26], tint: [1.875, 1.95, 1.2], stand: 60, edge: 0.1 },
            { kind: 'birch', share: 7, height: [12, 18], tint: [1.92, 2.13, 1.575], edge: 0.1, from: 88 },
            { kind: 'ash', share: 5, height: [12, 18], tint: [1.92, 2.13, 1.575], from: 88 },
            { kind: 'beech', share: 4, height: [16, 22], tint: [1.92, 2.13, 1.575], stand: 60 },
        ],
        stood: [22, 26.4, 30.7],
        fill: [5, 2],
        thick: [{ at: [2480, 3150], side: 'right', from: 61, fill: 8 }],
        low: {
            density: 0.7,
            light: 0.85,
            plants: [
                { name: 'turf', share: 60, tall: 0.45, tone: [1.34, 1.86, 1.08] },
                { name: 'straw', share: 22, tall: 0.8, tone: [0.62, 0.86, 0.46] },
                { name: 'fern', share: 8, tall: 0.8, tone: [1.25, 1.15, 0.9] },
                { name: 'bush', share: 6, tall: 1.2, tone: [1.1, 0.98, 0.8] },
                { name: 'nettle', share: 4, tall: 0.8, tone: [1, 0.95, 0.9] },
            ],
        },
        under: {
            count: [7, 5],
            plants: [
                { name: 'young', share: 11, tall: 4.2, from: 60, tone: [0.95, 0.95, 1] },
                { name: 'leafy', share: 5, tall: 3.5, from: 60, tone: [1, 0.95, 0.9] },
                { name: 'fern', share: 33, tall: 1.2, tone: [1.25, 1.15, 0.9] },
                { name: 'bush', share: 9, tall: 2, from: 60, tone: [1.1, 0.98, 0.8] },
                { name: 'turf', share: 42, tall: 0.6, tone: [1.34, 1.86, 1.08] },
            ],
            stones: 0.05,
            logs: 0.05,
        },
        ground: {
            open: 'park-grass',
            wood: 'forest-floor',
            bank: 'park-grass',
            palette: {
                green: [0.102, 0.163, 0.052],
                straw: [0.135, 0.18, 0.066],
                rust: [0.116, 0.116, 0.05],
                needles: [0.08, 0.062, 0.042],
                moss: [0.062, 0.086, 0.034],
            },
        },
        grassTint: 0xd4f2e3,
        terrain: { base: 0x4d5f2f, accent: 0x586435 },
        full: [0, 1000, 2500],
        leaf: [0.68, 0.667, 0.68],
        light: [0.66, 0.84, 0.5, 0.35],
        near: { g: [81, 119, 40, 55, 80, 27] },
        sheen: 0.2,
        look: {
            fog: { density: 0.85, height: 0.5, sunScatter: 0.3 },
            grade: { sat: 0.95, warm: [1, 1, 1.02], lift: [0, 0.0015, 0.004], splitHigh: [0, 0, 0], contrast: 1, vignette: 0.16, aberration: 0.0015, fineBlur: true },
        },
        mist: [0.3, 60, 320],
        keyShift: 0.1,
        sky: {
            mood: 'cumulus',
            cover: 0.42,
            base: 1500,
            thick: 1500,
            drift: 6,
            haze: 4500,
            rise: 2.4,
            under: 0.75,
            sun: [1.4, 1.28, 1.1],
            horizon: [0.66, 0.76, 0.9],
            zenith: [0.1, 0.27, 0.68],
            streaks: [0.25, 42000, 7000, 1.1],
            seedShift: 0.9,
        },
    },
};
