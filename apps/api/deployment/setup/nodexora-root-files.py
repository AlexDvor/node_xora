#!/usr/bin/python3
"""Privileged Debian source editor with an independent Owner unlock."""

import errno
import base64
import ctypes
import getpass
import hashlib
import hmac
import json
import os
import pwd
import re
import secrets
import shutil
import socket
import socketserver
import stat
import struct
import sys
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from itertools import islice
from pathlib import PurePosixPath
from uuid import uuid4

MAX_TEXT = 64 * 1024
MAX_REQUEST = 448 * 1024
MAX_BACKUPS = 2048
PAGE_SIZE = 200
SCAN_LIMIT = 5000
ACCESS_SECONDS = 300
FORMATS = {".html", ".htm", ".txt", ".md", ".csv", ".json"}
DIRECTORY = os.O_DIRECTORY | os.O_NOFOLLOW
FILE = os.O_NOFOLLOW | os.O_NONBLOCK
BAD_TEXT = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
OPERATION_ID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
ACCOUNT_NAME = re.compile(r"[a-z][a-z0-9_-]{0,31}")
WEBSITE = ("var", "www", "html")
RESTRICTED = (
    ("dev",), ("proc",), ("run",), ("sys",), ("etc", "nodexora"),
    ("home", "dvor", "nodexora", "protected"), ("home", "dvor", "nodexora", "data"),
    ("var", "lib", "nodexora-root-files"),
)
MAX_DELETE_ENTRIES = 20000
DATA_FILESYSTEMS = {"ext2", "ext3", "ext4", "xfs", "btrfs", "f2fs", "jfs", "vfat", "exfat", "ntfs3", "fuseblk"}


def rename_exclusive(source, source_parent, target, target_parent):
    rename = ctypes.CDLL(None, use_errno=True).renameat2
    result = rename(source_parent, os.fsencode(source), target_parent, os.fsencode(target), 1)
    if result != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


class Rejected(Exception):
    def __init__(self, code):
        self.code = code


def version(info):
    return ":".join(map(str, (info.st_dev, info.st_ino, info.st_ctime_ns, info.st_mtime_ns, info.st_size)))


def mount_id(fd):
    with open(f"/proc/self/fdinfo/{fd}", encoding="ascii") as info:
        return next(line.partition(":")[2].strip() for line in info if line.startswith("mnt_id:"))


def mounted_data_paths():
    paths = {}
    with open("/proc/self/mountinfo", encoding="utf-8", errors="surrogateescape") as mounts:
        for line in mounts:
            left, separator, right = line.partition(" - ")
            fields = left.split()
            if separator and fields[3] == "/" and right.split()[0] in DATA_FILESYSTEMS:
                paths[fields[0]] = re.sub(r"\\([0-7]{3})", lambda match: chr(int(match[1], 8)), fields[4])
    return paths


def trusted_directory(fd, uid):
    info = os.fstat(fd)
    if info.st_uid != uid or info.st_mode & 0o022:
        raise Rejected("WORKSPACE_PATH_DENIED")


def read_text(fd):
    with os.fdopen(os.dup(fd), "rb") as stream:
        data = stream.read(MAX_TEXT + 1)
    if len(data) > MAX_TEXT:
        raise Rejected("WORKSPACE_PREVIEW_TOO_LARGE")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeError as error:
        raise Rejected("WORKSPACE_PREVIEW_UNSUPPORTED") from error
    if BAD_TEXT.search(text):
        raise Rejected("WORKSPACE_PREVIEW_UNSUPPORTED")
    return data, text


def write_file(parent, name, data, original=None):
    with os.fdopen(os.open(name, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=parent), "wb") as stream:
        stream.write(data)
        stream.flush()
        if original:
            target = stream.fileno()
            source, info = original
            os.fchown(target, info.st_uid, info.st_gid)
            os.fchmod(target, stat.S_IMODE(info.st_mode))
            for key in os.listxattr(source):
                os.setxattr(target, key, os.getxattr(source, key))
        os.fsync(stream.fileno())


def visible(parts):
    return not any(parts[:len(prefix)] == prefix for prefix in RESTRICTED)


def path_parts(path):
    parts = tuple(path.split("/")) if path else ()
    if len(path.encode()) > 1024 or len(parts) > 24 or not visible(parts) or any(
        part in ("", ".", "..") or part.startswith(".nodexora-") or len(part.encode()) > 255
        or BAD_TEXT.search(part) or any(value in part for value in ("\\", "\n", "\t", "\r"))
        for part in parts
    ):
        raise Rejected("WORKSPACE_PATH_DENIED")
    return parts


@lru_cache(maxsize=256)
def owner_name(uid):
    try:
        return pwd.getpwuid(uid).pw_name
    except KeyError:
        return str(uid)


class OwnerUnlock:
    def __init__(self, path, credential_uid=0):
        self.path = path
        self.credential_uid = credential_uid
        self.grants = {}
        self.failures = []

    def allows(self, token):
        return isinstance(token, str) and self.grants.get(token, 0) > time.monotonic()

    def credential(self):
        try:
            fd = os.open(self.path, os.O_RDONLY | os.O_NOFOLLOW)
            with os.fdopen(fd, encoding="utf-8") as file:
                info = os.fstat(file.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_uid != self.credential_uid or info.st_mode & 0o077:
                    raise Rejected("ROOT_ACCESS_UNAVAILABLE")
                credential = json.loads(file.read(4096))
            expected = bytes.fromhex(credential["digest"])
            salt = bytes.fromhex(credential["salt"])
            if (len(expected) != 64 or len(salt) != 16
                    or not ACCOUNT_NAME.fullmatch(credential["username"])
                    or not re.fullmatch(r"[a-f0-9]{32}", credential["revision"])):
                raise Rejected("ROOT_ACCESS_UNAVAILABLE")
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise Rejected("ROOT_ACCESS_UNAVAILABLE") from error
        return credential

    def identity(self):
        credential = self.credential()
        return {"account": credential["username"], "revision": credential["revision"]}

    @staticmethod
    def derive(passphrase, salt):
        return hashlib.scrypt(passphrase.encode(), salt=salt, n=16384, r=8, p=1, dklen=64)

    def verify(self, account, passphrase):
        now = time.monotonic()
        self.failures = [failure for failure in self.failures if now - failure < 60]
        if len(self.failures) >= 5:
            raise Rejected("ROOT_ACCESS_LIMIT")
        if not isinstance(passphrase, str) or not 1 <= len(passphrase) <= 128:
            raise Rejected("ROOT_ACCESS_DENIED")
        credential = self.credential()
        expected = bytes.fromhex(credential["digest"])
        actual = self.derive(passphrase, bytes.fromhex(credential["salt"]))
        if not hmac.compare_digest(actual, expected) or account != credential["username"]:
            self.failures.append(now)
            raise Rejected("ROOT_ACCESS_DENIED")
        self.failures.clear()
        return credential

    def change(self, request):
        original = self.verify(request["account"], request["passphrase"])
        if original["revision"] != request["revision"]:
            raise Rejected("OWNER_ACCOUNT_CHANGED")
        account = request["newAccount"]
        passphrase = request.get("newPassphrase")
        if not ACCOUNT_NAME.fullmatch(account) or (passphrase is not None and not 15 <= len(passphrase) <= 128):
            raise Rejected("OWNER_ACCOUNT_INVALID")
        if account == original["username"] and passphrase is None:
            raise Rejected("OWNER_ACCOUNT_INVALID")
        updated = {**original, "username": account, "revision": secrets.token_hex(16)}
        if passphrase is not None:
            salt = os.urandom(16)
            updated.update(salt=salt.hex(), digest=self.derive(passphrase, salt).hex())
        self.replace_credential(original, updated)
        return {"account": account, "revision": updated["revision"]}

    def replace_credential(self, original, updated):
        parent = os.open(os.path.dirname(self.path), DIRECTORY)
        target = os.path.basename(self.path)
        temporary = ".owner-" + uuid4().hex
        try:
            trusted_directory(parent, self.credential_uid)
            fd = os.open(target, FILE, dir_fd=parent)
            try:
                write_file(parent, temporary, json.dumps(updated).encode(), (fd, os.fstat(fd)))
            finally:
                os.close(fd)
            if self.identity()["revision"] != original["revision"]:
                raise Rejected("OWNER_ACCOUNT_CHANGED")
            os.replace(temporary, target, src_dir_fd=parent, dst_dir_fd=parent)
            self.grants.clear()
            os.fsync(parent)
        finally:
            try:
                os.unlink(temporary, dir_fd=parent)
            except FileNotFoundError:
                pass
            os.close(parent)

    def recover(self, account, passphrase):
        if not ACCOUNT_NAME.fullmatch(account) or not 15 <= len(passphrase) <= 128:
            raise Rejected("OWNER_ACCOUNT_INVALID")
        original = self.credential()
        salt = os.urandom(16)
        updated = {
            "username": account, "revision": secrets.token_hex(16),
            "salt": salt.hex(), "digest": self.derive(passphrase, salt).hex(),
        }
        self.replace_credential(original, updated)

    def unlock(self, account, passphrase):
        self.verify(account, passphrase)
        now = time.monotonic()
        self.grants = {token: expiry for token, expiry in self.grants.items() if expiry > now}
        if len(self.grants) >= 32:
            self.grants.pop(next(iter(self.grants)))
        token = secrets.token_urlsafe(32)
        self.grants[token] = now + ACCESS_SECONDS
        expires = datetime.now(timezone.utc) + timedelta(seconds=ACCESS_SECONDS)
        return {"token": token, "expiresAt": expires.isoformat()}


class SystemFiles:
    def __init__(self, root, recovery, uid=0):
        trusted_directory(root, uid)
        trusted_directory(recovery, uid)
        self.root = root
        self.recovery = recovery
        self.uid = uid
        self.mount = mount_id(root)
        self.root_device = os.fstat(root).st_dev

    def mount_path(self, fd):
        identity = mount_id(fd)
        if identity == self.mount:
            return ""
        path = mounted_data_paths().get(identity)
        if path is None or os.fstat(fd).st_dev == self.root_device:
            raise Rejected("WORKSPACE_PATH_DENIED")
        return path[1:]

    @contextmanager
    def folder(self, parts, elevated):
        parent = os.dup(self.root)
        try:
            for part in parts:
                child = os.open(part, DIRECTORY, dir_fd=parent)
                os.close(parent)
                parent = child
                if not elevated:
                    trusted_directory(parent, self.uid)
                if elevated:
                    self.mount_path(parent)
                elif mount_id(parent) != self.mount:
                    raise Rejected("WORKSPACE_PATH_DENIED")
            yield parent
        finally:
            os.close(parent)

    def mutable_path(self, path):
        parts = path_parts(path)
        if not parts or any(prefix[:len(parts)] == parts for prefix in RESTRICTED):
            raise Rejected("WORKSPACE_PATH_DENIED")
        return parts

    @contextmanager
    def mutable_entry(self, path, expected):
        parts = self.mutable_path(path)
        with self.folder(parts[:-1], True) as parent:
            fd = os.open(parts[-1], FILE, dir_fd=parent)
            try:
                info = os.fstat(fd)
                if (
                    mount_id(fd) != mount_id(parent)
                    or not (stat.S_ISDIR(info.st_mode) or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1))
                ):
                    raise Rejected("WORKSPACE_PATH_DENIED")
                if expected != version(info):
                    raise Rejected("WORKSPACE_CONFLICT")
                yield parts, parent, fd, info
            finally:
                os.close(fd)

    def verify_entry(self, parts, parent, info):
        with self.folder(parts[:-1], True) as current:
            first, second = os.fstat(current), os.fstat(parent)
            if (first.st_dev, first.st_ino) != (second.st_dev, second.st_ino):
                raise Rejected("WORKSPACE_CONFLICT")
            if version(os.stat(parts[-1], dir_fd=current, follow_symlinks=False)) != version(info):
                raise Rejected("WORKSPACE_CONFLICT")

    def tree_summary(self, fd, count, digest=None, source_mount=None):
        info = os.fstat(fd)
        actual_mount = mount_id(fd)
        if source_mount is not None and actual_mount != source_mount:
            raise Rejected("WORKSPACE_PATH_DENIED")
        if not stat.S_ISDIR(info.st_mode):
            return info.st_size
        size = 0
        with os.scandir(fd) as children:
            batch = list(islice(children, MAX_DELETE_ENTRIES - count[0] + 1))
            for child in sorted(batch, key=lambda item: item.name):
                count[0] += 1
                if count[0] > MAX_DELETE_ENTRIES:
                    raise Rejected("WORKSPACE_LIMIT")
                child_info = child.stat(follow_symlinks=False)
                if digest is not None:
                    digest.update(json.dumps([child.name, version(child_info), child_info.st_mode]).encode())
                if stat.S_ISDIR(child_info.st_mode):
                    directory = os.open(child.name, DIRECTORY, dir_fd=fd)
                    try:
                        size += self.tree_summary(directory, count, digest, actual_mount)
                    finally:
                        os.close(directory)
                else:
                    size += child_info.st_size
        return size

    def delete_preview(self, path, expected):
        with self.mutable_entry(path, expected) as (_, _, fd, info):
            count = [1]
            digest = hashlib.sha256(version(info).encode())
            size = self.tree_summary(fd, count, digest)
            if version(info) != version(os.fstat(fd)):
                raise Rejected("WORKSPACE_CONFLICT")
            return {"path": path, "entries": count[0], "size": size, "manifest": digest.hexdigest()}

    @contextmanager
    def trash_folder(self):
        try:
            os.mkdir("trash", mode=0o700, dir_fd=self.recovery)
        except FileExistsError:
            pass
        fd = os.open("trash", DIRECTORY, dir_fd=self.recovery)
        try:
            trusted_directory(fd, self.uid)
            yield fd
        finally:
            os.close(fd)

    def trash_entries(self):
        entries = []
        with self.trash_folder() as trash:
            for filename in os.listdir(trash):
                operation_id, _, extension = filename.partition(".")
                if extension != "json" or not OPERATION_ID.fullmatch(operation_id):
                    continue
                try:
                    with os.fdopen(os.open(filename, FILE, dir_fd=trash), encoding="utf-8") as file:
                        entry = json.loads(file.read(8192))
                except FileNotFoundError:
                    continue
                try:
                    with self.trash_volume(entry, trash) as volume:
                        os.stat(operation_id, dir_fd=volume, follow_symlinks=False)
                    entries.append(entry)
                except FileNotFoundError:
                    continue
                except Rejected:
                    if "mountPath" in entry:
                        entries.append(entry)
        return {"entries": sorted(entries, key=lambda entry: entry["removedAt"], reverse=True)}

    @contextmanager
    def trash_volume(self, entry, index):
        mount_path = entry.get("mountPath")
        if not mount_path:
            yield index
            return
        with self.folder(path_parts(mount_path), True) as mounted:
            if self.mount_path(mounted) != mount_path or os.fstat(mounted).st_dev != entry["device"]:
                raise Rejected("WORKSPACE_PATH_DENIED")
            try:
                os.mkdir(".nodexora-recovery", mode=0o700, dir_fd=mounted)
            except FileExistsError:
                pass
            vault = os.open(".nodexora-recovery", DIRECTORY, dir_fd=mounted)
            try:
                trusted_directory(vault, self.uid)
                if os.fstat(vault).st_mode & 0o077:
                    raise Rejected("WORKSPACE_PATH_DENIED")
                yield vault
            finally:
                os.close(vault)

    @staticmethod
    def trash_record(index, identifier):
        with os.fdopen(os.open(identifier + ".json", FILE, dir_fd=index), encoding="utf-8") as file:
            return json.loads(file.read(8192))

    def system_change(self, request):
        action, path = request["action"], request["path"]
        identifier = request["id"]
        if request.get("confirmed") is not True or not OPERATION_ID.fullmatch(identifier):
            raise Rejected("WORKSPACE_PATH_DENIED")
        if action in ("mkdir", "create"):
            parts = self.mutable_path(path)
            with self.folder(parts[:-1], True) as parent:
                if action == "mkdir":
                    os.mkdir(parts[-1], mode=0o755, dir_fd=parent)
                else:
                    if PurePosixPath(parts[-1]).suffix.lower() not in FORMATS:
                        raise Rejected("WORKSPACE_PREVIEW_UNSUPPORTED")
                    write_file(parent, parts[-1], b"")
                os.fsync(parent)
            return {"path": path}
        if action == "restore":
            if not OPERATION_ID.fullmatch(path):
                raise Rejected("WORKSPACE_PATH_DENIED")
            parts = self.mutable_path(request["destination"])
            with self.trash_folder() as trash, self.folder(parts[:-1], True) as parent:
                entry = self.trash_record(trash, path)
                with self.trash_volume(entry, trash) as volume:
                    rename_exclusive(path, volume, parts[-1], parent)
                    os.fsync(volume)
                os.fsync(parent)
                os.unlink(path + ".json", dir_fd=trash)
                os.fsync(trash)
            return {"path": request["destination"]}
        if action == "purge":
            if request.get("confirmation") != "DELETE" or not OPERATION_ID.fullmatch(path):
                raise Rejected("WORKSPACE_PATH_DENIED")
            with self.trash_folder() as trash:
                entry = self.trash_record(trash, path)
                with self.trash_volume(entry, trash) as volume:
                    info = os.stat(path, dir_fd=volume, follow_symlinks=False)
                    if stat.S_ISDIR(info.st_mode):
                        if not shutil.rmtree.avoids_symlink_attacks:
                            raise Rejected("WORKSPACE_UNAVAILABLE")
                        shutil.rmtree(path, dir_fd=volume)
                    elif stat.S_ISREG(info.st_mode):
                        os.unlink(path, dir_fd=volume)
                    else:
                        raise Rejected("WORKSPACE_PATH_DENIED")
                    os.fsync(volume)
                os.unlink(path + ".json", dir_fd=trash)
                os.fsync(trash)
            return {"path": path}
        with self.mutable_entry(path, request.get("version")) as (parts, parent, fd, info):
            if action in ("rename", "move"):
                destination = self.mutable_path(request["destination"])
                if destination[:len(parts)] == parts:
                    raise Rejected("WORKSPACE_PATH_DENIED")
                self.tree_summary(fd, [1])
                with self.folder(destination[:-1], True) as target:
                    self.verify_entry(parts, parent, info)
                    rename_exclusive(parts[-1], parent, destination[-1], target)
                    os.fsync(target)
                    os.fsync(parent)
                return {"path": request["destination"]}
            if action == "permissions":
                mode = request["mode"]
                if type(mode) is not int or not 0 <= mode <= 0o777:
                    raise Rejected("WORKSPACE_PATH_DENIED")
                self.verify_entry(parts, parent, info)
                os.fchmod(fd, mode | (stat.S_IMODE(info.st_mode) & 0o7000))
                os.fsync(fd)
                return {"path": path}
            if action == "ownership":
                uid, gid = request["uid"], request["gid"]
                if any(type(value) is not int or not 0 <= value < 2**32 - 1 for value in (uid, gid)):
                    raise Rejected("WORKSPACE_PATH_DENIED")
                self.verify_entry(parts, parent, info)
                os.fchown(fd, uid, gid)
                os.fsync(fd)
                return {"path": path}
            if action == "trash":
                count = [1]
                digest = hashlib.sha256(version(info).encode())
                size = self.tree_summary(fd, count, digest)
                if request.get("manifest") != digest.hexdigest():
                    raise Rejected("WORKSPACE_CONFLICT")
                with self.trash_folder() as trash:
                    item = {
                        "id": identifier, "path": path, "size": size,
                        "kind": "folder" if stat.S_ISDIR(info.st_mode) else "file",
                        "removedAt": datetime.now(timezone.utc).isoformat(),
                        "mountPath": self.mount_path(parent), "device": info.st_dev,
                    }
                    self.verify_entry(parts, parent, info)
                    write_file(trash, identifier + ".json", json.dumps(item).encode())
                    os.fsync(trash)
                    with self.trash_volume(item, trash) as volume:
                        try:
                            rename_exclusive(parts[-1], parent, identifier, volume)
                        except OSError:
                            os.unlink(identifier + ".json", dir_fd=trash)
                            raise
                        os.fsync(volume)
                    os.fsync(parent)
                    os.fsync(trash)
                return {"path": path}
        raise Rejected("WORKSPACE_PATH_DENIED")

    @contextmanager
    def open_file(self, path, elevated):
        parts = path_parts(path)
        if not parts or (not elevated and (parts[:3] != WEBSITE or len(parts) < 4)):
            raise Rejected("WORKSPACE_PATH_DENIED")
        name = parts[-1]
        if PurePosixPath(name).suffix.lower() not in FORMATS:
            raise Rejected("WORKSPACE_PREVIEW_UNSUPPORTED")
        with self.folder(parts[:-1], elevated) as parent:
            fd = os.open(name, FILE, dir_fd=parent)
            try:
                info = os.fstat(fd)
                if (
                    not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                    or (not elevated and (info.st_uid != self.uid or info.st_mode & 0o7133))
                    or mount_id(fd) != mount_id(parent)
                ):
                    raise Rejected("WORKSPACE_PATH_DENIED")
                yield parent, name, fd, info, parts[:-1]
            finally:
                os.close(fd)

    def listing(self, path, cursor):
        parts = path_parts(path)
        with self.folder(parts, True) as folder:
            before = version(os.fstat(folder))
            if cursor:
                old, separator, offset = cursor.rpartition(":")
                if not separator or old != before or not offset.isdecimal():
                    raise Rejected("WORKSPACE_CONFLICT")
                offset = int(offset)
            else:
                offset = 0
            entries = []
            truncated = False
            with os.scandir(folder) as listing:
                for index, entry in enumerate(listing):
                    if index >= SCAN_LIMIT:
                        truncated = True
                        break
                    name = entry.name
                    try:
                        path_parts("/".join((*parts, name)))
                        info = entry.stat(follow_symlinks=False)
                    except (Rejected, FileNotFoundError, UnicodeError):
                        continue
                    directory = stat.S_ISDIR(info.st_mode)
                    if not directory and not stat.S_ISREG(info.st_mode):
                        continue
                    entries.append({
                        "name": name, "kind": "folder" if directory else "file",
                        "size": None if directory else info.st_size,
                        "modifiedAt": datetime.fromtimestamp(info.st_mtime, timezone.utc).isoformat(),
                        "preview": not directory and info.st_nlink == 1 and info.st_size <= MAX_TEXT
                        and PurePosixPath(name).suffix.lower() in FORMATS,
                        "version": version(info), "owner": owner_name(info.st_uid),
                        "groupId": info.st_gid, "mode": stat.S_IMODE(info.st_mode),
                        "canChangeMode": not any(
                            prefix[:len(parts) + 1] == (*parts, name) for prefix in RESTRICTED
                        ),
                    })
            if before != version(os.fstat(folder)):
                raise Rejected("WORKSPACE_CONFLICT")
        entries.sort(key=lambda entry: (entry["kind"] != "folder", entry["name"].casefold(), entry["name"]))
        end = offset + PAGE_SIZE
        return {"path": path, "entries": entries[offset:end], "truncated": truncated,
                "next": f"{before}:{end}" if end < len(entries) else None}

    def execute(self, request, elevated=False):
        operation = request["operation"]
        if elevated:
            if operation == "change":
                return self.system_change(request)
            if operation == "trash-list":
                return self.trash_entries()
            if operation == "delete-preview":
                return self.delete_preview(request["path"], request["version"])
            if operation == "download":
                offset = request["offset"]
                if type(offset) is not int or offset < 0:
                    raise Rejected("WORKSPACE_PATH_DENIED")
                with self.mutable_entry(request["path"], request["version"]) as (_, _, fd, info):
                    if not stat.S_ISREG(info.st_mode) or offset > info.st_size:
                        raise Rejected("WORKSPACE_PATH_DENIED")
                    data = os.pread(fd, 192 * 1024, offset)
                    if version(info) != version(os.fstat(fd)):
                        raise Rejected("WORKSPACE_CONFLICT")
                    return {"size": info.st_size, "data": base64.b64encode(data).decode("ascii")}
        path = request["path"]
        if operation == "list" and elevated:
            return self.listing(path, request.get("cursor"))
        with self.open_file(path, elevated) as (parent, name, fd, info, parts):
            data, text = read_text(fd)
            old_version = version(info)
            if old_version != version(os.fstat(fd)):
                raise Rejected("WORKSPACE_CONFLICT")
            if operation == "preview":
                return {
                    "path": path, "name": name, "size": len(data), "version": old_version,
                    "modifiedAt": datetime.fromtimestamp(info.st_mtime, timezone.utc).isoformat(),
                    "content": text,
                    "editable": not bool(info.st_mode & 0o7000 or os.fstatvfs(parent).f_flag & os.ST_RDONLY),
                }
            if operation != "save" or request.get("confirmed") is not True or info.st_mode & 0o7000:
                raise Rejected("WORKSPACE_PATH_DENIED")
            operation_id = request["id"]
            if not OPERATION_ID.fullmatch(operation_id):
                raise Rejected("WORKSPACE_PATH_DENIED")
            if request["version"] != old_version:
                raise Rejected("WORKSPACE_CONFLICT")
            draft = request["content"]
            encoded = draft.encode()
            if len(encoded) > MAX_TEXT:
                raise Rejected("WORKSPACE_LIMIT")
            if BAD_TEXT.search(draft):
                raise Rejected("WORKSPACE_PREVIEW_UNSUPPORTED")
            if data.startswith(b"\xef\xbb\xbf"):
                encoded = b"\xef\xbb\xbf" + encoded
                if len(encoded) > MAX_TEXT:
                    raise Rejected("WORKSPACE_LIMIT")
            self.save(parent, name, fd, info, operation_id, data, encoded, parts, elevated)
            return {"saved": True}

    def save(self, parent, name, original, info, operation_id, old, updated, parts, elevated):
        if len(os.listdir(self.recovery)) >= MAX_BACKUPS:
            raise Rejected("RECOVERY_SPACE")
        temporary = ".nodexora-" + uuid4().hex
        try:
            write_file(parent, temporary, updated, (original, info))
            if version(os.stat(name, dir_fd=parent, follow_symlinks=False)) != version(info):
                raise Rejected("WORKSPACE_CONFLICT")
            write_file(self.recovery, operation_id + ".bak", old)
            os.fsync(self.recovery)
            with self.folder(parts, elevated) as current:
                if os.fstat(current).st_ino != os.fstat(parent).st_ino:
                    raise Rejected("WORKSPACE_CONFLICT")
            if version(os.stat(name, dir_fd=parent, follow_symlinks=False)) != version(info):
                raise Rejected("WORKSPACE_CONFLICT")
            os.replace(temporary, name, src_dir_fd=parent, dst_dir_fd=parent)
            try:
                os.fsync(parent)
            except OSError as error:
                raise Rejected("WORKSPACE_UNAVAILABLE") from error
        finally:
            try:
                os.unlink(temporary, dir_fd=parent)
            except FileNotFoundError:
                pass


class Request(socketserver.StreamRequestHandler):
    def handle(self):
        peer = self.request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
        _, uid, _ = struct.unpack("3i", peer)
        if uid != self.server.api_uid:
            return
        self.request.settimeout(4)
        try:
            line = self.rfile.readline(MAX_REQUEST + 1)
            if len(line) > MAX_REQUEST or not line.endswith(b"\n"):
                return
            request = json.loads(line)
            if not isinstance(request, dict):
                raise Rejected("WORKSPACE_PATH_DENIED")
            operation = request.get("operation")
            if operation == "owner-info":
                data = self.server.owner.identity()
            elif operation == "owner-verify":
                result = self.server.owner.verify(request["account"], request["passphrase"])
                data = {"account": result["username"], "revision": result["revision"]}
            elif operation == "owner-change":
                data = self.server.owner.change(request)
            elif operation == "unlock":
                data = self.server.owner.unlock(request["account"], request["passphrase"])
            else:
                token = request.get("token")
                elevated = self.server.owner.allows(token)
                if token is not None and not elevated:
                    raise Rejected("ROOT_ACCESS_REQUIRED")
                data = self.server.files.execute(request, elevated)
            response = {"data": data}
        except Rejected as error:
            response = {"code": error.code}
        except (ValueError, KeyError, TypeError):
            response = {"code": "WORKSPACE_PATH_DENIED"}
        except TimeoutError:
            return
        except OSError as error:
            response = {"code": {
                errno.ENOENT: "WORKSPACE_ENTRY_MISSING",
                errno.ELOOP: "WORKSPACE_PATH_DENIED",
                errno.ENOTDIR: "WORKSPACE_PATH_DENIED",
                errno.EACCES: "WORKSPACE_PATH_DENIED",
                errno.ENOSPC: "RECOVERY_SPACE",
                errno.EEXIST: "WORKSPACE_CONFLICT",
                errno.EXDEV: "WORKSPACE_PATH_DENIED",
                errno.EROFS: "WORKSPACE_READ_ONLY",
            }.get(error.errno, "WORKSPACE_UNAVAILABLE")}
        self.wfile.write(json.dumps(response, ensure_ascii=False).encode() + b"\n")


def main():
    if os.geteuid() != 0:
        raise RuntimeError("The website editor must run as root")
    owner = OwnerUnlock("/etc/nodexora/root-owner.json")
    if len(sys.argv) == 3 and sys.argv[1] == "--recover-owner":
        passphrase = getpass.getpass("New Owner passphrase: ")
        if passphrase != getpass.getpass("Confirm Owner passphrase: "):
            raise RuntimeError("Passphrases do not match")
        owner.recover(sys.argv[2], passphrase)
        print("Owner credentials updated. Restart the root service and protected API.")
        return
    if len(sys.argv) != 1:
        raise RuntimeError("Use --recover-owner ACCOUNT from a root terminal")
    root = os.open("/", DIRECTORY)
    recovery = os.open("/var/lib/nodexora-root-files", DIRECTORY)
    path = "/run/nodexora-root-files/editor.sock"
    with socketserver.UnixStreamServer(path, Request) as server:
        server.api_uid = pwd.getpwnam("dvor").pw_uid
        server.files = SystemFiles(root, recovery)
        server.owner = owner
        os.chmod(path, 0o660)
        server.serve_forever()


if __name__ == "__main__":
    main()
