<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Models\Race;
use App\Models\User;
use App\Services\Game\GameFeedbackService;
use App\Services\Game\GameLobbyAssets;
use App\Services\Game\GameLobbyState;
use App\Services\Game\GameWeekPromo;
use App\Services\Game\WeekTrackResolver;
use App\Services\Predictions\PredictionCtaService;
use Carbon\CarbonImmutable;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Inertia\Inertia;
use Inertia\Response;

class GameController extends Controller
{
    public function __construct(private readonly WeekTrackResolver $weekTrack) {}

    /**
     * Каталогът на пистите се генерира от `php artisan game:generate-tracks`.
     *
     * Самите точки на трасето НЕ минават през Inertia — те са стотици
     * килобайта и клиентът ги тегли директно от public/, само за избраната
     * писта.
     */
    public function index(
        Request $request,
        GameFeedbackService $feedback,
        GameLobbyState $lobby,
        GameLobbyAssets $lobbyAssets,
        GameWeekPromo $promo,
        PredictionCtaService $predictionCta,
    ): Response {
        /** @var User|null $user */
        $user = $request->user();
        $tracks = $this->tracks();

        // Кой влиза (вкл. гости) се брои от клиента — POST /game/visit при
        // mount; тук hover prefetch-ът на менюто е неразличим от истинско влизане.
        return Inertia::render('Game/Index', [
            'tracks' => $tracks,
            'weekTrack' => $this->weekTrack->slug(),
            // 'race' | 'rotation' | null: an off-season rotation week has no
            // race weekend, so the lobby must not call it „Уикендът".
            'weekTrackKind' => $this->weekTrack->kind(),
            'gameFeedback' => $feedback->prompt($user),
            // Версиите идват от сървъра, а не от import на sim.js: заделеният
            // бег на гост се проверява още в лобито, а физиката се зарежда
            // чак когато човек натисне „Карай".
            'simVersion' => (int) config('game.sim_version', 3),
            'raceVersion' => (int) config('game.race_version', 2),
            // The first-minute plan: firstRunTrack, hasCountedLap, freeTracks
            // and trackNames, plus the season (seasonTracks, lapRecords).
            // Top-level props on purpose — tracks[] stays exactly the
            // catalogue's metadata.
            ...$lobby->props($user, $tracks),
            // Formula 2, and so Tsolov, races on this week's track (H2).
            'tsolovHere' => (bool) ($promo->current()['tsolov_here'] ?? false),
            'nextPredictionCta' => $this->nextPredictionCta($predictionCta->next($user)),
            // What the lobby fetches into the HTTP cache once a visitor stays
            // (lobbyPrefetch.js): the Game chunk, the engine worklet and the
            // car, at the exact URLs the game requests.
            'lobbyAssets' => $lobbyAssets->urls($request),
        ]);
    }

    /**
     * The prediction league's invitation, shaped for the lobby and the result
     * dialog (W5.11). The link is the server's, as on the home banner: the
     * race page for a player, registration for a guest.
     *
     * @param  array{race: Race, url: string, lockAt: CarbonImmutable|null, guest: bool}|null  $cta
     * @return array{raceNameBg: string, lockAtUtc: string|null, guest: bool, url: string}|null
     */
    private function nextPredictionCta(?array $cta): ?array
    {
        if ($cta === null) {
            return null;
        }

        return [
            'raceNameBg' => $cta['race']->name_bg,
            'lockAtUtc' => $cta['lockAt']?->utc()->toIso8601String(),
            'guest' => $cta['guest'],
            'url' => $cta['url'],
        ];
    }

    /**
     * @return array<int, array{slug: string, name: string, location: string, length: float}>
     */
    private function tracks(): array
    {
        return Cache::remember('game.tracks.index', now()->addHour(), function (): array {
            $path = public_path('game-tracks/index.json');

            if (! file_exists($path)) {
                return [];
            }

            try {
                return json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
            } catch (\JsonException) {
                return [];
            }
        });
    }
}
