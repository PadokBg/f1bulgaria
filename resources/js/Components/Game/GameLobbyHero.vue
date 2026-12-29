<script setup>
import GamePredictionLine from '@/Components/Game/GamePredictionLine.vue';
import GameSeasonChip from '@/Components/Game/GameSeasonChip.vue';
import { bgKilometres, bgPlace } from '@/game/bgFormat.js';
import { computed } from 'vue';

const props = defineProps({
    track: { type: Object, default: null },
    // The Bulgarian short name (trackNames[slug]): the spoken label and the
    // circuit's title, with the catalogue's official name small under it, as
    // on the grid's cards (step 7 W5.9).
    trackName: { type: String, default: '' },
    trackCount: { type: Number, default: 0 },
    outline: { type: String, default: '' },
    loading: { type: Boolean, default: false },
    // A phone's first run features the first-run track; the race-weekend
    // track then moves to this chip ({slug, name, rotation?}), only in a race
    // week or an off-season rotation week (rotation: true, no race weekend).
    weekChip: { type: Object, default: null },
    // „Първа обиколка? Започни с …“ on that first run, else null.
    firstRunNote: { type: String, default: null },
    // The featured track has no counted lap yet: the first time is free.
    guestPromise: { type: String, default: null },
    // The page's pointer-based isMobile (device.js): a touch line instead of
    // the keyboard keys. False until the page mounts (SSR): the keys then
    // stay hidden on a touch screen by CSS alone.
    touch: { type: Boolean, default: false },
    // The next „Карай“ on this phone has the automatic throttle (the page's
    // autoThrottleOn, firstRun.js): only a brake pedal sits under the right
    // thumb, so the touch line says so.
    autoThrottle: { type: Boolean, default: false },
    // The featured track's seasonTracks entry (W5.9): its round and race day.
    season: { type: Object, default: null },
    // nextPredictionCta (W5.11): the prediction league's line, or null.
    prediction: { type: Object, default: null },
});

defineEmits(['drive', 'drive-week']);

const trackLength = computed(() => Number.isFinite(props.track?.length)
    ? bgKilometres(props.track.length)
    : null);
const place = computed(() => (props.track ? bgPlace(props.track.slug) : null));
const trackElevation = computed(() => Number.isFinite(props.track?.elevation) && props.track.elevation > 3
    ? Math.round(props.track.elevation)
    : null);
</script>

<template>
    <section class="lobby-hero relative isolate mb-10 overflow-hidden border border-white/10 bg-[#101114]" aria-labelledby="game-lobby-title">
        <div class="hero-accent absolute inset-y-0 left-0 w-1 bg-[#e10600]" aria-hidden="true"></div>
        <div class="grid" :class="track ? 'md:grid-cols-[1.05fr_1fr]' : ''">
            <div class="hero-main relative z-10 flex flex-col items-start px-6 py-8 sm:px-8 sm:py-10 lg:px-10">
                <div class="flex items-center gap-3 text-[10px] font-bold uppercase tracking-[0.23em]">
                    <span class="flex items-center gap-2 text-zinc-100">
                        Падок<span class="h-1.5 w-1.5 rounded-full bg-[#e10600]" aria-hidden="true"></span>
                    </span>
                    <span class="text-zinc-600" aria-hidden="true">/</span>
                    <span class="text-zinc-400">Игра</span>
                </div>

                <h1 id="game-lobby-title" class="hero-title mt-7 font-display font-black text-zinc-100">
                    Твоето място е<br />
                    на стартовата<br /> <span class="text-[#ff4943]">решетка.</span>
                </h1>
                <p v-if="firstRunNote" class="hero-copy mt-5 max-w-sm text-sm leading-relaxed text-zinc-300">
                    {{ firstRunNote }}
                </p>
                <p v-else class="hero-copy mt-5 max-w-sm text-sm leading-relaxed text-zinc-400">
                    Усети всеки завой. Намери идеалната линия.
                    Подобри времето си на реални писти от света на Формула 1.
                </p>

                <div class="hero-cta mt-7 flex w-full flex-wrap items-center gap-x-5 gap-y-3">
                    <button
                        v-if="track"
                        type="button"
                        class="hero-drive group inline-flex min-h-12 items-center justify-center gap-5 rounded-md bg-[#e10600] px-6 py-3 text-xs font-black uppercase tracking-widest text-white transition-colors hover:bg-[#fa241d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white disabled:cursor-wait disabled:opacity-60"
                        :disabled="loading"
                        :aria-label="loading ? 'Зареждане на пистата' : `Карай сега на ${trackName || track.name}`"
                        @click="$emit('drive')"
                    >
                        {{ loading ? 'Зареждане…' : 'Карай сега' }}
                        <svg class="hero-drive-arrow h-4 w-4" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                            <path d="M3 10h13m-5-5 5 5-5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
                        </svg>
                    </button>
                    <button
                        v-if="weekChip"
                        type="button"
                        class="inline-flex min-h-11 items-center gap-2 rounded-full border border-[#e10600]/60 bg-[#e10600]/10 px-4 py-2 text-xs font-bold text-zinc-100 transition-colors hover:border-[#ff4943] hover:bg-[#e10600]/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white disabled:cursor-wait disabled:opacity-60"
                        :disabled="loading"
                        @click="$emit('drive-week')"
                    >
                        <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-[#ff4943] motion-safe:animate-pulse" aria-hidden="true"></span>
                        {{ weekChip.rotation ? 'Зимна купа' : 'Пистата на уикенда' }}: {{ weekChip.name }} <span aria-hidden="true">→</span>
                    </button>
                    <span v-else-if="trackCount" class="text-xs text-zinc-500">
                        <span class="font-display font-bold tabular-nums text-zinc-200">{{ trackCount }}</span>
                        {{ trackCount === 1 ? 'писта' : 'писти' }} за следващата ти обиколка.
                    </span>
                </div>

                <p v-if="guestPromise" class="hero-copy mt-4 max-w-sm text-xs leading-relaxed text-emerald-300/90">
                    {{ guestPromise }}
                </p>
                <GamePredictionLine :cta="prediction" class="hero-copy mt-2" />

                <div v-if="!touch" class="hero-keys hero-copy mt-7 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/[0.07] pt-4 text-[10px] text-zinc-500">
                    <span class="inline-flex items-center gap-1.5"><kbd>↑</kbd><kbd>↓</kbd> газ / спирачка</span>
                    <span class="inline-flex items-center gap-1.5"><kbd>←</kbd><kbd>→</kbd> завиване</span>
                    <span class="inline-flex items-center gap-1.5"><kbd>C</kbd> камера</span>
                </div>
                <p v-else class="hero-keys-touch hero-copy mt-7 border-t border-white/[0.07] pt-4 text-[11px] leading-relaxed text-zinc-500">
                    {{ autoThrottle ? 'Завиваш с левия палец, а спираш с десния — газта е автоматична.' : 'Завиваш с левия палец, а газта и спирачката са под десния.' }}
                </p>
            </div>

            <div v-if="track" class="hero-circuit relative flex min-w-0 flex-col border-t border-white/[0.07] md:border-l md:border-t-0">
                <div class="hero-circuit-head relative z-10 flex items-center justify-between gap-3 px-6 pt-6 sm:px-8 md:pt-9">
                    <span class="text-[9px] font-semibold uppercase tracking-[0.2em] text-zinc-500">Твоята следваща писта</span>
                    <svg class="h-4 w-4 text-[#ff4943]" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                        <path d="M4 16 16 4M4 4h12v12" stroke="currentColor" stroke-width="1.5" />
                    </svg>
                </div>

                <div class="hero-outline relative mx-6 flex min-h-[190px] flex-1 items-center justify-center py-2 sm:mx-8 md:min-h-[260px]" aria-hidden="true">
                    <div class="circuit-crosshair circuit-crosshair-top"></div>
                    <div class="circuit-crosshair circuit-crosshair-bottom"></div>
                    <svg v-if="outline" class="circuit-outline relative z-10 h-[190px] w-full md:h-[265px]" viewBox="-10 -10 120 120" fill="none">
                        <path :d="outline" transform="translate(0 2)" stroke="#020203" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
                        <path :d="outline" stroke="rgba(255,255,255,.07)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
                        <path :d="outline" stroke="#e5e7eb" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round" />
                        <path :d="outline" stroke="#ff4943" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" pathLength="100" stroke-dasharray="12 88" />
                    </svg>
                </div>

                <div class="hero-circuit-foot relative z-10 flex flex-wrap items-end justify-between gap-x-4 gap-y-3 border-t border-white/[0.07] px-6 py-5 sm:px-8 md:py-6">
                    <div class="min-w-0 flex-1">
                        <h2 class="mt-1.5 break-words font-display text-lg font-bold leading-tight text-zinc-100">{{ trackName || track.name }}</h2>
                        <p v-if="trackName && trackName !== track.name" class="mt-0.5 break-words text-[11px] font-semibold text-zinc-500">{{ track.name }}<template v-if="place"> · {{ place }}</template></p>
                        <GameSeasonChip :season="season" class="mt-2" />
                    </div>
                    <div class="flex shrink-0 items-end gap-4">
                        <div v-if="trackLength" class="text-right">
                            <div class="font-display text-xl font-black tabular-nums text-zinc-100">{{ trackLength }}</div>
                            <div class="text-[9px] uppercase tracking-widest text-zinc-500">километра</div>
                        </div>
                        <div v-if="trackElevation" class="hidden text-right lg:block">
                            <div class="font-display text-xl font-black tabular-nums text-zinc-300">{{ trackElevation }}<span class="ml-1 text-xs">м</span></div>
                            <div class="text-[9px] uppercase tracking-widest text-zinc-500">денивелация</div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </section>
</template>

<style scoped>
.lobby-hero {
    border-radius: 1rem;
    background-image: linear-gradient(120deg, rgba(255, 255, 255, 0.018), transparent 55%);
}

.hero-title {
    font-size: clamp(2rem, 3.8vw, 3.25rem);
    line-height: 1.08;
    letter-spacing: -0.045em;
}

.hero-circuit {
    background-color: #0c0d10;
    background-image:
        linear-gradient(rgba(255, 255, 255, 0.025) 1px, transparent 1px),
        linear-gradient(90deg, rgba(255, 255, 255, 0.025) 1px, transparent 1px);
    background-size: 28px 28px;
}

.hero-circuit::before {
    position: absolute;
    inset: 0;
    background: linear-gradient(180deg, #0c0d10, transparent 25%, transparent 70%, #0c0d10);
    content: '';
    pointer-events: none;
}

.circuit-crosshair {
    position: absolute;
    width: 12px;
    height: 12px;
    color: rgba(255, 255, 255, 0.2);
}

.circuit-crosshair::before,
.circuit-crosshair::after {
    position: absolute;
    background: currentColor;
    content: '';
}

.circuit-crosshair::before {
    top: 5px;
    width: 12px;
    height: 1px;
}

.circuit-crosshair::after {
    left: 5px;
    width: 1px;
    height: 12px;
}

.circuit-crosshair-top {
    top: 25px;
    left: 0;
}

.circuit-crosshair-bottom {
    right: 0;
    bottom: 25px;
}

kbd {
    display: inline-grid;
    min-width: 1.3rem;
    height: 1.3rem;
    place-items: center;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 3px;
    background: rgba(255, 255, 255, 0.03);
    font-family: inherit;
    color: #a1a1aa;
}

.hero-drive-arrow {
    transition: transform 180ms ease;
}

.hero-drive:hover .hero-drive-arrow {
    transform: translateX(3px);
}

/* A touch screen gets the touch line once the page knows (`touch`); until
   then (SSR, before mount) it shows no keys at all. */
@media (hover: none) and (pointer: coarse) {
    .hero-keys {
        display: none;
    }
}

/* A phone held sideways (about 320-380 px of viewport under the browser's
   bar, 133 px of it the site header and the page padding): „Карай сега“
   moves up to sit under the title, which drops to two lines, and lands in
   the first viewport. The copy follows the button; the circuit column keeps
   the track's name and fits its outline to the height the text column sets. */
@media (orientation: landscape) and (max-height: 500px) {
    .hero-main {
        padding-top: 0.875rem;
        padding-bottom: 0.875rem;
    }

    .hero-title {
        margin-top: 0.625rem;
        font-size: 1.625rem;
        line-height: 1.06;
    }

    /* The space after each <br> in the template keeps the words apart (Vue
       drops a line break between two tags, so the last one sits on the
       span's line). */
    .hero-title br {
        display: none;
    }

    .hero-cta {
        order: 1;
        margin-top: 0.875rem;
    }

    .hero-copy {
        order: 2;
        margin-top: 0.75rem;
    }

    .hero-keys,
    .hero-keys-touch {
        padding-top: 0.5rem;
    }

    .hero-circuit-head {
        padding-top: 0.875rem;
    }

    .hero-outline {
        min-height: 4.5rem;
        flex-basis: 0;
    }

    /* An explicit height: with `auto` an absolute SVG takes its square
       viewBox's height from its width and runs over the track's name. */
    .hero-outline .circuit-outline {
        position: absolute;
        inset: 0.25rem 0;
        height: calc(100% - 0.5rem);
    }

    .hero-circuit-foot {
        padding-top: 0.625rem;
        padding-bottom: 0.75rem;
    }
}

/* Sideways and narrower than md: the circuit column stacks under the button,
   so only the track's name and length stay. */
@media (orientation: landscape) and (max-height: 500px) and (max-width: 767px) {
    .hero-outline {
        display: none;
    }
}

@media (prefers-reduced-motion: reduce) {
    .hero-drive,
    .hero-drive-arrow {
        transition: none;
    }

    .hero-drive:hover .hero-drive-arrow {
        transform: none;
    }
}
</style>
