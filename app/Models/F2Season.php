<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class F2Season extends Model
{
    protected $fillable = ['year', 'is_current'];

    protected function casts(): array
    {
        return ['year' => 'integer', 'is_current' => 'boolean'];
    }

    public static function current(): ?self
    {
        return static::query()->where('is_current', true)->first()
            ?? static::query()->orderByDesc('year')->first();
    }

    /**
     * The current season, or the newest one that has such rows: from 1 January
     * f2:sync asks for the new year and makes a season with nothing in it.
     *
     * @param  'drivers'|'races'  $relation
     */
    public static function currentWith(string $relation): ?self
    {
        return static::query()->whereHas($relation)->orderByDesc('year')->first() ?? static::current();
    }

    /** The newest season in which the driver has a place in the standings. */
    public static function lastRanking(string $driverSlug): ?self
    {
        return static::query()
            ->whereHas('drivers', fn (Builder $query) => $query
                ->where('slug', $driverSlug)
                ->whereNotNull('position'))
            ->orderByDesc('year')
            ->first();
    }

    /** @return HasMany<F2Team, $this> */
    public function teams(): HasMany
    {
        return $this->hasMany(F2Team::class);
    }

    /** @return HasMany<F2Driver, $this> */
    public function drivers(): HasMany
    {
        return $this->hasMany(F2Driver::class);
    }

    /** @return HasMany<F2Race, $this> */
    public function races(): HasMany
    {
        return $this->hasMany(F2Race::class);
    }
}
