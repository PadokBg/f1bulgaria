<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Services\Game\CircuitGeoJson;
use App\Services\Game\TrackFileLandmarks;
use App\Services\Game\TrackLandmarks;
use Illuminate\Console\Command;

/**
 * Rebuilds the roadside (the landmarks object) of the track files, offline.
 *
 * game:generate-tracks writes the whole file, points included. The points are
 * frozen: every lap on the boards was checked against them. So this command
 * replaces the text of one object and refuses a file whose other bytes are not
 * the ones config/game-landmarks.php pins.
 *
 * --check writes nothing and fails when a file is not what the cached map
 * answers and the config give, or is over its size line: a hand edit made in
 * the file itself, or a config change that was never built.
 */
class BuildTrackLandmarksCommand extends Command
{
    protected $signature = 'game:build-landmarks
        {slug? : Само тази писта (по подразбиране всички)}
        {--check : Не записва; проверява дали файловете отговарят на кеша и на config/game-landmarks.php}
        {--tracks= : Папка с файловете (по подразбиране public/game-tracks)}';

    protected $description = 'Прегражда ориентирите в файловете на пистите, без да пипа нищо друго в тях.';

    public function handle(CircuitGeoJson $geoJson, TrackLandmarks $landmarks, TrackFileLandmarks $files): int
    {
        /** @var array<string, array<string, mixed>> $tracks */
        $tracks = config('game.tracks');
        $slug = $this->argument('slug');

        if ($slug !== null && ! isset($tracks[$slug])) {
            $this->error("Няма писта с slug '{$slug}'.");

            return self::FAILURE;
        }

        $directory = $this->option('tracks') ?: public_path('game-tracks');
        $failed = 0;

        foreach ($slug === null ? array_keys($tracks) : [$slug] as $track) {
            try {
                $this->build($track, $tracks[$track], "{$directory}/{$track}.json", $geoJson, $landmarks, $files);
            } catch (\Throwable $e) {
                $this->error("{$track}: {$e->getMessage()}");
                $failed++;
            }
        }

        return $failed === 0 ? self::SUCCESS : self::FAILURE;
    }

    /**
     * @param  array<string, mixed>  $config
     */
    private function build(string $slug, array $config, string $path, CircuitGeoJson $geoJson, TrackLandmarks $landmarks, TrackFileLandmarks $files): void
    {
        $contents = is_file($path) ? (string) file_get_contents($path) : throw new \RuntimeException("липсва {$path}");
        $feature = $geoJson->features()[$config['feature']] ?? throw new \RuntimeException('липсва в GeoJSON');
        $spacing = (float) json_decode($contents, true, 512, JSON_THROW_ON_ERROR)['spacing'];

        $rest = $files->restHash($contents);
        $pinned = config("game-landmarks.tracks.{$slug}.rest");

        if ($rest !== $pinned) {
            throw new \RuntimeException("файлът извън ориентирите е {$rest}, а не {$pinned} — нищо не е записано");
        }

        $block = $landmarks->forFeature($slug, $feature, $config, $spacing)
            ?? throw new \RuntimeException('няма кеширан отговор — първо game:fetch-landmarks');
        $bare = $files->replace($contents, $block);
        $withFreeGround = $files->withFreeGround($bare, $block, $slug);
        $new = $withFreeGround ?? $bare;

        $size = strlen((string) gzencode($new, 9));
        $line = (int) config("game-landmarks.tracks.{$slug}.gzip");

        if ($size > $line) {
            throw new \RuntimeException("{$size} байта след gzip при таван {$line} — нищо не е записано");
        }

        if ($new !== $contents && $this->option('check')) {
            throw new \RuntimeException('ориентирите във файла не са тези от кеша и config/game-landmarks.php — пусни game:build-landmarks');
        }

        if ($new !== $contents) {
            $this->write($path, $new);
        }

        $this->line(sprintf(
            '%-14s %3d трибуни  %3d сгради  %3d дървета  %2d реда  %5d B gzip (таван %d)  останалото %s  %s',
            $slug,
            count($block['grandstands']),
            count($block['buildings']),
            count($block['trees']),
            count($block['scenery'] ?? []),
            $size,
            $line,
            $rest,
            $new === $contents ? 'без промяна' : 'записан',
        ));

        if (isset($block['near']) && $withFreeGround === null) {
            $this->warn("{$slug}: без таблица на свободната земя — node scripts/game/near-selftest.mjs --write-rooms, после пак game:build-landmarks");
        }
    }

    /** Whole or not at all: a half-written track file is a circuit nobody can drive. */
    private function write(string $path, string $contents): void
    {
        $temporary = "{$path}.new";

        if (file_put_contents($temporary, $contents) !== strlen($contents) || ! rename($temporary, $path)) {
            throw new \RuntimeException("неуспешен запис на {$path}");
        }
    }
}
