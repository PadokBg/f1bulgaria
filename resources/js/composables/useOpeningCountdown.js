import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

/**
 * How far the device clock may be from the server's before we stop believing
 * it. The server's moment can itself be old when it reaches the page: a menu
 * link is prefetched on hover and Inertia keeps the answer for 30 s. Within
 * this window the difference is that delay, not a wrong clock.
 */
const TRUSTED_CLOCK_MS = 45_000;

const CHECK_EVERY_MS = 60_000;
const CHECK_EVERY_LATER_MS = 300_000;
const CHECKS_BEFORE_SLOWING = 10;
const CHECK_JITTER_MS = 30_000;

/** Milliseconds to add to the device clock to get the server's. */
export function clockOffset(serverNowMs, deviceNowMs, restoredPage = false) {
    // A page the browser brings back from its history carries the props of the
    // first visit, hours old perhaps: only the device knows the time then.
    if (restoredPage) {
        return 0;
    }

    const offset = serverNowMs - deviceNowMs;

    return Math.abs(offset) < TRUSTED_CLOCK_MS ? 0 : offset;
}

const OFFSET_KEY = 'padok.opening-clock.';
const knownOffsets = new Map();

/**
 * The offset for one answer of the server, measured only when it is fresh.
 * Inertia mounts this page again on Back with the props it kept in the
 * history and asks the server nothing: hours old by then, they would look
 * like a wrong device clock. The tab's storage remembers across a reload,
 * after which Back still brings those props.
 */
function offsetFor(serverNowMs, measure) {
    if (!knownOffsets.has(serverNowMs)) {
        knownOffsets.set(serverNowMs, storedOffset(serverNowMs) ?? measure());

        try {
            window.sessionStorage.setItem(OFFSET_KEY + serverNowMs, String(knownOffsets.get(serverNowMs)));
        } catch {
            // Storage blocked or full: this page load still remembers.
        }
    }

    return knownOffsets.get(serverNowMs);
}

function storedOffset(serverNowMs) {
    try {
        const stored = window.sessionStorage.getItem(OFFSET_KEY + serverNowMs);

        return stored !== null && Number.isFinite(Number(stored)) ? Number(stored) : null;
    } catch {
        return null;
    }
}

/** Whole seconds, rounded up: „0" appears exactly at the opening, not a second early. */
export function remainingParts(remainingMs) {
    const total = Math.max(0, Math.ceil(remainingMs / 1000));

    return {
        days: Math.floor(total / 86_400),
        hours: Math.floor((total % 86_400) / 3600),
        minutes: Math.floor((total % 3600) / 60),
        seconds: total % 60,
    };
}

/**
 * The wait before check number `attempt` (from 0). Spread over half a minute,
 * so everybody who watched the countdown reach zero does not ask at once.
 */
export function nextCheckDelay(attempt, random = Math.random()) {
    const jitter = Math.round(random * CHECK_JITTER_MS);

    if (attempt === 0) {
        return jitter;
    }

    return (attempt < CHECKS_BEFORE_SLOWING ? CHECK_EVERY_MS : CHECK_EVERY_LATER_MS) + jitter;
}

/**
 * Counts down to the opening on the server's clock. The first render uses the
 * server's own „now", so the SSR markup and the hydration agree to the digit.
 * Once the moment has passed, `needsFreshPage` is asked now and then, only
 * while the page is on screen, and a yes reloads it. An answer that arrives
 * after the visitor has moved on does nothing: the reload would hit the page
 * he is on by then.
 *
 * @param {{ opensAtMs: number, serverNowMs: number, needsFreshPage: () => Promise<boolean> }} options
 */
export function useOpeningCountdown({ opensAtMs, serverNowMs, needsFreshPage }) {
    const now = ref(serverNowMs);
    const remainingMs = computed(() => Math.max(0, opensAtMs - now.value));
    const parts = computed(() => remainingParts(remainingMs.value));
    const isOver = computed(() => remainingMs.value === 0);

    let offset = 0;
    let tickTimer = null;
    let checkTimer = null;
    let attempt = 0;
    let checkIsDue = false;

    const scheduleCheck = () => {
        checkTimer = window.setTimeout(runCheck, nextCheckDelay(attempt));
    };

    async function runCheck() {
        if (document.hidden) {
            checkIsDue = true;

            return;
        }

        checkIsDue = false;
        attempt += 1;

        const isStale = await needsFreshPage();

        // Null only after the page is left.
        if (checkTimer === null) {
            return;
        }

        if (isStale) {
            window.location.reload();
        }

        scheduleCheck();
    }

    const tick = () => {
        now.value = Date.now() + offset;

        if (isOver.value) {
            window.clearInterval(tickTimer);
            tickTimer = null;

            if (checkTimer === null) {
                scheduleCheck();
            }
        }
    };

    // A tab in the background gets few ticks or none: catch up on return.
    const onVisible = () => {
        if (document.hidden) {
            return;
        }

        if (tickTimer !== null) {
            tick();
        } else if (checkIsDue) {
            runCheck();
        }
    };

    onMounted(() => {
        const [navigation] = window.performance?.getEntriesByType?.('navigation') ?? [];

        offset = offsetFor(serverNowMs, () => clockOffset(serverNowMs, Date.now(), navigation?.type === 'back_forward'));
        tickTimer = window.setInterval(tick, 1000);
        tick();
        document.addEventListener('visibilitychange', onVisible);
    });

    onBeforeUnmount(() => {
        window.clearInterval(tickTimer);
        window.clearTimeout(checkTimer);
        checkTimer = null;
        document.removeEventListener('visibilitychange', onVisible);
    });

    return { parts, isOver };
}
