import '../css/app.css';
import 'flag-icons/css/flag-icons.min.css';
import './bootstrap';

import { createInertiaApp, router } from '@inertiajs/vue3';
import { resolvePageComponent } from 'laravel-vite-plugin/inertia-helpers';
import { createSSRApp, h } from 'vue';
import { ZiggyVue } from '../../vendor/tightenco/ziggy';
import { prefetchAllowed } from './game/lobbyPrefetch.js';

// Laravel's chunk prefetch (Vite::prefetch in AppServiceProvider) waits for
// this event instead of `load`: not on the game page, which loads its own
// chunk, car and track and needs every connection for them, and not where
// the connection asks for less (Data Saver, 2G, offline).
window.addEventListener(
    'load',
    () => {
        const gamePage = /^\/game(?:\/|$)/.test(window.location.pathname);
        if (!gamePage && prefetchAllowed(navigator)) {
            window.dispatchEvent(new Event('padok:prefetch'));
        }
    },
    { once: true },
);

const pages = import.meta.glob('./Pages/**/*.vue');

// The prefetch above leaves out what only the game needs (App\Support\SiteVite).
// Pointing at „Игра“ makes Inertia fetch the page's data; the page those data
// name (the game or its announcement) is fetched with them, for a quick click.
router.on('prefetched', ({ detail: { response, visit } }) => {
    if (visit.url.pathname !== '/game' || !prefetchAllowed(navigator)) {
        return;
    }

    try {
        const { component } = typeof response === 'string' ? JSON.parse(response) : response;
        pages[`./Pages/${component}.vue`]?.().catch(() => {});
    } catch {
        // Not a page (an error, a maintenance screen): the click will show it.
    }
});

// Заглавието е сървърно (App\Support\Seo) — при SPA навигация просто
// прилагаме новото от props-а, за да съвпада с това, което вижда Google.
router.on('navigate', (event) => {
    const title = event.detail.page?.props?.seoTitle;

    if (title) {
        document.title = title;
    }
});

createInertiaApp({
    resolve: (name) => resolvePageComponent(`./Pages/${name}.vue`, pages),
    // createSSRApp (не createApp) — хидратира сървърно рендерирания HTML,
    // вместо да го рендира наново. Работи и без SSR демона.
    setup({ el, App, props, plugin }) {
        return createSSRApp({ render: () => h(App, props) })
            .use(plugin)
            .use(ZiggyVue)
            .mount(el);
    },
    progress: {
        color: '#4B5563',
    },
});
