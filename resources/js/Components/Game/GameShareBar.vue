<script setup>
/**
 * Sharing a result: the share sheet with a link and a text, the link itself,
 * a 9:16 Story image and the 1200×630 card. „Копирай линка“ is always there:
 * the Facebook, Instagram and Messenger in-app browsers often lack Web Share
 * or refuse it, and they block prompt dialogs too, so a failed clipboard
 * shows the link in a read-only field instead.
 *
 * The link and the text come from shareLinks.js (page-only); the images
 * from shareCard.js, loaded only when an image is asked for, or
 * ahead of the tap where a Story can go to the share sheet (see warmStory).
 * Every action emits `shared`; the page counts it once per track.
 *
 * The context (W4.11) comes from the page's provide, which the result and
 * podium dialogs sit under: `shareContext` ({weekSlug, boardSize, duel,
 * targetGap, hero}, built by Index.vue) and the result's sector colours
 * (resultSectorStates). Without them the cards and texts stay as they were.
 */
import { computed, inject, onBeforeUnmount, onMounted, ref, unref, watch } from 'vue';
import { sharePayload, shareUrl, shouldWarmStory, targetGapPhrase } from '@/game/shareLinks.js';

const props = defineProps({
    /** 'lap' (solo result or invalid close-out) or 'race' (podium). */
    kind: { type: String, default: 'lap' },
    trackSlug: { type: String, required: true },
    /** The Bulgarian short name (trackNames[slug]), for the text and the cards. */
    trackName: { type: String, default: '' },
    lapMs: { type: Number, default: null },
    sectorsMs: { type: Array, default: null },
    /** The lap's timing state: 'purple' | 'green' | 'yellow' | 'none'. */
    state: { type: String, default: 'none' },
    rank: { type: Number, default: null },
    position: { type: Number, default: null },
    totalMs: { type: Number, default: null },
    /** Race: the penalty count; null when unknown (the cards then say nothing about penalties). */
    penalties: { type: Number, default: null },
    /** Race: the cuts and the hits among the penalties. */
    trackLimits: { type: Number, default: null },
    contactFaults: { type: Number, default: null },
    laps: { type: Number, default: 3 },
    rivals: { type: Number, default: 5 },
    /** Race: the level (raceLevels.js key): the text and the cards say it, the race rival's link carries the board. */
    level: { type: String, default: null },
    /** Lap: the hardest of Чичо Падок's targets the lap beat (shareLinks.js), or null. */
    tier: { type: String, default: null },
    /** Lap: the lap beat Чичо Падок's own lap (a ghost without targets). */
    beatOfficial: { type: Boolean, default: false },
    /** A guest's or an invalid lap: „(неофициално)“ on the text and the cards, no rank. */
    unofficial: { type: Boolean, default: false },
    /** Only for an accepted lap or an existing personal best (the ghost exists). */
    rivalUserId: { type: Number, default: null },
    /** Only for a race the server accepted. */
    raceRivalUserId: { type: Number, default: null },
    playerName: { type: String, default: null },
    outline: { type: Array, default: null },
    /** A result to challenge with: the first button reads „Предизвикай приятел“. */
    lead: { type: Boolean, default: false },
    /** False for the text/link mode (the invalid close-out): no image buttons. */
    images: { type: Boolean, default: true },
});

const emit = defineEmits(['shared']);

const STORY_FILE = 'padok-igra-story.png';

const busy = ref(null); // null | 'story' | 'image'
const copied = ref(false);
const manualLink = ref(null);
const manualInput = ref(null);
const status = ref('');
// A visible line after an image action (the status below is for screen
// readers only): where the picture went, or that it failed.
const notice = ref('');
let copiedTimer = null;

const page = inject('padok-game-page', null);
const context = computed(() => unref(page?.shareContext) ?? {});
// Only an official lap claims colours, a position on the board or a target.
const claims = computed(() => props.kind === 'lap' && !props.unofficial);
const sectorStates = computed(() => (claims.value ? unref(page?.resultSectorStates) ?? null : null));
const targetGap = computed(() => (claims.value ? context.value.targetGap ?? null : null));

const linkOptions = (kind) => ({
    origin: window.location.origin,
    slug: props.trackSlug,
    kind,
    // The sharer's own ghost duel, also after beating a rival's.
    rivalUserId: props.kind === 'lap' ? props.rivalUserId : null,
    raceRivalUserId: props.kind === 'race' ? props.raceRivalUserId : null,
    trackName: props.trackName,
    lapMs: props.kind === 'lap' ? props.lapMs : null,
    position: props.kind === 'race' ? props.position : null,
    laps: props.laps,
    rivals: props.rivals,
    level: props.kind === 'race' ? props.level : null,
    tier: props.kind === 'lap' ? props.tier : null,
    beatOfficial: props.kind === 'lap' && props.beatOfficial,
    unofficial: props.unofficial,
    duel: props.kind === 'lap' ? context.value.duel ?? null : null,
    sectorStates: sectorStates.value,
    targetGap: targetGap.value,
});

const cardData = () => ({
    kind: props.kind,
    trackName: props.trackName,
    lapMs: props.lapMs,
    sectorsMs: props.sectorsMs,
    state: props.unofficial ? 'none' : props.state,
    rank: props.unofficial ? null : props.rank,
    unofficial: props.unofficial,
    playerName: props.playerName,
    outline: props.outline,
    position: props.position,
    totalMs: props.totalMs,
    penalties: props.penalties,
    trackLimits: props.trackLimits,
    contactFaults: props.contactFaults,
    laps: props.laps,
    rivals: props.rivals,
    level: props.level,
    // The 1200×630 card no longer paints a link (nobody can click a PNG).
    challengeUrl: null,
    week: Boolean(props.trackSlug) && context.value.weekSlug === props.trackSlug,
    boardSize: claims.value ? context.value.boardSize ?? null : null,
    sectorStates: sectorStates.value,
    gap: targetGapPhrase(targetGap.value),
});

const announce = (text) => {
    status.value = '';
    // A new string each time, so a second copy is announced again.
    requestAnimationFrame(() => {
        status.value = text;
    });
};

const tell = (text) => {
    notice.value = text;
    announce(text);
};

// A download the page cannot confirm: in-app browsers (Instagram, Facebook)
// often drop it silently, and there the way out is the real browser.
const tellDownloaded = () => {
    const touch = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;
    tell(touch
        ? 'Картинката е свалена — ако не я виждаш, отвори страницата в браузъра.'
        : 'Картинката е свалена.');
};

const download = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    // Revoked after the click has been handed to the browser's download.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const copyLink = async () => {
    const link = shareUrl(linkOptions(props.kind));
    try {
        if (typeof navigator.clipboard?.writeText !== 'function') {
            throw new Error('no clipboard');
        }
        await navigator.clipboard.writeText(link);
        manualLink.value = null;
        copied.value = true;
        announce('Линкът е копиран');
        window.clearTimeout(copiedTimer);
        copiedTimer = window.setTimeout(() => {
            copied.value = false;
        }, 2500);
    } catch {
        // Blocked clipboard (in-app browser, no HTTPS, no permission): the
        // link goes into a read-only field, already selected.
        manualLink.value = link;
        requestAnimationFrame(() => {
            const input = manualInput.value;
            // The result's scroll area can leave the field below the fold (a
            // phone held sideways): scrolled into view, the page itself kept still.
            input?.scrollIntoView?.({ block: 'nearest' });
            input?.focus({ preventScroll: true });
            input?.select();
        });
    }
    emit('shared', 'copy');
};

/**
 * The share sheet with the text and the link; without Web Share, or when
 * the browser refuses it, the link is copied instead. Closing the sheet is
 * the player's choice and does nothing.
 */
const share = async () => {
    if (typeof navigator.share === 'function') {
        try {
            await navigator.share(sharePayload(linkOptions(props.kind)));
            emit('shared', 'native');
            return;
        } catch (error) {
            if (error?.name === 'AbortError') {
                return;
            }
        }
    }
    await copyLink();
};

/**
 * A file through the share sheet (a phone's Stories), else a download.
 * Nothing is awaited before navigator.share(): the caller's click must still
 * be the user activation it needs.
 *
 * @returns {Promise<'shared'|'closed'|'downloaded'>}
 */
const deliverFile = async (blob, filename) => {
    const file = typeof File === 'function' ? new File([blob], filename, { type: blob.type || 'image/png' }) : null;
    if (file && navigator.canShare?.({ files: [file] })) {
        try {
            await navigator.share({ files: [file] });
            return 'shared';
        } catch (error) {
            if (error?.name === 'AbortError') {
                return 'closed';
            }
        }
    }
    download(blob, filename);
    return 'downloaded';
};

// ── The Story card, drawn before the tap ──────────────────────────────────
// iOS Safari accepts navigator.share() only while the tap's activation is
// fresh; importing shareCard.js and drawing 1080×1920 first used it up, the
// share failed with NotAllowedError and fell back to a download that in-app
// browsers drop. So on WebKit (shouldWarmStory: not under Data Saver) the
// card for the current data is drawn a moment after the bar appears, once
// the result has settled (the rank arrives with the server's answer: one
// drawing per result, not two), and the tap hands it over at once.
// Elsewhere the drawing starts on the Story button's pointerdown and the
// click awaits it: Chromium keeps the activation that long.
const storyKey = computed(() => JSON.stringify(cardData()));
let storyReady = null; // { key, blob } | null
let storyPending = null; // { key, promise } | null
let storyWarmTimer = null;
const STORY_WARM_DELAY_MS = 2500;

// ── The hero (W4.11) ──────────────────────────────────────────────────────
// The player's car in the parc-fermé pose, which the page renders on request
// (game.captureParcFerme behind shareContext.hero). shareCard.js's builders
// ask for it (heroPicture) only while they draw an image, the Story ahead
// (warmStory) or the first image share, so never while driving (this bar
// lives in the result and podium dialogs), and keep it in this slot for both
// images. A new result or the dialog closing frees it at once (heroSlot.free).
const heroSlot = {};
const freeHero = () => heroSlot.free?.();
watch(() => [props.kind, props.trackSlug, props.lapMs, props.totalMs, props.position], freeHero);

const renderStory = (data, key) => {
    if (storyReady?.key === key) {
        return Promise.resolve(storyReady.blob);
    }
    if (storyPending?.key === key) {
        return storyPending.promise;
    }
    const promise = import('@/game/shareCard.js')
        .then(({ buildStoryCard }) => buildStoryCard(data, heroSlot, context.value.hero))
        .then((blob) => {
            storyReady = { key, blob };
            return blob;
        })
        .finally(() => {
            if (storyPending?.key === key) {
                storyPending = null;
            }
        });
    storyPending = { key, promise };
    return promise;
};

const warmStory = () => {
    window.clearTimeout(storyWarmTimer);
    storyWarmTimer = null;
    if (!props.images || !shouldWarmStory(navigator)) {
        return;
    }
    storyWarmTimer = window.setTimeout(() => {
        storyWarmTimer = null;
        const data = cardData();
        renderStory(data, JSON.stringify(data)).catch(() => {
            // Drawn again on the tap, where a failure is reported.
        });
    }, STORY_WARM_DELAY_MS);
};
onMounted(warmStory);
watch([storyKey, () => props.images], warmStory);

// The press itself starts the drawing (a no-op when it is ready or under
// way); the click then awaits the same promise.
const primeStory = () => {
    if (busy.value !== null || !props.images) {
        return;
    }
    const data = cardData();
    renderStory(data, JSON.stringify(data)).catch(() => {
        // Reported by the click.
    });
};

const shareStory = async () => {
    if (busy.value !== null) {
        return;
    }
    const data = cardData();
    const key = JSON.stringify(data);
    const ready = storyReady?.key === key ? storyReady.blob : null;
    busy.value = 'story';
    notice.value = '';
    try {
        // A ready card goes to the sheet within this click; otherwise it is
        // drawn now (a download, or the sheet where activation lasts).
        const blob = ready ?? await renderStory(data, key);
        const outcome = await deliverFile(blob, STORY_FILE);
        if (outcome !== 'closed') {
            emit('shared', 'story');
        }
        if (outcome === 'downloaded') {
            tellDownloaded();
        }
    } catch {
        tell('Картинката не се получи. Опитай пак.');
    } finally {
        busy.value = null;
    }
};

const downloadImage = async () => {
    if (busy.value !== null) {
        return;
    }
    busy.value = 'image';
    notice.value = '';
    try {
        const { buildShareCard } = await import('@/game/shareCard.js');
        download(await buildShareCard(cardData(), heroSlot, context.value.hero), 'padok-igra.png');
        emit('shared', 'image');
        tellDownloaded();
    } catch {
        tell('Картинката не се получи. Опитай пак.');
    } finally {
        busy.value = null;
    }
};

onBeforeUnmount(() => {
    window.clearTimeout(copiedTimer);
    window.clearTimeout(storyWarmTimer);
    storyReady = null;
    storyPending = null;
    freeHero();
});
</script>

<template>
    <div class="share-bar" role="group" aria-label="Сподели резултата">
        <div class="grid grid-cols-2 gap-2">
            <!-- Not red: the dialog's footer has the one red button. -->
            <button
                type="button"
                class="col-span-2 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-zinc-600 px-4 py-2.5 text-sm font-bold text-zinc-100 transition hover:border-zinc-400 hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                @click="share"
            >
                <span v-if="lead" aria-hidden="true">⚔️</span>
                <!-- GameIcon's 'share', inline: this bar loads with the lazy result
                     and must import nothing the page chunk holds. -->
                <svg v-else class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M5 12v8h14v-8" />
                    <path d="M12 15V3.5" />
                    <path d="M8 7.5l4-4 4 4" />
                </svg>
                {{ lead ? 'Предизвикай приятел' : 'Сподели' }}
            </button>
            <button
                type="button"
                class="col-span-2 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                :class="copied ? 'border-emerald-500/60 text-emerald-300' : 'border-zinc-700 text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800'"
                @click="copyLink"
            >
                <span aria-hidden="true">{{ copied ? '✓' : '🔗' }}</span>
                {{ copied ? 'Линкът е копиран' : 'Копирай линка' }}
            </button>
            <template v-if="images">
                <button
                    type="button"
                    class="inline-flex min-h-11 min-w-0 items-center justify-center rounded-xl border border-zinc-700 px-3 py-2.5 text-sm font-semibold text-zinc-200 transition hover:border-zinc-500 hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-60"
                    :disabled="busy !== null"
                    title="Картинка за Story, 9 на 16"
                    @pointerdown="primeStory"
                    @click="shareStory"
                >
                    {{ busy === 'story' ? 'Рисува…' : 'Сподели в Story' }}
                </button>
                <button
                    type="button"
                    class="inline-flex min-h-11 min-w-0 items-center justify-center rounded-xl border border-zinc-700 px-3 py-2.5 text-sm font-semibold text-zinc-200 transition hover:border-zinc-500 hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-60"
                    :disabled="busy !== null"
                    @click="downloadImage"
                >
                    {{ busy === 'image' ? 'Рисува…' : 'Свали картинка' }}
                </button>
            </template>
        </div>

        <label v-if="manualLink" class="mt-2 block text-left">
            <span class="mb-1 block text-[11px] font-semibold text-zinc-400">Копирай линка оттук:</span>
            <input
                ref="manualInput"
                type="text"
                readonly
                :value="manualLink"
                class="block min-h-11 w-full min-w-0 rounded-lg border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-[#e10600] focus:ring-[#e10600]"
                @focus="$event.target.select()"
            />
        </label>

        <p v-if="notice" class="mt-2 text-left text-[11px] leading-relaxed text-zinc-400" aria-hidden="true">{{ notice }}</p>

        <p class="sr-only" role="status" aria-live="polite">{{ status }}</p>
    </div>
</template>
