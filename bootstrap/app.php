<?php

use App\Http\Middleware\ApplyRouteSeo;
use App\Http\Middleware\EnsureFeatureEnabled;
use App\Http\Middleware\HandleInertiaRequests;
use App\Http\Middleware\LockAnnouncedGame;
use App\Http\Middleware\RedirectToCanonicalHost;
use App\Http\Middleware\RequireAdminAccessKey;
use App\Http\Middleware\ShowGameAnnouncement;
use App\Services\Game\GameErrorWords;
use Illuminate\Contracts\Auth\Middleware\AuthenticatesRequests;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Middleware\AddLinkHeadersForPreloadedAssets;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware) {
        $middleware->web(prepend: [
            RedirectToCanonicalHost::class,
        ]);

        $middleware->web(append: [
            HandleInertiaRequests::class,
            AddLinkHeadersForPreloadedAssets::class,
            ApplyRouteSeo::class,
        ]);

        $middleware->alias([
            'feature' => EnsureFeatureEnabled::class,
            'game.lock' => LockAnnouncedGame::class,
            'game.announcement' => ShowGameAnnouncement::class,
        ]);

        // One-click отписване (RFC 8058): POST идва от пощенския доставчик,
        // без сесия и без начин да носи CSRF токен. Защитата на тези два
        // маршрута е самият токен, съответно подписаният URL.
        $middleware->validateCsrfTokens(except: [
            'newsletter/unsubscribe/*',
            'newsletter/email-stop/*',
        ]);

        // Скритата врата на /admin трябва да бяга ПРЕДИ auth middleware-а —
        // иначе priority сортирането пуска Authenticate пръв и гостите виждат
        // login redirect вместо 404.
        $middleware->prependToPriorityList(
            before: AuthenticatesRequests::class,
            prepend: RequireAdminAccessKey::class,
        );

        // The same for the locked game: a guest who posts a lap gets the 404,
        // not a detour through the login page.
        $middleware->prependToPriorityList(
            before: AuthenticatesRequests::class,
            prepend: LockAnnouncedGame::class,
        );
    })
    ->withExceptions(function (Exceptions $exceptions) {
        // A refused lap says why, in words for a player.
        $exceptions->respond(fn (Response $response, Throwable $e, Request $request): Response => GameErrorWords::apply($response, $request));
    })->create();
