<?php

declare(strict_types=1);

namespace App\Services\Game;

/**
 * Plan geometry of closed outlines: lists of [x, z] corners in metres, the
 * last one joined to the first.
 */
class PlanRing
{
    /** A corner that costs less than this share of the footprint goes even when the outline has few enough points. */
    private const IDLE_CORNER = 0.01;

    /** Two walls nearer to each other than this, metres, are in one plane for the depth buffer of a phone 700 m away. */
    private const SAME_PLANE = 0.1;

    /** Two walls look the same way when their normals differ by less than two degrees. */
    private const SAME_WAY = 0.9995;

    /**
     * @param  array<int, array<int, float>>  $ring
     */
    public static function area(array $ring): float
    {
        $sum = 0.0;
        $count = count($ring);

        for ($i = 0; $i < $count; $i++) {
            $a = $ring[$i];
            $b = $ring[($i + 1) % $count];
            $sum += $a[0] * $b[1] - $b[0] * $a[1];
        }

        return abs($sum / 2);
    }

    /**
     * The mean of the corners: what names an outline in config/game-landmarks.php.
     *
     * @param  array<int, array<int, float>>  $ring
     * @return array{0: float, 1: float}
     */
    public static function centre(array $ring): array
    {
        $x = 0.0;
        $z = 0.0;

        foreach ($ring as $point) {
            $x += $point[0];
            $z += $point[1];
        }

        return [$x / count($ring), $z / count($ring)];
    }

    /**
     * Ray casting: точка вътре в полигон.
     *
     * @param  array<int, array<int, float>>  $ring
     */
    public static function contains(array $ring, float $x, float $z): bool
    {
        $inside = false;
        $count = count($ring);

        for ($i = 0, $j = $count - 1; $i < $count; $j = $i++) {
            $xi = $ring[$i][0];
            $zi = $ring[$i][1];
            $xj = $ring[$j][0];
            $zj = $ring[$j][1];

            if (($zi > $z) !== ($zj > $z)
                && $x < ($xj - $xi) * ($z - $zi) / (($zj - $zi) ?: 1e-9) + $xi) {
                $inside = ! $inside;
            }
        }

        return $inside;
    }

    /**
     * How far a point stands from the outline; 0 inside it.
     *
     * @param  array<int, array<int, float>>  $ring
     */
    public static function distance(array $ring, float $x, float $z): float
    {
        return self::contains($ring, $x, $z) ? 0.0 : sqrt(self::edgeDistanceSquared($ring, $x, $z));
    }

    /**
     * @param  array<int, array<int, float>>  $ring
     */
    public static function edgeDistanceSquared(array $ring, float $x, float $z): float
    {
        $best = INF;
        $count = count($ring);

        for ($i = 0; $i < $count; $i++) {
            [$ax, $az] = $ring[$i];
            [$bx, $bz] = $ring[($i + 1) % $count];
            $dx = $bx - $ax;
            $dz = $bz - $az;
            $length = $dx * $dx + $dz * $dz;
            $t = $length > 0 ? (($x - $ax) * $dx + ($z - $az) * $dz) / $length : 0.0;
            $t = min(1.0, max(0.0, $t));
            $ex = $x - ($ax + $t * $dx);
            $ez = $z - ($az + $t * $dz);
            $best = min($best, $ex * $ex + $ez * $ez);
        }

        return $best;
    }

    /**
     * At most $limit points, rounded to 10 cm. The corner whose triangle is
     * the smallest goes first, so the footprint keeps its area; the sharpest
     * corners, which this replaced, kept 47 % of it in Las Vegas. A corner
     * whose loss would fold the outline over itself stays.
     *
     * Millimetres first: a round building has many equal corners, and the last
     * bits of the projection would decide between them.
     *
     * @param  array<int, array<int, float>>  $ring
     * @return array<int, array{0: float, 1: float}>
     */
    public static function simplify(array $ring, int $limit): array
    {
        $ring = array_map(fn (array $p): array => [round($p[0], 3), round($p[1], 3)], $ring);
        $idle = self::IDLE_CORNER * self::area($ring);

        while (count($ring) > 3) {
            $gone = self::leastCorner($ring, count($ring) <= $limit ? $idle : INF);

            if ($gone === null) {
                break;
            }

            array_splice($ring, $gone, 1);
        }

        return array_map(fn (array $p): array => [self::metres($p[0]), self::metres($p[1])], $ring);
    }

    /**
     * The pieces of an outline on the side of the line through $at that
     * $normal points to: a concave outline may fall into several.
     *
     * @param  array<int, array<int, float>>  $ring
     * @param  array{0: float, 1: float}  $at
     * @param  array{0: float, 1: float}  $normal
     * @return array<int, array<int, array<int, float>>>
     */
    public static function piecesBeyond(array $ring, array $at, array $normal): array
    {
        $count = count($ring);
        $depths = array_map(fn (array $p): float => ($p[0] - $at[0]) * $normal[0] + ($p[1] - $at[1]) * $normal[1], $ring);

        if (min($depths) >= 0) {
            return [$ring];
        }

        if (max($depths) < 0) {
            return [];
        }

        // One walk round the outline from a corner outside: every chain of
        // corners inside, with the marks on the line where it enters and leaves.
        $first = array_key_first(array_filter($depths, fn (float $depth): bool => $depth < 0));
        $chains = [];
        $chain = null;

        for ($k = 0; $k < $count; $k++) {
            $i = ($first + $k) % $count;
            $j = ($first + $k + 1) % $count;

            if (($depths[$i] < 0) !== ($depths[$j] < 0)) {
                $w = $depths[$i] / ($depths[$i] - $depths[$j]);
                $cut = [
                    $ring[$i][0] + ($ring[$j][0] - $ring[$i][0]) * $w,
                    $ring[$i][1] + ($ring[$j][1] - $ring[$i][1]) * $w,
                ];
                $mark = ($cut[0] - $at[0]) * -$normal[1] + ($cut[1] - $at[1]) * $normal[0];

                if ($depths[$j] >= 0) {
                    $chain = ['points' => [$cut], 'enter' => $mark];
                } else {
                    $chain['points'][] = $cut;
                    $chains[] = [...$chain, 'leave' => $mark];
                    $chain = null;
                }
            }

            if ($depths[$j] >= 0) {
                $chain['points'][] = $ring[$j];
            }
        }

        return self::joinChains($chains);
    }

    /**
     * The outline with those of its walls that lie in one plane with a wall of
     * $other, and look the same way, set back $by metres behind it. The scene
     * would draw both, and rounding would decide anew in every frame which one
     * shows. A neighbour in a row or a wall that two houses share back to back
     * is no such pair.
     *
     * @param  array<int, array<int, float>>  $ring
     * @param  array<int, array<int, float>>  $other
     * @return array<int, array<int, float>>
     */
    public static function behindWalls(array $ring, array $other, float $by): array
    {
        [$xs, $zs] = [array_column($ring, 0), array_column($ring, 1)];
        [$us, $ws] = [array_column($other, 0), array_column($other, 1)];

        // Most outlines are nowhere near each other.
        if (max(min($xs) - max($us), min($us) - max($xs), min($zs) - max($ws), min($ws) - max($zs)) > self::SAME_PLANE) {
            return $ring;
        }

        $walls = self::walls($ring);
        $fronts = self::walls($other);
        $back = array_map(
            fn (array $wall): float => array_filter($fronts, fn (array $front): bool => self::covers($front, $wall)) === [] ? 0.0 : $by,
            $walls,
        );

        if (max($back) === 0.0) {
            return $ring;
        }

        $count = count($ring);

        return array_map(function (int $i) use ($walls, $back, $count): array {
            $before = ($i - 1 + $count) % $count;
            ['along' => [$ax, $az], 'out' => [$px, $pz]] = $walls[$before];
            ['from' => [$x, $z], 'along' => [$bx, $bz], 'out' => [$qx, $qz]] = $walls[$i];
            $turn = $ax * $bz - $az * $bx;

            // The two walls run on in one line: the corner goes straight back.
            if (abs($turn) < 0.1) {
                $most = max($back[$before], $back[$i]);

                return [self::metres($x - $qx * $most), self::metres($z - $qz * $most)];
            }

            // Where the two lines meet once each has gone back by its own distance.
            $dx = $px * $back[$before] - $qx * $back[$i];
            $dz = $pz * $back[$before] - $qz * $back[$i];
            $slide = ($dx * $bz - $dz * $bx) / $turn;

            return [self::metres($x - $px * $back[$before] + $ax * $slide), self::metres($z - $pz * $back[$before] + $az * $slide)];
        }, array_keys($walls));
    }

    /** Rounds to the 10 cm the track files keep; never a negative zero, which JSON would write as -0. */
    public static function metres(float $value): float
    {
        return round($value, 1) + 0.0;
    }

    /**
     * The sides of an outline, each from its corner on: where it starts, how
     * long it is, which way it runs and which way it looks.
     *
     * @param  array<int, array<int, float>>  $ring
     * @return array<int, array{from: array{0: float, 1: float}, length: float, along: array{0: float, 1: float}, out: array{0: float, 1: float}}>
     */
    private static function walls(array $ring): array
    {
        $count = count($ring);
        $turn = array_sum(array_map(
            fn (array $a, array $b): float => $a[0] * $b[1] - $b[0] * $a[1],
            $ring,
            [...array_slice($ring, 1), $ring[0]],
        )) > 0 ? 1 : -1;

        return array_map(function (int $i) use ($ring, $count, $turn): array {
            [$ax, $az] = $ring[$i];
            [$bx, $bz] = $ring[($i + 1) % $count];
            $length = hypot($bx - $ax, $bz - $az) ?: 1.0;
            [$ux, $uz] = [($bx - $ax) / $length, ($bz - $az) / $length];

            return ['from' => [$ax, $az], 'length' => $length, 'along' => [$ux, $uz], 'out' => [$uz * $turn, -$ux * $turn]];
        }, range(0, $count - 1));
    }

    /**
     * Whether two walls look the same way out of one plane, over a metre and
     * more of their length.
     *
     * @param  array{from: array{0: float, 1: float}, length: float, along: array{0: float, 1: float}, out: array{0: float, 1: float}}  $front
     * @param  array{from: array{0: float, 1: float}, length: float, along: array{0: float, 1: float}, out: array{0: float, 1: float}}  $wall
     */
    private static function covers(array $front, array $wall): bool
    {
        ['from' => [$x, $z], 'along' => [$ux, $uz], 'out' => [$nx, $nz]] = $front;

        if ($nx * $wall['out'][0] + $nz * $wall['out'][1] < self::SAME_WAY) {
            return false;
        }

        [$dx, $dz] = [$wall['from'][0] - $x, $wall['from'][1] - $z];
        [$ex, $ez] = [$dx + $wall['along'][0] * $wall['length'], $dz + $wall['along'][1] * $wall['length']];

        if (max(abs($dx * $nx + $dz * $nz), abs($ex * $nx + $ez * $nz)) > self::SAME_PLANE) {
            return false;
        }

        [$start, $end] = [$dx * $ux + $dz * $uz, $ex * $ux + $ez * $uz];

        return min($front['length'], max($start, $end)) - max(0.0, min($start, $end)) > 1.0;
    }

    /**
     * The corner that costs the least area and may go, or null.
     *
     * @param  array<int, array<int, float>>  $ring
     */
    private static function leastCorner(array $ring, float $most): ?int
    {
        $count = count($ring);
        $losses = [];

        for ($i = 0; $i < $count; $i++) {
            [$px, $pz] = $ring[($i - 1 + $count) % $count];
            [$cx, $cz] = $ring[$i];
            [$qx, $qz] = $ring[($i + 1) % $count];
            $losses[] = abs(($px - $qx) * ($cz - $pz) - ($px - $cx) * ($qz - $pz)) / 2;
        }

        asort($losses);

        foreach ($losses as $i => $loss) {
            if ($loss > $most) {
                return null;
            }

            if (! self::wouldFold($ring, ($i - 1 + $count) % $count, ($i + 1) % $count)) {
                return $i;
            }
        }

        return null;
    }

    /**
     * Whether a straight edge from corner $from to corner $to, the one between
     * them gone, would cross another edge.
     *
     * @param  array<int, array<int, float>>  $ring
     */
    private static function wouldFold(array $ring, int $from, int $to): bool
    {
        $count = count($ring);
        $a = $ring[$from];
        $b = $ring[$to];
        $side = static fn (array $p, array $q, array $r): float => ($q[0] - $p[0]) * ($r[1] - $p[1]) - ($q[1] - $p[1]) * ($r[0] - $p[0]);

        for ($k = ($to + 1) % $count; ($k + 1) % $count !== $from && $k !== $from; $k = ($k + 1) % $count) {
            $c = $ring[$k];
            $d = $ring[($k + 1) % $count];

            if ($side($a, $b, $c) * $side($a, $b, $d) < 0 && $side($c, $d, $a) * $side($c, $d, $b) < 0) {
                return true;
            }
        }

        return false;
    }

    /**
     * The marks, sorted along the line, bound the inside in pairs: a chain
     * that leaves at one goes on with the chain that enters at its partner.
     *
     * @param  array<int, array{points: array<int, array<int, float>>, enter: float, leave: float}>  $chains
     * @return array<int, array<int, array<int, float>>>
     */
    private static function joinChains(array $chains): array
    {
        $marks = [];

        foreach ($chains as $n => $chain) {
            $marks[] = [$chain['enter'], $n, true];
            $marks[] = [$chain['leave'], $n, false];
        }

        usort($marks, fn (array $a, array $b): int => $a <=> $b);
        $next = [];

        foreach (array_chunk($marks, 2) as [$one, $other]) {
            [$leaving, $entering] = $one[2] ? [$other, $one] : [$one, $other];
            $next[$leaving[1]] = $entering[1];
        }

        $pieces = [];
        $used = [];

        foreach (array_keys($chains) as $start) {
            $points = [];

            for ($n = $start; ! isset($used[$n]); $n = $next[$n]) {
                $used[$n] = true;
                array_push($points, ...$chains[$n]['points']);
            }

            if ($points !== []) {
                $pieces[] = $points;
            }
        }

        return $pieces;
    }
}
