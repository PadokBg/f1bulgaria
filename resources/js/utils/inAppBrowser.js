/**
 * The browser built into another app (Instagram, Facebook, Messenger,
 * Telegram, Viber, TikTok, LinkedIn, any other Android WebView: „; wv)“, but
 * not the Google app and Opera Mini), known by its user agent. The game offers
 * Chrome there and Google sign-in is refused there.
 *
 * All the patterns of App\Support\InAppBrowser (what the sessions and the
 * visits record as in_app) in one: change both together
 * (InAppBrowserListTest). Read it on the client only, after the mount: the
 * server's drawing does not know the browser.
 */
const IN_APP_BROWSER = /\bInstagram\b|FBAN\/|FBAV\/|FB_IAB\/|FBIOS|FB4A|MessengerLite|Telegram-Android|\bViber\b|musical_ly|BytedanceWebview|\bTikTok\b|LinkedInApp|; wv\)(?!.*\b(?:GSA|OPR)\/)/i;

export const isInAppBrowser = (userAgent) => IN_APP_BROWSER.test(String(userAgent ?? ''));
