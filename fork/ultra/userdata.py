#!/usr/bin/env python3
# A zone's data, as root's scripts take it (fork/ultra/switch.sh before a release, fork/ultra/backup.sh daily), run with
# python3 -I; nothing is written but stdout and a private temporary file that goes when it ends:
#   snapshot <db>                as the zone's user: SQLite's online backup of the database, one file that stands alone
#   check                        as nobody: the database on stdin passes PRAGMA integrity_check; says "ok <threads> <migration>"
#   pack <userdata> <zone> <sha> as the zone's user: a tar.gz of the database (a snapshot, checked), settings.json, secrets/
#                                and manifest.json, which says what a restore compares: its threads, migration and sha256
#   verify                       a pack on stdin (decrypted): every part there, the database whole and as the manifest says
import datetime
import hashlib
import io
import json
import os
import pathlib
import sqlite3
import sys
import tarfile
import tempfile

THREADS = "orchestration_v2_projection_threads"
MIGRATIONS = "effect_sql_migrations"


def fail(message):
    print(f"userdata: {message}", file=sys.stderr)
    sys.exit(1)


def snapshot(path):
    """The database, whole as of one moment while its server writes on, out of WAL mode so that the copy stands alone."""
    source = pathlib.Path(path)
    if not source.is_file():
        fail(f"no database at {path}")
    # Read-write, though it only reads: a WAL database whose server is stopped has no -shm, which a reader must make.
    src = sqlite3.connect(f"{source.absolute().as_uri()}?mode=rw", uri=True)
    fd, temp = tempfile.mkstemp(prefix="invz-snapshot-", suffix=".sqlite")
    os.close(fd)
    try:
        dst = sqlite3.connect(temp)
        try:
            src.backup(dst)
            dst.execute("PRAGMA journal_mode=DELETE")
        finally:
            dst.close()
        return pathlib.Path(temp).read_bytes()
    finally:
        src.close()
        for leftover in (temp, f"{temp}-journal", f"{temp}-wal", f"{temp}-shm"):
            try:
                os.remove(leftover)
            except FileNotFoundError:
                pass


def facts(data):
    """integrity_check's verdict, the threads and the newest migration of a database (None where it has no such table),
    read from a private copy."""
    fd, temp = tempfile.mkstemp(prefix="invz-check-", suffix=".sqlite")
    try:
        with os.fdopen(fd, "wb") as copy:
            copy.write(data)
        db = sqlite3.connect(f"{pathlib.Path(temp).as_uri()}?mode=ro", uri=True)
        try:
            rows = db.execute("PRAGMA integrity_check").fetchall()
            if rows != [("ok",)]:
                return "; ".join(str(row[0]) for row in rows[:5]), None, None
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            threads = db.execute(f"SELECT count(*) FROM {THREADS}").fetchone()[0] if THREADS in tables else None
            migration = (
                db.execute(f"SELECT max(migration_id) FROM {MIGRATIONS}").fetchone()[0] if MIGRATIONS in tables else None
            )
            return "ok", threads, migration
        finally:
            db.close()
    except sqlite3.DatabaseError as error:
        return str(error), None, None
    finally:
        for leftover in (temp, f"{temp}-journal", f"{temp}-wal", f"{temp}-shm"):
            try:
                os.remove(leftover)
            except FileNotFoundError:
                pass


def check():
    data = sys.stdin.buffer.read()
    if not data:
        fail("no database on stdin")
    verdict, threads, migration = facts(data)
    if verdict != "ok":
        fail(f"integrity_check: {verdict}")
    print(f"ok {'-' if threads is None else threads} {'-' if migration is None else migration}")


def member(tar, name, data):
    info = tarfile.TarInfo(name)
    info.size = len(data)
    info.mode = 0o600
    info.mtime = int(datetime.datetime.now(datetime.timezone.utc).timestamp())
    tar.addfile(info, io.BytesIO(data))


def pack(userdata, zone, live):
    base = pathlib.Path(userdata)
    data = snapshot(base / "statev2.sqlite")
    verdict, threads, migration = facts(data)
    if verdict != "ok":
        fail(f"integrity_check: {verdict}")
    files = ["statev2.sqlite"]

    def plain(info):
        # Files and folders as they are; a link or a device is no data of the server's.
        if not (info.isfile() or info.isdir()):
            return None
        files.append(info.name)
        return info

    made = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|gz") as tar:
        member(tar, "statev2.sqlite", data)
        for name in ("settings.json", "secrets"):
            if (base / name).exists():
                tar.add(base / name, arcname=name, recursive=True, filter=plain)
        manifest = {
            "zone": zone,
            "release": live,
            "made": made,
            "database": {
                "file": "statev2.sqlite",
                "bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
                "integrity": verdict,
                "threads": threads,
                "migration": migration,
            },
            "files": files,
        }
        member(tar, "manifest.json", json.dumps(manifest, indent=2).encode())
    print(f"{zone}: {threads} threads, migration {migration}, integrity ok, {len(data)} bytes, {len(files)} files", file=sys.stderr)


def verify():
    files = {}
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz") as tar:
        for info in tar:
            if info.isfile():
                files[info.name] = tar.extractfile(info).read()
            elif info.isdir():
                files[info.name] = None
    if "manifest.json" not in files or "statev2.sqlite" not in files:
        fail("no manifest.json or statev2.sqlite in the pack")
    manifest = json.loads(files["manifest.json"])
    said = manifest["database"]
    data = files["statev2.sqlite"]
    if hashlib.sha256(data).hexdigest() != said["sha256"]:
        fail("statev2.sqlite isn't the database the manifest names (sha256)")
    verdict, threads, migration = facts(data)
    if verdict != "ok":
        fail(f"integrity_check: {verdict}")
    if (threads, migration) != (said["threads"], said["migration"]):
        fail(f"{threads} threads at migration {migration}, where the pack was made with {said['threads']} at {said['migration']}")
    missing = [name for name in manifest["files"] if name not in files]
    if missing:
        fail(f"missing from the pack: {', '.join(missing)}")
    print(
        f"ok: zone {manifest['zone']} of {manifest['made']}, release {manifest['release'][:12]}: {threads} threads, "
        f"as made; migration {migration}; integrity ok; {len(manifest['files'])} files"
    )


def main(args):
    if args[:1] == ["snapshot"] and len(args) == 2:
        sys.stdout.buffer.write(snapshot(args[1]))
    elif args == ["check"]:
        check()
    elif args[:1] == ["pack"] and len(args) == 4:
        pack(*args[1:])
    elif args == ["verify"]:
        verify()
    else:
        fail("usage: userdata.py snapshot <db> | check | pack <userdata> <zone> <sha> | verify")


if __name__ == "__main__":
    main(sys.argv[1:])
