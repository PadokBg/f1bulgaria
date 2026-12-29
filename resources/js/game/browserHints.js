/**
 * Coarse browser and platform hints for the game's failure messages.
 *
 * The failure copy has to know three things: which settings page exists
 * (chrome:// vs brave:// vs edge://), whether suggesting another browser
 * makes sense (never on iOS, where every browser is WebKit), and whether the
 * player is on Brave (navigator.brave, not the user agent: Brave sends
 * Chrome's). Everything here is coarse on purpose — the same buckets the
 * session telemetry already uses — and nothing here switches features on or
 * off. Leaf module: no imports, no side effects at load.
 */

/** Browser buckets, identical to sessionDeviceContext() plus 'brave'. */
export const BROWSERS = Object.freeze(['safari', 'chrome', 'firefox', 'edge', 'brave', 'other']);

/** OS buckets, identical to sessionDeviceContext(). */
export const SYSTEMS = Object.freeze(['ios', 'android', 'windows', 'macos', 'linux', 'other']);

/** navigator.brave.isBrave() is a promise; a hung one must not delay the probe. */
const BRAVE_TIMEOUT_MS = 400;

/**
 * @typedef {object} BrowserHints
 * @property {'safari'|'chrome'|'firefox'|'edge'|'brave'|'other'} browser
 * @property {'ios'|'android'|'windows'|'macos'|'linux'|'other'} os
 * @property {boolean} brave     navigator.brave confirmed it (or the caller said so)
 * @property {boolean} chromium  A Chromium browser with a chrome://settings-style System page
 * @property {boolean} mobile    iOS or Android: the copy talks about phones, not computers
 * @property {null|'opera'|'vivaldi'|'samsung'|'yandex'} flavor
 *           A Chromium fork whose settings URL we do not know; the copy stays generic
 */

/**
 * Classifies a user agent the same way sessionDeviceContext() does, so a
 * failure and a session from the same device land in the same buckets.
 *
 * @param {string} userAgent
 * @param {{maxTouchPoints?: number, platform?: string|null, brave?: boolean}} [extra]
 *        platform is navigator.userAgentData.platform when the browser has it
 * @returns {BrowserHints}
 */
export function classifyUserAgent(userAgent, { maxTouchPoints = 0, platform = null, brave = false } = {}) {
    const ua = typeof userAgent === 'string' ? userAgent : '';
    const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);

    let os = ios ? 'ios' : /Android/.test(ua) ? 'android' : /Windows/.test(ua) ? 'windows' : /Macintosh/.test(ua) ? 'macos' : /Linux/.test(ua) ? 'linux' : 'other';
    // UA-CH is the more honest source where it exists (Chromium only, never
    // on iOS). It only refines the bucket; unknown values keep the UA guess.
    const fromPlatform = { Android: 'android', Windows: 'windows', macOS: 'macos', Linux: 'linux' }[platform ?? ''];
    if (!ios && fromPlatform) {
        os = fromPlatform;
    }

    let browser = /Edg/.test(ua) ? 'edge' : /Firefox|FxiOS/.test(ua) ? 'firefox' : /Chrome|CriOS/.test(ua) ? 'chrome' : /Safari/.test(ua) ? 'safari' : 'other';
    if (brave === true) {
        browser = 'brave';
    }

    let flavor = null;
    if (/OPR\/|Opera/.test(ua)) {
        flavor = 'opera';
    } else if (/Vivaldi/.test(ua)) {
        flavor = 'vivaldi';
    } else if (/SamsungBrowser/.test(ua)) {
        flavor = 'samsung';
    } else if (/YaBrowser/.test(ua)) {
        flavor = 'yandex';
    }

    // On iOS every browser is WebKit: CriOS/EdgiOS have no chrome://settings.
    const chromium = !ios && (browser === 'chrome' || browser === 'edge' || browser === 'brave');

    return { browser, os, brave: browser === 'brave', chromium, mobile: os === 'ios' || os === 'android', flavor };
}

/**
 * Brave hides navigator.brave on some sites and the promise can in theory
 * hang, so the answer is bounded in time and never throws.
 *
 * @param {object|undefined} nav
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>}
 */
export async function detectBrave(nav = globalThis.navigator, timeoutMs = BRAVE_TIMEOUT_MS) {
    try {
        if (typeof nav?.brave?.isBrave !== 'function') {
            return false;
        }
        let timer = null;
        const timeout = new Promise((resolve) => {
            timer = setTimeout(() => resolve(false), timeoutMs);
        });
        const answer = await Promise.race([Promise.resolve(nav.brave.isBrave()).then((value) => value === true, () => false), timeout]);
        clearTimeout(timer);

        return answer;
    } catch {
        return false;
    }
}

/**
 * Synchronous hints: enough for the copy before Brave has answered. Brave is
 * reported as Chrome here (its user agent), which only costs the Brave-only tips.
 *
 * @param {object|undefined} [nav]
 * @returns {BrowserHints}
 */
export function browserHintsSync(nav = globalThis.navigator) {
    try {
        return classifyUserAgent(nav?.userAgent ?? '', {
            maxTouchPoints: Number(nav?.maxTouchPoints) || 0,
            platform: typeof nav?.userAgentData?.platform === 'string' ? nav.userAgentData.platform : null,
        });
    } catch {
        return classifyUserAgent('');
    }
}

/**
 * Full hints including Brave. Never rejects.
 *
 * @param {object|undefined} [nav]
 * @returns {Promise<BrowserHints>}
 */
export async function detectBrowserHints(nav = globalThis.navigator) {
    const base = browserHintsSync(nav);
    const brave = await detectBrave(nav);
    if (!brave) {
        return base;
    }

    return classifyUserAgent(nav?.userAgent ?? '', {
        maxTouchPoints: Number(nav?.maxTouchPoints) || 0,
        platform: typeof nav?.userAgentData?.platform === 'string' ? nav.userAgentData.platform : null,
        brave: true,
    });
}
