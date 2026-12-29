<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Services\Game\CircuitGeoJson;
use App\Services\Game\CircuitProjection;
use App\Services\Game\ElevationProfile;
use App\Services\Game\TrackFileLandmarks;
use App\Services\Game\TrackLandmarks;
use Illuminate\Console\Command;

/**
 * Генерира метричните данни за пистите за 3D играта.
 *
 * За разлика от circuits:generate-svgs (който нормализира към viewBox и губи
 * мащаба), тук изходът е в МЕТРИ — иначе физиката няма как да е реалистична,
 * а праговете за анти-чийт не значат нищо.
 *
 * Пайплайн: GPS полилиния → локална равнинна проекция → centripetal
 * Catmull-Rom → ресемплиране на равни разстояния → надморска височина от
 * кеша на game:fetch-elevation.
 *
 * Няма мрежа: всичко идва от файлове в storage, така че генерирането е
 * офлайн и възпроизводимо.
 */
class GenerateTrackDataCommand extends Command
{
    protected $signature = 'game:generate-tracks
        {--source= : Път до geojson (по подразбиране storage/app/bacinger-circuits.geojson)}
        {--output= : Изходна директория (по подразбиране public/game-tracks)}
        {--only= : Само тази писта (slug)}
        {--spacing=4.0 : Разстояние между точките след ресемплиране, в метри}
        {--flat : Игнорира надморската височина, дори когато е кеширана}';

    protected $description = 'Генерира метрични JSON данни за пистите, ползвани от 3D играта.';

    public function __construct(
        private readonly CircuitGeoJson $geoJson,
        private readonly CircuitProjection $projection,
        private readonly ElevationProfile $elevation,
        private readonly TrackLandmarks $landmarks,
        private readonly TrackFileLandmarks $files,
    ) {
        parent::__construct();
    }

    public function handle(): int
    {
        $output = $this->option('output') ?: public_path('game-tracks');
        $spacing = max(1.0, (float) $this->option('spacing'));

        if (! is_dir($output)) {
            mkdir($output, 0755, true);
        }

        try {
            $features = $this->geoJson->features($this->option('source'));
        } catch (\Throwable $e) {
            $this->error("Неуспешно зареждане на GeoJSON: {$e->getMessage()}");

            return self::FAILURE;
        }

        $only = $this->option('only');
        /** @var array<string, array<string, mixed>> $tracks */
        $tracks = config('game.tracks');

        if ($only !== null) {
            if (! isset($tracks[$only])) {
                $this->error("Няма писта с slug '{$only}'.");

                return self::FAILURE;
            }

            $tracks = [$only => $tracks[$only]];
        }

        $index = [];

        foreach ($tracks as $slug => $config) {
            if (! isset($features[$config['feature']])) {
                $this->warn("Липсва в GeoJSON: {$slug}");

                continue;
            }

            $feature = $features[$config['feature']];
            $track = $this->buildTrack($slug, $feature, $config, $spacing);

            $contents = json_encode($track, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
            $withFreeGround = $this->files->withFreeGround($contents, $track['landmarks'], $slug);
            file_put_contents("{$output}/{$slug}.json", $withFreeGround ?? $contents);

            if (isset($track['landmarks']['near']) && $withFreeGround === null) {
                $this->warn("{$slug}: без таблица на свободната земя — node scripts/game/near-selftest.mjs --write-rooms, после game:build-landmarks");
            }

            $stated = (float) ($feature['properties']['length'] ?? 0);
            $drift = $stated > 0 ? abs($track['length'] - $stated) / $stated * 100 : 0;

            $index[] = [
                'slug' => $slug,
                'name' => $feature['properties']['Name'] ?? $slug,
                'location' => $feature['properties']['Location'] ?? '',
                'length' => $track['length'],
                'elevation' => $track['elevation_range'],
            ];

            $this->line(sprintf(
                '%-14s %5.0f m  Δ%.2f%%  дениv %5.1f m  наклон %4.1f%%  %3d трибуни  %3d сгради  %3d дървета',
                $slug,
                $track['length'],
                $drift,
                $track['elevation_range'],
                $track['max_slope'] * 100,
                count($track['landmarks']['grandstands']),
                count($track['landmarks']['buildings']),
                count($track['landmarks']['trees']),
            ));
        }

        $generatedCount = count($index);
        $indexPath = "{$output}/index.json";

        if ($only !== null && is_file($indexPath)) {
            try {
                $existingIndex = json_decode(
                    (string) file_get_contents($indexPath),
                    true,
                    512,
                    JSON_THROW_ON_ERROR,
                );
            } catch (\JsonException $e) {
                $this->error("Невалиден каталог {$indexPath}: {$e->getMessage()}");

                return self::FAILURE;
            }

            if (! is_array($existingIndex) || ! array_is_list($existingIndex)) {
                $this->error("Невалиден каталог {$indexPath}: очаква се списък с писти.");

                return self::FAILURE;
            }

            foreach ($index as $generatedEntry) {
                $replaced = false;

                foreach ($existingIndex as $position => $existingEntry) {
                    if (($existingEntry['slug'] ?? null) !== $generatedEntry['slug']) {
                        continue;
                    }

                    $existingIndex[$position] = $generatedEntry;
                    $replaced = true;
                    break;
                }

                if (! $replaced) {
                    $existingIndex[] = $generatedEntry;
                }
            }

            $index = $existingIndex;
        }

        file_put_contents(
            $indexPath,
            json_encode($index, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)
        );

        $this->info($generatedCount.' писти генерирани в '.$output);

        return self::SUCCESS;
    }

    /**
     * @param  array<string, mixed>  $feature
     * @param  array<string, mixed>  $config
     * @return array<string, mixed>
     */
    private function buildTrack(string $slug, array $feature, array $config, float $spacing): array
    {
        $coords = $this->geoJson->withoutClosingDuplicate(
            $this->geoJson->longestLine($feature['geometry'])
        );

        $project = $this->projection->projectionFor($coords);
        $projected = $this->projection->projectToMetres($coords, $project);
        $resampled = $this->projection->resample($projected, $spacing);

        $heights = $this->heightsFor($slug, $config, $projected, count($resampled));

        $points = [];
        foreach ($resampled as $i => $point) {
            $points[] = [$point[0], $heights[$i] ?? 0.0, $point[1]];
        }

        $start = $this->projection->startRow(count($points), (float) ($config['start_offset'] ?? 0), $spacing);
        $points = [...array_slice($points, $start), ...array_slice($points, 0, $start)];

        $ys = array_column($points, 1);
        $range = $ys === [] ? 0.0 : max($ys) - min($ys);

        $landmarks = $this->landmarksFor($slug, $resampled, $project, $config, $spacing);

        return [
            'slug' => $slug,
            'name' => $feature['properties']['Name'] ?? $slug,
            'location' => $feature['properties']['Location'] ?? '',
            'length' => round(count($points) * $spacing, 1),
            'width' => (float) $config['width'],
            'spacing' => $spacing,
            'elevation_range' => round($range, 1),
            'max_slope' => round($this->maxSlope($points, $spacing), 4),
            'landmarks' => $landmarks,
            // [x, y, z] в метри; y е височина. Затворен цикъл — последната
            // точка НЕ повтаря първата, JS страната wrap-ва по модул.
            'points' => array_map(
                fn (array $p): array => [round($p[0], 2), round($p[1], 2), round($p[2], 2)],
                $points
            ),
        ];
    }

    /**
     * Височина за всяка ресемплирана точка.
     *
     * Профилът се почиства върху СУРОВИТЕ точки (там е мащабът на DEM-а), после
     * се пренася върху гъстата мрежа по нормализирано разстояние. Обратното —
     * първо сгъстяване, после филтриране — би изгладило истинските наклони.
     *
     * @param  array<string, mixed>  $config
     * @param  array<int, array<int, float>>  $projected
     * @return array<int, float>
     */
    private function heightsFor(string $slug, array $config, array $projected, int $resampledCount): array
    {
        if ($this->option('flat') || ($config['elevation'] ?? true) === false) {
            return array_fill(0, $resampledCount, 0.0);
        }

        $path = storage_path("app/game/elevation/{$slug}.json");

        if (! file_exists($path)) {
            return array_fill(0, $resampledCount, 0.0);
        }

        try {
            $cached = json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            $this->warn("{$slug}: повреден кеш на височините — трасето остава плоско");

            return array_fill(0, $resampledCount, 0.0);
        }

        $raw = $cached['elevations'] ?? [];

        if (count($raw) !== count($projected)) {
            $this->warn(sprintf(
                '%s: кешът е за %d точки, а трасето има %d — пусни game:fetch-elevation --force',
                $slug,
                count($raw),
                count($projected),
            ));

            return array_fill(0, $resampledCount, 0.0);
        }

        $segments = $this->segmentLengths($projected);

        $maxSlope = (float) ($config['max_slope'] ?? config('game.elevation.max_slope', 0.20));

        $cleaned = $this->elevation->clean(
            array_map(fn ($v) => $v === null ? null : (float) $v, $raw),
            $segments,
            $maxSlope,
            (int) config('game.elevation.smoothing_passes', 6),
        );

        $dense = $this->interpolateAlong($cleaned['profile'], $segments, $resampledCount);

        return $this->elevation->limitSlope($dense, (float) $this->option('spacing'), $maxSlope);
    }

    /**
     * Пренася профил, зададен върху рядка полилиния, върху N равноотдалечени
     * точки по същата крива.
     *
     * @param  array<int, float>  $profile
     * @param  array<int, float>  $segments
     * @return array<int, float>
     */
    private function interpolateAlong(array $profile, array $segments, int $count): array
    {
        $sourceCount = count($profile);

        // Кумулативно разстояние по суровата линия, нормализирано в [0,1).
        $cumulative = [0.0];
        $total = 0.0;
        for ($i = 0; $i < $sourceCount; $i++) {
            $total += $segments[$i];
            $cumulative[] = $total;
        }

        $out = [];

        for ($i = 0; $i < $count; $i++) {
            $target = ($i / $count) * $total;

            // Сегментът, в който пада целта.
            $k = 0;
            while ($k < $sourceCount - 1 && $cumulative[$k + 1] < $target) {
                $k++;
            }

            $spanStart = $cumulative[$k];
            $spanLength = max($cumulative[$k + 1] - $spanStart, 1e-9);
            $t = min(1.0, max(0.0, ($target - $spanStart) / $spanLength));

            $a = $profile[$k % $sourceCount];
            $b = $profile[($k + 1) % $sourceCount];

            // Smoothstep вместо линейна интерполация: премахва изломите на
            // всяка сурова точка, които иначе се усещат като стъпала.
            $t = $t * $t * (3 - 2 * $t);

            $out[] = $a + ($b - $a) * $t;
        }

        return $out;
    }

    /**
     * Дължина на всеки сегмент от полилинията, циклично.
     *
     * @param  array<int, array<int, float>>  $points
     * @return array<int, float>
     */
    private function segmentLengths(array $points): array
    {
        $count = count($points);
        $out = [];

        for ($i = 0; $i < $count; $i++) {
            $a = $points[$i];
            $b = $points[($i + 1) % $count];
            $out[] = hypot($b[0] - $a[0], $b[1] - $a[1]);
        }

        return $out;
    }

    /**
     * Най-стръмният наклон в готовото трасе (m/m).
     *
     * @param  array<int, array<int, float>>  $points
     */
    private function maxSlope(array $points, float $spacing): float
    {
        $count = count($points);
        $worst = 0.0;

        for ($i = 0; $i < $count; $i++) {
            $j = ($i + 1) % $count;
            $worst = max($worst, abs($points[$j][1] - $points[$i][1]) / $spacing);
        }

        return $worst;
    }

    /**
     * Ориентирите около трасето, ако са кеширани от game:fetch-landmarks.
     *
     * @param  array<int, array<int, float>>  $line
     * @param  array<string, mixed>  $config
     * @return array<string, mixed>
     */
    private function landmarksFor(string $slug, array $line, callable $project, array $config, float $spacing): array
    {
        $empty = ['grandstands' => [], 'buildings' => [], 'trees' => []];

        try {
            return $this->landmarks->forLine($slug, $line, $project, $config, $spacing) ?? $empty;
        } catch (\JsonException) {
            $this->warn("{$slug}: повреден кеш на ориентирите — пропускам ги");

            return $empty;
        }
    }
}
