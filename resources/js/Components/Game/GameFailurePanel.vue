<script setup>
/**
 * The one place a game failure is explained. A fixed alert dialog in <body>,
 * so it is visible wherever the page is scrolled and outside the layout that
 * the game's other dialogs make inert. It takes focus and keeps it: the app
 * root behind it is inert while it is up, and Tab, Esc and any focus that
 * still strays are handled on the document, not only on the panel (a key
 * handler on the panel stops working the moment focus leaves it). Focus goes
 * back on close.
 *
 * `failure` is failureCopy.classify() output; `details` is
 * failureCopy.technicalDetails() output and is only displayed here, never
 * sent. The parent maps each emitted action id to a handler.
 */
import { ACTIONS } from '@/game/failureCopy.js';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';

defineOptions({ inheritAttrs: false });

const props = defineProps({
    failure: { type: Object, required: true },
    details: { type: Array, default: () => [] },
    // The parent is already acting on a button; a second press must not start a second game.
    busy: { type: Boolean, default: false },
});

const emit = defineEmits(['action']);

const id = useId();
const panel = ref(null);
const now = ref(Date.now());
const announcement = ref('');
const copyStatus = ref('');
let countdownTimer = null;
let returnFocusElement = null;

const actions = computed(() => (props.failure?.actions ?? []).filter((action) => ACTIONS.includes(action?.id)));
const hasClose = computed(() => actions.value.some((action) => action.id === 'close'));
const steps = computed(() => (props.failure?.steps ?? []).filter((step) => typeof step === 'string' && step !== ''));
const eyebrow = computed(() => {
    const text = ['load', 'probe', 'create', 'warmup'].includes(props.failure?.stage) ? 'Играта не тръгна' : 'Играта спря';

    // Said once: an eyebrow that repeats the title is noise, twice over for a screen reader.
    return text.toLocaleLowerCase('bg') === String(props.failure?.title ?? '').toLocaleLowerCase('bg') ? null : text;
});

const isWaiting = (action) => Number.isFinite(action?.waitUntil) && action.waitUntil > now.value;
const anyWaiting = computed(() => actions.value.some(isWaiting));

const countdown = (action) => {
    const seconds = Math.max(0, Math.ceil((action.waitUntil - now.value) / 1000));

    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

const buttonLabel = (action) => (isWaiting(action) ? `${action.label} (${countdown(action)})` : action.label);

const buttonClass = (action) => {
    if (action.id === 'close') {
        return 'text-zinc-400 hover:bg-zinc-800 hover:text-white';
    }
    if (action.primary) {
        return 'bg-red-600 text-white hover:bg-red-500';
    }

    return 'border border-zinc-700 text-zinc-200 hover:border-zinc-500 hover:text-white';
};

const stopCountdown = () => {
    if (countdownTimer !== null) {
        window.clearInterval(countdownTimer);
        countdownTimer = null;
    }
};

const startCountdown = () => {
    stopCountdown();
    now.value = Date.now();
    if (!anyWaiting.value) {
        return;
    }
    countdownTimer = window.setInterval(() => {
        now.value = Date.now();
        if (!anyWaiting.value) {
            stopCountdown();
            // Announced once, not every second: the live region would talk non-stop.
            announcement.value = 'Вече можеш да опиташ пак.';
            focusPrimary();
        }
    }, 1000);
};

// The content of a closed <details> still has layout boxes in Chrome (it is
// content-visibility: hidden), so getClientRects() alone counts its „Копирай"
// button as focusable. Only the <summary> of a closed <details> can take focus.
const insideClosedDetails = (element) => {
    const details = element.closest('details:not([open])');

    return details !== null && !(element.tagName === 'SUMMARY' && element.parentElement === details);
};

const isShown = (element) => (typeof element.checkVisibility === 'function'
    ? element.checkVisibility()
    : element.getClientRects().length > 0);

const focusableElements = () => {
    if (!panel.value) {
        return [];
    }

    return [...panel.value.querySelectorAll('button:not([disabled]), summary, [href], [tabindex]:not([tabindex="-1"])')]
        .filter((element) => !insideClosedDetails(element) && isShown(element));
};

function focusPrimary() {
    nextTick(() => {
        const primary = panel.value?.querySelector('[data-primary="true"]:not([disabled])');
        (primary ?? panel.value)?.focus?.({ preventScroll: true });
    });
}

const run = (action) => {
    if (props.busy || isWaiting(action)) {
        return;
    }
    emit('action', action.id);
};

// On the document: it keeps working even if focus got outside the panel.
const onKeydown = (event) => {
    if (event.key === 'Escape' && hasClose.value && !props.busy) {
        event.preventDefault();
        emit('action', 'close');

        return;
    }
    if (event.key !== 'Tab') {
        return;
    }
    const focusable = focusableElements();
    if (focusable.length === 0) {
        event.preventDefault();
        panel.value?.focus?.({ preventScroll: true });

        return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (!panel.value?.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
    } else if (event.shiftKey && (active === first || active === panel.value)) {
        event.preventDefault();
        last.focus();
    } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
    }
};

// Anything that still takes focus behind the dialog (a node outside the inert
// app root) hands it straight back.
const onFocusIn = (event) => {
    if (panel.value && event.target instanceof Node && !panel.value.contains(event.target)) {
        focusPrimary();
    }
};

// A press on the backdrop would move focus to <body>; the panel keeps it.
const onBackdropMouseDown = (event) => {
    if (event.target === event.currentTarget) {
        event.preventDefault();
    }
};

let appRoot = null;
let appRootWasInert = false;

const setAppInert = (inert) => {
    if (inert) {
        appRoot = document.getElementById('app');
        appRootWasInert = appRoot?.inert === true;
        if (appRoot) {
            appRoot.inert = true;
        }

        return;
    }
    if (appRoot) {
        appRoot.inert = appRootWasInert;
        appRoot = null;
    }
};

const detailsText = computed(() => props.details.map((row) => `${row.label}: ${row.value}`).join('\n'));

const copyDetails = async () => {
    try {
        await navigator.clipboard.writeText(detailsText.value);
        copyStatus.value = 'Копирано.';
    } catch {
        copyStatus.value = 'Копирането не успя — направи снимка на екрана.';
    }
};

watch(() => props.failure, () => {
    announcement.value = '';
    copyStatus.value = '';
    startCountdown();
    focusPrimary();
});

onMounted(() => {
    const active = document.activeElement;
    returnFocusElement = active instanceof HTMLElement && active !== document.body ? active : null;
    setAppInert(true);
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('focusin', onFocusIn);
    startCountdown();
    focusPrimary();
});

onBeforeUnmount(() => {
    stopCountdown();
    document.removeEventListener('keydown', onKeydown);
    document.removeEventListener('focusin', onFocusIn);
    setAppInert(false);
    // The parent may pick a better target (the track card) after this.
    if (returnFocusElement?.isConnected) {
        returnFocusElement.focus({ preventScroll: true });
    }
});
</script>

<template>
    <Teleport to="body">
        <div
            class="failure-layer fixed inset-0 z-[120] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
            @mousedown="onBackdropMouseDown"
        >
            <div
                ref="panel"
                role="alertdialog"
                aria-modal="true"
                :aria-labelledby="`${id}-title`"
                :aria-describedby="`${id}-message`"
                tabindex="-1"
                class="flex max-h-full w-full max-w-md flex-col overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-zinc-900 p-5 shadow-2xl outline-none sm:p-6"
            >
                <p v-if="eyebrow" class="mb-1.5 text-[10px] font-bold uppercase tracking-[0.22em] text-red-400">{{ eyebrow }}</p>
                <h2 :id="`${id}-title`" class="font-display text-lg font-bold text-white">{{ failure.title }}</h2>
                <div :id="`${id}-message`" class="mt-2 text-sm leading-relaxed text-zinc-300">
                    <p>{{ failure.message }}</p>
                    <ul v-if="steps.length" class="mt-3 flex flex-col gap-2">
                        <li v-for="step in steps" :key="step" class="flex gap-2">
                            <span class="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" aria-hidden="true"></span>
                            <span>{{ step }}</span>
                        </li>
                    </ul>
                </div>

                <div v-if="actions.length" class="mt-5 flex flex-wrap items-center gap-2">
                    <button
                        v-for="action in actions"
                        :key="action.id"
                        type="button"
                        :data-primary="action.primary ? 'true' : null"
                        :disabled="busy || isWaiting(action)"
                        class="min-h-11 rounded-xl px-4 py-2.5 text-sm font-semibold tabular-nums transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400 disabled:cursor-not-allowed disabled:opacity-50"
                        :class="[buttonClass(action), { 'ml-auto': action.id === 'close' }]"
                        @click="run(action)"
                    >
                        {{ buttonLabel(action) }}
                    </button>
                </div>
                <p class="sr-only" role="status" aria-live="polite">{{ announcement }}</p>

                <details v-if="details.length" class="group mt-5 rounded-xl border border-zinc-800 bg-zinc-950/60">
                    <summary class="cursor-pointer select-none rounded-xl px-3 py-2.5 text-xs font-semibold text-zinc-400 hover:text-zinc-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-400">
                        Технически подробности
                    </summary>
                    <div class="border-t border-zinc-800 px-3 pb-3 pt-2">
                        <p class="text-xs leading-relaxed text-zinc-400">
                            Остават само на това устройство — не ги изпращаме. Ако ни пишеш, направи снимка на екрана или ги копирай.
                        </p>
                        <dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                            <template v-for="row in details" :key="row.label">
                                <dt class="text-zinc-400">{{ row.label }}</dt>
                                <dd class="min-w-0 break-words font-mono text-zinc-300">{{ row.value }}</dd>
                            </template>
                        </dl>
                        <div class="mt-3 flex items-center gap-3">
                            <button
                                type="button"
                                class="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-400"
                                @click="copyDetails"
                            >
                                Копирай
                            </button>
                            <span class="text-xs text-zinc-400" role="status">{{ copyStatus }}</span>
                        </div>
                    </div>
                </details>
            </div>
        </div>
    </Teleport>
</template>

<style scoped>
/* Clear of the notch and the gesture bar, like the game's other dialogs. */
.failure-layer {
    padding-top: max(1rem, env(safe-area-inset-top, 0px));
    padding-right: max(1rem, env(safe-area-inset-right, 0px));
    padding-bottom: max(1rem, env(safe-area-inset-bottom, 0px));
    padding-left: max(1rem, env(safe-area-inset-left, 0px));
}
</style>
