# Як користуватися deployment

Тут три папки за призначенням:

```text
deployment/
├── .env.example            # Стандартна адреса для нового клону
├── .env                    # Локальна адреса, Git ігнорує файл
├── target.mjs              # Спільна перевірка адреси
├── update/                 # Оновити API на сервері
│   └── deploy.sh
├── setup/                  # Налаштувати новий сервер
│   ├── apply-nginx.sh
│   ├── nginx-api.conf
│   └── nodexora-api.service
└── checks/                 # Перевірити API без розгортання
    ├── verify-lan.mjs
    └── verify-server.mjs
```

## Як змінити IP Debian

У файлі `apps/api/deployment/.env` зміни тільки адресу після `@`.
Якщо файлу ще немає, скопіюй [для нього шаблон](.env.example).

```dotenv
DEPLOY_HOST=dvor@192.168.1.53
```

Можна вказати DNS-ім’я, якщо воно доступне у твоїй мережі. Формат не включає
протокол, порт або шлях. `deploy.sh` та `verify-lan.mjs` спочатку перевіряють
змінну середовища `DEPLOY_HOST`, далі локальний файл `.env`. Якщо файлу немає,
вони читають `.env.example`. Некоректне значення зупиняє команду до підключення.
Локальний файл не входить до Git або архіву для Debian.

Перевір ціль без deployment з кореня репозиторію в Git Bash

```bash
bash apps/api/deployment/update/deploy.sh --help
node apps/api/deployment/checks/verify-lan.mjs
```

Для одноразової зміни можна додати `DEPLOY_HOST=dvor@192.168.1.53` перед командою.
Звір SSH-ціль і ключ хоста перед розгортанням, оскільки IP може змінитися.
Локальний `npm run start` використовує `NX_DEV_SSH_TARGET` для вибору SSH-цілі.
LAN-профіль `npm run start:lan` використовує `apiBaseUrl` з [профілю development](../../web/nodeXora/src/environments/environment.development.ts).
При переході в іншу підмережу перевір правила доступу Nginx. Коли SSH запитує
про новий ключ сервера, звір його відбиток із Debian перед підтвердженням.

## Оновлення API — update

**[deploy.sh](update/deploy.sh)** — основна команда для звичайної роботи.
Перевіряє типи й тести, збирає API, передає його на Debian, перезапускає
`nodexora-api.service` і перевіряє відповіді. При помилці активації намагається
повернути попередню версію. Nginx не змінює; під час заміни API є коротка перерва.

Запускай **на Windows у Git Bash**, з кореня проєкту:

```bash
cd /d/code/node_xora
bash apps/api/deployment/update/deploy.sh
```

Ціль за замовчуванням — `dvor@192.168.1.53`, SSH-ключ —
`~/.ssh/id_ed25519_hermes_server`. На сервері вже мають працювати API service,
lingering та Nginx. Довідка без розгортання:

```bash
bash apps/api/deployment/update/deploy.sh --help
```

## Початкове налаштування — setup

На нашому сервері це вже виконано. Файли залишені для налаштування нового
сервера або відновлення після перевстановлення. Для звичайного deploy вони не потрібні.

**[apply-nginx.sh](setup/apply-nginx.sh)** — підключає API до Nginx на новому
сервері: створює резервну копію, встановлює snippet, перевіряє конфігурацію та
перезавантажує її. При помилці перевірки/reload відновлює попередню конфігурацію.
Відмовляється перезаписувати вже встановлений snippet або backup.

Скопіюй `apply-nginx.sh` і `nginx-api.conf` **разом в одну setup-папку на Debian**.
Перебуваючи в ній, запусти:

```bash
sudo bash apply-nginx.sh
```

Це налаштування поточної схеми Nginx з `sites-available/default`, а не універсальний
інсталятор. Фінальний health check очікує вже запущений API. Інший сервер потребує
перевірки LAN-адреси й allowlist перед застосуванням.

**[nginx-api.conf](setup/nginx-api.conf)** — конфігурація HTTP та WebSocket proxy
з обмеженням доступу LAN. Її не запускають: `apply-nginx.sh` встановлює цей файл
у `/etc/nginx/snippets/nodexora-api.conf`, після чого його читає Nginx.

**[nodexora-api.service](setup/nodexora-api.service)** — конфігурація systemd:
де лежить API, яким Node.js його запускати та коли перезапускати після помилки.
Її також не запускають як скрипт.

На **новому Debian**, під звичайним користувачем API, перебуваючи в setup-папці:

```bash
mkdir -p ~/.config/systemd/user
cp nodexora-api.service ~/.config/systemd/user/nodexora-api.service
systemd-analyze --user verify ~/.config/systemd/user/nodexora-api.service
systemctl --user daemon-reload
systemctl --user enable --now nodexora-api.service
```

Перед цим мають існувати `~/nodexora/api/dist/server.js` і `~/.local/bin/node`.
Інший ручний процес API має бути зупинений. Для запуску після boot без входу
потрібний `Linger=yes`; на нашому сервері він уже ввімкнений.

## Перевірки — checks

Ці скрипти перевіряють API, але не розгортають його й не змінюють конфігурацію.
Вони створюють короткі тестові HTTP/WS-з'єднання до вже запущеного сервера.

**[verify-lan.mjs](checks/verify-lan.mjs)** — перевірка з твого комп'ютера:
Swagger, HTTP endpoints, WebSocket handshake, Linux snapshot і live update.
Для HTTP і WebSocket бере хост із тієї самої конфігурації, що й deploy.

Запускай **локально через Node.js**, з кореня проєкту:

```bash
node apps/api/deployment/checks/verify-lan.mjs
```

Локальні залежності `apps/api` мають бути встановлені через `npm ci`.

**[verify-server.mjs](checks/verify-server.mjs)** — докладна перевірка на Debian:
порівнює показники API з Linux-джерелами та системними інструментами, перевіряє
історію і три WebSocket-клієнти протягом 35 секунд. Перевіряє погоджені для цього
сервера development-орієнтири: RSS до 200 MiB, середня затримка Event Loop до 50 ms.
Результат друкує як JSON. Потребує доступних Linux tools і непорожніх login sessions.

Запускай **із Git Bash локально**, з кореня проєкту. SSH виконає файл на сервері
без встановлення скрипта в runtime-папку:

```bash
ssh -i ~/.ssh/id_ed25519_hermes_server dvor@192.168.1.53 \
  'cd /home/dvor/nodexora/api && /home/dvor/.local/bin/node --input-type=module' \
  < apps/api/deployment/checks/verify-server.mjs
```

Для звичайного оновлення обирай **update**, для нового сервера — **setup**,
для перевірки доступності й показників — **checks**.

## Окремий захищений профіль NX12

Профіль слухає HTTPS/WSS на `127.0.0.1:3443` Debian. Постійна користувацька служба `nodexora-api-protected.service` запускається після завантаження Debian з `Linger=yes`. Дані моніторингу надходять із Debian. Хвилинний архів захищеного профілю зберігається у пам’яті.

1. Підготуй `~/nodexora/protected` із правами `0700` і файлами `cert.pem`, `key.pem`, `account.json`. Сертифікат має охоплювати `localhost` і бути довіреним для локального проксі. Ключ та файл облікового запису мають права `0600`. Для першого запуску скопіюй до приватного каталогу зібрані `dist/modules/access/account.js` і `account-cli.js` та виконай CLI з нього. Для вже встановленого профілю команда нижче змінює логін або пароль і відкликає попередні сесії. Укажи бажаний логін замість `operator` і введи чинний пароль, якщо хочеш його зберегти.

   ```bash
   cd "$HOME/nodexora/protected"
   read -rs -p 'Operator passphrase: ' NX_OPERATOR_PASSWORD && {
     printf '\n'
     printf '%s\n' "$NX_OPERATOR_PASSWORD" |
       "$HOME/.local/bin/node" current/dist/modules/access/account-cli.js set "$PWD/account.json" operator
     unset NX_OPERATOR_PASSWORD
   }
   ```

2. Для NX13 встанови [nodexora-f13-test.service](setup/nodexora-f13-test.service) у
   `~/.config/systemd/user/` на Debian, перевір його через `systemd-analyze --user verify`
   і виконай `systemctl --user daemon-reload`. Це окрема тестова ціль з
   `/usr/bin/sleep infinity`. Достатньо встановити файл служби. Запуск і зупинка
   доступні оператору на сторінці Services у захищеному профілі.

   Для читання NX14 потрібен окремий каталог `~/nodexora/workspace` з правами
   `0700` і власником API-користувачем Debian. У цей каталог варто додавати
   лише файли, доступ до яких погоджено для оператора захищеного профілю.
   Nginx Overview читає декларації лише з `/etc/nginx/sites-available/default`,
   коли `/etc/nginx/sites-enabled/default` вказує на цей файл. Читання не
   потребує зміни конфігурації, прав Nginx або reload.

   [Встанови постійну службу](#запуск-захищеного-api-після-перезавантаження)
   й розгорни профіль з кореня проєкту в Git Bash через перевірену SSH-ціль.

   ```bash
   DEPLOY_HOST=dvor@192.168.1.53 bash apps/api/deployment/update/deploy.sh --protected
   ```

   Скрипт збирає реліз у чистому локальному каталозі, перемикає
   `~/nodexora/protected/current`, запускає постійну службу й перевіряє
   HTTPS /health та 401 для анонімного /system/info. За невдалого оновлення
   він повертає посилання на попередній реліз і перевіряє його через ту саму
   службу. Audit Log зберігається у `~/nodexora/protected/service-audit.sqlite`
   поза каталогом релізу.

3. Для щоденної розробки запусти `npm run start` з `apps/web/nodeXora`. Команда
   відкриває тунель і запускає Angular з [локальними TLS-файлами](../../web/nodeXora/README.md).
   Для ручної діагностики можна відкрити власний тунель і запустити Angular CLI.

   ```bash
   ssh -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes \
     -i ~/.ssh/id_ed25519_hermes_server -N -L 127.0.0.1:43443:127.0.0.1:3443 dvor@192.168.1.53
   ```

   ```bash
   cd apps/web/nodeXora
   NODE_EXTRA_CA_CERTS=/path/to/debian-ca.pem npm exec -- ng serve --configuration protected \
     --ssl-cert /path/to/localhost.pem --ssl-key /path/to/localhost-key.pem
   ```

   Відкрий `https://localhost:4201`. Клієнт використовує той самий origin для REST і WS. Щоб завершити всі сесії без зміни пароля, застосуй `current/dist/modules/access/account-cli.js revoke "$HOME/nodexora/protected/account.json"`. Заміна пароля також відкликає сесії. Щоб зупинити профіль, виконай `systemctl --user stop nodexora-api-protected`.

   Для майбутньої публікації захищеного Angular потрібні погоджені HTTPS-адреса,
   сертифікат та проксі REST/WSS до захищеного API. Чинний профіль Debian
   приймає запити входу й WSS із `https://localhost:4201`.

### Запуск захищеного API після перезавантаження

Одноразово скопіюй [nodexora-api-protected.service](setup/nodexora-api-protected.service)
на Debian і виконай від імені користувача API з каталогу, що містить цей файл.
Для міграції з попереднього тимчасового unit спочатку зупини його командою
`systemctl --user stop nodexora-api-protected.service` і дочекайся статусу
`not-found` у `systemctl --user show -p LoadState nodexora-api-protected.service`.

```bash
loginctl show-user "$(id -un)" -p Linger
systemd-analyze --user verify ./nodexora-api-protected.service
install -D -m 0644 ./nodexora-api-protected.service "$HOME/.config/systemd/user/nodexora-api-protected.service"
systemctl --user daemon-reload
systemctl --user enable nodexora-api-protected.service
```

Для запуску без входу користувача після завантаження Debian потрібний
`Linger=yes`. На hermes-server він уже ввімкнений для `dvor`.
Якщо `~/nodexora/protected/current/dist/server.js` уже існує, запусти
`systemctl --user start nodexora-api-protected.service`. Для нового профілю
перший запуск виконає `deploy.sh --protected` після встановлення релізу.
Стан і журнал перевіряються через `systemctl --user status nodexora-api-protected.service`
та `journalctl --user -u nodexora-api-protected.service`.

### Привілейований редактор Debian

Кнопка **Unlock system files** у **Debian /** перевіряє пароль Owner в окремій
root-службі й відкриває на п’ять хвилин файлові дії Owner на Debian.
Підтримуються коренева й розпізнані локальні файлові системи. Віртуальні
каталоги, службові дані NodeXora й bind-mount псевдоніми виключені.
Створення, завантаження на клієнт, версійне редагування, перейменування,
переміщення в межах тому, зміни Unix-прав і власника доступні через File Manager.
Видалення потребує перевіреного огляду дерева, а очищення кошика потребує
введення `DELETE`. Символічні й жорсткі посилання на редаговані файли відхиляються.
Права учасників залишаються обмеженими `/var/www/html`. Служба приймає
запити від UID `dvor` через локальний Unix-сокет.

Із каталогу з копіями [файлів налаштування](setup) виконай на Debian після
погодження власника:

```bash
# Bootstrap only if the independent root credential does not exist yet.
sudo test -f /etc/nodexora/root-owner.json ||
  sudo install -D -o root -g root -m 0600 "$HOME/nodexora/protected/account.json" /etc/nodexora/root-owner.json
sudo install -D -o root -g root -m 0755 nodexora-root-files.py /usr/local/libexec/nodexora-root-files.py
sudo install -o root -g root -m 0644 nodexora-root-files.service /etc/systemd/system/nodexora-root-files.service
sudo systemd-analyze verify /etc/systemd/system/nodexora-root-files.service
sudo systemctl daemon-reload
sudo systemctl enable nodexora-root-files.service
sudo systemctl restart nodexora-root-files.service
systemctl is-active nodexora-root-files.service
sudo install -o root -g root -m 0644 /dev/null /etc/nodexora/root-owner-enabled
systemctl --user restart nodexora-api-protected.service
```

Після міграції файл `/etc/nodexora/root-owner.json` є спільним джерелом
входу й root-розблокування. Зміна логіна або пароля в **Settings → Access →
Owner account** відкликає сесії та чинні розблокування. Для аварійного
відновлення увійди через SSH та виконай від імені адміністратора Debian:

```bash
sudo /usr/bin/python3 -I -B /usr/local/libexec/nodexora-root-files.py --recover-owner owner
sudo systemctl restart nodexora-root-files.service
systemctl --user restart nodexora-api-protected.service
```

У команді заміни `owner` на потрібний логін NodeXora. Пароль вводиться у
прихованому інтерактивному запиті.

Для перевірки використовуй окремий тестовий HTML у погодженому каталозі.
У File Manager відкрий його як Owner, переглянь вихідний текст, перевір
Cancel, збережи зміну й звір новий вміст, власника, режим і запис у File activity.
Копії оригінальних байтів зберігаються у `/var/lib/nodexora-root-files` за ID
операції. За вичерпання резерву служба відмовляє до звільнення місця власником.

### NX15 · джерело правил UFW

Окремі systemd service і timer на Debian оновлюють звіт раз на хвилину.
Це одноразове налаштування власником із sudo. Файли розраховані на чинний
обліковий запис API `dvor` і однойменну групу. З каталогу з копіями трьох
[файлів налаштування](setup) виконай на Debian:

```bash
sudo install -D -o root -g root -m 0755 nodexora-ufw-status.sh /usr/local/libexec/nodexora-ufw-status.sh
sudo install -o root -g root -m 0644 nodexora-ufw-status.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now nodexora-ufw-status.timer
sudo systemctl start nodexora-ufw-status.service
```

Для перевірки відкрий `/firewall?view=rules` з операторською сесією. Причину
помилки збору покаже `sudo journalctl -u nodexora-ufw-status.service`.
API читає знімок як звичайний користувач. Робочі правила UFW і маршрути
керуються окремо від NodeXora.

[Перевірка відкату](checks/verify-network-rollback.py) запускається Python 3
на Debian як звичайний користувач. Вона створює тимчасовий network namespace,
перевіряє зміни nftables і статичного маршруту, втрату клієнта, відновлення або
помилку відновлення й записує поетапні JSON-події з ID операції в stdout.
Ці події належать перевірці й зберігаються окремо від Audit Log робочого профілю.
