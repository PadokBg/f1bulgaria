<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * Колко писма е приел един доставчик (mailer от config/mail.php) за един ден.
 *
 * Денят е по UTC, защото така брои Resend: дневният лимит на безплатния план
 * се нулира в 00:00 UTC (02:00 или 03:00 софийско), а не 24 часа след
 * първото писмо. Виж MailQuota.
 *
 * @property int $id
 * @property string $day
 * @property string $mailer
 * @property int $sent
 * @property Carbon|null $exhausted_at
 */
class MailDailyUsage extends Model
{
    protected $fillable = [
        'day', 'mailer', 'sent', 'exhausted_at',
    ];

    protected function casts(): array
    {
        return [
            'sent' => 'integer',
            'exhausted_at' => 'datetime',
        ];
    }
}
