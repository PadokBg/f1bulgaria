<?php

declare(strict_types=1);

namespace App\Services\Telegram\Formatters;

use App\Services\Game\GameWeekPromo;
use App\Services\Telegram\TelegramText;
use App\Support\LapTime;
use App\Support\PublicName;
use Illuminate\Support\Collection;

/**
 * Постовете на играта в канала: старт на седмичното предизвикателство
 * (четвъртък) и резултатите му (понеделник). Три реални имена с времена са
 * социално доказателство на автопилот — пише се веднъж, работи всеки уикенд.
 *
 * The channel is public, so a member's name only ever leaves the site in its
 * short form („Иван П."), and every link carries UTM parameters: a channel
 * post is an external entry point (internal links use `src` instead). Links
 * are labelled anchors like every sibling formatter — a raw 100-character
 * UTM URL in a public channel reads as spam.
 */
class GameChallengeFormatter
{
    /** @var array{utm_source: string, utm_medium: string} */
    private const UTM = ['utm_source' => 'telegram', 'utm_medium' => 'social'];

    /** The official ghost's name (W3.6), the same as on the game's chip and result. */
    public const OFFICIAL_GHOST_NAME = 'Чичо Падок';

    /** The off-season rotation's name (owner, 22.12.2026), the same as in the lobby and on the home page. */
    public const OFF_SEASON_SERIES_NAME = 'Зимна купа';

    public function __construct(private readonly GameWeekPromo $promo) {}

    /**
     * Стартът на предизвикателството.
     *
     * An off-season (rotation) week has no race behind it, so its post says
     * F1 is on a break instead of „this weekend F1 races here", under the
     * rotation's own name. A race week that Formula 2 shares adds one line
     * about Tsolov: the Bulgarian on the same track is the hook no other
     * channel has.
     *
     * The official ghost has a name since W3.6 (owner answer D7-4): the post
     * says whose time the target is, while the number keeps its „Цел“ label,
     * the word every other placement uses. Read through GameWeekPromo, the
     * one source of the target, so the post and the teaser never disagree.
     *
     * @param  bool  $desktopHint  „най-добре на компютър" until phone reliability is verified on real devices
     * @param  bool  $offSeason  a rotation week (WeekTrackResolver::KIND_ROTATION), not a race week
     * @param  bool  $tsolovHere  Formula 2 races on this track this weekend (GameWeekPromo `tsolov_here`); ignored off-season
     */
    public function challenge(
        string $trackName,
        string $slug,
        bool $desktopHint = false,
        bool $offSeason = false,
        bool $tsolovHere = false,
    ): string {
        $lines = [
            '🏁 <b>'.($offSeason ? self::OFF_SEASON_SERIES_NAME.' · ' : '').'Пистата на седмицата: '.TelegramText::escape($trackName).'</b>',
            '',
            $offSeason
                ? 'Ф1 е в пауза, но при нас всяка седмица има нова писта.'
                : 'Този уикенд Ф1 кара тук — а ти колко бързо можеш?',
        ];

        if ($tsolovHere && ! $offSeason) {
            $lines[] = 'Тук кара и Никола Цолов — във Формула 2 🇧🇬';
        }

        $lines[] = 'Запиши обиколка в играта и влез в седмичната класация.';

        $targetMs = $this->promo->targetMs($slug);

        if ($targetMs !== null) {
            $lines[] = '⏱ Цел: <b>'.LapTime::format($targetMs).'</b> — времето на '.self::OFFICIAL_GHOST_NAME.'.';
        }

        if ($desktopHint) {
            $lines[] = 'Кара се в браузъра, без инсталация — най-добре на компютър.';
        }

        $lines[] = '';
        $lines[] = '🎮 '.$this->anchor($this->link($slug, 'game_challenge'), 'Карай в Падок →');

        return implode("\n", $lines);
    }

    /**
     * Резултатите: топ 3 соло обиколки, най-доброто състезание на седмицата
     * и линк за дуел срещу победителя. Всяка от двете части може да липсва.
     *
     * The race sits on its own line below the medals, never ranked with
     * them: a race is a total from the grid with penalties, a solo row is one
     * lap. The line names its board („Шампион, 3 обиколки“): races are ranked
     * per level and format, so the winner of a Новак sprint is said as such.
     *
     * @param  Collection<int, array{name: string, lap_ms: int, user_id: int, has_ghost: bool}>  $top
     * @param  array{name: string, total_ms: int, laps: int, board_label?: string}|null  $raceWinner  this week's best race only, never the all-time record
     */
    public function results(string $trackName, string $slug, Collection $top, ?array $raceWinner = null): string
    {
        $medals = ['🥇', '🥈', '🥉'];
        $lines = [
            '🏆 <b>Играта: резултати от '.TelegramText::escape($trackName).'</b>',
            '',
        ];

        foreach ($top->take(3)->values() as $i => $row) {
            $lines[] = sprintf(
                '%s %s — <b>%s</b>',
                $medals[$i] ?? '·',
                TelegramText::escape(PublicName::short($row['name'])),
                LapTime::format($row['lap_ms']),
            );
        }

        if ($raceWinner !== null) {
            if ($top->isNotEmpty()) {
                $lines[] = '';
            }

            $board = $raceWinner['board_label']
                ?? $raceWinner['laps'].' '.($raceWinner['laps'] === 1 ? 'обиколка' : 'обиколки');

            $lines[] = sprintf(
                '🏁 Състезание (%s): %s — <b>%s</b>',
                TelegramText::escape($board),
                TelegramText::escape(PublicName::short($raceWinner['name'])),
                LapTime::format($raceWinner['total_ms']),
            );
        }

        $winner = $top->first();
        $lines[] = '';
        if ($winner !== null && ($winner['has_ghost'] ?? false)) {
            $lines[] = '👻 '.$this->anchor(
                $this->link($slug, 'game_results', ['rival' => (string) $winner['user_id']]),
                'Дуел срещу победителя →',
            );
        } elseif ($winner !== null) {
            $lines[] = '🎮 '.$this->anchor($this->link($slug, 'game_results'), 'Бий времената им →');
        } else {
            // Race-only week: one name on the post, so „their times" would misread.
            $lines[] = '🎮 '.$this->anchor($this->link($slug, 'game_results'), 'Бий времето →');
        }

        return implode("\n", $lines);
    }

    /**
     * @param  array<string, string>  $query
     */
    private function link(string $slug, string $campaign, array $query = []): string
    {
        return $this->promo->url($slug, [...$query, ...self::UTM, 'utm_campaign' => $campaign]);
    }

    /** One anchor per line: TelegramText::chunk only splits between lines. */
    private function anchor(string $url, string $label): string
    {
        return '<a href="'.TelegramText::escape($url).'">'.TelegramText::escape($label).'</a>';
    }
}
