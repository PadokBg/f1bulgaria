<?php

declare(strict_types=1);

return [

    /*
    |--------------------------------------------------------------------------
    | Routes the browser never needs
    |--------------------------------------------------------------------------
    | @routes embeds the route table in every HTML page, and the SSR bundle
    | gets the same table from `php artisan ziggy:generate`. route().current()
    | regex-matches the URL against the table entry by entry, so admin and
    | framework internals cost bytes and main-thread time on every public page
    | and publish the admin panel's surface to anyone who views the source.
    |
    | Only names that no file in resources/js passes to route() or hasRoute()
    | belong here: an excluded name throws in route() and turns hasRoute()
    | false, which silently hides a nav item. Grep before adding a pattern.
    | PHP's route() and Filament are not affected by this list.
    */

    'except' => [
        'filament.*',
        'livewire.*',
        // Livewire's update endpoint, named with its "default" route prefix.
        'default.livewire.*',
        'sanctum.*',
        // The local disk's serve and upload routes (storage/{path}).
        'storage.*',
        // Laravel Boost's browser-log endpoint (dev only).
        'boost.*',
    ],

];
