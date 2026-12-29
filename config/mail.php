<?php

return [

    /*
    |--------------------------------------------------------------------------
    | Default Mailer
    |--------------------------------------------------------------------------
    |
    | This option controls the default mailer that is used to send all email
    | messages unless another mailer is explicitly specified when sending
    | the message. All additional mailers can be configured within the
    | "mailers" array. Examples of each type of mailer are provided.
    |
    */

    'default' => env('MAIL_MAILER', 'log'),

    /*
    |--------------------------------------------------------------------------
    | Mailer Configurations
    |--------------------------------------------------------------------------
    |
    | Here you may configure all of the mailers used by your application plus
    | their respective settings. Several examples have been configured for
    | you and you are free to add your own as your application requires.
    |
    | Laravel supports a variety of mail "transport" drivers that can be used
    | when delivering an email. You may specify which one you're using for
    | your mailers below. You may also add additional mailers if needed.
    |
    | Supported: "smtp", "sendmail", "mailgun", "ses", "ses-v2",
    |            "postmark", "resend", "log", "array",
    |            "failover", "roundrobin"
    |
    */

    'mailers' => [

        'smtp' => [
            'transport' => 'smtp',
            'scheme' => env('MAIL_SCHEME'),
            'url' => env('MAIL_URL'),
            'host' => env('MAIL_HOST', '127.0.0.1'),
            'port' => env('MAIL_PORT', 2525),
            'username' => env('MAIL_USERNAME'),
            'password' => env('MAIL_PASSWORD'),
            'timeout' => null,
            'local_domain' => env('MAIL_EHLO_DOMAIN', parse_url(env('APP_URL', 'http://localhost'), PHP_URL_HOST)),
        ],

        'ses' => [
            'transport' => 'ses',
        ],

        'postmark' => [
            'transport' => 'postmark',
            // 'message_stream_id' => env('POSTMARK_MESSAGE_STREAM_ID'),
            // 'client' => [
            //     'timeout' => 5,
            // ],
        ],

        'resend' => [
            'transport' => 'resend',
        ],

        // Масовите писма (`bulk_mailer` по-долу). Безплатният план приема 200 на ден.
        'mailjet' => [
            'transport' => 'smtp',
            'host' => env('MAILJET_HOST', 'in-v3.mailjet.com'),
            'port' => (int) env('MAILJET_PORT', 587),
            'username' => env('MAILJET_KEY'),
            'password' => env('MAILJET_SECRET'),
            // Без криптиране ключовете не тръгват: по-добре отказ, отколкото ключ в чист текст.
            'require_tls' => true,
            'timeout' => 15,
            'local_domain' => env('MAIL_EHLO_DOMAIN', parse_url(env('APP_URL', 'http://localhost'), PHP_URL_HOST)),
            // Спират следенето на отваряния и кликове (AddMailerHeaders).
            'headers' => [
                'X-Mailjet-TrackOpen' => '0',
                'X-Mailjet-TrackClick' => '0',
            ],
        ],

        'sendmail' => [
            'transport' => 'sendmail',
            'path' => env('MAIL_SENDMAIL_PATH', '/usr/sbin/sendmail -bs -i'),
        ],

        'log' => [
            'transport' => 'log',
            'channel' => env('MAIL_LOG_CHANNEL'),
        ],

        'array' => [
            'transport' => 'array',
        ],

        'failover' => [
            'transport' => 'failover',
            'mailers' => [
                'smtp',
                'log',
            ],
        ],

        'roundrobin' => [
            'transport' => 'roundrobin',
            'mailers' => [
                'ses',
                'postmark',
            ],
        ],

    ],

    /*
    |--------------------------------------------------------------------------
    | Global "From" Address
    |--------------------------------------------------------------------------
    |
    | You may wish for all emails sent by your application to be sent from
    | the same address. Here you may specify a name and address that is
    | used globally for all emails that are sent by your application.
    |
    */

    'from' => [
        'address' => env('MAIL_FROM_ADDRESS', 'hello@example.com'),
        'name' => env('MAIL_FROM_NAME', 'Example'),
    ],

    /*
    |--------------------------------------------------------------------------
    | Global "Reply-To" Address
    |--------------------------------------------------------------------------
    |
    | Подателят е на padok.bg, но домейнът няма MX запис на главното ниво —
    | `send.padok.bg` обслужва само bounce-овете на Resend. Без Reply-To
    | отговорите на хората отиват в нищото. Празна стойност изключва хедъра.
    |
    */

    'reply_to' => [
        'address' => env('MAIL_REPLY_TO_ADDRESS'),
        'name' => env('MAIL_REPLY_TO_NAME', env('MAIL_FROM_NAME')),
    ],

    /*
    |--------------------------------------------------------------------------
    | Markdown Mail Settings
    |--------------------------------------------------------------------------
    |
    | Брандираната Падок тема за всички markdown имейли (бутони в F1 червено,
    | wordmark в header-а, disclaimer във footer-а).
    |
    */

    'markdown' => [
        'theme' => 'padok',
        'paths' => [
            resource_path('views/vendor/mail'),
        ],
    ],

    /*
    |--------------------------------------------------------------------------
    | Дневен таван на изходящата поща
    |--------------------------------------------------------------------------
    |
    | Ограничение на ПЛАНА при доставчика, не на приложението — затова живее в
    | средата, а не в кода: сменя се с акаунта, без деплой. Дневният отчет го
    | ползва, за да предупреди, преди писмата да почнат да падат.
    |
    | Нула изключва проверката (план без дневно ограничение). Подразбирането е
    | безплатният таван на Resend, защото това е по-безопасната грешка: свеж
    | инсталационен профил по-добре да предупреждава излишно, отколкото да
    | мълчи, докато писмата изчезват.
    |
    */

    'daily_cap' => (int) env('MAIL_DAILY_CAP', 100),

    /*
    |--------------------------------------------------------------------------
    | Резерв за единичните писма
    |--------------------------------------------------------------------------
    |
    | Масовите писма (SendsBulkMail) спират на daily_cap минус този резерв.
    | Остатъкът е за писмата, които не могат да чакат до утре: потвърждение на
    | имейл, нова парола, отчетът към админа. Каквото от масово писмо не се
    | събере, не се губи: чака в `deferred_mails` и тръгва на следващия ден
    | (padok:send-mail-backlog).
    |
    */

    'bulk_reserve' => (int) env('MAIL_BULK_RESERVE', 10),

    /*
    |--------------------------------------------------------------------------
    | Отделна поща за масовите писма
    |--------------------------------------------------------------------------
    |
    | Името на mailer от списъка горе, през който вървят бюлетините, куизът и
    | рекапите (BulkMailer). Така масовите писма не изяждат лимита на пощата,
    | през която минават новите пароли. Празно: всичко върви през `default`.
    |
    | Напълни ли се таванът ѝ или откаже ли тя, останалите минават през
    | `default` до неговия `bulk_reserve`, а после чакат следващия ден. Нула
    | значи без таван.
    |
    */

    'bulk_mailer' => env('MAIL_BULK_MAILER'),

    'bulk_daily_cap' => (int) env('MAIL_BULK_DAILY_CAP', 200),

];
