# NodeXora Web

Angular-панель для одного Debian-сервера. Для розробки без Debian обирай профіль **mock**. Звичайний `npm start` використовує налаштування LAN з [environment.development.ts](src/environments/environment.development.ts). Production використовує відносний /api/v1 за Nginx. Запуск тестів не потребує змін на сервері.

## Передумови

Node.js 26, npm 11, залежності з обох lockfiles, Microsoft Edge на Windows. У новому checkout з кореня репозиторію виконай у PowerShell:

```powershell
npm.cmd --prefix apps/api ci
npm.cmd --prefix apps/web/nodeXora ci
Set-Location apps/web/nodeXora
```

Команди нижче виконуються з `apps/web/nodeXora`, якщо не вказано інше. Для Chromium замість встановленого Edge можна один раз виконати `.\node_modules\.bin\playwright.cmd install chromium` і встановити `$env:NX_BROWSER='chromium'` у поточній сесії. У Linux за замовчуванням вибрано Chromium. Інсталяція браузера може вимагати доступу до мережі.

## Автоматична перевірка без Debian

```powershell
npm.cmd run test:e2e
```

[Playwright](playwright.config.mjs) запускає Fastify з тестовими даними на 127.0.0.1:43101 та Angular на 127.0.0.1:43102. Обидва порти мають бути вільними. Не запускай ручну сесію одночасно. Runner відмовляється повторно використовувати зайняті порти та прибирає власні процеси. Результати зберігаються у tmp/playwright.

[Сценарії браузера](e2e/monitoring.spec.mjs) використовують чисті контексти, блокують сторонні HTTP-запити й дозволяють WS лише на локальний /api/v1/ws. Вони перевіряють вхід на Routes, фільтри, паузу, один GET, Settings, перезавантаження й відновлення, зміну часу після WS update для трьох ресурсів і помилкові REST-відповіді. Через реальні інтервали collector наступний кадр може надійти через кілька секунд.

## Ручна перевірка

Відкрий дві окремі сесії PowerShell. У першій з кореня репозиторію запусти [тестовий Fastify](../../api/tests/web-mock.mjs).

```powershell
Set-Location apps/api
node --import tsx tests/web-mock.mjs
```

У другій з `apps/web/nodeXora` виконай:

```powershell
npm.cmd run start:mock
```

Відкрий [Routes](http://127.0.0.1:43102/routes). Перевір `mock-host`, `Demo data`, два маршрути й перехід до `Live updates`. [Перевірка джерела через проксі](http://127.0.0.1:43102/api/v1/system/info) має повертати `data.source = mock`. [Проксі](proxy.mock.json) пересилає HTTP та WS на тестовий порт. Профіль не має LAN file replacement. Перезавантажуй сторінку після змін коду, бо HMR і live reload вимкнені.

- Для перевірки обриву зупини тільки першу сесію через Ctrl+C. Перевір останнє значення з попередженням. Повтори запуск тестового API та дочекайся нового streamId, snapshot і актуального часу.
- Для завершення зупини обидва процеси через Ctrl+C. При конфлікті портів перевір, чи не лишилась власна ручна сесія. Не зупиняй сторонні служби.
- Для окремої перевірки стандартного API з `apps/api` у виділеній сесії задай `$env:SYSTEM_PROVIDER='mock'` і виконай `npm.cmd run dev`. Типовий порт 3000. Стандартні fixtures мають порожні списки, профіль Angular mock очікує порт 43101. Не використовуй стандартний запуск як заміну тестового сервера зі сценаріями.

## Робочі перевірки

Для типів, unit-тестів, збірки та правил роботи див. [AGENTS.md](AGENTS.md). Візуальні стани описані в [Design System](DESIGN_SYSTEM.md), часові межі й одиниці — у [контрактах](../../api/MONITORING_CONTRACTS.md). Розгортання в LAN є окремим етапом F9.
