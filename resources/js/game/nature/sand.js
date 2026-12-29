/**
 * The pack `sand` of the real nature (date palm, ghaf, acacia, tamarisk, Austrian pine, sea buckthorn; marram, desert bushes):
 * what grows on each of its circuits, how high, on which ground, under which sky.
 *
 * Loaded with the nature's own chunk (realNature.js), never by a session that
 * draws today's wood. Names are kinds, trees and grounds of the pack's
 * plants.json; colours are linear multipliers or linear albedo; metres.
 */
export default {
    /** Late August. */
    zandvoort: {
        pack: 'sand',
        trees: [
            { kind: 'buckthorn', share: 70, height: [1.3, 2.3], tint: [1.72, 1.74, 1.26], stand: 40 },
            { kind: 'buckthorn', share: 24, height: [2, 3.2], tint: [1.38, 1.44, 1.03], from: 88 },
            { kind: 'austrian-pine', share: 6, height: [4.5, 8], tint: [1.35, 1.32, 1.2], stand: 70, from: 95 },
        ],
        stood: [1.3, 1.7, 2.1],
        fill: [3, 3],
        plant: { from: 95, count: 700, group: [11, 15] },
        low: {
            density: 1.5,
            plants: [
                { name: 'marram', share: 33, tall: 1, tone: [0.86, 0.82, 0.71] },
                { name: 'high', share: 33, tall: 1, tone: [0.86, 0.8, 0.67] },
                { name: 'turf', share: 17, tall: 0.3, tone: [0.99, 0.94, 0.5] },
                { name: 'saltbush', share: 3, tall: 0.6, tone: [0.9, 0.88, 0.8] },
                { name: 'buckthornlow', share: 14, tall: 1.2, tone: [1.16, 1.2, 0.8] },
            ],
        },
        under: {
            count: [5, 4],
            plants: [
                { name: 'marram', share: 55, tall: 0.8, tone: [0.95, 0.9, 0.78] },
                { name: 'buckthornlow', share: 25, tall: 1.2, tone: [0.95, 1, 0.68] },
                { name: 'turf', share: 20, tall: 0.4, tone: [0.99, 0.94, 0.5] },
            ],
            stones: 0,
            logs: 0,
        },
        ground: {
            verge: 'dune-grass',
            open: 'dune-grass',
            wood: 'dune-sand',
            bank: 'dune-grass',
            palette: {
                green: [0.134, 0.147, 0.071],
                straw: [0.264, 0.23, 0.138],
                rust: [0.409, 0.351, 0.255],
                needles: [0.368, 0.302, 0.185],
                moss: [0.122, 0.126, 0.057],
            },
        },
        verge: [[0.128, 0.146, 0.056], [0.235, 0.2, 0.105]],
        grassTint: 0xffe6ff,
        terrain: { base: 0x646643, accent: 0x75724f },
        rows: { dune: { ground: 'dune-grass' } },
        full: [0],
        clear: [
            { at: null, side: 'both', within: 30, tall: 0.8, why: 'the banked turns: nothing over the wall' },
        ],
        keyShift: 0.1,
        near: { g: [165, 154, 82, 116, 108, 56] },
        light: [0.82, 0.9, 0.7, 0.38],
        road: [1.15, 1.14, 1.12],
        sheen: 0.2,
        look: {
            fog: { density: 1.05, height: 0.5, sunScatter: 0.4 },
            grade: { sat: 1, warm: [1.02, 1, 1], lift: [0, 0.0015, 0.004], splitHigh: [0, 0, 0], contrast: 1, vignette: 0.16 },
        },
        mist: [0.12, 150, 700],
        sky: {
            mood: 'cumulus',
            cover: 0.54,
            base: 1000,
            thick: 1000,
            drift: 12,
            haze: 9000,
            under: 0.6,
            horizon: [0.7, 0.76, 0.84],
            zenith: [0.2, 0.37, 0.7],
            sun: [1.55, 1.43, 1.25],
            streaks: [0.15, 42000, 7000, 2.4],
            deck: [0.1, 24000, 3000],
            seedShift: 0.57,
        },
    },

    /** Spring, night. */
    bahrain: {
        pack: 'sand',
        trees: [
            { kind: 'date', share: 55, height: [7, 11], tint: [1.15, 1.12, 1], stand: 60 },
            { kind: 'ghaf', share: 15, height: [4, 7], tint: [1.1, 1.08, 1], from: 60 },
            { kind: 'acacia', share: 15, height: [4, 7], tint: [1.1, 1.08, 1], from: 60 },
            { kind: 'tamarisk', share: 15, height: [3, 5], tint: [1.1, 1.08, 1], from: 60 },
        ],
        plant: { from: 66, count: 110, group: [3, 10] },
        low: {
            density: 0.25,
            plants: [
                { name: 'desert', share: 55, tall: 0.6, tone: [0.95, 0.88, 0.78] },
                { name: 'saltbush', share: 30, tall: 0.4, tone: [0.9, 0.88, 0.8] },
                { name: 'stalks', share: 15, tall: 0.6, tone: [1.31, 1.25, 1.02] },
            ],
        },
        ground: {
            verge: 'desert-gravel',
            open: 'desert-gravel',
            wood: 'dune-sand',
            bank: 'desert-gravel',
            palette: {
                green: [0.43, 0.365, 0.245],
                straw: [0.54, 0.455, 0.315],
                rust: [0.5, 0.4, 0.27],
                needles: [0.434, 0.361, 0.254],
                moss: [0.262, 0.223, 0.138],
            },
        },
        verge: [[0.2, 0.165, 0.112], [0.27, 0.223, 0.152]],
        road: [0.8, 0.79, 0.77],
        keyShift: 0.22,
        grassTint: 0xdcc0d4,
        terrain: { base: 0x6c674d, accent: 0x7b745a },
        rows: {
            palm: { kind: 'date' },
            shrub: { plants: ['desert', 'saltbush'], pace: 3 },
            bed: { plants: ['desert', 'saltbush'], pace: 2.5 },
            grass: { plants: ['stalks', 'turf'], pace: 3 },
        },
        near: null,
        night: { tint: [1.5, 1.46, 1.36], trees: 0.32 },
        light: [0.75, 0.88, 0.5, 0.35],
        look: {
            fog: { density: 0.9, height: 0.3, sunScatter: 0 },
            grade: { sat: 1, warm: [0.96, 0.99, 1.06], lift: [0.001, 0.003, 0.007], splitHigh: [0, 0, 0], contrast: 1.02, vignette: 0.22 },
        },
    },

    /** End of November, night. */
    losail: {
        pack: 'sand',
        trees: [
            { kind: 'date', share: 40, height: [7, 10], tint: [1.15, 1.12, 1], stand: 60, from: 95 },
            { kind: 'acacia', share: 40, height: [4, 6], tint: [1.1, 1.08, 1], from: 95 },
            { kind: 'tamarisk', share: 20, height: [3, 5], from: 95 },
        ],
        plant: { from: 95, count: 120, group: [3, 11] },
        low: {
            density: 0.25,
            plants: [
                { name: 'desert', share: 60, tall: 0.6, tone: [0.95, 0.88, 0.78] },
                { name: 'saltbush', share: 30, tall: 0.4, tone: [0.9, 0.88, 0.8] },
                { name: 'stalks', share: 10, tall: 0.6, tone: [1.31, 1.25, 1.02] },
            ],
        },
        ground: {
            open: 'desert-gravel',
            wood: 'dune-sand',
            bank: 'desert-gravel',
            palette: {
                green: [0.4, 0.345, 0.232],
                straw: [0.54, 0.455, 0.315],
                rust: [0.48, 0.39, 0.265],
                needles: [0.434, 0.361, 0.254],
                moss: [0.262, 0.223, 0.138],
            },
        },
        verge: [[0.094, 0.122, 0.05], [0.13, 0.138, 0.064]],
        road: [0.8, 0.79, 0.77],
        keyShift: 0.22,
        grassTint: 0xd1c8d5,
        terrain: { base: 0x69664c, accent: 0x797259 },
        rows: {
            palm: { kind: 'date' },
            shrub: { plants: ['desert', 'saltbush'], pace: 3 },
            bed: { plants: ['desert', 'saltbush'], pace: 2.5 },
            grass: { plants: ['stalks', 'turf'], pace: 3 },
        },
        near: null,
        clear: [
            { at: null, side: 'both', within: 95, tall: 1.2, why: 'no tree nearer than this; at most 60 in all' },
        ],
        night: { tint: [1.5, 1.46, 1.36], trees: 0.32 },
        light: [0.75, 0.88, 0.5, 0.35],
        look: {
            fog: { density: 0.95, height: 0.3, sunScatter: 0 },
            grade: { sat: 1, warm: [0.96, 0.99, 1.06], lift: [0.001, 0.003, 0.007], splitHigh: [0, 0, 0], contrast: 1.02, vignette: 0.22 },
        },
    },
};
