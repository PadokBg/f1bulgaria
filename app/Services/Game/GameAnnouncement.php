<?php

declare(strict_types=1);

namespace App\Services\Game;

use App\Support\Seo;
use Carbon\CarbonImmutable;
use LogicException;

/**
 * What the page in the game's place says while the game is locked and
 * announced (GameAccess): its props, its share card and the admin's note.
 */
class GameAnnouncement
{
    /**
     * In player-facing copy the game is just „Игра" (owner decision,
     * 23.09.2026; see config/seo.php). The same words as the lobby's eyebrow.
     */
    private const NAME = 'Игра';

    /** „11 януари в 10:30 ч.“: ends with its own full stop, so no sentence adds another. */
    private const DAY_AND_HOUR = 'j F \в H:i \ч.';

    private const PICTURE_DIRECTORY = 'images/game-announcement';

    /** Widths of each picture, all 16:9. A missing file drops out of the srcset. */
    private const PICTURE_WIDTHS = [640, 960, 1600];

    /**
     * File name => alt text. The first one is the hero, the second sits below
     * it. To change a picture, replace {name}-{width}.webp; without its files
     * the page simply shows none.
     *
     * @var array<string, string>
     */
    private const PICTURES = [
        'hero' => 'Кадър от играта: болидът на Падок излиза от завой край есенна гора под облачно небе',
        'second' => 'Кадър от играта: болидът на Падок на правата между високи дървета',
    ];

    private const SHARE_IMAGE = [
        'path' => 'images/og-game-announcement.jpg',
        'width' => 1200,
        'height' => 630,
        'alt' => 'Болидът на Падок на писта край есенна гора, с надпис „Новата версия идва“',
    ];

    public function __construct(
        private readonly GameAccess $access,
        private readonly Seo $seo,
    ) {}

    /**
     * serverNowMs is the base of the countdown, so a wrong device clock does
     * not move it. The words for the date are made here: the SSR server and
     * the browser would not agree on the time zone.
     *
     * @return array{announcement: array{name: string, opensAtMs: int, serverNowMs: int, dayLabel: string, dateLabel: string, dateLong: string, trackCount: int, pictures: list<array{src: string, srcset: string, alt: string}>}}
     */
    public function props(): array
    {
        $opensAt = $this->opensAt();

        return [
            'announcement' => [
                'name' => self::NAME,
                'opensAtMs' => $opensAt->getTimestampMs(),
                'serverNowMs' => CarbonImmutable::now()->getTimestampMs(),
                'dayLabel' => $this->label($opensAt, 'j F'),
                'dateLabel' => $this->label($opensAt, self::DAY_AND_HOUR),
                'dateLong' => $this->label($opensAt, 'j F Y \г. \в H:i \ч.').' българско време',
                'trackCount' => $this->trackCount(),
                'pictures' => $this->pictures(),
            ],
        ];
    }

    /**
     * The quiet strip on the home page, in the place of the game teaser. null
     * once the moment has passed, and for everybody who can open the game.
     *
     * @return array{name: string, dayLabel: string, trackCount: int, url: string}|null
     */
    public function strip(string $source): ?array
    {
        if (! $this->access->isAnnounced() || $this->access->isOpenToViewer() || ! $this->opensAt()->isFuture()) {
            return null;
        }

        return [
            'name' => self::NAME,
            'dayLabel' => $this->label($this->opensAt(), 'j F'),
            'trackCount' => $this->trackCount(),
            'url' => route('game', ['src' => $source], false),
        ];
    }

    /**
     * Title, texts and card of the announcement, over what ApplyRouteSeo took
     * from config/seo.php for the game itself (a shared /game?track=… would
     * otherwise still say „Карай"). The page stays indexable and canonical
     * stays /game, so the address keeps its place in the search engines. og:url
     * is /game for every link too: with an address for each track Facebook
     * would keep 24 cards of the announcement after the opening, not one.
     */
    public function applySeo(): void
    {
        $opensAt = $this->opensAt();
        $day = $this->label($opensAt, 'j F');

        $this->seo
            ->title("Новата версия на играта идва на {$day}")
            ->ogTitle("Новата версия на играта идва на {$day}")
            ->shareUrl(null)
            ->description("Отваряме на {$this->label($opensAt, self::DAY_AND_HOUR)} Истински писти с нова природа и градове, кокпит, дъжд и нощ, състезания и класации. Безплатно, в браузъра, без инсталация.");

        $file = public_path(self::SHARE_IMAGE['path']);

        if (is_file($file)) {
            $this->seo->image(
                asset(self::SHARE_IMAGE['path']).'?v='.filemtime($file),
                self::SHARE_IMAGE['width'],
                self::SHARE_IMAGE['height'],
                self::SHARE_IMAGE['alt'],
            );
        }
    }

    /**
     * The line over the game that only an admin gets while it is locked.
     *
     * @return array{dateLabel: string}
     */
    public function lockNotice(): array
    {
        return ['dateLabel' => $this->label($this->opensAt(), self::DAY_AND_HOUR)];
    }

    /** @return list<array{src: string, srcset: string, alt: string}> */
    private function pictures(): array
    {
        $pictures = [];

        foreach (self::PICTURES as $name => $alt) {
            $urls = [];

            foreach (self::PICTURE_WIDTHS as $width) {
                $path = self::PICTURE_DIRECTORY."/{$name}-{$width}.webp";
                $file = public_path($path);

                if (is_file($file)) {
                    $urls[$width] = "/{$path}?v=".filemtime($file);
                }
            }

            if ($urls === []) {
                continue;
            }

            $pictures[] = [
                'src' => $urls[array_key_last($urls)],
                'srcset' => implode(', ', array_map(
                    fn (string $url, int $width): string => "{$url} {$width}w",
                    $urls,
                    array_keys($urls),
                )),
                'alt' => $alt,
            ];
        }

        return $pictures;
    }

    private function trackCount(): int
    {
        return count((array) config('game.tracks', []));
    }

    private function label(CarbonImmutable $moment, string $format): string
    {
        return $moment->setTimezone(GameAccess::TIMEZONE)->locale('bg')->translatedFormat($format);
    }

    private function opensAt(): CarbonImmutable
    {
        return $this->access->opensAt()
            ?? throw new LogicException('The game has no announced opening (FEATURE_GAME_OPENS_AT).');
    }
}
