/**
 * What the cities are made of (realCity.js). A kit's families stand in the
 * order of its pictures: metres of a bay, of a floor and the least of a ground
 * floor; the cornice (where its picture leaves the roof behind it, metres of
 * the whole picture); how many floors a house of this kind has; how often it
 * stands; its plasters; the share of lit windows and whether whole floors
 * light up as one; its roof; a ledge that stands out (metres out, metres under
 * the eaves); `run`: how often a balcony runs along a floor (1: every floor).
 * `light`: the air (its greatest share, where it begins, how fast it grows, metres), how much brighter paving is than the soil that lay there, shade at the foot of a wall, how much the glass mirrors, how much sunlight
 * the street throws back at the shaded side, the
 * brightness neighbours meet at beside the road, and by night rooms, shops and
 * the street's glow on the walls.
 */
const FIRST = {
    monaco: {
        trim: 'f1ecdf',
        cafes: true,
        light: { air: [0.18, 200, 900], land: 1.7, foot: 0.7, mirror: 0.12, bounce: 0.32, mean: 0.74, rooms: 0, shops: 0, glow: [0, 0, 0] },
        families: [
            { name: 'belle-cream', bay: 3.6, floor: 3.4, ground: 3.7, cornice: [0.18, 1.9], floors: [3, 8], share: 0.3, lit: 0.3, roof: 'flat', ledge: 0.5, ledgeAt: 0.95, tints: ['f6e2a8', 'fbf1d6', 'f3bfa0', 'f7ead0', 'f1cdb8', 'f3d695'] },
            { name: 'riviera-green', bay: 3.3, floor: 3.05, ground: 3.4, cornice: [0.76, 1.4], floors: [1, 6], share: 0.17, lit: 0.3, roof: 'tile', ledge: 0.3, ledgeAt: 0.02, tints: ['eab79a', 'f3d3b4', 'e9c98f', 'f0c3ab'] },
            { name: 'tower-bands', bay: 3.8, floor: 3, ground: 3.6, cornice: [0.56, 1.5], floors: [8, 40], share: 0.5, lit: 0.3, roof: 'flat', ledge: 0, ledgeAt: 0, run: 1, tints: ['fdfaf2', 'f6f1e4'] },
            { name: 'block-loggia', bay: 3.5, floor: 2.95, ground: 3.5, cornice: [0.46, 1.3], floors: [4, 16], share: 0.13, lit: 0.3, roof: 'flat', ledge: 0.15, ledgeAt: 0.02, tints: ['f3e6cb', 'efe0cc', 'f6efe0'] },
            { name: 'grand-hotel', bay: 4, floor: 3.6, ground: 4, cornice: [0.18, 2.1], floors: [3, 6], share: 0.1, lit: 0.3, roof: 'flat', ledge: 0.6, ledgeAt: 1.05, tints: ['fdf7ea', 'f8ecd2'] },
            { name: 'residence', bay: 4, floor: 3.3, ground: 3.8, cornice: [0.54, 1.3], floors: [4, 14], share: 0.12, lit: 0.3, roof: 'flat', ledge: 0.12, ledgeAt: 0.02, tints: ['fbf6ea'] },
            { name: 'riviera-blue', bay: 3.5, floor: 3.05, ground: 3.4, cornice: [0.76, 1.4], floors: [1, 6], share: 0.16, lit: 0.3, roof: 'tile', ledge: 0.3, ledgeAt: 0.02, tints: ['f2d58f', 'f6e3b0', 'eec7a0', 'f8efdc'] },
            { name: 'stone-podium', bay: 4, floor: 3.2, ground: 3.5, cornice: [0.16, 1.2], floors: [-9, 0], share: 0.4, lit: 0.15, roof: 'flat', ledge: 0, ledgeAt: 0, tints: ['f4ecd8'] },
        ],
    },
    marina: {
        trim: 'e9e6dd',
        light: { air: [0.16, 120, 500], land: 1.15, foot: 0.8, mirror: 0.07, bounce: 0, mean: 0.5, rooms: 1.1, shops: 1.9, glow: [0.26, 0.21, 0.16] },
        families: [
            { name: 'curtain-dark', bay: 3.8, floor: 3.9, ground: 4.6, cornice: [0.06, 1.8], floors: [5, 60], share: 0.24, lit: 0.42, office: true, roof: 'flat', ledge: 0, ledgeAt: 0, tints: ['ffffff'] },
            { name: 'stone-ribs', bay: 5.4, floor: 3.6, ground: 4.6, cornice: [0.1, 1.8], floors: [5, 40], share: 0.14, lit: 0.4, office: true, roof: 'flat', ledge: 0.2, ledgeAt: 0.02, tints: ['efe4cc', 'e9e6de', 'd9cdb8'] },
            { name: 'office-grid', bay: 3.6, floor: 3.6, ground: 4.4, cornice: [0.1, 1.8], floors: [4, 40], share: 0.18, lit: 0.4, office: true, roof: 'flat', ledge: 0.15, ledgeAt: 0.02, tints: ['ffffff'] },
            { name: 'hotel-garden', bay: 4, floor: 3.2, ground: 4.6, cornice: [0.45, 1.6], floors: [4, 26], share: 0.2, lit: 0.45, roof: 'flat', ledge: 0.12, ledgeAt: 0.02, tints: ['f4f1ea', 'e9e2d2'] },
            { name: 'glass-shelves', bay: 4.5, floor: 4.2, ground: 4.8, cornice: [0.12, 2], floors: [6, 60], share: 0.18, lit: 0.6, office: true, roof: 'flat', ledge: 0, ledgeAt: 0, tints: ['ffffff'] },
            { name: 'colonial-arcade', bay: 3.8, floor: 4.4, ground: 4.6, cornice: [0.2, 2], floors: [0, 4], share: 0.3, lit: 0.6, roof: 'flat', ledge: 0.5, ledgeAt: 1.2, tints: ['fdfbf5', 'f7f1e2'] },
            { name: 'shophouse', bay: 3.8, floor: 3.6, ground: 3.8, cornice: [0.24, 1.8], floors: [0, 3], share: 0.3, lit: 0.4, roof: 'flat', ledge: 0.3, ledgeAt: 0.5, tints: ['9fc9bd', 'f0c9a0', 'a9c3dd', 'f2dc9c', 'dcb8a8'] },
            { name: 'podium-green', bay: 4, floor: 3.2, ground: 4.6, cornice: [0.36, 1.4], floors: [-9, 5], share: 0.22, lit: 0.5, roof: 'flat', ledge: 0.15, ledgeAt: 0.02, tints: ['f0ece4'] },
        ],
    },
    baku: {
        trim: 'ecdfc2',
        light: { air: [0.24, 160, 700], land: 1.2, foot: 0.7, mirror: 0.11, bounce: 0.32, mean: 0.68, rooms: 0, shops: 0, glow: [0, 0, 0] },
        families: [
            { name: 'empire-stone', bay: 4, floor: 3.6, ground: 4.2, cornice: [0.12, 2.4], floors: [2, 9], share: 0.32, lit: 0.3, roof: 'flat', ledge: 0.65, ledgeAt: 1.1, tints: ['ecd9ae', 'e6cf9f', 'f0ece2', 'e8cfc0', 'd9d8d2'] },
            { name: 'oil-palace', bay: 3.8, floor: 3.9, ground: 4.2, cornice: [0.28, 2], floors: [1, 5], share: 0.2, lit: 0.3, roof: 'flat', ledge: 0.45, ledgeAt: 0.95, tints: ['ead3a2', 'f1ebdf', 'e3c893', 'e6c9b8', 'dcdad3'] },
            { name: 'wood-balcony', bay: 3.5, floor: 3.1, ground: 3.4, cornice: [0.88, 1.3], floors: [1, 4], share: 0.13, lit: 0.3, roof: 'tile', ledge: 0.4, ledgeAt: 0.02, tints: ['e3cb9b', 'ecd9b0', 'dcc08c'] },
            { name: 'soviet-loggia', bay: 3.6, floor: 2.9, ground: 3.2, cornice: [0.72, 1.2], floors: [3, 12], share: 0.16, lit: 0.3, roof: 'flat', ledge: 0.25, ledgeAt: 0.02, tints: ['e6d3a8', 'dcc79b', 'ebdcb8'] },
            { name: 'sun-screen', bay: 3.6, floor: 3, ground: 3.3, cornice: [0.5, 1.2], floors: [3, 12], share: 0.1, lit: 0.3, roof: 'flat', ledge: 0.2, ledgeAt: 0.02, tints: ['e6dcc4', 'e9d3ae', 'd8d2c4'] },
            { name: 'new-stone', bay: 4, floor: 3.4, ground: 4, cornice: [0.16, 2], floors: [8, 24], share: 0.45, lit: 0.3, roof: 'flat', ledge: 0.5, ledgeAt: 1, tints: ['ecdcb8', 'f1ece2', 'e2cda0', 'dad7cf'] },
            { name: 'glass-blue', bay: 4.5, floor: 3.8, ground: 4.6, cornice: [0.14, 2], floors: [12, 60], share: 0.25, lit: 0.45, office: true, roof: 'flat', ledge: 0, ledgeAt: 0, tints: ['ffffff'] },
            { name: 'fortress', bay: 4, floor: 3.2, ground: 3.6, cornice: [0.05, 1.6], floors: [-9, 1], share: 0.5, lit: 0.3, roof: 'flat', ledge: 0, ledgeAt: 0, tints: ['dfc594', 'e4cfa4'] },
        ],
    },
};

/** A front of one of the first three cities under another sky: its picture is in the new kit's file again, its place there is its place in this list. */
const front = (city, name, floors, share, more) => ({ ...FIRST[city].families.find((family) => family.name === name), floors, share, ...more });

/**
 * `neon`, by night: how many towers wear a line of light round the top and in
 * which colours, whether a second one runs over the shops, how many shops have
 * a sign. The lines run along the road, so nothing of them comes and goes.
 */
const CITIES = {
    ...FIRST,
    // The Strip: hotels of bronze glass, white slabs with balconies round every floor, plaster that plays Paris and Rome.
    vegas: {
        trim: 'efe6d6',
        neon: { crowns: 0.95, from: 24, signs: 0.75, over: 0.7, colours: ['ff4fc3', '4fd8ff', 'ffc857', 'ffffff', 'a06bff', 'ff7a4a'] },
        light: { air: [0.14, 140, 600], land: 1.2, foot: 0.8, mirror: 0.07, bounce: 0, mean: 0.5, rooms: 1.1, shops: 2, glow: [0.3, 0.21, 0.19] },
        families: [
            front('marina', 'curtain-dark', [9, 60], 0.16, { office: false, lit: 0.5 }),
            front('marina', 'hotel-garden', [4, 40], 0.24, { lit: 0.5, tints: ['f6efe0', 'f3dfc2', 'eed3b4'] }),
            front('marina', 'glass-shelves', [9, 60], 0.2, { lit: 0.5 }),
            front('marina', 'stone-ribs', [6, 40], 0.14, { office: false, lit: 0.5, tints: ['e8c98a', 'efe4cc', 'd8a878'] }),
            front('monaco', 'grand-hotel', [2, 12], 0.24, { lit: 0.55, tints: ['f7e6c4', 'f3d3b0', 'f1dfd0'] }),
            front('baku', 'new-stone', [3, 26], 0.18, { lit: 0.5, tints: ['e9cf9f', 'e2b98c', 'f1e6d2'] }),
            front('monaco', 'tower-bands', [6, 40], 0.1, { run: 0, lit: 0.5, tints: ['fdf6e8', 'f0dcc4'] }),
            front('marina', 'podium-green', [-9, 5], 0.22, { lit: 0.6, tints: ['e6d2b2', 'efe6d8'] }),
        ],
    },
    // The corniche: white villas and hotels, sun screens, the carved wooden bays of the old town.
    jeddah: {
        trim: 'f6f1e6',
        neon: { crowns: 0.5, from: 30, signs: 0.4, over: 0, colours: ['ffe0b0', 'ffffff', '9fe8d0', 'bfe4ff'] },
        light: { air: [0.16, 140, 600], land: 1.15, foot: 0.8, mirror: 0.07, bounce: 0, mean: 0.56, rooms: 1.1, shops: 1.7, glow: [0.34, 0.27, 0.19] },
        families: [
            front('marina', 'hotel-garden', [4, 26], 0.22, { tints: ['faf6ec', 'f4ecda'] }),
            front('marina', 'colonial-arcade', [-9, 5], 0.24, { lit: 0.5, tints: ['fdfbf5', 'f7eedb', 'f3e2c4'] }),
            front('baku', 'sun-screen', [-9, 14], 0.24, { lit: 0.45, tints: ['f8f3e8', 'efe2c8'] }),
            front('monaco', 'residence', [2, 14], 0.22, { lit: 0.45, tints: ['fdf9f0'] }),
            front('baku', 'oil-palace', [1, 6], 0.18, { lit: 0.45, tints: ['f7ecd6', 'f2dfbd'] }),
            front('marina', 'glass-shelves', [9, 60], 0.3, {}),
            front('monaco', 'tower-bands', [7, 40], 0.3, { lit: 0.4 }),
            front('baku', 'wood-balcony', [1, 5], 0.16, { lit: 0.45, tints: ['f6efe0', 'f1e4cc'] }),
        ],
    },
    // Low blocks in sherbet colours, white flats with balconies, breeze-block screens.
    miami: {
        trim: 'fbf8f0',
        // The stadium's car parks: free land all round, and the television looks down on it.
        yards: { pace: 2.2, kinds: ['cars', 'cars', 'cars', 'cars', 'containers'] },
        light: { air: [0.2, 200, 900], land: 0.85, foot: 0.7, mirror: 0.12, bounce: 0.32, mean: 0.76, rooms: 0, shops: 0, glow: [0, 0, 0] },
        families: [
            front('monaco', 'tower-bands', [4, 40], 0.3, { tints: ['ece6da', 'eed9c8', 'd9e6e2'] }),
            front('monaco', 'residence', [2, 24], 0.24, { tints: ['ebe5d8', 'edcfbf', 'd2e3df'] }),
            front('baku', 'sun-screen', [-9, 8], 0.3, { tints: ['efc4b0', 'c2ddd4', 'eed9a4', 'e6c2cc', 'ece6da'] }),
            front('marina', 'hotel-garden', [4, 30], 0.2, { tints: ['ece7dc', 'e4dfd2'] }),
            front('monaco', 'riviera-blue', [0, 4], 0.26, { tints: ['fbe2b8', 'fbd5c4', 'f7f0dc', 'd8ebe6'] }),
            front('baku', 'soviet-loggia', [2, 6], 0.16, { tints: ['fbe6cf', 'e2efe6', 'fdf3dc'] }),
            // Dark beside all this white: under a television camera the two beat. Melbourne has it.
            front('marina', 'office-grid', [3, 30], 0, {}),
            front('marina', 'colonial-arcade', [-9, 3], 0.16, { tints: ['fdf6ea', 'fbe0d2'] }),
        ],
    },
};

/** The fronts of one city under other names: `as` says which of them stand, everything else has a share of none. */
const again = (pictures, light, as) => ({
    ...CITIES[pictures],
    pictures,
    neon: undefined,
    cafes: false,
    light: { ...CITIES[pictures].light, ...light },
    families: CITIES[pictures].families.map((family) => ({ ...family, share: 0, ...as[family.name] })),
});

/**
 * Circuits in the country (circuits.js `realCity.land: false`): the map's
 * houses with fronts, on the land as it is. Their pictures are those of the
 * six cities, nothing new is downloaded but what a city circuit loads too.
 */
export const KITS = Object.freeze({
    ...CITIES,
    // Emilia, Lombardy: plaster in ochre and rose, shutters, tiles.
    italy: again('monaco', { mean: 0.6 }, {
        'belle-cream': { floors: [3, 9], share: 0.2, tints: ['f0d9a6', 'eecfa8', 'e8bfa0', 'f3e6cc'] },
        'riviera-green': { floors: [-9, 5], share: 0.4, tints: ['e6b48c', 'efd2a4', 'e9c48c', 'f1e0c2'] },
        'riviera-blue': { floors: [-9, 5], share: 0.25, tints: ['f0d7a2', 'e9c9a4', 'f4ead6'] },
        'block-loggia': { floors: [4, 16], share: 0.3, tints: ['efdcc0', 'e6d0b4', 'f2e8d6'] },
    }),
    // The hills of Mogyoród: cream and grey plaster under tiles.
    pannonia: again('monaco', { mean: 0.6 }, {
        'riviera-green': { floors: [-9, 5], share: 0.3, tints: ['ece4d2', 'e4dac6', 'dfdcd2'] },
        'riviera-blue': { floors: [-9, 5], share: 0.35, tints: ['f0ead9', 'e6decb', 'dcdad0'] },
        'block-loggia': { floors: [3, 16], share: 0.3, tints: ['e6e0d2', 'dcd8cc'] },
    }),
    // The Ardennes: white and grey plaster, some stone, roofs as dark as slate.
    ardennes: { ...again('monaco', { mean: 0.6 }, {
        'riviera-green': { floors: [-9, 5], share: 0.3, tints: ['ece6da', 'dfd8ca', 'd8cdb8'] },
        'riviera-blue': { floors: [-9, 5], share: 0.4, tints: ['efeae0', 'e2dccf', 'd9d4ca'] },
        'stone-podium': { floors: [-9, 2], share: 0.15 },
        'block-loggia': { floors: [4, 16], share: 0.2, tints: ['e6dfd2', 'ddd6ca'] },
    }), tiles: '5c6470' },
    // São Paulo and Mexico City: concrete blocks with loggias, screens, laundry, colour.
    // The thick air of both cities: what stands far out goes over into the sky, so that a camera that pans over it sees no steps.
    latin: again('baku', { mean: 0.6, land: 1, air: [0.65, 150, 300] }, {
        'soviet-loggia': { floors: [3, 14], share: 0.4, tints: ['e9dcc4', 'd9cdb8', 'eccfa8', 'd6dcd8'] },
        'sun-screen': { floors: [-9, 14], share: 0.4, tints: ['e6b98a', 'dfe2d6', 'e8a98a', 'f0e4c8', 'b9d0cf'] },
        'new-stone': { floors: [6, 30], share: 0.2, tints: ['e6ded0', 'dcd2c0'] },
        'glass-blue': { floors: [12, 60], share: 0.15 },
    }),
    // Silverstone: brick and grey sheet, offices of the teams.
    midlands: again('baku', { mean: 0.55, land: 1 }, {
        'soviet-loggia': { floors: [2, 14], share: 0.35, tints: ['c49a84', 'b98c78', 'd6d3cc'] },
        'sun-screen': { floors: [-9, 8], share: 0.45, tints: ['d4d6d6', 'c8a08c', 'c9cdd0', 'dedcd4'] },
        'new-stone': { floors: [4, 24], share: 0.2, tints: ['dad8d0', 'c9a592'] },
        'glass-blue': { floors: [3, 60], share: 0.2 },
    }),
    // Suzuka: hotels and halls in white and pale grey.
    mie: again('baku', { mean: 0.66, land: 1 }, {
        'soviet-loggia': { floors: [2, 14], share: 0.45, tints: ['eceae4', 'dfe2e2', 'e8dfd0'] },
        'sun-screen': { floors: [-9, 14], share: 0.45, tints: ['e6e7e4', 'd8dcde', 'eae2d4'] },
        'new-stone': { floors: [6, 24], share: 0.1, tints: ['e4e2dc'] },
    }),
    // Shanghai's plain: white and grey slabs of flats, villas of the paddock on their water, offices.
    delta: again('miami', { mean: 0.6, air: [0.65, 200, 350] }, {
        'tower-bands': { floors: [7, 40], share: 0.34, tints: ['e6e4de', 'd9dcdc', 'e4d6c8'] },
        residence: { floors: [3, 40], share: 0.34, tints: ['e2dfd6', 'dccabb', 'd5dada'] },
        'soviet-loggia': { floors: [2, 7], share: 0.3, tints: ['dfddd6', 'e2d3c2'] },
        'office-grid': { floors: [-9, 20], share: 0.12 },
        'hotel-garden': { floors: [-9, 6], share: 0.4, tints: ['e4e4df', 'd8dcda'] },
    }),
    // Melbourne: white flats and pavilions by the lake.
    bayside: again('miami', { mean: 0.68 }, {
        'tower-bands': { floors: [6, 40], share: 0.3, tints: ['f4f1ea', 'e8e2d6'] },
        residence: { floors: [2, 24], share: 0.35, tints: ['f4efe4', 'e6ddcc'] },
        'office-grid': { floors: [3, 30], share: 0.05 },
        'colonial-arcade': { floors: [-9, 3], share: 0.4, tints: ['f2ece0', 'e9dcc6', 'dcd6cc'] },
    }),
    // The Gulf by night: white houses, screens, a hotel's shelves of glass.
    gulf: again('jeddah', { mean: 0.5 }, {
        'hotel-garden': { floors: [4, 30], share: 0.25 },
        'colonial-arcade': { floors: [-9, 4], share: 0.25 },
        'sun-screen': { floors: [-9, 14], share: 0.35 },
        residence: { floors: [2, 14], share: 0.25 },
        'glass-shelves': { floors: [8, 60], share: 0.3 },
    }),
});

/**
 * The sea where the land of the track file goes on as a plain: its outline, world metres (x east, z south).
 */
export const SEAS = Object.freeze({
    monaco: [[260, -96], [400, -205], [485, -350], [645, -600], [780, -800], [780, -2000], [3000, -2000], [3000, 3000], [-1100, 3000], [-1100, 780], [-290, 780], [30, 690], [150, 570], [190, 410], [345, 330], [345, -50]],
});

/** The moles and quays round a harbour, paved whole: their outline, world metres. */
export const MOLES = Object.freeze({
    monaco: [[-235, 385], [180, 375], [330, 318], [322, -70], [430, -150], [440, 330], [190, 445], [-235, 480]],
});

/** Outlines of the towns that lie all round their lap (`outside`): world metres (x east, z south). */
const RODRIGUEZ = [[-1200, -1000], [1200, -1000], [1200, 1000], [-1200, 1000]];
const ALBERT_PARK = [[-1170, -1340], [1170, -1340], [1170, 1340], [-1170, 1340]];
const SHANGHAI = [[-1320, -1250], [1320, -1250], [1320, 1250], [-1320, 1250]];
const INTERLAGOS = [[-800, -990], [120, -990], [120, -600], [150, -280], [800, -280], [800, 990], [-800, 990]];

/**
 * Where a town stands behind the map's houses (cityFill.js). area: its outline,
 * world metres (x east, z south), the sea side left free; from, to: metres from
 * the nearest part of the lap; outside: none on the land the lap runs round; lot: metres from house to house; floors of a house and
 * of a tower, how many are towers, how much of the land is built on.
 */
export const TOWNS = Object.freeze({
    // São Paulo climbs all round the bowl: low houses in colour, towers here and there; the two lakes and their wood stay free.
    interlagos: {
        area: INTERLAGOS,
        outside: true,
        from: 118,
        to: 460,
        lot: 25,
        floors: [0, 3],
        // Few and not high: a television camera pans over them against the sky.
        towers: 0.03,
        tall: [9, 15],
        share: 0.62,
    },
    // Iztacalco and Iztapalapa behind the sports park.
    rodriguez: {
        area: RODRIGUEZ,
        outside: true,
        from: 175,
        to: 470,
        lot: 27,
        floors: [0, 3],
        towers: 0.05,
        tall: [9, 18],
        share: 0.55,
    },
    // South Melbourne, Middle Park, St Kilda Road.
    albert_park: {
        area: ALBERT_PARK,
        outside: true,
        from: 135,
        to: 440,
        lot: 28,
        floors: [0, 2],
        towers: 0.1,
        tall: [8, 18],
        share: 0.5,
    },
    // Jiading: rows of slabs far out on the plain.
    shanghai: {
        area: SHANGHAI,
        outside: true,
        from: 215,
        to: 700,
        lot: 58,
        floors: [2, 6],
        towers: 0.7,
        tall: [12, 27],
        share: 0.42,
    },
    // The hill of Monte Carlo and Beausoleil, the Condamine, the Rock.
    monaco: {
        area: [[-1000, 750], [-1000, -990], [290, -1130], [740, -800], [610, -590], [450, -350], [370, -215], [220, -120], [-320, -55], [-370, 500], [-290, 660], [-225, 480], [-150, 398], [172, 396], [165, 465], [125, 565], [20, 665], [-290, 750]],
        from: 70,
        to: 640,
        // The real nature's meadow gives way to streets and gardens on the whole hill.
        paved: true,
        // The old town on the Rock, up to the edge over the harbour: no towers.
        old: [[-230, 380], [200, 380], [200, 700], [-230, 700]],
        lot: 27,
        floors: [3, 8],
        towers: 0.09,
        tall: [11, 22],
        share: 0.8,
    },
    baku: {
        area: [[-1700, 1320], [-1700, -1430], [1600, -1430], [1600, -460], [1280, -380], [-160, 250], [-470, 610], [-700, 880], [-1410, 1380]],
        from: 85,
        to: 480,
        lot: 32,
        floors: [3, 9],
        towers: 0.05,
        tall: [12, 24],
        share: 0.6,
    },
    // Hotels behind the hotels.
    vegas: {
        area: [[-1000, -1300], [900, -1300], [900, 1000], [300, 1250], [-900, 1250]],
        from: 75,
        to: 420,
        lot: 42,
        floors: [2, 7],
        towers: 0.14,
        tall: [14, 30],
        share: 0.36,
    },
    // Landwards of the lap; the sea and the lagoon stay free.
    jeddah: {
        area: [[330, -1700], [900, -1700], [900, 1700], [-330, 1700], [-250, 1500], [-10, 1430], [30, 1000], [20, 700], [-20, 480], [10, 100], [50, -200], [120, -400], [210, -760]],
        from: 62,
        to: 520,
        lot: 30,
        floors: [1, 5],
        towers: 0.07,
        tall: [12, 30],
        share: 0.72,
    },
    miami: {
        area: [[-1250, -650], [1250, -650], [1250, 700], [-1250, 700]],
        from: 230,
        to: 520,
        lot: 32,
        floors: [1, 4],
        towers: 0.05,
        tall: [9, 18],
        share: 0.4,
    },
});
