<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Carbon;

/**
 * Масово писмо, което не се събра в дневния лимит на доставчика и чака
 * следващия ден. Праща го padok:send-mail-backlog (виж MailBacklog).
 *
 * Пази се целият Mailable, а не данните, от които е направен: отложеното
 * писмо трябва да е същото като пратените в същата вълна, без командата да
 * го сглобява наново на другия ден с други данни.
 *
 * @property int $id
 * @property string $campaign
 * @property int|null $user_id
 * @property string|null $email
 * @property string|null $payload
 * @property Carbon $not_before
 * @property Carbon|null $expires_at
 * @property int $attempts
 * @property string|null $last_error
 * @property Carbon|null $sent_at
 * @property Carbon|null $dropped_at
 * @property string|null $drop_reason
 */
class DeferredMail extends Model
{
    public const DROP_EXPIRED = 'expired';

    public const DROP_UNSUBSCRIBED = 'unsubscribed';

    public const DROP_UNREADABLE = 'unreadable';

    public const DROP_FAILED = 'failed';

    protected $fillable = [
        'campaign', 'user_id', 'email', 'payload', 'not_before', 'expires_at',
        'attempts', 'last_error', 'sent_at', 'dropped_at', 'drop_reason',
    ];

    protected function casts(): array
    {
        return [
            'not_before' => 'datetime',
            'expires_at' => 'datetime',
            'attempts' => 'integer',
            'sent_at' => 'datetime',
            'dropped_at' => 'datetime',
        ];
    }

    /**
     * @return BelongsTo<User, $this>
     */
    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    /**
     * Още не е тръгнало и не е отпаднало.
     *
     * @param  Builder<DeferredMail>  $query
     */
    public function scopePending(Builder $query): void
    {
        $query->whereNull('sent_at')->whereNull('dropped_at');
    }
}
