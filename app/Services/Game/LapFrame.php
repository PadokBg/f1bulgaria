<?php

declare(strict_types=1);

namespace App\Services\Game;

/**
 * Where a point stands on the lap: lap metres, side and distance from the
 * centreline, and back.
 *
 * Axes are the track file's own (x east, z north). Row 0 is the start line,
 * rows are `spacing` metres apart; side 1 is right in the driving direction,
 * -1 is left, the same numbers the scene uses for its mirrored z.
 */
class LapFrame
{
    /** Cell size of the search grid, metres. */
    private const CELL = 100;

    /** Rings of cells a search looks at before it gives up: 6 km. */
    private const SEARCH_RINGS = 60;

    /** @var array<int, array{0: float, 1: float}> Unit driving direction per row */
    private array $directions = [];

    /** @var array<string, array<int, int>> */
    private array $cells = [];

    /**
     * @param  array<int, array<int, float>>  $rows  Centreline points [x, z], the start line first
     */
    public function __construct(
        public readonly array $rows,
        public readonly float $spacing,
        public readonly float $width,
    ) {
        $count = count($rows);

        foreach ($rows as $i => [$x, $z]) {
            [$px, $pz] = $rows[($i - 1 + $count) % $count];
            [$qx, $qz] = $rows[($i + 1) % $count];
            $dx = $qx - $px;
            $dz = $qz - $pz;
            $length = sqrt($dx * $dx + $dz * $dz) ?: 1.0;

            $this->directions[] = [$dx / $length, $dz / $length];
            $this->cells[$this->cellKey((int) floor($x / self::CELL), (int) floor($z / self::CELL))][] = $i;
        }
    }

    public function length(): float
    {
        return count($this->rows) * $this->spacing;
    }

    public function row(float $metre): int
    {
        return (int) floor($metre / $this->spacing) % count($this->rows);
    }

    /**
     * The nearest centreline point.
     *
     * @return array{0: int, 1: float} Its row and the distance to it
     */
    public function nearest(float $x, float $z): array
    {
        $cx = (int) floor($x / self::CELL);
        $cz = (int) floor($z / self::CELL);
        $best = INF;
        $index = -1;

        for ($ring = 0; $ring <= self::SEARCH_RINGS; $ring++) {
            if ($index >= 0 && ($ring - 1) * self::CELL > $best) {
                break;
            }

            foreach ($this->ringOfCells($cx, $cz, $ring) as $key) {
                foreach ($this->cells[$key] ?? [] as $i) {
                    $dx = $x - $this->rows[$i][0];
                    $dz = $z - $this->rows[$i][1];
                    $distance = sqrt($dx * $dx + $dz * $dz);

                    if ($distance < $best || ($distance === $best && $i < $index)) {
                        $best = $distance;
                        $index = $i;
                    }
                }
            }
        }

        return [$index, $best];
    }

    /**
     * A point $distance metres from the centreline on a side of a row, $along
     * metres further on.
     *
     * @return array{0: float, 1: float}
     */
    public function point(int $row, int $side, float $distance, float $along = 0.0): array
    {
        [$x, $z] = $this->rows[$row];
        [$tx, $tz] = $this->directions[$row];

        return [
            $x + $tz * $side * $distance + $tx * $along,
            $z - $tx * $side * $distance + $tz * $along,
        ];
    }

    public function sideOf(int $row, float $x, float $z): int
    {
        [$px, $pz] = $this->rows[$row];
        [$tx, $tz] = $this->directions[$row];

        return ($x - $px) * $tz - ($z - $pz) * $tx >= 0 ? 1 : -1;
    }

    /**
     * The driving direction of a row, a unit vector.
     *
     * @return array{0: float, 1: float}
     */
    public function direction(int $row): array
    {
        return $this->directions[$row];
    }

    /**
     * The direction that leads away from the road on a side of a row.
     *
     * @return array{0: float, 1: float}
     */
    public function outward(int $row, int $side): array
    {
        [$tx, $tz] = $this->directions[$row];

        return [$tz * $side, -$tx * $side];
    }

    /**
     * @return array<int, string>
     */
    private function ringOfCells(int $cx, int $cz, int $ring): array
    {
        if ($ring === 0) {
            return [$this->cellKey($cx, $cz)];
        }

        $keys = [];

        for ($step = -$ring; $step <= $ring; $step++) {
            $keys[] = $this->cellKey($cx + $step, $cz - $ring);
            $keys[] = $this->cellKey($cx + $step, $cz + $ring);
        }

        for ($step = -$ring + 1; $step < $ring; $step++) {
            $keys[] = $this->cellKey($cx - $ring, $cz + $step);
            $keys[] = $this->cellKey($cx + $ring, $cz + $step);
        }

        return $keys;
    }

    private function cellKey(int $cx, int $cz): string
    {
        return "{$cx}:{$cz}";
    }
}
