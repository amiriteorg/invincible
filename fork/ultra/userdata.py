#!/usr/bin/env python3
# A zone's data, as root's scripts take it (fork/ultra/switch.sh before a release, fork/ultra/backup.sh daily), run with
# python3 -I; nothing is written but stdout and a private temporary file that goes when it ends:
#   snapshot <db>                as the zone's user: SQLite's online backup of the database, one file that stands alone
#   check                        as nobody: the database on stdin passes PRAGMA integrity_check; says "ok <threads> <migration>"
#   pack <userdata> <zone> <sha> as the zone's user: a tar.gz of the database (a snapshot, checked), settings.json, secrets/
#                                and manifest.json, which says what a restore compares: its threads, migration and sha256
#   verify                       a pack on stdin (decrypted): every part there, the database whole and as the manifest says
#   age <utc> <hours> [<now>]    whether a time (YYYYmmddTHHMMSSZ) is at most that many hours before now, compared whole;
#                                says how long ago, rounded down to the minute
#   running <command> <port>     as root: how many threads run a turn now, by the zone's own API (see running below)
import datetime
import hashlib
import io
import json
import os
import pathlib
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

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


def member(tar, name, data, mode=0o600):
    info = tarfile.TarInfo(name)
    info.size = len(data)
    info.mode = mode
    info.mtime = int(datetime.datetime.now(datetime.timezone.utc).timestamp())
    tar.addfile(info, io.BytesIO(data))


def pack(userdata, zone, live):
    base = pathlib.Path(userdata)
    data = snapshot(base / "statev2.sqlite")
    verdict, threads, migration = facts(data)
    if verdict != "ok":
        fail(f"integrity_check: {verdict}")
    files = ["statev2.sqlite"]
    # A file that is a link (a settings.json kept with dotfiles, which the server supports) is packed as what it points at,
    # read as the zone's user, and named here; nothing is left out unsaid. A device, a pipe or a linked folder fails.
    links = {}

    def regular(tar, path, name):
        if path.is_symlink():
            links[name] = os.readlink(path)
        if not path.is_file():
            fail(f"{name} is no file: not packed")
        member(tar, name, path.read_bytes(), mode=path.stat().st_mode & 0o777)
        files.append(name)

    made = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|gz") as tar:
        member(tar, "statev2.sqlite", data)
        if (base / "settings.json").exists() or (base / "settings.json").is_symlink():
            regular(tar, base / "settings.json", "settings.json")
        secrets = base / "secrets"
        if secrets.exists() or secrets.is_symlink():
            if secrets.is_symlink() or not secrets.is_dir():
                fail("secrets is no folder of its own: not packed")
            def unread(error):
                fail(f"{pathlib.Path(error.filename).relative_to(base).as_posix()} can't be read: {error.strerror}")

            for folder, folders, names in os.walk(secrets, onerror=unread):
                here = pathlib.Path(folder)
                name = here.relative_to(base).as_posix()
                info = tarfile.TarInfo(name)
                info.type, info.mode = tarfile.DIRTYPE, here.stat().st_mode & 0o777
                tar.addfile(info)
                files.append(name)
                for one in sorted(folders):
                    if (here / one).is_symlink():
                        fail(f"{(here / one).relative_to(base).as_posix()} is a linked folder: not packed")
                for one in sorted(names):
                    regular(tar, here / one, (here / one).relative_to(base).as_posix())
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
            "links": links,
        }
        member(tar, "manifest.json", json.dumps(manifest, indent=2).encode())
    said = f"{zone}: {threads} threads, migration {migration}, integrity ok, {len(data)} bytes, {len(files)} files"
    print(said + (f", packed as what they point at: {', '.join(sorted(links))}" if links else ""), file=sys.stderr)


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
    linked = manifest.get("links") or {}
    print(
        f"ok: zone {manifest['zone']} of {manifest['made']}, release {manifest['release'][:12]}: {threads} threads, "
        f"as made; migration {migration}; integrity ok; {len(manifest['files'])} files"
        + "".join(f"; {name} was a link to {to}" for name, to in sorted(linked.items()))
    )


def age(stamp, hours, now=None):
    def parse(text):
        form = "%Y%m%dT%H%M%S.%fZ" if "." in text else "%Y%m%dT%H%M%SZ"
        return datetime.datetime.strptime(text, form).replace(tzinfo=datetime.timezone.utc)

    ago = (parse(now) if now else datetime.datetime.now(datetime.timezone.utc)) - parse(stamp)
    whole = int(ago.total_seconds())
    print(f"{whole // 3600} h {whole % 3600 // 60} min")
    sys.exit(0 if ago <= datetime.timedelta(hours=float(hours)) else 1)


# A thread runs a turn while its run is queued, starting, running or waiting on its user (the shell's own live statuses).
LIVE = {"queued", "preparing", "starting", "running", "waiting"}


def running(command, port):
    """How many of the zone's threads run a turn now, by its own API: the shell snapshot every client loads
    (GET /api/orchestration/shell), read with a session the zone's command issues for orchestration:read alone, five
    minutes long, and revokes after. Prints the count; fails where it can't be told."""
    issue = [command, "auth", "session", "issue", "--scope", "orchestration:read", "--ttl", "5m"]
    issued = subprocess.run(
        [*issue, "--label", "release: does a thread run", "--json"], capture_output=True, text=True, timeout=120
    )
    if issued.returncode != 0:
        fail(f"{command} auth session issue exited {issued.returncode}")
    session = json.loads(issued.stdout)
    try:
        request = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/orchestration/shell",
            headers={"authorization": f"Bearer {session['token']}", "x-t3-orchestration-protocol": "2"},
        )
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=60) as response:
            shell = json.load(response)
    except OSError as error:
        fail(f"the shell couldn't be read: {error}")
    finally:
        subprocess.run([command, "auth", "session", "revoke", session["sessionId"]], capture_output=True, timeout=120)
    threads = [one for key in ("threads", "archivedThreads") for one in shell.get(key) or [] if isinstance(one, dict)]
    if "threads" not in shell:
        fail("the shell holds no threads")
    busy = [
        one
        for one in threads
        if one.get("deletedAt") is None and (one.get("status") in LIVE or one.get("activityRunStatus") is not None)
    ]
    print(len(busy))


def main(args):
    if args[:1] == ["snapshot"] and len(args) == 2:
        sys.stdout.buffer.write(snapshot(args[1]))
    elif args == ["check"]:
        check()
    elif args[:1] == ["pack"] and len(args) == 4:
        pack(*args[1:])
    elif args == ["verify"]:
        verify()
    elif args[:1] == ["age"] and len(args) in (3, 4):
        age(*args[1:])
    elif args[:1] == ["running"] and len(args) == 3:
        running(*args[1:])
    else:
        fail("usage: userdata.py snapshot <db> | check | pack <userdata> <zone> <sha> | verify | age <utc> <hours> [<now>] | running <command> <port>")


if __name__ == "__main__":
    main(sys.argv[1:])
