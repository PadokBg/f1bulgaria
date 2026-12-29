<?php

declare(strict_types=1);

namespace App\Listeners;

use App\Models\AuthEvent;
use Illuminate\Auth\Events\Failed;
use Illuminate\Auth\Events\Login;
use Illuminate\Auth\Events\Logout;
use Illuminate\Auth\Events\Registered;
use Illuminate\Http\Request;
use Throwable;

/**
 * Записва събитията от автентикацията в auth_events (одит лог).
 *
 * The framework finds the handle* methods here by itself (event discovery).
 * Never register the class by hand as well: every event is then written twice.
 */
class AuthEventSubscriber
{
    public function __construct(private readonly Request $request) {}

    public function handleRegistered(Registered $event): void
    {
        $this->record(AuthEvent::TYPE_REGISTERED, $event->user);
    }

    public function handleLogin(Login $event): void
    {
        $this->record(AuthEvent::TYPE_LOGIN, $event->user);
    }

    public function handleLogout(Logout $event): void
    {
        $this->record(AuthEvent::TYPE_LOGOUT, $event->user);
    }

    public function handleFailed(Failed $event): void
    {
        // Неуспешен вход: обикновено няма съвпаднал потребител — вадим имейла
        // от подадените креденшъли, за да видим кой акаунт е бил атакуван.
        $this->store([
            'user_id' => $event->user?->getAuthIdentifier(),
            'email' => $event->credentials['email'] ?? null,
            'type' => AuthEvent::TYPE_FAILED,
            'ip_address' => $this->request->ip(),
            'user_agent' => $this->request->userAgent(),
        ]);
    }

    private function record(string $type, mixed $user): void
    {
        $this->store([
            'user_id' => $user?->getAuthIdentifier(),
            'email' => $user->email ?? null,
            'type' => $type,
            'ip_address' => $this->request->ip(),
            'user_agent' => $this->request->userAgent(),
        ]);
    }

    /**
     * Одит логът никога не бива да събаря самата автентикация (напр. още
     * непусната миграция на прод) — докладваме грешката и продължаваме.
     *
     * @param  array<string, mixed>  $attributes
     */
    private function store(array $attributes): void
    {
        try {
            AuthEvent::create($attributes);
        } catch (Throwable $e) {
            report($e);
        }
    }
}
