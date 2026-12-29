<?php

declare(strict_types=1);

namespace App\Filament\Resources\GameFailures\Pages;

use App\Filament\Resources\GameFailures\GameFailureResource;
use Filament\Resources\Pages\ListRecords;

class ListGameFailures extends ListRecords
{
    protected static string $resource = GameFailureResource::class;

    public function getSubheading(): ?string
    {
        return 'Един ред = един срив, отчетен от браузъра — и от гости, и преди „Карай". Посетителят е дневен хеш, а браузърът и системата са без версия. Точен модел и суров текст на грешката не пазим: ако ти трябват, помоли играча за снимка на „Технически подробности". Записите се трият след 90 дни.';
    }
}
