<script>
import { defineComponent } from 'vue';

/**
 * Renders the page's default slot in a component of its own. The reactive
 * reads of the page content are then tracked by this boundary's render effect
 * instead of the layout's, so page state that changes many times a second
 * (the game's 30 Hz HUD telemetry) no longer re-renders the header, the
 * mobile menu and the footer on every tick. It adds no DOM element, so the
 * game's `main > stage` and `layout > header/footer` queries are unchanged.
 * It must stay a stateful component: a functional one renders inside the
 * layout's effect and would isolate nothing.
 */
const LayoutContent = defineComponent({
    name: 'PublicLayoutContent',
    setup(_props, { slots }) {
        return () => slots.default?.();
    },
});
</script>

<script setup>
import BadgeAwardToast from '@/Components/Profile/BadgeAwardToast.vue';
import SurveyPromptCard from '@/Components/Feedback/SurveyPromptCard.vue';
import FlagIcon from '@/Components/FlagIcon.vue';
import NewsletterForm from '@/Components/Newsletter/NewsletterForm.vue';
import { hasRoute } from '@/utils/routes';
import { Link, usePage } from '@inertiajs/vue3';
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue';

const page = usePage();
// ZiggyVue's route(), the same function the template used to call. On the SSR
// server it carries that render's config, which the bare global does not.
const route = inject('route');
const user = computed(() => page.props.auth?.user);
const flashSuccess = computed(() => page.props.flash?.success);
// Картата-подкана за обратна връзка (SurveyPromptService решава кога).
// На /obratna-vrazka не се дублира с формата на самата страница.
const showSurveyPrompt = computed(
    () => Boolean(page.props.survey?.shouldPrompt) && !page.url.startsWith('/obratna-vrazka'),
);

// Основна навигация (винаги видима на десктоп) + справочна (под „Енциклопедия ▾").
// Елементите с `feature` се показват само ако флагът е включен (config/features.php).
// Принцип на разделяне: „живото" (следиш сезона, играеш) е отпред; справочното
// съдържание без времева стойност живее в „Енциклопедия".
const primaryNav = [
    // liveOnly: показва се единствено докато наистина тече сесия (liveNow
    // от сървъра) — не само при включен флаг.
    { label: 'На живо', route: 'live', live: true, feature: 'live_timing', liveOnly: true },
    { label: 'Новини', route: 'news.index' },
    { label: 'Календар', route: 'calendar' },
    { label: 'Класиране', route: 'standings' },
    // „Данни" стои до класирането, защото отговаря на следващия въпрос след
    // резултата: защо е станало така. В „Енциклопедия" би се загубило —
    // материалът има срок и се чете в дните след кръга.
    { label: 'Данни', route: 'racedata.index', feature: 'data_recap' },
    // Prediction league-ът е ядро на общността — стои в основната лента.
    { label: 'Прогнози', route: 'leaderboard' },
    { label: 'Куиз', route: 'quiz', feature: 'quiz' },
    { label: 'Игра', route: 'game', feature: 'game' },
    // Ф2 до Цолов — двете вървят заедно.
    { label: 'Формула 2', route: 'f2', feature: 'f2' },
    // tricolor: easter egg — името светва в бг трибагреника на hover.
    { label: 'Цолов', route: 'tsolov', feature: 'tsolov', flag: 'bg', tricolor: true },
];
const secondaryNav = [
    { label: 'Отбори', route: 'teams.index' },
    { label: 'Пилоти', route: 'drivers.index' },
    { label: 'Писти', route: 'circuits.index', feature: 'circuits' },
    { label: 'Сравни', route: 'compare.index', feature: 'compare' },
    { label: 'Дуели', route: 'rivalries.index', feature: 'rivalries' },
    { label: 'История', route: 'history', feature: 'history' },
    // „Инженерство" стои до „Речник": и двете обясняват, вместо да отчитат.
    { label: 'Инженерство', route: 'engineering.index', feature: 'engineering' },
    { label: 'Речник', route: 'terminology' },
];

const mobileOpen = ref(false);
const moreOpen = ref(false);
const moreRef = ref(null);

const features = computed(() => page.props.features ?? {});
// Показваме елемент само ако рутът съществува И (няма feature ИЛИ флагът е включен).
const liveNow = computed(() => Boolean(page.props.liveNow));
const visible = (i) => hasRoute(i.route)
    && (!i.feature || features.value[i.feature])
    && (!i.liveOnly || liveNow.value);

/**
 * The path of a URL without origin, query, hash or trailing slash ("/" for the
 * root). Ziggy hrefs are absolute and page.url is "/path?query", so both
 * reduce to the same key.
 */
const pathOf = (url) => url
    .replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*/i, '')
    .split(/[?#]/, 1)[0]
    .replace(/\/+$/, '') || '/';

// The active link and every href are worked out once per visit, here, and
// never in the template. route().current() per link in the template
// regex-matched the URL against the whole Ziggy route table for each item on
// every layout render: about a sixth of the phone's main thread while
// driving. page.url (not window.location) is also what the SSR render sees,
// so the server marks the same link active as the browser does on hydration.
// Every nav route is a parameterless GET whose path is unique among GET
// routes, so a path match equals route().current(name).
const currentPath = computed(() => pathOf(page.url));
const withHref = (item) => {
    const href = route(item.route);

    return { ...item, href, active: pathOf(href) === currentPath.value };
};
// From the game's page the sign-in and the sign-up lead back to it, as the
// result's own buttons do: a guest's lap waits there (usePendingGameRun.js).
const onGamePage = page.component === 'Game/Index';
const hrefs = {
    home: route('home'),
    search: route('search'),
    predictions: hasRoute('predictions.index') ? route('predictions.index') : null,
    profile: route('profile.edit'),
    login: onGamePage ? '/game/save-lap' : route('login'),
    register: route('register', onGamePage ? { src: 'game' } : {}),
    privacy: route('privacy'),
    terms: route('terms'),
    contact: route('contact'),
    feedback: hasRoute('feedback') ? route('feedback') : null,
};
const searchActive = computed(() => pathOf(hrefs.search) === currentPath.value);

const primary = computed(() => primaryNav.filter(visible).map(withHref));
const secondary = computed(() => secondaryNav.filter(visible).map(withHref));
const allItems = computed(() => [...primary.value, ...secondary.value]);

// The game page skips the footer banner photo: on landscape phones its 102 KB
// webp downloaded in parallel with the car model, on the load's critical path.
const showBannerPhoto = computed(() => page.component !== 'Game/Index');

// Футърът повтаря навигацията в две тематични колони. Не е украса: това е
// последното място, където човек, стигнал до дъното на страница, може да
// тръгне нанякъде вместо да затвори раздела.
const footerColumns = computed(() => [
    {
        heading: 'Сезонът',
        items: [
            { label: 'Новини', route: 'news.index' },
            { label: 'Календар', route: 'calendar' },
            { label: 'Класиране', route: 'standings' },
            { label: 'Данни', route: 'racedata.index', feature: 'data_recap' },
            { label: 'На живо', route: 'live', feature: 'live_timing', liveOnly: true },
            { label: 'Формула 2', route: 'f2', feature: 'f2' },
        ].filter(visible).map(withHref),
    },
    {
        heading: 'Енциклопедия',
        items: [
            { label: 'Пилоти', route: 'drivers.index' },
            { label: 'Отбори', route: 'teams.index' },
            { label: 'Писти', route: 'circuits.index', feature: 'circuits' },
            { label: 'Сравни', route: 'compare.index', feature: 'compare' },
            { label: 'Дуели', route: 'rivalries.index', feature: 'rivalries' },
            { label: 'История', route: 'history', feature: 'history' },
            { label: 'Инженерство', route: 'engineering.index', feature: 'engineering' },
            { label: 'Речник', route: 'terminology' },
        ].filter(visible).map(withHref),
    },
    {
        heading: 'Играй',
        items: [
            { label: 'Прогнози', route: 'leaderboard' },
            { label: 'Куиз', route: 'quiz', feature: 'quiz' },
            { label: 'Игра', route: 'game', feature: 'game' },
            { label: 'Цолов', route: 'tsolov', feature: 'tsolov' },
        ].filter(visible).map(withHref),
    },
].filter((column) => column.items.length > 0));

const onClickOutside = (e) => {
    if (moreRef.value && !moreRef.value.contains(e.target)) {
        moreOpen.value = false;
    }
};
onMounted(() => document.addEventListener('click', onClickOutside));
onBeforeUnmount(() => document.removeEventListener('click', onClickOutside));
</script>

<template>
    <div class="min-h-screen bg-[#0a0a0a] text-zinc-100">
        <header class="sticky top-0 z-30 border-b border-zinc-800/80 bg-black/70 backdrop-blur">
            <nav class="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3.5">
                <Link :href="hrefs.home" class="flex items-center font-display text-lg font-black tracking-tight">
                    <span>Падок</span>
                </Link>

                <div class="hidden items-center gap-3 lg:flex xl:gap-5">
                    <Link
                        v-for="item in primary"
                        :key="item.route"
                        :href="item.href"
                        prefetch="hover"
                        class="group flex items-center gap-1 whitespace-nowrap text-[13px] font-medium text-zinc-400 transition duration-200 hover:text-white xl:text-sm"
                        :class="{ 'text-white': item.active }"
                    >
                        <span v-if="item.live" class="relative flex h-2 w-2">
                            <span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
                            <span class="relative inline-flex h-2 w-2 rounded-full bg-red-600" />
                        </span>
                        <span :class="{ 'group-hover:bg-gradient-to-b group-hover:from-white group-hover:via-green-500 group-hover:to-red-600 group-hover:bg-clip-text group-hover:text-transparent': item.tricolor }">
                            {{ item.label }}
                        </span>
                        <FlagIcon v-if="item.flag" :code="item.flag" class="text-[11px]" />
                    </Link>

                    <div v-if="secondary.length" ref="moreRef" class="relative">
                        <button
                            type="button"
                            class="flex items-center gap-1 whitespace-nowrap text-[13px] font-medium text-zinc-400 transition hover:text-white xl:text-sm"
                            aria-haspopup="true"
                            :aria-expanded="moreOpen"
                            @click="moreOpen = !moreOpen"
                        >
                            Енциклопедия ▾
                        </button>
                        <div v-if="moreOpen" class="absolute right-0 z-40 mt-2 w-44 rounded-xl border border-zinc-800 bg-zinc-950 p-1.5 shadow-2xl">
                            <Link
                                v-for="item in secondary"
                                :key="item.route"
                                :href="item.href"
                                class="block rounded-lg px-3 py-2 text-sm text-zinc-300 transition hover:bg-zinc-800/60 hover:text-white"
                                :class="{ 'text-white': item.active }"
                                @click="moreOpen = false"
                            >
                                {{ item.label }}
                            </Link>
                        </div>
                    </div>
                </div>

                <div class="flex items-center gap-3 text-sm">
                    <!-- Иконка, не поле: лентата вече е плътна на lg, а
                         пълната форма живее на /tarsene. -->
                    <Link
                        :href="hrefs.search"
                        class="text-zinc-400 transition hover:text-white"
                        aria-label="Търсене"
                        :class="{ 'text-white': searchActive }"
                    >
                        <svg class="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z" />
                        </svg>
                    </Link>

                    <template v-if="user">
                        <!-- xl: на lg лентата с 8 линка + „Енциклопедия" не побира и този — има го и в /leaderboard. -->
                        <Link v-if="hrefs.predictions" :href="hrefs.predictions" class="hidden text-zinc-400 transition hover:text-white xl:block">
                            Моите прогнози
                        </Link>
                        <Link :href="hrefs.profile" class="max-w-[140px] truncate font-medium text-white">{{ user.name }}</Link>
                    </template>
                    <template v-else>
                        <Link :href="hrefs.login" class="text-zinc-400 transition hover:text-white">Вход</Link>
                        <Link
                            :href="hrefs.register"
                            class="rounded-md bg-red-600 px-3 py-1.5 font-medium text-white transition duration-200 hover:bg-red-500"
                        >
                            Регистрация
                        </Link>
                    </template>
                    <button
                        class="text-zinc-300 lg:hidden"
                        aria-label="Меню"
                        :aria-expanded="mobileOpen"
                        @click="mobileOpen = !mobileOpen"
                    >
                        <svg class="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16" /></svg>
                    </button>
                </div>
            </nav>

            <div v-show="mobileOpen" class="border-t border-zinc-800/80 lg:hidden">
                <div class="mx-auto flex max-w-6xl flex-col divide-y divide-zinc-800/50 px-4 py-1">
                    <Link
                        :href="hrefs.search"
                        class="flex min-h-[44px] items-center gap-1.5 py-3 text-sm font-medium text-zinc-300 transition hover:text-white"
                        @click="mobileOpen = false"
                    >
                        <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z" />
                        </svg>
                        Търсене
                    </Link>
                    <Link
                        v-for="item in allItems"
                        :key="item.route"
                        :href="item.href"
                        class="flex min-h-[44px] items-center gap-1.5 py-3 text-sm font-medium text-zinc-300 transition hover:text-white"
                        @click="mobileOpen = false"
                    >
                        <span v-if="item.live" class="h-2 w-2 rounded-full bg-red-600" />
                        {{ item.label }}
                        <FlagIcon v-if="item.flag" :code="item.flag" class="text-[11px]" />
                    </Link>

                    <!-- „Моите прогнози" е скрито под xl: в горната лента (мястото
                         не стига) — на телефон обаче няма къде другаде да се хване. -->
                    <Link
                        v-if="user && hrefs.predictions"
                        :href="hrefs.predictions"
                        class="flex min-h-[44px] items-center gap-1.5 py-3 text-sm font-medium text-zinc-300 transition hover:text-white"
                        @click="mobileOpen = false"
                    >
                        Моите прогнози
                    </Link>
                </div>
            </div>
        </header>

        <main class="mx-auto max-w-6xl px-4 py-8">
            <div
                v-if="flashSuccess"
                class="mb-6 rounded-lg border border-green-500/30 bg-green-500/10 px-4 py-3 text-sm text-green-300"
            >
                {{ flashSuccess }}
            </div>

            <SurveyPromptCard v-if="showSurveyPrompt" class="mb-6" />

            <LayoutContent><slot /></LayoutContent>
        </main>

        <footer class="mt-12 border-t border-zinc-800 py-8 text-center text-sm text-zinc-500">
            <!-- Същият контейнер като <main>: футърът е извън него и
                 без този wrapper колоните и банерът лепнат за ръбовете
                 на екрана на телефон. -->
            <div class="mx-auto max-w-6xl px-4">
                <section
                    class="relative mb-8 overflow-hidden rounded-2xl py-10 md:py-14"
                    :class="{ 'border border-zinc-800': !showBannerPhoto }"
                >
                    <picture v-if="showBannerPhoto" class="absolute inset-0 z-0">
                        <source media="(max-width: 767px)" srcset="/images/banners/newsletter/newsletter-750x400.webp" type="image/webp" />
                        <source media="(max-width: 767px)" srcset="/images/banners/newsletter/newsletter-750x400.jpg" type="image/jpeg" />
                        <source media="(min-width: 768px)" srcset="/images/banners/newsletter/newsletter-1200x300.webp" type="image/webp" />
                        <img
                            src="/images/banners/newsletter/newsletter-1200x300.jpg"
                            alt=""
                            class="h-full w-full object-cover"
                            loading="lazy"
                            aria-hidden="true"
                        />
                    </picture>

                    <!-- Тъмен градиент за четимост на текста върху снимката -->
                    <div v-if="showBannerPhoto" class="absolute inset-0 z-10 bg-gradient-to-r from-black/90 via-black/70 to-black/40" />

                    <div class="relative z-20 mx-auto max-w-4xl px-6 text-left md:px-8">
                        <h3 class="mb-2 font-display text-2xl font-bold text-white md:text-3xl">
                            Не пропускай нито един уикенд от Формула 1
                        </h3>
                        <p class="mb-4 text-base text-white/85 md:mb-6 md:text-lg">
                            Абонирай се за бюлетина — прегледи преди старта, резултати и анализи.
                        </p>
                        <NewsletterForm source="footer" />
                    </div>
                </section>
                <nav
                    v-if="footerColumns.length"
                    aria-label="Карта на сайта"
                    class="mb-10 flex flex-wrap justify-center gap-x-14 gap-y-8 text-left"
                >
                    <div v-for="column in footerColumns" :key="column.heading" class="min-w-[7.5rem]">
                        <h3 class="mb-3 font-display text-xs font-black uppercase tracking-[0.2em] text-zinc-500">
                            {{ column.heading }}
                        </h3>
                        <ul class="space-y-2">
                            <li v-for="item in column.items" :key="item.route">
                                <Link :href="item.href" class="text-sm text-zinc-400 transition hover:text-white">
                                    {{ item.label }}
                                </Link>
                            </li>
                        </ul>
                    </div>
                </nav>

                <p class="mx-auto max-w-xl">
                    Падок — независима общност на българските фенове на Формула 1.
                </p>
                <p class="mx-auto mt-2 max-w-xl text-xs text-zinc-500">
                    Падок е независим фен проект и не е свързан с Formula One Group, FIA или отборите.
                    F1® и FORMULA 1® са търговски марки на Formula One Licensing BV.
                </p>
                <div class="mt-5 flex items-center justify-center gap-4">
                    <a
                        href="https://www.facebook.com/padokbg"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Падок във Facebook"
                        class="text-zinc-500 transition hover:text-white"
                    >
                        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M22 12.06C22 6.5 17.52 2 12 2S2 6.5 2 12.06c0 5.02 3.66 9.18 8.44 9.94v-7.03H7.9v-2.91h2.54V9.85c0-2.52 1.5-3.92 3.79-3.92 1.1 0 2.24.2 2.24.2v2.47h-1.26c-1.24 0-1.63.78-1.63 1.57v1.89h2.78l-.45 2.91h-2.33V22c4.78-.76 8.44-4.92 8.44-9.94Z" />
                        </svg>
                    </a>
                    <a
                        href="https://www.instagram.com/padokbg"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Падок в Instagram"
                        class="text-zinc-500 transition hover:text-white"
                    >
                        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                            <rect x="3" y="3" width="18" height="18" rx="5" />
                            <circle cx="12" cy="12" r="4" />
                            <circle cx="17.2" cy="6.8" r="0.8" fill="currentColor" stroke="none" />
                        </svg>
                    </a>
                    <a
                        href="https://t.me/padokbg"
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Падок в Telegram"
                        class="text-zinc-500 transition hover:text-white"
                    >
                        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M12 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24Zm4.906 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212-.07-.062-.174-.041-.249-.024-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635Z" />
                        </svg>
                    </a>
                </div>
                <nav class="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-zinc-500">
                    <Link :href="hrefs.privacy" class="transition hover:text-zinc-300">Поверителност</Link>
                    <span class="text-zinc-700" aria-hidden="true">·</span>
                    <Link :href="hrefs.terms" class="transition hover:text-zinc-300">Условия за ползване</Link>
                    <span class="text-zinc-700" aria-hidden="true">·</span>
                    <Link :href="hrefs.contact" class="transition hover:text-zinc-300">Контакт</Link>
                    <!-- Само за логнати — формата изисква акаунт, а гост би отскочил в login. -->
                    <template v-if="user && hrefs.feedback">
                        <span class="text-zinc-700" aria-hidden="true">·</span>
                        <Link :href="hrefs.feedback" class="transition hover:text-zinc-300">Обратна връзка</Link>
                    </template>
                </nav>
            </div>
        </footer>

        <BadgeAwardToast />
    </div>
</template>
