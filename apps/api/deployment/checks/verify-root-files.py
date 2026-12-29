#!/usr/bin/python3
"""Verify the privileged editor against disposable files under the current UID."""

import errno
import base64
import hashlib
import json
import os
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
from uuid import uuid4

source = Path(__file__).resolve().parent.parent / "setup" / "nodexora-root-files.py"
editor = runpy.run_path(str(source))
SystemFiles = editor["SystemFiles"]
OwnerUnlock = editor["OwnerUnlock"]
Rejected = editor["Rejected"]

with TemporaryDirectory() as temporary:
    os.umask(0o077)
    directory = Path(temporary)
    root = directory / "debian"
    website_root = root / "var" / "www" / "html"
    recovery = directory / "recovery"
    website_root.mkdir(parents=True, mode=0o700)
    (root / "etc").mkdir()
    recovery.mkdir(mode=0o700)
    passphrase = "isolated Owner passphrase"
    salt = os.urandom(16)
    credential = directory / "owner.json"
    credential.write_text(json.dumps({
        "username": "owner",
        "revision": uuid4().hex,
        "salt": salt.hex(),
        "digest": hashlib.scrypt(passphrase.encode(), salt=salt, n=16384, r=8, p=1, dklen=64).hex(),
    }), encoding="utf-8")
    credential.chmod(0o600)
    owner = OwnerUnlock(credential, os.getuid())
    assert not owner.allows("invalid-token")
    try:
        owner.unlock("member", passphrase)
    except Rejected as error:
        assert error.code == "ROOT_ACCESS_DENIED"
    else:
        raise AssertionError("A different account unlocked Debian access")
    grant = owner.unlock("owner", passphrase)
    assert owner.allows(grant["token"])
    changed = owner.change({
        "account": "owner",
        "revision": owner.identity()["revision"],
        "passphrase": passphrase,
        "newAccount": "next-owner",
        "newPassphrase": "replacement Owner passphrase",
    })
    assert changed["account"] == "next-owner"
    assert not owner.allows(grant["token"])
    assert owner.verify("next-owner", "replacement Owner passphrase")["revision"] == changed["revision"]
    try:
        owner.verify("owner", passphrase)
    except Rejected as error:
        assert error.code == "ROOT_ACCESS_DENIED"
    else:
        raise AssertionError("Previous Owner credentials still work")
    page = website_root / "index.html"
    system_page = root / "etc" / "example.txt"
    system_page.write_text("System source", encoding="utf-8")
    page.write_text("<p>Before</p>", encoding="utf-8")
    page.chmod(0o640)
    base = os.open(root, os.O_DIRECTORY)
    backup = os.open(recovery, os.O_DIRECTORY)
    website = SystemFiles(base, backup, os.getuid())
    path = "var/www/html/index.html"
    initial = website.execute({"operation": "preview", "path": path})
    assert initial["content"] == "<p>Before</p>"
    identifier = str(uuid4())
    save = {
        "operation": "save", "path": path, "id": identifier,
        "version": initial["version"], "content": "<p>After</p>", "confirmed": True,
    }

    def rejected(request, code):
        try:
            website.execute(request)
        except Rejected as error:
            assert error.code == code
        else:
            raise AssertionError(f"Expected {code}")

    rejected({**save, "confirmed": False}, "WORKSPACE_PATH_DENIED")
    assert page.read_text(encoding="utf-8") == "<p>Before</p>"
    assert website.execute(save) == {"saved": True}
    assert page.read_text(encoding="utf-8") == "<p>After</p>"
    assert (recovery / (identifier + ".bak")).read_bytes() == b"<p>Before</p>"
    assert page.stat().st_mode & 0o777 == 0o640
    assert page.stat().st_uid == os.getuid()
    rejected(save, "WORKSPACE_CONFLICT")
    rejected({"operation": "preview", "path": "etc/example.txt"}, "WORKSPACE_PATH_DENIED")
    system_file = website.execute({"operation": "preview", "path": "etc/example.txt"}, True)
    assert system_file["content"] == "System source"
    assert website.execute({"operation": "list", "path": "etc"}, True)["entries"][0]["name"] == "example.txt"
    assert website.execute({
        **save, "path": "etc/example.txt", "version": system_file["version"], "id": str(uuid4()),
    }, True) == {"saved": True}
    assert system_page.read_text(encoding="utf-8") == "<p>After</p>"
    def change(action, path, **options):
        return website.execute({
            "operation": "change", "action": action, "path": path,
            "id": str(uuid4()), "confirmed": True, **options,
        }, True)

    assert change("mkdir", "etc/example") == {"path": "etc/example"}
    assert change("create", "etc/example/config.json") == {"path": "etc/example/config.json"}
    folder_version = next(
        entry["version"] for entry in website.listing("etc", None)["entries"] if entry["name"] == "example"
    )
    assert change("rename", "etc/example", version=folder_version, destination="etc/renamed") == {"path": "etc/renamed"}
    source_info = website.listing("etc/renamed", None)["entries"][0]
    assert change("permissions", "etc/renamed/config.json", version=source_info["version"], mode=0o640)
    assert (root / "etc/renamed/config.json").stat().st_mode & 0o777 == 0o640
    folder_version = next(
        entry["version"] for entry in website.listing("etc", None)["entries"] if entry["name"] == "renamed"
    )
    preview = website.execute({"operation": "delete-preview", "path": "etc/renamed", "version": folder_version}, True)
    assert preview["entries"] == 2
    (root / "etc/renamed/config.json").write_text("{}", encoding="utf-8")
    try:
        change("trash", "etc/renamed", version=folder_version, manifest=preview["manifest"])
    except Rejected as error:
        assert error.code == "WORKSPACE_CONFLICT"
    else:
        raise AssertionError("A changed subtree was moved without a new preview")
    preview = website.execute({"operation": "delete-preview", "path": "etc/renamed", "version": folder_version}, True)
    assert change("trash", "etc/renamed", version=folder_version, manifest=preview["manifest"])
    entry = website.execute({"operation": "trash-list"}, True)["entries"][0]
    assert entry["path"] == "etc/renamed"
    assert not (root / "etc/renamed").exists()
    assert change("restore", entry["id"], destination=entry["path"]) == {"path": "etc/renamed"}
    assert (root / "etc/renamed/config.json").read_text(encoding="utf-8") == "{}"
    restored_file = website.listing("etc/renamed", None)["entries"][0]
    downloaded = website.execute({
        "operation": "download", "path": "etc/renamed/config.json",
        "version": restored_file["version"], "offset": 0,
    }, True)
    assert base64.b64decode(downloaded["data"]) == b"{}"
    folder_version = next(
        entry["version"] for entry in website.listing("etc", None)["entries"] if entry["name"] == "renamed"
    )
    preview = website.delete_preview("etc/renamed", folder_version)
    change("trash", "etc/renamed", version=folder_version, manifest=preview["manifest"])
    entry = website.trash_entries()["entries"][0]
    try:
        change("purge", entry["id"], confirmation="yes")
    except Rejected as error:
        assert error.code == "WORKSPACE_PATH_DENIED"
    else:
        raise AssertionError("Permanent removal accepted the wrong confirmation")
    assert change("purge", entry["id"], confirmation="DELETE") == {"path": entry["id"]}
    assert website.trash_entries() == {"entries": []}
    owner.grants[grant["token"]] = 0
    assert not owner.allows(grant["token"])
    rejected({"operation": "preview", "path": "var/www/html/../index.html"}, "WORKSPACE_PATH_DENIED")
    (website_root / "alias.html").symlink_to(page)
    try:
        website.execute({"operation": "preview", "path": "var/www/html/alias.html"})
    except OSError as error:
        assert error.errno == errno.ELOOP
    else:
        raise AssertionError("A symbolic link was accepted")
    os.link(page, website_root / "hardlink.html")
    rejected({"operation": "preview", "path": "var/www/html/hardlink.html"}, "WORKSPACE_PATH_DENIED")
    os.close(backup)
    os.close(base)

print("Verified root editor preview, confirmed write, version, backup, mode and path boundaries.")
