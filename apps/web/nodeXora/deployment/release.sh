#!/usr/bin/env bash
# Run from the uploaded release directory. Test mode never edits the live site.
set -Eeuo pipefail
cd "$(dirname "$(realpath "$0")")"
mode=$1
id=$2
[[ $id =~ ^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$ ]] || exit 2
site=/etc/nginx/sites-available/default
api=/etc/nginx/snippets/nodexora-api.conf
nginx=/usr/sbin/nginx
root=/var/www/nodexora/$id
backup=$site.before-$id
live=http://127.0.0.1

validate() {
    [[ $(realpath /etc/nginx/sites-enabled/default) == "$site" ]]
    echo "3ed9c04dd2160470cffacd9602758ebd53a1d14da98b4890953880827517861d  $api" | sha256sum -c -
    echo "$3  $site" | sha256sum -c -
    if ! grep -qx '# NodeXora LAN web' "$site"; then
        [[ $3 == f59ec89566fca523ff16a03009757f24b9542d2afa8049c3daf342cc71846908 ]]
    fi
    [[ -d browser && ! -L browser && -f browser/index.html ]]
    [[ -z $(find browser ! -type f ! -type d -print -quit) ]]
    sha256sum -c --quiet manifest.sha256
}

check_site() {
    local base=$1 path
    for path in / /dashboard /network /routes /services /firewall /logs /storage /settings; do
        curl -fsS --max-time 6 "$base$path" | cmp - browser/index.html || return 1
    done
    curl -fsS --max-time 6 "$base/api/v1/health" | grep -q '"status":"ok"' || return 1
    [[ $(curl -sS --max-time 6 -o /dev/null -w '%{http_code} %{content_type}' "$base/api/v1/missing-web-check") == '404 application/json'* ]]
}

rehearse() {
    [[ $EUID != 0 ]]
    work=$(mktemp -d "$PWD/rehearsal.XXXXXX")
    opts=(-p "$work/" -e stderr -c "$work/nginx.conf")
    # Keep temporary logs private and stop only this test master.
    trap 'if [[ -f $work/nginx.pid ]]; then "$nginx" "${opts[@]}" -s quit; fi' EXIT
    cat > "$work/nginx.conf" <<EOF
pid $work/nginx.pid;
error_log stderr;
events {}
http {
    access_log off;
    include /etc/nginx/mime.types;
    client_body_temp_path $work/body;
    proxy_temp_path $work/proxy;
    fastcgi_temp_path $work/fastcgi;
    uwsgi_temp_path $work/uwsgi;
    scgi_temp_path $work/scgi;
    include $work/site;
}
EOF
    local base=http://127.0.0.1:43109
    local filter='s/listen 80 default_server;/listen 127.0.0.1:43109;/; /listen \[::\]:80 default_server;/d'
    sed "$filter" "$site" > "$work/previous"
    cp "$work/previous" "$work/site"
    "$nginx" "${opts[@]}"
    curl -fsS "$base/" > "$work/old.html"
    curl -fsS "$live/" | cmp - "$work/old.html"
    sed "$filter; s|RELEASE_ROOT|$PWD/browser|" web.conf > "$work/site"
    "$nginx" "${opts[@]}" -t
    "$nginx" "${opts[@]}" -s reload
    sleep 1
    check_site "$base"
    cp "$work/previous" "$work/site"
    "$nginx" "${opts[@]}" -s reload
    sleep 1
    curl -fsS "$base/" | cmp - "$work/old.html"
    echo 'Isolated release and rollback passed'
}

activate() {
    local file=$1 candidate
    candidate=$(mktemp "$site.new.XXXXXX") || return 1
    install -m 644 "$file" "$candidate" || return 1
    mv -T "$candidate" "$site" || return 1
    "$nginx" -t && systemctl reload nginx
}

if [[ $mode == test ]]; then
    validate "$@"
    rehearse
    exit
fi
[[ $EUID == 0 ]]
exec 9>/run/nodexora-web.lock
flock -n 9
"$nginx" -t
if [[ $mode == rollback ]]; then
    [[ -f $backup ]] && grep -Fxq "    root $root;" "$site" || exit 2
    activate "$backup"
    echo "Restored $backup"
    exit
fi
[[ $mode == publish ]]
validate "$@"
[[ ! -e $backup && ! -e $root ]]
install -d -m 755 "$root"
cp -R --no-preserve=ownership browser/. "$root/"
find "$root" -type d -exec chmod 755 {} +
find "$root" -type f -exec chmod 644 {} +
diff -qr browser "$root"
cp -p "$site" "$backup"
sed "s|RELEASE_ROOT|$root|" web.conf > "$backup.candidate"
if activate "$backup.candidate" && sleep 1 && check_site "$live"; then
    echo "Published $id. Backup $backup"
else
    echo 'Web activation failed. Restoring previous site.' >&2
    activate "$backup"
    exit 1
fi
