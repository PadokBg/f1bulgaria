<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Models\User;
use App\Services\Game\LeaderboardService;
use App\Support\LapTime;
use App\Support\Seo;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Прилага SEO дефолтите за статичните страници от config/seo.php.
 *
 * Върви ПРЕДИ контролера, така че динамичните страници (новина, пилот, отбор)
 * спокойно презаписват стойностите в самия контролер.
 */
class ApplyRouteSeo
{
    public function handle(Request $request, Closure $next): Response
    {
        // Seo е scoped singleton — при long-lived runtime (Octane) контейнерът
        // преживява заявката. Без този reset canonical/og:type/JSON-LD от
        // предишната страница изтичат в следващата.
        app(Seo::class)->reset();

        $name = $request->route()?->getName();

        if ($name !== null) {
            // ВАЖНО: config("seo.{$name}") НЕ работи — имената на рутовете
            // съдържат точки ('teams.index'), а config() ги тълкува като
            // вложени ключове. Взимаме масива и търсим по литерален ключ.
            /** @var array{title:?string, description:?string, social_title?:?string, image?:array{path:string, width?:int, height?:int, alt?:string}, track_preview?:array{image:array{path:string, width?:int, height?:int, alt?:string}, social_title:string, rival_description:string}}|null $meta */
            $meta = config('seo')[$name] ?? null;

            if ($meta !== null) {
                $seo = app(Seo::class)
                    ->title($meta['title'] ?? null)
                    ->description($meta['description'] ?? null)
                    ->ogTitle($meta['social_title'] ?? null);

                if (isset($meta['image']['path'])) {
                    $this->applyImage($seo, $meta['image']);
                }

                if (isset($meta['track_preview'])) {
                    $this->applyTrackPreview($request, $seo, $meta['track_preview']);
                }
            } elseif (! $request->routeIs('*.show', 'races.show', 'f2.*', 'profiles.show')) {
                // Липсващ запис за статична страница е пропуск, не дизайн —
                // в local го правим шумно, за да не тръгне с дефолтно заглавие.
                if (config('app.debug') && $request->isMethod('GET')) {
                    logger()->debug("Липсва config/seo.php запис за рут [{$name}].");
                }
            }
        }

        return $next($request);
    }

    /**
     * A page-specific share card from public/.
     *
     * A missing file keeps the default banner: an og:image that 404s leaves
     * the card with no picture at all, and Facebook caches that first scrape.
     * The URL carries a content hash because the platforms cache the image
     * by URL, so a regenerated card would otherwise never be fetched again.
     *
     * @param  array{path:string, width?:int, height?:int, alt?:string}  $image
     */
    private function applyImage(Seo $seo, array $image): void
    {
        $file = public_path($image['path']);

        if (! is_file($file)) {
            return;
        }

        $version = substr((string) hash_file('xxh3', $file), 0, 12);

        $seo->image(
            asset($image['path']).'?v='.$version,
            $image['width'] ?? null,
            $image['height'] ?? null,
            $image['alt'] ?? null,
        );
    }

    /**
     * A link to one track of the game (/game?track=monza) previews that
     * track: its own card and its Bulgarian name in the share title. A duel
     * link (&rival=<id>) also names the rival and their best counted lap
     * there, the ghost the friend is about to race. A slug that is not a
     * catalogue track with a Bulgarian name keeps the page's tags; the search
     * title and the canonical never change, so to a search engine every
     * variant is the one /game. Only og:url names the track and the rival (and
     * no utm label), or Facebook would show the card of the bare /game.
     *
     * @param  array{image:array{path:string, width?:int, height?:int, alt?:string}, social_title:string, rival_description:string}  $preview
     */
    private function applyTrackPreview(Request $request, Seo $seo, array $preview): void
    {
        $slug = $request->query('track');
        $names = (array) config('game-track-names-bg', []);

        if (! is_string($slug) || ! array_key_exists($slug, (array) config('game.tracks', [])) || ! is_string($names[$slug] ?? null)) {
            return;
        }

        $name = $names[$slug];

        $this->applyImage($seo, [...$preview['image'], 'path' => strtr($preview['image']['path'], [':slug' => $slug])]);
        $seo->ogTitle(strtr($preview['social_title'], [':name' => $name]));

        $address = ['track' => $slug];
        $rival = $this->countedRival($request->query('rival'), $slug);

        if ($rival !== null) {
            $address['rival'] = $rival['id'];

            // One pass: a member called „:time" stays „:time".
            $seo->description(strtr($preview['rival_description'], [
                ':player' => $rival['name'],
                ':name' => $name,
                ':time' => LapTime::format($rival['ms']),
            ]));
        }

        $seo->shareUrl($seo->resolvedCanonical().'?'.http_build_query($address));
    }

    /**
     * The duel rival of a share link (digits only, as the game page reads
     * `rival`) when they are a member in good standing with a counted lap on
     * the track: their public name and best lap.
     *
     * @return array{id:int, name:string, ms:int}|null
     */
    private function countedRival(mixed $id, string $slug): ?array
    {
        if (! is_string($id) || preg_match('/^\d{1,10}$/', $id) !== 1 || (int) $id < 1) {
            return null;
        }

        $user = User::query()->whereKey((int) $id)->whereNull('banned_at')->first(['id', 'name']);

        if ($user === null) {
            return null;
        }

        $bestMs = app(LeaderboardService::class)->userBestMs($user, $slug);

        return $bestMs === null ? null : ['id' => $user->id, 'name' => $user->publicName(), 'ms' => $bestMs];
    }
}
