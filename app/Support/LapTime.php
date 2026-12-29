<?php

declare(strict_types=1);

namespace App\Support;

/**
 * A game lap or race total as the copy prints it: 163075 → „2:43.075".
 *
 * Minutes are not padded and never roll into hours: a three-lap race total
 * („8:12.345") reads the same way as a single lap.
 */
final class LapTime
{
    public static function format(int $ms): string
    {
        return sprintf('%d:%06.3f', intdiv($ms, 60000), ($ms % 60000) / 1000);
    }
}
