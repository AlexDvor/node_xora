# NodeXora · Дані інтерфейсу та керування сервером

Статичний аудит восьми сторінок з оновленням після локальної інтеграції Network у F5. [UI_SPEC](UI_SPEC.md) задає вигляд і переходи, [контракти моніторингу](api/MONITORING_CONTRACTS.md) описують транспорт, [план](../NODEXORA_PLAN.md) визначає порядок робіт. Зіставлено вихідні файли та наявні сценарії перевірки. Стан Debian і фактичну продуктивність цей огляд не підтверджує.

## Межі реалізації

У таблиці шляхи GET відносні до /api/v1. «Є» означає наявне підключення в коді. «Підключити» означає наявний API і відсутню інтеграцію екрана. Додаткові джерела наведено далі, вони не є чинним API.

| Сторінка та блок | Angular і стан | REST та WS | Linux, одиниці, межі |
|---|---|---|---|
| Оболонка, Settings → Connection | Є ServerState, SystemApi, MonitorStream | /health, /system/info, стан WS окремо | Fastify health, os, os-release, cpuinfo. HTTP-відповідь не підтверджує свіжість вимірів |
| Sidebar, System Info → RAM, uptime | ServerState читає активний знімок Dashboard. Після виходу зберігає в пам’яті лише секції memory і uptime | Поза Dashboard відкриття System Info виконує разовий GET /metrics/current без WS. Сам Sidebar не запускає запитів | /proc/meminfo та /proc/uptime. totalBytes у двійкових одиницях, uptimeSeconds як тривалість. Окремий collectedAt і quality кожної секції |
| Dashboard → CPU, Load, Uptime | Є Dashboard, секції cpu, load, uptime | /metrics/current → metrics.current | /proc/stat, loadavg, /proc/uptime. % за інтервал, середні кількості задач, секунди. Перший CPU може бути null |
| Dashboard → RAM, Swap, Temperature | Є секції memory, swap, temperature | Той самий знімок | /proc/meminfo у байтах після конвертації, hwmon у °C за sensorId. Відрізняти Disabled від помилки |
| Dashboard → Disk, Network, Active Services | Storage для /, Network з копіюванням адреси, Services з unit і scope | Той самий знімок, без окремих підписок карток | Трафік за includedInterfaceIds, адреса за currentAddress, до трьох active/running із загальною кількістю |
| Dashboard → Processes, Users | Є ProcessesTable, ActivityApi, зведення і сеанси | metrics.current, /processes для сторінки | /proc, /etc/passwd, logind. CPU 100% на один логічний CPU, RSS у байтах, MEM% від MemTotal. UID за відсутності імені |
| Dashboard, Network → History | Є HistoryApi на Dashboard і Network | /metrics/history, далі поточні виміри сторінки | RAM API до 15 хв. CPU, memory, swap, rx, tx, temperature за датчиком. Перезапуск обриває історію |
| Dashboard → Metric history → Archive | [ArchiveApi](web/nodeXora/src/app/core/api/archive-api.ts), вибірка на запит без нової підписки | [GET /metrics/archive](api/MONITORING_CONTRACTS.md#minute-archive-f10), SQLite worker | Хвилинні агрегати, попередні 1 або 6 годин, навігація за 7 днів. Зміна потоку й пропуск хвилин розривають лінію. Помилка архіву не прибирає основні картки |
| Network → Interfaces, Bandwidth | Є network.interfaces з перевіркою форми секції network | /network/interfaces → network.interfaces | ip address, /proc/net/dev. MTU, адреси, стан, лічильники байтів як десяткові рядки, швидкість B/s або null |
| Network → Connections, Firewall → TCP Listeners | FirewallPage з інспектором і переходом до Network за protocol, localAddress і localPort | /network/connections → network.connections | /proc/net/tcp, tcp6, udp, udp6. Firewall показує лише tcp і tcp6 зі станом 0A. Є scope, truncated, uid й inode. PID і правила UFW відсутні |
| Routes, Network → Routing Table | Є RoutesPage і таблиця в Network | /routing/routes → routing.routes | ip -j через rtnetlink. family, table, metric, gateway, interface, protocol, multipath і ваги. Scope і Type маршруту відсутні |
| Services → Cards, Table, Unit Details, Failed Units | Вибір за name та scope. ActivityApi.detail при відкритті деталей і ручному оновленні | /services → services, /services/{name}?scope=… | systemctl через D-Bus. Завантажені system і current user, mainPid лише в деталях або null |
| Services → Recent Service Logs → Logs | [ServiceJournal](web/nodeXora/src/app/features/services/components/unit-detail/service-journal.ts) відкривається лише після перевірки деталей user/nodexora-api.service | Один GET /logs?limit=3 без підписки на сторінці Services | До трьох записів. За hasMore показуємо попередження про новіші записи. Для інших unit або scope запит не виконується |
| Logs → Live, Explorer | Є LogsApi і JournalState у межах сторінки | /logs, тема logs з окремою обробкою сторінок | journalctl поточного користувача, лише nodexora-api.service. Час запису timestamp, priority може бути null |
| Logs → Recent Errors, Severity, Entry Details | [LogSummary](web/nodeXora/src/app/features/logs/components/log-summary/log-summary.ts) читає поточний JournalState. Панель зберігає окреме посилання на один вибраний запис у пам’яті сторінки | Без додаткових запитів та підписок | Підсумки для завантажених рядків перед локальними фільтрами. До чотирьох помилок priority 0–3. Текст за межами вікна залишається в деталях з поясненням |
| Logs → Service Status | Check status викликає ActivityApi.detail. Details передає name і scope до Services | GET /services/nodexora-api.service?scope=user лише за дією користувача | Окремий час перевірки. Клієнт відхиляє інше ім’я або scope. Недоступність стану служби не блокує журнал |
| Storage → Capacity, Root volume, Mount Points, Disk I/O | Storage через resourceState і локальний [DiskChart](web/nodeXora/src/app/features/storage/pages/storage/disk-chart.ts) | /system/disks → system.disks, без /metrics/history | statfs для /, mountinfo, sysfs block stat. Резерв у байтах дорівнює freeBytes − availableBytes. Read і Write у B/s на спільній шкалі. До 90 точок за 15 хв. Зміна streamId, mountPoint, device або blockDevice починає нову серію. Місткість незалежна від I/O. SMART відсутній |
| Settings → Appearance, Monitoring, Live Preview | Preferences, ServerState. Попередній перегляд без додаткових запитів | Локальні параметри, повторна підписка метрик на тому самому WS | Браузер. Violet/Ocean/Mint, compact, 2/5/10/30 с і пауза. Сповіщення про втрату та відновлення зв’язку в Connection. Серверний збір не переналаштовується |
| Settings → Notifications · F11 | [ServerNotifications](web/nodeXora/src/app/core/notifications/server-notifications.ts), правила у Preferences | Спільна тема `metrics.current` у MonitorStream, без додаткового GET. Поза Dashboard активне правило зберігає цю підписку, доки ввімкнено автооновлення | CPU `totalPercent`, RAM `usedPercent`, заповнення `/` із `disks.usedPercent`. Оцінка за `collectedAt`, якістю й sequence кожної секції. Відсутня секція або розрив перериває підтвердження |

## Аудит і зміни за пріоритетом

### Інтеграція Network і Logs

**F8.4, локально.** Network і Routes будують [спільну схему шляху](web/nodeXora/src/app/shared/route-path.ts) за даними routing.routes. Ключ рядка враховує сімейство, таблицю, призначення, шлюз, інтерфейс, протокол, метрику й усі next hops незалежно від їх порядку. [Контекст переходу](web/nodeXora/src/app/shared/route-navigation.ts) залишається в пам’яті вкладки для останніх 24 відвідувань. У URL передається лише фільтр сімейства. Після зникнення явно вибраного маршруту його схема недоступна до нового вибору або повернення запису. Піки RX/TX використовують max історичних інтервалів і наступні живі виміри того самого потоку. Додаткових запитів для піків та інспектора немає.

1. **F5, локально.** [Network](web/nodeXora/src/app/features/network/pages/network/network.ts) отримує network.interfaces, network.connections та routing.routes. [Маршрути Fastify](api/src/modules/network/network.routes.ts) і [зіставлення тем](api/src/realtime/ws.schema.ts) ведуть interfaces та traffic до одного ресурсу network. У [current.ts](web/nodeXora/src/app/core/api/current.ts) обидва екрани використовують перевірку секції network. Додаткова підписка на network.traffic не потрібна.
2. **F5.** [Схема мережі](api/src/modules/network/network.schema.ts) дає швидкості для кожного інтерфейсу, історія rx/tx стосується складу includedInterfaceIds. Не підставляти цей графік при виборі іншого інтерфейсу. Не додавати віртуальні інтерфейси до LAN. Для однакових адрес розрізняти interfaceId. Дельти після скидання лічильника вважати невідомими до нової бази.
3. **F6, локально.** [Logs](web/nodeXora/src/app/features/logs/pages/logs/logs.ts) використовує [JournalState](web/nodeXora/src/app/features/logs/journal-state.ts) та [LogsApi](web/nodeXora/src/app/core/api/logs-api.ts). [MonitorStream](web/nodeXora/src/app/core/realtime/monitor-stream.ts) обробляє сторінки [Gateway](api/src/realtime/ws.gateway.ts) з collectedAt=null окремо від Sample. Після підписки та resync_required клієнт буферизує події, читає останню REST-сторінку і за hasMore один раз дочитує продовження. Обидві вибірки та буфер об’єднуються за cursor. За переповнення, пропуску sequence або JOURNAL_GAP клієнт позначає розрив і повторює синхронізацію журналу. Після обриву застосовується спільний reconnect. Explorer використовує REST без live-підписки.
4. **F6.** [Схема журналу](api/src/modules/logs/logs.schema.ts) і [провайдер](api/src/infrastructure/linux/journal.provider.ts) обмежують записи. Explorer передає priority як поріг journalctl, підпис у формі — Severity or higher. У Live фільтрувати локально з тією самою семантикою, Unknown окремо. WS v1 не приймає фільтри. Cursor рухається вперед. 409 скидає cursor з видимим розривом. Показувати доступний текст після редагування провайдером. Позначку обрізання конкретного повідомлення додавати лише після появи явної ознаки API.

### Збереження вже реалізованої поведінки

- **F2–F4 → F8.** [Dashboard](web/nodeXora/src/app/features/dashboard/pages/dashboard/dashboard.ts) отримує спільний знімок. Зберегти незалежність історії й сторінки процесів. Перехід за застарілим cursor процесів повертає першу сторінку того самого пошуку. [Деталі служб](web/nodeXora/src/app/core/api/activity-api.ts) перевіряють name і scope. За зміни вибору скасувати попереднє читання. Не виводити стан здоров’я з Running.
- **F5 → F8.** [Routes](web/nodeXora/src/app/features/routes/pages/routes/routes.ts) уже враховує multipath. [Firewall](web/nodeXora/src/app/features/firewall/pages/firewall/firewall.ts) фільтрує TCP listeners за станом і bind. [Storage](web/nodeXora/src/app/features/storage/pages/storage/storage.ts) читає кореневу файлову систему. Зберегти ці можливості при зміні компонування. Не звужувати маршрути до першого gateway, не показувати кількість listeners як кількість правил.
- **F7.** [Preferences](web/nodeXora/src/app/core/settings/preferences.ts) володіє локальними параметрами. [ResourceRegistry](web/nodeXora/src/app/core/api/resource-state.ts) ділить ресурси між споживачами. Зберегти захист від пізнього GET, порівняння sequence лише в межах того самого ресурсу і streamId, оновлення quality з незмінним sequence, звільнення останньої підписки. Час отримання кадру не замінює collectedAt.

## Відсутні контракти для повних макетів

Нижче — пропозиції до розгляду. Для кожної спочатку погодити потребу, межі доступу, частоту й вартість збору. Перевірити джерело на Debian без розширення прав. Потім окремо описати DTO, одиниці, scope, час, якість і причину відсутності, схему Fastify, OpenAPI, декодер Angular і сценарії відмови. Назви нових endpoint та WS-тем не затверджені.

| Можливість | Кандидат на джерело та контракт | Межа до погодження |
|---|---|---|
| MAC, швидкість лінії, втрати, помилки | ip link, sysfs, /proc/net/dev. MAC, Mbit/s, окремі лічильники RX/TX packets, errors, dropped та ознака скидання | Невідомий стан лінії відрізняти від нульового трафіку |
| DNS, FQDN, WAN, ISP, модель роутера | Локальний resolver і його scope. Для зовнішніх даних власник вибирає джерело, політику передачі та кешування | Без зовнішнього запиту за замовчуванням. Шлюз сам по собі не визначає модель |
| Історія інтерфейсу, Total Transfer | Ідентичність інтерфейсу, часовий діапазон, дельти байтів, покриття і розриви. Окремий бюджет пам’яті | Суми значень B/s не є обсягом передавання |
| Служба → процеси → сокети | Перевірити systemd/cgroup, доступ до /proc і відповідність inode у namespace. Врахувати кількох власників, час життя процесу та scope unit | Без підтвердження не давати перехід до конкретного власника |
| CPU, RAM, історія служби, автозапуск | Перевірити облік cgroup, нормування CPU, байти пам’яті та стан unit file. Відрізняти enabled, active і running | Не підміняти групу головним PID. Зміна автозапуску потребує окремого дозволу |
| UFW, exposure, зміни | Погодити читання стану, порядку, сімейства, напряму, інтерфейсу, адрес, протоколу, портів і політик. Історія з аудиту F13 | Розрізняти відсутність UFW, disabled, denied та unknown. Reachable потребує окремої перевірки з указаного місця |
| Диски, SMART, inode, IOPS | mountinfo, statfs, sysfs, доступний засіб SMART після погодження. Зв’язки mount → device, байти, °C, операції/с, статус підтримки | Не сумувати повторні монтування. Не виводити довільний відсоток здоров’я |
| Інші журнали, невдалі входи, сповіщення | Погоджені units, права і редагування чутливого тексту. Для статистики потрібні правила відбору, часові межі, повнота і порівнянність періодів | F10–F12. Не виводити добову статистику з останньої сторінки. Server Health потребує визначених критеріїв |

## Проєкт безпечного керування

Чинний LAN-випуск F0–F9 допускає читання і локальні налаштування. Для подальших фаз діє [PROJECT_SPEC §15](PROJECT_SPEC.md). Кнопка на макеті не надає права. До затвердження каталогу жодна серверна зміна недоступна.

| Контекст | Доступні можливості | Обов’язкова межа |
|---|---|---|
| Поточна LAN | Наявний обсяг моніторингу | Без серверних мутацій і нових чутливих джерел |
| F12, сесія відсутня, завершена або відкликана | Лише явно погоджені публічні ресурси | Відхилити захищені запити й підписки, припинити доставку, очистити чутливий стан |
| F12, право перегляду | Дозволені сервер, ресурс, тема і scope | Перевірка HTTP і WS на сервері, окремий доступ до журналів та аудиту |
| F13–F14, право на конкретну дію | Start, Stop або Restart для дозволеного unit та scope | Окремий дозвіл на операцію і ціль. Залежності панелі та доступу розглядати окремо |
| F15, мережеві зміни | Лише погоджені операції з правилами, інтерфейсами й маршрутами | Незалежний шлях відновлення, попередня конфігурація та перевірений автоматичний відкат без браузера |

1. **Перевірка.** Автентифікація, дозвіл на сервер, дію і ціль, перевірка вводу та актуального стану. HTTPS/WSS, довірені origins, CSRF для сесійних змін. За відсутності права відмовляти також при прямому запиті.
2. **Попередній перегляд.** Показати сервер, ціль, поточний і очікуваний стан, вплив та можливість відновлення. Фокус на Cancel. Зміна цілі або вихідного стану скасовує попереднє підтвердження.
3. **Виконання.** Повторно перевірити дозвіл і стан, зареєструвати намір. Пропозиція для F13 — відмовити при недоступному аудиті до запуску. Узгодити ідентичність повторного запиту та строк її збереження. Заблокувати дубль на сервері й у UI. Fastify без root, привілейований helper приймає лише дозволені структуровані операції з повторною валідацією.
4. **Результат.** Записувати суб’єкта, час, ціль, дію, correlation ID, результат і причину без секретів. Показати Pending, потім перевірити новий вимір. Для Restart самого Running недостатньо, потрібне підтвердження нового запуску. Тайм-аут або обрив — Outcome unknown, звірка без автоматичного повтору. За втрати запису результату після виконання показати проблему аудиту і не повторювати дію.
5. **Мережа.** До застосування підготувати відкат. Після зміни перевірити доступ і отримати підтвердження. За втрати зв’язку або підтвердження виконати відкат незалежно від вкладки. Повторно перевірити доступ і записати фактичний результат. За невдалого відновлення показати потребу в незалежному каналі.

Власник окремо визначає модель входу, строки сесій та аудиту, перелік дозволених операцій, порядок відновлення, межі повторів і підтвердження. Update System, автозапуск та Terminal поза початковим каталогом. Довільне виконання команд через Fastify виключене. Макет Terminal не затверджує спосіб підключення.

## Перевірки для приймання

Розширити [наявні E2E](web/nodeXora/e2e/monitoring.spec.mjs). Наведені нижче сценарії заплановані.

| Етап | Сценарій | Доказ |
|---|---|---|
| F5 | DOWN, IPv6 без IPv4, два next hops, truncated, інший інтерфейс | Network → Routes → Network зберігає контекст. Немає дубля traffic і помилкового графіка |
| F6 | REST перекривається з WS, ротація, denied, пустий журнал, невідомий priority | Один рядок на cursor, видимий розрив, без виконання HTML і без перепідключення інших тем через JOURNAL_GAP |
| F7–F8 | Пауза, зміна частоти, повернення, втрата сховища, заміна потоку, зникнення вибраного об’єкта | Один WS, без паралельного polling, пізній GET не замінює нові дані. Збережені фокус і пояснення помилки |
| F8–F9 | Усі вісім маршрутів, wide, 390 і 320 px, клавіатура, desktop з обмеженою висотою | Кадри з джерелом і станом, запити, підписки, ресурси браузера й API. Окремий запис перевірки на Debian |
| F12–F15 | Відкликання доступу, підміна цілі, дубль, обрив, відмова аудиту, відкат | Перевірити UI, прямий HTTP, WS та аудит в ізольованому середовищі. Відсутність повторної дії і підтверджене відновлення |
