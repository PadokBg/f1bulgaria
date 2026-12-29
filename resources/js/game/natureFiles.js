/**
 * The addresses of the nature's files under public/game-textures/real, the only
 * place that spells them: the light nature (lightNature.js), the real one
 * (natureSession.js), its people (realPeople.js) and the lobby that fetches
 * them ahead (naturePrefetch.js) ask here, so all four ask for one address and
 * the browser's cache serves the second. Each ?v= is the first 8 hex of its
 * files' sha256 (nature-prefetch-selftest names the right one).
 *
 * No imports: the game page and the lazy Game chunk share it (vite.config.js).
 */

const ROOT = '/game-textures/real';

/** Of {<pack>/light.*,<pack>/*-512.webp,sky/*}. */
const LIGHT_V = '72922fc2';

/** Of the packs' other files, phone.* left out. */
const PACK_V = '2ae8c96d';

/** Of people/*.webp. */
const PEOPLE_V = 'd0745a88';

/** @param {string} file  `<pack>/light.json`, `<pack>/light.webp` */
export const lightUrl = (file) => `${ROOT}/${file}?v=${LIGHT_V}`;

/** @param {string} name  A ground of the light nature, `<pack>/<name>` */
export const lightGroundUrl = (name) => lightUrl(`${name}-512.webp`);

/** @param {string} slug  The circuit whose baked clouds a phone wears */
export const lightSkyUrl = (slug) => lightUrl(`sky/${slug}.webp`);

/** Whose fronts the map's houses wear in the light nature (lightNature.js wearFronts), everywhere else `plain`. */
const FRONTS = {
    monza: 'italy', imola: 'italy', monaco: 'monaco', baku: 'baku', miami: 'miami', marina_bay: 'marina', vegas: 'vegas',
    jeddah: 'gulf', bahrain: 'gulf', losail: 'gulf', yas_marina: 'gulf',
};
export const frontOf = (slug) => FRONTS[slug] ?? 'plain';

/** @returns {string[]} The addresses of a circuit's fronts: by day one picture, by night the lit rooms too */
export const frontUrls = (slug, night) => (night ? ['', '-l'] : ['']).map((part) => lightUrl(`fronts/${frontOf(slug)}${part}.webp`));

/** What the grandstands and the pits load in their light form (realStands.js, realPits.js). */
export const LIGHT_STANDS = ['city/street.json', 'city/street-s.webp', 'city/crowd-s.webp', 'pits/pits-s.webp'].map((file) => `/game-textures/${file}`);

/**
 * Where the plain pits stay but for the real world: without High's speed blur the light form read 8 flashes a second at
 * Silverstone (5 before), 5 at Suzuka (3) and Miami (4).
 */
export const PLAIN_PITS = ['silverstone', 'suzuka', 'miami'];

export const lightStandsUrls = (slug) => LIGHT_STANDS.slice(0, PLAIN_PITS.includes(slug) ? -1 : undefined);

/** @param {string} file  `<pack>/plants.json`, `<pack>/foliage.webp` … */
export const packUrl = (file) => `${ROOT}/${file}?v=${PACK_V}`;

/** @param {'people'|'people-n'} name */
export const peopleUrl = (name) => `${ROOT}/people/${name}.webp?v=${PEOPLE_V}`;
