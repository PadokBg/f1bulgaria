<?php

declare(strict_types=1);

namespace App\Services\Game;

/**
 * From a circuit's GPS line to its centreline in metres: one projection and one
 * resampling for the road and for everything that stands beside it.
 *
 * game:generate-tracks and game:build-landmarks both start here. The anti-cheat
 * replays laps on the points this produces: a change in any of these formulas
 * changes them.
 */
class CircuitProjection
{
    /** Среден радиус на Земята (WGS84), метри. */
    private const EARTH_RADIUS = 6371008.8;

    /**
     * Centripetal Catmull-Rom. α=0.5 е задължително при GPS данни: uniform
     * (α=0) прави примки и cusps там, където точките са неравномерно гъсти,
     * а в OSM трасетата завоите са далеч по-плътни от правите.
     */
    private const ALPHA = 0.5;

    /**
     * Локална равнинна проекция (equirectangular около центъра на пистата).
     *
     * За обект от няколко километра изкривяването е под 0.5% — проверено
     * срещу обявените дължини на пистите.
     *
     * Връща функция, а не резултат, защото ориентирите трябва да минат през
     * ТОЧНО СЪЩАТА проекция като трасето. Различен център означава трибуни на
     * стотици метри от пистата.
     *
     * @param  array<int, array<int, float>>  $coords  [lon, lat]
     * @return callable(float, float): array{0: float, 1: float}
     */
    public function projectionFor(array $coords): callable
    {
        $lats = array_map(fn (array $c): float => (float) $c[1], $coords);
        $lons = array_map(fn (array $c): float => (float) $c[0], $coords);
        $lat0 = (min($lats) + max($lats)) / 2;
        $lon0 = (min($lons) + max($lons)) / 2;
        $k = cos(deg2rad($lat0));

        $rad = M_PI / 180 * self::EARTH_RADIUS;

        return static fn (float $lon, float $lat): array => [
            ($lon - $lon0) * $k * $rad,
            ($lat - $lat0) * $rad,
        ];
    }

    /**
     * @param  array<int, array<int, float>>  $coords  [lon, lat]
     * @return array<int, array<int, float>> [x, z] в метри
     */
    public function projectToMetres(array $coords, callable $project): array
    {
        return array_map(
            fn (array $c): array => $project((float) $c[0], (float) $c[1]),
            $coords
        );
    }

    /**
     * Centripetal Catmull-Rom през точките, после walk на равни разстояния.
     *
     * @param  array<int, array<int, float>>  $pts
     * @return array<int, array<int, float>>
     */
    public function resample(array $pts, float $spacing): array
    {
        $n = count($pts);
        if ($n < 4) {
            return $pts;
        }

        // Плътна дискретизация на сплайна: достатъчно ситна, че последвалият
        // arc-length walk да няма видима грешка при интерполацията.
        $dense = [];
        for ($i = 0; $i < $n; $i++) {
            $p0 = $pts[($i - 1 + $n) % $n];
            $p1 = $pts[$i];
            $p2 = $pts[($i + 1) % $n];
            $p3 = $pts[($i + 2) % $n];

            $segLength = hypot($p2[0] - $p1[0], $p2[1] - $p1[1]);
            $steps = max(2, (int) ceil($segLength / ($spacing / 4)));

            for ($s = 0; $s < $steps; $s++) {
                $dense[] = $this->catmullRom($p0, $p1, $p2, $p3, $s / $steps);
            }
        }

        return $this->walkEvenly($dense, $spacing);
    }

    /**
     * Which resampled point is the start line; the first GPS point is arbitrary.
     *
     * @param  float  $offset  Metres along the driving direction (config game.tracks.*.start_offset)
     */
    public function startRow(int $count, float $offset, float $spacing): int
    {
        if (abs($offset) < 1e-9 || $count === 0) {
            return 0;
        }

        $shift = (int) round($offset / $spacing) % $count;

        return $shift < 0 ? $shift + $count : $shift;
    }

    /**
     * Barry-Goldman пирамидална формула за Catmull-Rom с centripetal
     * параметризация. Връща точка при t ∈ [0,1] между $p1 и $p2.
     *
     * @param  array<int, float>  $p0
     * @param  array<int, float>  $p1
     * @param  array<int, float>  $p2
     * @param  array<int, float>  $p3
     * @return array<int, float>
     */
    private function catmullRom(array $p0, array $p1, array $p2, array $p3, float $t): array
    {
        $tj = static function (float $ti, array $a, array $b): float {
            $d = hypot($b[0] - $a[0], $b[1] - $a[1]);

            // Съвпадащи точки биха дали нулев интервал и деление на нула.
            return $ti + max($d, 1e-9) ** self::ALPHA;
        };

        $t0 = 0.0;
        $t1 = $tj($t0, $p0, $p1);
        $t2 = $tj($t1, $p1, $p2);
        $t3 = $tj($t2, $p2, $p3);

        $t = $t1 + ($t2 - $t1) * $t;

        $lerp = static fn (array $a, array $b, float $w): array => [
            $a[0] + ($b[0] - $a[0]) * $w,
            $a[1] + ($b[1] - $a[1]) * $w,
        ];

        $a1 = $lerp($p0, $p1, ($t - $t0) / ($t1 - $t0));
        $a2 = $lerp($p1, $p2, ($t - $t1) / ($t2 - $t1));
        $a3 = $lerp($p2, $p3, ($t - $t2) / ($t3 - $t2));
        $b1 = $lerp($a1, $a2, ($t - $t0) / ($t2 - $t0));
        $b2 = $lerp($a2, $a3, ($t - $t1) / ($t3 - $t1));

        return $lerp($b1, $b2, ($t - $t1) / ($t2 - $t1));
    }

    /**
     * Обхожда плътната полилиния и взима точка на всеки $spacing метра.
     *
     * Стъпката се коригира леко нагоре/надолу, за да се затвори цикълът точно
     * — иначе последният сегмент е с произволна дължина и колата „подскача"
     * при преминаване през стартовата линия.
     *
     * @param  array<int, array<int, float>>  $dense
     * @return array<int, array<int, float>>
     */
    private function walkEvenly(array $dense, float $spacing): array
    {
        $n = count($dense);
        $total = 0.0;
        for ($i = 0; $i < $n; $i++) {
            $a = $dense[$i];
            $b = $dense[($i + 1) % $n];
            $total += hypot($b[0] - $a[0], $b[1] - $a[1]);
        }

        $count = max(4, (int) round($total / $spacing));
        $step = $total / $count;

        $out = [$dense[0]];
        $target = $step;
        $travelled = 0.0;

        for ($i = 0; $i < $n && count($out) < $count; $i++) {
            $a = $dense[$i];
            $b = $dense[($i + 1) % $n];
            $segment = hypot($b[0] - $a[0], $b[1] - $a[1]);

            if ($segment < 1e-12) {
                continue;
            }

            while ($travelled + $segment >= $target && count($out) < $count) {
                $w = ($target - $travelled) / $segment;
                $out[] = [$a[0] + ($b[0] - $a[0]) * $w, $a[1] + ($b[1] - $a[1]) * $w];
                $target += $step;
            }

            $travelled += $segment;
        }

        return $out;
    }
}
