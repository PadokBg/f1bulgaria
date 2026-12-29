<?php

declare(strict_types=1);

namespace App\Filament\Resources\GameLapReviews\Pages;

use App\Filament\Resources\GameLapReviews\GameLapReviewResource;
use Filament\Resources\Pages\ListRecords;

class ListGameLapReviews extends ListRecords
{
    protected static string $resource = GameLapReviewResource::class;

    public function getSubheading(): ?string
    {
        $fastBot = number_format((int) config('game.review.fast_bot_margin_ms', 1000) / 1000, 1, ',', '');
        $p1 = number_format((int) config('game.review.p1_margin_ms', 2000) / 1000, 1, ',', '');
        $hours = (int) config('game.review.auto_approve_hours', 48);

        return "Обиколки, които сървърното преиграване потвърди, но които изглеждат като бот: по-бързи от най-бързия бот с над {$fastBot} s "
            ."или първо място с над {$p1} s преднина. Те се броят в класацията веднага; значките и седмичният пост чакат. "
            ."„Одобри“ дава значките сега, „Отхвърли“ маха обиколката от класациите. Без решение обиколката се одобрява сама {$hours} ч след маркирането.";
    }
}
