#!/usr/bin/env python3
"""Exercise a rollback watchdog on disposable Linux networking, without host privileges."""

import json
from contextlib import closing
import os
import socket
import subprocess
import sys
import time
import uuid

IP = "/usr/bin/ip"
NFT = "/usr/sbin/nft"
INTERFACE = "nx15-test"
ROUTE = "198.51.100.0/24"
PORT = 18443
TABLE = "nodexora_proof"
BASELINE = f"""
table inet {TABLE} {{
    chain input {{
        type filter hook input priority filter; policy accept;
    }}
}}
"""
BLOCKED = BASELINE.replace("policy accept;", f"policy accept; tcp dport {PORT} drop;")


def command(*args, source=None):
    return subprocess.run(
        args, input=source, text=True, capture_output=True, check=True, timeout=3
    ).stdout


def audit(operation, event, **details):
    print(json.dumps({"id": operation, "time": time.time(), "event": event, **details}), flush=True)


def replace_rules(rules):
    command(NFT, "-f", "-", source=f"delete table inet {TABLE}\n" + rules)


def state():
    rules = command(NFT, "list", "table", "inet", TABLE)
    routes = command(IP, "-json", "route", "show", "exact", ROUTE)
    return rules, json.loads(routes)


def probe():
    try:
        with socket.create_connection(("127.0.0.1", PORT), timeout=0.25) as peer:
            return peer.recv(1) == b"!"
    except OSError:
        return False


def isolated(sock, host_namespace, failure):
    active_namespace = os.readlink("/proc/self/ns/net")
    if active_namespace == host_namespace or os.geteuid() != 0:
        raise RuntimeError("The isolation check failed")

    command(IP, "link", "set", "lo", "up")
    command(IP, "link", "add", INTERFACE, "type", "dummy")
    command(IP, "link", "set", INTERFACE, "up")
    command(IP, "route", "add", ROUTE, "dev", INTERFACE)
    command(NFT, "-f", "-", source=BASELINE)

    listener = socket.socket()
    listener.bind(("127.0.0.1", PORT))
    listener.listen()
    server = os.fork()
    if server == 0:
        sock.close()
        try:
            while True:
                connection, _ = listener.accept()
                with connection:
                    connection.sendall(b"!")
        finally:
            os._exit(0)
    listener.close()

    try:
        operation = str(uuid.uuid4())
        baseline = state()
        if not probe():
            raise RuntimeError("A fresh baseline connection failed")
        audit(operation, "preview", target=INTERFACE, route=ROUTE, port=PORT)

        # An out-of-band edit after preview must invalidate that preview.
        command(IP, "route", "del", ROUTE, "dev", INTERFACE)
        if state() == baseline:
            raise RuntimeError("The stale preview was accepted")
        audit(operation, "preview_conflict")
        command(IP, "route", "add", ROUTE, "dev", INTERFACE)
        if state() != baseline:
            raise RuntimeError("The baseline changed")

        audit(operation, "intent", action="isolated firewall and route change")
        ready_read, ready_write = os.pipe()
        watchdog = os.fork()
        if watchdog == 0:
            os.close(ready_read)
            os.write(ready_write, b"1")
            os.close(ready_write)
            try:
                time.sleep(3)
                replace_rules(BASELINE)
                command(IP, "route", "replace", ROUTE, "dev", INTERFACE)
                if state() != baseline or not probe():
                    raise RuntimeError("Fresh connection or state mismatch")
                audit(operation, "rolled_back", freshConnection=True)
            except (RuntimeError, subprocess.SubprocessError) as error:
                audit(operation, "rollback_unverified", detail=str(error))
                os._exit(1)
            os._exit(0)

        os.close(ready_write)
        if os.read(ready_read, 1) != b"1":
            raise RuntimeError("The watchdog did not arm")
        os.close(ready_read)
        audit(operation, "watchdog_armed")

        client = os.fork()
        if client == 0:
            try:
                replace_rules(BLOCKED)
                command(IP, "route", "del", ROUTE, "dev", INTERFACE)
                if failure:
                    command(IP, "link", "del", INTERFACE)
                if probe() or state()[1]:
                    raise RuntimeError("The isolated change did not take effect")
                audit(operation, "client_disconnected")
            except (RuntimeError, subprocess.SubprocessError) as error:
                audit(operation, "fixture_failed", detail=str(error))
                os._exit(1)
            os._exit(0)

        _, client_status = os.waitpid(client, 0)
        _, watchdog_status = os.waitpid(watchdog, 0)
        unlocked = watchdog_status == 0 and state() == baseline and probe()
        if client_status or unlocked == failure:
            raise RuntimeError("The rollback did not match the scenario")
        if not unlocked:
            audit(operation, "further_changes_blocked")
        sock.sendall(b"1")
    finally:
        os.kill(server, 15)
        os.waitpid(server, 0)


def main():
    if len(sys.argv) > 1:
        _, _, fd, namespace, scenario = sys.argv
        # An unrestricted root process can also enter this branch. Require a new user namespace.
        with open("/proc/self/uid_map", encoding="ascii") as mapping:
            mapped, parent, length = map(int, mapping.readline().split())
        if mapped != 0 or parent == 0 or length != 1:
            raise RuntimeError("A single non-root user mapping is required")
        with socket.socket(fileno=int(fd)) as channel:
            isolated(channel, namespace, scenario == "restore-failure")
        return

    if os.getuid() == 0:
        raise RuntimeError("Run as the unprivileged Debian account")
    host_namespace = os.readlink("/proc/self/ns/net")
    for scenario in ("client-lost", "restore-failure"):
        parent, child = socket.socketpair()
        with closing(parent), closing(child):
            subprocess.run(
                [
                    "/usr/bin/unshare", "--user", "--map-root-user", "--net",
                    sys.executable, __file__, "--isolated", str(child.fileno()),
                    host_namespace, scenario,
                ],
                check=True, pass_fds=(child.fileno(),), timeout=20,
            )
            parent.settimeout(1)
            if parent.recv(1) != b"1":
                raise RuntimeError(f"No verified result for {scenario}")


if __name__ == "__main__":
    main()
