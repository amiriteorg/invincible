#!/usr/bin/env python3
# A zone's microVM broker, as root: one process for each connection to /run/invz-vm/<zone>.sock (invz-<zone>-vm.socket,
# Accept=yes, which only the zone's user can open; the connection is its stdin), run with python3 -I. The zone never gets
# Docker's socket: it asks this, in one JSON line, and gets one line back, {"ok": true} or {"ok": false, "error": "..."}:
#   {"op": "ensure", "project": P, "hostHardened": true}   the project's VM (Kata+CLH, made by Docker), started if it
#                                     doesn't run; an ask that starts a VM says the host is hardened for it (sandbox 2b)
#   {"op": "stop", "project": P}     the project's VM stopped and removed, its folders unpinned
#   {"op": "exec", "project": P, "cwd": C, "argv": [...], "tty": false, "hostHardened": true}
#                                    a command in the project's VM, as the zone's user, through its supervisor (sv.py),
#                                    which takes the connection after the reply: frames both ways (see sv.py)
# P is <projects>/<name>: a folder of the zone's user, with no symlink on the way to it, whose worktrees are
# <projects>/.worktrees/<name>. Each is pinned by the descriptor that was checked, bind-mounted onto a folder of root's,
# so the VM mounts what was checked whatever the zone does to the names after. So are P's .git, which the VM writes but
# can't move, and its config, hooks and info, which it gets read-only. They hold nothing the VM could write through
# another name (no symlink, no other hard link), and the config has git read no file it could write: no include, no
# extensions.worktreeConfig, and .git has no commondir. The rest of .git (refs, objects, what git keeps for a worktree)
# is the VM's to write, and the host's git reads it hardened (sandbox 2b). The docker CLI runs with an environment of
# its own, never one the zone chose; a command's environment goes to its supervisor in a frame, in memory.
# An ensure, and so an exec, starts nothing for a P the zone's route file doesn't route: the server's own (vm.conf's
# route), read as the server reads it, under the zone's lock. While it can't be read so, every ensure is refused.
# Usage: broker.py <zone> [<vm.conf>] (default /etc/invz-<zone>/vm.conf; vm.conf.example says what it holds).
import ctypes
import fcntl
import hashlib
import json
import os
import pwd
import re
import select
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time

SOCKETS = "/run/invz-vm"
LINE_MAX = 1 << 20
FRAME_MAX = 1 << 16
ARGV_MAX = 4096
# How long a command gets to end once its supervisor is told to kill it, before docker exec is killed too.
GRACE = 5.0
# How long a connection has to send its request, and how long a send to a client that reads nothing may take.
IDLE = 10.0
SEND_LIMIT = 60
ZONE = re.compile(r"[a-z0-9]{2,12}")
NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._-]{0,99}")
CLIENT_FRAMES = frozenset(b"EICRK")
VM_FRAMES = frozenset(b"SPOXZF")
SETTINGS = {
    "image", "runtime", "cpus", "memory", "pids", "vms", "network", "projects", "user", "docker", "state", "supervisor",
    "route", "scratch", "node", "python",
}
FOLDER = (os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC) if hasattr(os, "O_PATH") else None
FILE = (os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC) if hasattr(os, "O_PATH") else None
# What of a project's .git its VM gets read-only, each pinned beside the project.
GIT_READ_ONLY = ("config", "hooks", "info")
CONFIG_MAX = 1 << 20
# Where Alchemi, run in a VM, has its checks' files, in memory, and finds what root says of the VM (vm.conf's scratch).
SCRATCH = "/run/alchemi"
STATEMENT = "/etc/alchemi/enclosure.json"
# How much a read-only folder (hooks, info) may hold for its check: git makes a dozen files and no folder.
PART_ENTRIES_MAX = 4096
PART_DEPTH_MAX = 8
ROUTE_MAX = 1 << 20
# Where the walk of the folders above the route file stops: /, but in tests their own tree (as the server's RouteTop).
ROUTE_TOP = "/"
VARIABLE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


class Refused(Exception):
    pass


def shown(text, size=60):
    """Text a client sent, as a message may carry it: escaped, so no newline of its can start a line, and cut."""
    safe = "".join(c if c.isprintable() else repr(c)[1:-1] for c in text)
    return safe if len(safe) <= size else safe[: size - 1] + "…"


def log(zone, message):
    """One line of the journal's, 200 characters at most."""
    print(f"invz-vm[{zone}]: {shown(message, 200)}", file=sys.stderr, flush=True)


def plain_path(value):
    parts = value.split("/")
    return (
        value.startswith("/")
        and all(parts[1:])
        and not any(part in (".", "..") for part in parts)
        and re.fullmatch(r"[A-Za-z0-9/._-]+", value) is not None
    )


def config(zone, path):
    conf = {
        "runtime": "kata-clh",
        "cpus": "2",
        "memory": "4g",
        "pids": "4096",
        "vms": "4",
        "network": "none",
        "projects": f"/home/invz-{zone}/projects",
        "user": f"invz-{zone}",
        "docker": "/usr/bin/docker",
        "state": f"{SOCKETS}/{zone}",
        "supervisor": "/usr/local/lib/invz/vm/sv.py",
        "route": f"/etc/invz-{zone}/vm-route.json",
    }
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    except OSError as error:
        raise Refused(f"no configuration: {path}: {error.strerror}") from None
    with os.fdopen(fd, encoding="utf-8") as file:
        st = os.fstat(file.fileno())
        if st.st_uid != os.getuid() or st.st_mode & 0o022:
            raise Refused(f"{path} isn't root's alone: owned by root, and written by no one else")
        lines = file.read().splitlines()
    for number, line in enumerate(lines, 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, sep, value = (part.strip() for part in line.partition("="))
        if not sep or key not in SETTINGS or not value:
            raise Refused(f"{path}:{number}: not a setting")
        conf[key] = value
    checks = {
        "image": r"[A-Za-z0-9][A-Za-z0-9._/:-]*@sha256:[0-9a-f]{64}",
        "runtime": r"[A-Za-z0-9][A-Za-z0-9._-]*",
        "cpus": r"[1-9][0-9]*(\.[0-9]+)?|0\.[0-9]*[1-9][0-9]*",
        "memory": r"[1-9][0-9]*[kmg]?",
        "pids": r"[1-9][0-9]*",
        "vms": r"[1-9][0-9]*",
        "network": r"[A-Za-z0-9][A-Za-z0-9._-]*",
        "user": r"[a-z_][a-z0-9_-]*",
        "scratch": r"[1-9][0-9]*[kmg]?",
    }
    if "image" not in conf:
        raise Refused(f"{path}: no image")
    for key, pattern in checks.items():
        if key in conf and re.fullmatch(pattern, conf[key]) is None:
            raise Refused(f"{path}: {key} is not one" + (", pinned by its digest" if key == "image" else ""))
    for key in ("projects", "docker", "state", "supervisor", "route", "node", "python"):
        if key in conf and not plain_path(conf[key]):
            raise Refused(f"{path}: {key} is not a plain absolute path")
    for key in ("node", "python"):
        if key in conf and "scratch" not in conf:
            raise Refused(f"{path}: {key} says nothing without scratch")
    return conf


def check_peer(conn, zone, uid):
    """The connection came through this zone's socket, from the zone's user."""
    name = conn.getsockname()
    if isinstance(name, bytes):
        name = name.decode("utf-8", "replace")
    if name != f"{SOCKETS}/{zone}.sock":
        raise Refused(f"not zone {zone}'s socket: {name}")
    _pid, peer, _gid = struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if peer != uid:
        raise Refused(f"uid {peer} isn't the zone's user")


def read_line(conn):
    """The request's line, all of it within IDLE: one deadline across the reads, so a client sending a byte at a time
    holds no broker."""
    data = b""
    deadline = time.monotonic() + IDLE
    while b"\n" not in data:
        if len(data) > LINE_MAX:
            raise Refused("a request is one line of at most 1 MiB")
        left = deadline - time.monotonic()
        if left <= 0:
            raise Refused(f"no request in {IDLE:g} s")
        conn.settimeout(left)
        try:
            chunk = conn.recv(65536)
        except TimeoutError:
            raise Refused(f"no request in {IDLE:g} s") from None
        if not chunk:
            raise Refused("the request ended before its line did")
        data += chunk
    conn.settimeout(None)
    line, _, rest = data.partition(b"\n")
    if len(line) > LINE_MAX:
        raise Refused("a request is one line of at most 1 MiB")
    return line, rest


def text(value):
    if not isinstance(value, str) or "\0" in value:
        return False
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


KEYS = {"ensure": {"op", "project"}, "stop": {"op", "project"}, "exec": {"op", "project", "cwd", "argv", "tty"}}
# Said by a client from sandbox step 2b on, whose server is hardened for a routed project (fork/adr/0005, "Not covered
# today"): no VM starts for one from before it, so no route is turned on before the host is.
HARDENED = "hostHardened"
STARTS_A_VM = {"ensure", "exec"}


def request(line):
    try:
        req = json.loads(line)
    except (ValueError, UnicodeDecodeError):
        raise Refused("not a JSON request") from None
    op = req.get("op") if isinstance(req, dict) else None
    if (
        not isinstance(op, str)
        or op not in KEYS
        or set(req) - {HARDENED} != KEYS[op]
        or (HARDENED in req and op not in STARTS_A_VM)
    ):
        raise Refused("not a request: op is ensure, exec or stop, with its own keys only")
    if op in STARTS_A_VM and req.get(HARDENED) is not True:
        raise Refused(
            "no VM starts for a client that doesn't say the host is hardened "
            '("hostHardened": true, sandbox step 2b): install client.py from the broker\'s own commit'
        )
    if not text(req["project"]):
        raise Refused("project is a path")
    if req["op"] == "exec":
        argv = req["argv"]
        if not isinstance(argv, list) or not 1 <= len(argv) <= ARGV_MAX or not all(text(arg) for arg in argv):
            raise Refused(f"argv is 1 to {ARGV_MAX} strings, with no NUL")
        if not text(req["cwd"]):
            raise Refused("cwd is a path")
        if type(req["tty"]) is not bool:
            raise Refused("tty is true or false")
    return req


def project_name(conf, project):
    root = conf["projects"]
    name = project[len(root) + 1 :] if project.startswith(root + "/") else ""
    if NAME.fullmatch(name) is None:
        raise Refused(f"not a project: {shown(project)} (a folder of {root}, named with letters, digits, . _ -)")
    return name


def walk(path, at=None):
    """The folder at path, absolute or under the folder at, with no symlink anywhere on the way: a descriptor of it."""
    if FOLDER is None:
        raise Refused("no O_PATH here: the broker is Linux's")
    fd = os.open("/", FOLDER) if at is None else os.dup(at)
    try:
        for part in path.split("/"):
            if not part:
                continue
            if part in (".", ".."):
                raise Refused(f"{shown(path)}: no . or .. in a path")
            following = os.open(part, FOLDER, dir_fd=fd)
            os.close(fd)
            fd = following
    except OSError as error:
        os.close(fd)
        raise Refused(f"{shown(path)}: not a folder with no symlink on the way ({error.strerror})") from None
    except BaseException:
        os.close(fd)
        raise
    return fd


def absolute(value):
    """A path the server's route schema takes (AbsolutePath): absolute, as normalized, no NUL. Python's normpath keeps a
    leading // that Node's folds, so that is refused here as there; it drops a trailing / that Node's keeps, so that is
    refused here alone, which fails closed."""
    return (
        isinstance(value, str)
        and value.startswith("/")
        and not value.startswith("//")
        and "\0" not in value
        and os.path.normpath(value) == value
    )


def route_taken(route):
    """Whether one route is one the server's schema takes (apps/server/src/fork/vmScope.ts, Route)."""
    if not isinstance(route, dict) or not absolute(route.get("project")):
        return False
    argv, env, passed = route.get("argv"), route.get("env", {}), route.get("pass", [])
    mcp, allow = route.get("mcp", []), route.get("gitAllow", {})
    modules = allow.get("submodules", []) if isinstance(allow, dict) else None
    return (
        isinstance(argv, list)
        and len(argv) > 0
        and all(isinstance(arg, str) and "\0" not in arg for arg in argv)
        and isinstance(env, dict)
        and all(isinstance(k, str) and VARIABLE.fullmatch(k) and isinstance(v, str) for k, v in env.items())
        and isinstance(passed, list)
        and all(isinstance(k, str) and VARIABLE.fullmatch(k) for k in passed)
        and route.get("terminals", "refuse") in ("host", "refuse")
        and isinstance(mcp, list)
        and all(isinstance(m, str) and m != "" and "\0" not in m for m in mcp)
        and isinstance(allow, dict)
        and isinstance(allow.get("worktreeConfig", False), bool)
        and isinstance(modules, list)
        and all(
            isinstance(m, str) and "\0" not in m and all(part not in ("", ".", "..") for part in m.split("/"))
            for m in modules
        )
    )


def untrusted_folder(fd, path):
    """Why the folder open as fd, above the route file, can't be trusted, or None: root's (or this broker's own user's,
    in tests) and written by no one else, but for a sticky folder of root's, as the server's trustedFolders."""
    st = os.fstat(fd)
    if st.st_uid not in (0, os.getuid()):
        return f"the folder {path} above it isn't root's"
    if st.st_mode & 0o022 and not (st.st_mode & stat.S_ISVTX and st.st_uid == 0):
        return f"the folder {path} above it is root's, but others can write it"
    return None


def checked(at, folder):
    """Whether the walk to the route file's folder checks the folder at on its way: as the server's trustedFolders, each
    one from the file's up to ROUTE_TOP, or up to / where the file isn't below it."""
    top = ROUTE_TOP if inside(folder, ROUTE_TOP) else "/"
    return top == "/" or inside(at, top)


def route_folder(route):
    """The route file's folder, as a descriptor (O_PATH), walked from / with no link on the way, each folder checked as
    the server's trustedFolders checks it."""
    folder = os.path.dirname(route)
    if FOLDER is None:
        raise Refused("no O_PATH here: the broker is Linux's")
    fd, at = os.open("/", FOLDER), "/"
    try:
        for part in [*(part for part in folder.split("/") if part), None]:
            if checked(at, folder):
                why = untrusted_folder(fd, at)
                if why:
                    raise Refused(f"the zone's route file {route} can't be trusted: {why}")
            if part is None:
                return fd
            following = os.open(part, FOLDER, dir_fd=fd)
            os.close(fd)
            fd, at = following, os.path.join(at, part)
    except OSError as error:
        os.close(fd)
        why = error.strerror
        raise Refused(f"the zone's route file {route} can't be read with no link on the way: {why}") from None
    except BaseException:
        os.close(fd)
        raise


def not_json(constant):
    """NaN and Infinity refused, as the server's JSON.parse refuses them: Python's json takes them."""
    raise ValueError(f"{constant} isn't JSON")


def route_file(conf):
    """The zone's route file, read with the server's trust (apps/server/src/fork/vmScope.ts): by its path with no link
    on the way, each folder above it root's alone, a regular file of root's of at most ROUTE_MAX bytes, in the server's
    schema. Its data and the stat of what was read, or refused: no VM starts while it can't be read so."""
    route = conf["route"]
    fd = route_folder(route)
    try:
        file = os.open(os.path.basename(route), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=fd)
    except OSError as error:
        why = error.strerror
        raise Refused(f"the zone's route file {route} can't be read with no link on the way: {why}") from None
    finally:
        os.close(fd)
    try:
        st = os.fstat(file)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o022:
            raise Refused(f"the zone's route file {route} isn't a file of root's alone")
        with open(file, "rb", closefd=False) as handle:
            text = handle.read(ROUTE_MAX + 1)
    finally:
        os.close(file)
    if len(text) > ROUTE_MAX:
        raise Refused(f"the zone's route file {route} is larger than {ROUTE_MAX} bytes")
    try:
        data = json.loads(text.decode("utf-8"), parse_constant=not_json)
    except (ValueError, RecursionError):
        raise Refused(f"the zone's route file {route} isn't JSON") from None
    routes = data.get("routes") if isinstance(data, dict) else None
    if not (
        isinstance(data, dict)
        and absolute(data.get("client"))
        and absolute(data.get("socket"))
        and isinstance(routes, list)
        and all(route_taken(one) for one in routes)
    ):
        raise Refused(f"the zone's route file {route} isn't routes the server takes")
    return data, st


def routed_projects(conf):
    """The projects the zone's route file routes (route_file)."""
    return [one["project"] for one in route_file(conf)[0]["routes"]]


def owned(fd, uid, path):
    if os.fstat(fd).st_uid != uid:
        os.close(fd)
        raise Refused(f"{shown(path)} isn't the zone's user's")
    return fd


def worktrees(root, name, uid, path):
    """The project's worktree folder, <projects>/.worktrees/<name>: the zone's to make, as root never writes in the
    zone's home (setup.sh makes .worktrees, as the zone's user)."""
    try:
        return owned(walk(f".worktrees/{name}", root), uid, path)
    except Refused as error:
        raise Refused(f"no worktrees folder to pin: {error}") from None


def config_names(fd, path):
    """The names the config file at fd sets, lowercased, read through fd itself as git reads it: by git's own parser (a
    header after another on its line, a byte order mark), which reads only, following no include."""
    with open(os.open(f"/proc/self/fd/{fd}", os.O_RDONLY | os.O_CLOEXEC), "rb") as file:
        text = file.read(CONFIG_MAX + 1)
    if len(text) > CONFIG_MAX:
        raise Refused(f"{shown(path)}/.git/config is larger than {CONFIG_MAX} bytes, too large to check")
    try:
        # From an empty folder of its own, no further than which git looks for a repository: one at / isn't read.
        with tempfile.TemporaryDirectory(prefix="invz-vm-config-") as empty:
            ran = subprocess.run(
                ["git", "config", "--file", "-", "--no-includes", "--null", "--name-only", "--list"],
                input=text,
                capture_output=True,
                timeout=30,
                cwd=empty,
                env={
                    "PATH": "/usr/bin:/bin",
                    "HOME": "/nonexistent",
                    "LANG": "C.UTF-8",
                    "GIT_CONFIG_NOSYSTEM": "1",
                    "GIT_CEILING_DIRECTORIES": os.path.dirname(empty),
                },
            )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise Refused(f"{shown(path)}/.git/config can't be read by git here: {error}") from None
    if ran.returncode != 0:
        why = ran.stderr.decode("utf-8", "replace").strip()[-200:] or f"exit {ran.returncode}"
        raise Refused(f"{shown(path)}/.git/config isn't config git can read: {why}")
    return [name.lower() for name in ran.stdout.decode("utf-8", "replace").split("\0") if name]


def plain(fd, name, path):
    """Refused unless all the folder at fd holds is files with no other name and folders: a symlink there names what its
    read-only mount doesn't cover, and another name for a file in the project is the VM's to write it through."""
    seen = 0

    def check(at, where, depth):
        nonlocal seen
        with os.scandir(at) as entries:
            for entry in entries:
                seen += 1
                if seen > PART_ENTRIES_MAX:
                    raise Refused(
                        f"{shown(path)}/.git/{name} holds more than {PART_ENTRIES_MAX} entries, too many to check"
                    )
                inside = f"{where}/{entry.name}"
                why = None
                info = os.stat(entry.name, dir_fd=at, follow_symlinks=False)
                if stat.S_ISLNK(info.st_mode):
                    why = "it's a symlink, which a read-only mount doesn't cover"
                elif stat.S_ISDIR(info.st_mode):
                    if depth >= PART_DEPTH_MAX:
                        why = f"it's more than {PART_DEPTH_MAX} folders deep, too deep to check"
                    else:
                        below = os.open(entry.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=at)
                        try:
                            check(below, inside, depth + 1)
                        finally:
                            os.close(below)
                elif not stat.S_ISREG(info.st_mode):
                    why = "it's neither a file nor a folder"
                elif info.st_nlink != 1:
                    why = "it has other hard links, which its VM could write it through"
                if why is not None:
                    raise Refused(f"{shown(path)}/.git/{shown(inside, 200)} can't be pinned read-only for its VM: {why}")

    top = os.open(f"/proc/self/fd/{fd}", os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        check(top, name, 0)
    except OSError as error:
        raise Refused(f"{shown(path)}/.git/{name} can't be checked for its VM: {error.strerror}") from None
    finally:
        os.close(top)


def git_parts(project, uid, path):
    """The project's .git, then its config, hooks and info, each the zone's user's with no symlink on the way, as
    descriptors, in GIT_READ_ONLY's order after .git. A project without them is refused: a VM could make them, and the
    host's git run what it made. So is one whose config includes other files, which its VM could write."""
    def refused(name, why):
        return Refused(f"{shown(path)}/.git{'/' + name if name else ''} can't be pinned read-only for its VM: {why}")

    def missing(name, at):
        """Refused, saying how to make it, where name isn't there at all: the zone makes it, never the VM."""
        try:
            os.stat(name, dir_fd=at, follow_symlinks=False)
            return None
        except FileNotFoundError:
            fix = "run `git init` in the project"
            if name in ("hooks", "info"):
                fix += ", or create .git/hooks and .git/info"
            where = f"{shown(path)}/.git{'' if name == '.git' else '/' + name}"
            return Refused(f"{where} is missing, so it can't be pinned read-only for its VM: {fix}")
        except OSError:
            return None

    absent = missing(".git", project)
    if absent is not None:
        raise absent
    try:
        git = owned(walk(".git", project), uid, f"{path}/.git")
    except Refused as error:
        raise refused("", error) from None
    # A main repository's .git has none: one there would send git's config, hooks and refs where it names.
    try:
        os.stat("commondir", dir_fd=git, follow_symlinks=False)
        common = True
    except FileNotFoundError:
        common = False
    except OSError as error:
        os.close(git)
        raise refused("commondir", error.strerror) from None
    if common:
        os.close(git)
        raise Refused(
            f"{shown(path)}/.git/commondir is there: a project's own repository has none, and git would take its config, "
            "hooks and refs from where it names: remove it for a VM"
        )
    parts = [git]
    try:
        for name in GIT_READ_ONLY:
            absent = missing(name, git)
            if absent is not None:
                raise absent
            if name == "config":
                try:
                    fd = os.open(name, FILE, dir_fd=git)
                except OSError as error:
                    raise refused(name, error.strerror) from None
                # O_NOFOLLOW with O_PATH opens a symlink itself: anything but a file is refused.
                if not stat.S_ISREG(os.fstat(fd).st_mode):
                    os.close(fd)
                    raise refused(name, "not a file")
                # Another name for it elsewhere in the project would be the VM's to write; none can be made from there.
                if os.fstat(fd).st_nlink != 1:
                    os.close(fd)
                    raise refused(name, "it has other hard links, which its VM could write it through")
            else:
                try:
                    fd = walk(name, git)
                except Refused as error:
                    raise refused(name, error) from None
            try:
                parts.append(owned(fd, uid, f"{path}/.git/{name}"))
            except Refused as error:
                raise refused(name, error) from None
            if name != "config":
                plain(parts[-1], name, path)
            if name == "config":
                names = config_names(parts[-1], path)
                if any(one.startswith(("include.", "includeif.")) for one in names):
                    raise Refused(
                        f"{shown(path)}/.git/config includes other files ([include] or [includeIf]), which its VM could "
                        "write: remove them for a VM"
                    )
                if "extensions.worktreeconfig" in names:
                    raise Refused(
                        f"{shown(path)}/.git/config sets extensions.worktreeConfig, with which git reads a worktree's "
                        "config.worktree, which its VM could write: remove it for a VM"
                    )
    except BaseException:
        for fd in parts:
            os.close(fd)
        raise
    return parts


def libc():
    return ctypes.CDLL(None, use_errno=True)


def bind(source, target):
    if libc().mount(source.encode(), target.encode(), None, 4096, None) != 0:  # MS_BIND
        raise Refused(f"couldn't pin {target}: {os.strerror(ctypes.get_errno())}")
    # Private: a mount made later in the project, or under the pin, never travels between the two.
    if libc().mount(None, target.encode(), None, 1 << 18, None) != 0:  # MS_PRIVATE
        error = os.strerror(ctypes.get_errno())
        unbind(target)
        raise Refused(f"couldn't make {target} private: {error}")


def unbind(target):
    if libc().umount2(target.encode(), 2) != 0:  # MNT_DETACH
        raise Refused(f"couldn't unpin {target}: {os.strerror(ctypes.get_errno())}")


def mounted(target):
    with open("/proc/self/mountinfo", encoding="utf-8") as info:
        return any(line.split()[4] == target for line in info)


def make_private(path):
    """The state folder a private mount of its own before any pin goes under it: then no pin is ever seen in another
    mount namespace, not even between its bind and its own MS_PRIVATE."""
    if not mounted(path):
        bind(path, path)


def pinned(target, fd):
    if not mounted(target):
        return False
    here, there = os.stat(target), os.fstat(fd)
    return (here.st_dev, here.st_ino) == (there.st_dev, there.st_ino)


def pin(fd, target):
    try:
        if mounted(target):
            unbind(target)
        if stat.S_ISDIR(os.fstat(fd).st_mode):
            os.makedirs(target, mode=0o700, exist_ok=True)
        else:
            # A file is pinned onto a file of root's.
            os.makedirs(os.path.dirname(target), mode=0o700, exist_ok=True)
            os.close(os.open(target, os.O_RDONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600))
    except OSError as error:
        raise Refused(f"couldn't pin {target}: {error.strerror or error}") from None
    bind(f"/proc/self/fd/{fd}", target)


def private_folder(path):
    os.makedirs(path, mode=0o700, exist_ok=True)
    st = os.lstat(path)
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or stat.S_IMODE(st.st_mode) & 0o077:
        raise Refused(f"{path} isn't a private folder of the broker's")


def docker_env(conf):
    """The docker CLI's whole environment: none of it the zone's, and a config folder of its own, kept empty."""
    folder = f"{conf['state']}/docker"
    private_folder(folder)
    if os.listdir(folder):
        raise Refused(f"{folder} isn't empty")
    return {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/nonexistent", "DOCKER_CONFIG": folder, "LANG": "C.UTF-8"}


def docker(conf, *args, check=True):
    try:
        ran = subprocess.run(
            [conf["docker"], *args],
            env=docker_env(conf),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=300,
        )
    except subprocess.TimeoutExpired:
        raise Refused(f"docker {args[0]}: no answer in 300 s") from None
    if check and ran.returncode != 0:
        raise Refused(f"docker {args[0]}: {ran.stderr.strip()[-400:] or f'exit {ran.returncode}'}")
    return ran


class Project:
    def __init__(self, conf, zone, project, uid, gid):
        self.conf, self.zone, self.path, self.uid, self.gid = conf, zone, project, uid, gid
        self.name = project_name(conf, project)
        self.worktrees = f"{conf['projects']}/.worktrees/{self.name}"
        ident = hashlib.sha256(project.encode()).hexdigest()[:12]
        self.container = f"invz-{zone}-{ident}"
        self.pins = (
            f"{conf['state']}/{ident}/project",
            f"{conf['state']}/{ident}/worktrees",
            f"{conf['state']}/{ident}/git",
            *(f"{conf['state']}/{ident}/git-{name}" for name in GIT_READ_ONLY),
        )
        self.stated = f"{conf['state']}/{ident}/enclosure.json"
        self.id = None
        self.made_with = None

    def there(self):
        """The project as a request names it, a folder of the zone's, before anything is made for it."""
        root = owned(walk(self.conf["projects"]), self.uid, self.conf["projects"])
        try:
            os.close(owned(walk(self.name, root), self.uid, self.path))
        finally:
            os.close(root)

    def __enter__(self):
        """The zone's one lock, around ensure and stop: a file for the zone, never one for each name a client sends."""
        private_folder(self.conf["state"])
        self.lock = os.open(f"{self.conf['state']}/zone.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        fcntl.flock(self.lock, fcntl.LOCK_EX)
        make_private(self.conf["state"])
        return self

    def __exit__(self, *_):
        os.close(self.lock)

    def status(self):
        """The VM's state, its ID and the settings it was made with kept, or None where Docker says there is no such
        VM. Any other failure to tell is a refusal, never taken for a VM that isn't there."""
        format_ = '{{.State.Status}} {{.Id}} {{index .Config.Labels "invz.config"}}'
        ran = docker(self.conf, "inspect", "--type", "container", "-f", format_, self.container, check=False)
        if ran.returncode == 0:
            state, self.id, self.made_with = (ran.stdout.split() + ["", ""])[:3]
            return state
        if re.search(r"no such (container|object)", ran.stderr, re.IGNORECASE):
            return None
        raise Refused(f"docker inspect: {ran.stderr.strip()[-200:] or f'exit {ran.returncode}'}")

    def ensure(self):
        # Under the zone's lock, as unroute.py rewrites the file: no VM starts for a project the moment it isn't routed.
        if self.path not in routed_projects(self.conf):
            raise Refused(f"{shown(self.path)} isn't routed: the zone's route file names no route for it")
        root = owned(walk(self.conf["projects"]), self.uid, self.conf["projects"])
        folders = []
        try:
            folders.append(owned(walk(self.name, root), self.uid, self.path))
            folders.append(worktrees(root, self.name, self.uid, self.worktrees))
            folders.extend(git_parts(folders[0], self.uid, self.path))
            status = self.status()
            # A VM made with other settings (vm.conf changed since) is made again, so a change always holds.
            current = status == "running" and self.made_with == self.settings()
            if current and all(pinned(t, fd) for t, fd in zip(self.pins, folders)):
                return "running"
            if status is not None:
                docker(self.conf, "rm", "-f", self.container)
            # Every VM of the zone's counts, run or stopped: one whose sleep the zone killed still holds its pins.
            held = docker(self.conf, "ps", "-aq", "--filter", f"label=invz.zone={self.zone}").stdout.split()
            if len(held) >= int(self.conf["vms"]):
                vms = f"{len(held)} VM{'' if len(held) == 1 else 's'}"
                raise Refused(f"the zone has {vms} already (vms = {self.conf['vms']}): stop one first")
            # A start that fails leaves no pin, however far it got.
            asked = False
            try:
                for target, fd in zip(self.pins, folders):
                    pin(fd, target)
                if "scratch" in self.conf:
                    self.state_it()
                asked = True
                self.id = docker(self.conf, *self.run_args()).stdout.strip()
            except (Refused, OSError) as error:
                if not asked:
                    # No VM was asked for, so what was pinned goes, whatever Docker could say.
                    self.unpin()
                    raise
                # A run that failed or timed out may have made the VM all the same: one that runs, as asked, keeps its
                # pins; where Docker can't say, or can't remove it, they stay for stop to take; anything else goes, the
                # VM first.
                try:
                    state = self.status()
                    kept = state == "running" and self.made_with == self.settings()
                    if state is not None and not kept:
                        docker(self.conf, "rm", "-f", self.container)
                except Refused:
                    raise error from None
                if kept:
                    return "started"
                self.unpin()
                raise
            return "started"
        finally:
            for fd in [root, *folders]:
                os.close(fd)

    def statement(self):
        """What Alchemi asks about the VM before it runs any of the project's code there: the image it was made from,
        which no image can hold, its network, and where its interpreters and the folder in memory are."""
        said = {
            "version": 1,
            "image": self.conf["image"].partition("@")[2],
            "network": "none" if self.conf["network"] == "none" else "allowlist",
            "scratch": SCRATCH,
            "landlock": True,
            **{key: self.conf[key] for key in ("node", "python") if key in self.conf},
        }
        return json.dumps(said, sort_keys=True)

    def state_it(self):
        flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW | os.O_CLOEXEC
        with os.fdopen(os.open(self.stated, flags, 0o600), "w", encoding="utf-8") as file:
            # For the VM's user to read, past the unit's umask; the folder it is in stays root's alone.
            os.fchmod(file.fileno(), 0o644)
            file.write(self.statement())

    def settings(self):
        """What the VM is made with, as one label's value: vm.conf's settings, the user, the pins and the image."""
        return hashlib.sha256("\0".join(self.run_args(labelled=False)).encode()).hexdigest()[:16]

    def run_args(self, labelled=True):
        conf = self.conf
        made_with = ["--label", f"invz.config={self.settings()}"] if labelled else []
        checks = [
            "--tmpfs", f"{SCRATCH}:rw,nosuid,nodev,size={conf['scratch']},mode=1777",
            "--mount", f"type=bind,source={self.stated},target={STATEMENT},readonly",
            # Its words among the settings, so a VM never keeps a statement that no longer holds.
            "--label", f"invz.enclosure={self.statement()}",
        ] if "scratch" in conf else []  # fmt: skip
        return [
            "run", "-d", "--name", self.container,
            "--runtime", conf["runtime"], "--cpus", conf["cpus"], "--memory", conf["memory"], "--pids-limit", conf["pids"],
            "--network", conf["network"],
            "--user", f"{self.uid}:{self.gid}", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "--init", "--restart", "no",
            "--label", f"invz.zone={self.zone}", "--label", f"invz.project={self.path}",
            "--mount", f"type=bind,source={self.pins[0]},target={self.path}",
            "--mount", f"type=bind,source={self.pins[1]},target={self.worktrees}",
            # .git a mount of its own: no rename or rmdir in the VM moves it, nor puts another .git where it was.
            "--mount", f"type=bind,source={self.pins[2]},target={self.path}/.git",
            *(arg for name, source in zip(GIT_READ_ONLY, self.pins[3:])
              for arg in ("--mount", f"type=bind,source={source},target={self.path}/.git/{name},readonly")),
            "--mount", f"type=bind,source={conf['supervisor']},target=/invz/sv.py,readonly",
            *checks,
            *made_with,
            conf["image"], "sleep", "infinity",
        ]  # fmt: skip

    def known(self):
        """Whether the broker has anything of the project's: a VM, or its pins."""
        return os.path.isdir(os.path.dirname(self.pins[0])) or self.status() is not None

    def stop(self):
        if self.status() is not None:
            docker(self.conf, "rm", "-f", self.container)
        self.unpin()

    def unpin(self):
        """Every pin of the project's, the statement and their folder gone; each tried, the first failure said after."""
        failed = None
        for target in (*self.pins, self.stated):
            try:
                if os.path.lexists(target) and mounted(target):
                    unbind(target)
                if os.path.isdir(target):
                    os.rmdir(target)
                elif os.path.lexists(target):
                    os.unlink(target)
            except (Refused, OSError) as error:
                failed = failed or error
        folder = os.path.dirname(self.pins[0])
        if failed is None and os.path.isdir(folder):
            os.rmdir(folder)
        if failed is not None:
            raise Refused(f"couldn't unpin it: {failed}")


def inside(path, folder):
    return path == folder or path.startswith(folder + "/")


def clean(path):
    """Absolute, with no empty, . or .. part: as the VM will take it, which resolves it in the VM, never on the host."""
    return path.startswith("/") and not path.startswith("//") and os.path.normpath(path) == path


class Reader:
    """Frames of [type][length: 4, big-endian][payload] from a byte source, after bytes already read."""

    def __init__(self, read, data=b""):
        self.read, self.data = read, data

    def exact(self, n):
        while len(self.data) < n:
            chunk = self.read(65536)
            if not chunk:
                return None
            self.data += chunk
        out, self.data = self.data[:n], self.data[n:]
        return out

    def frame(self, kinds):
        head = self.exact(5)
        if head is None:
            return None
        kind, size = head[0], struct.unpack(">I", head[1:])[0]
        if kind not in kinds or size > FRAME_MAX:
            raise ValueError(f"a frame of type {kind} and {size} bytes")
        body = self.exact(size)
        if body is None:
            raise ValueError("a frame cut short")
        return bytes([kind]), body


def frame(kind, body=b""):
    return kind + struct.pack(">I", len(body)) + body


class Relay:
    """An exec's stream: the client's frames to its supervisor in the VM, and the supervisor's back."""

    def __init__(self, conn, proc, project, rest):
        self.conn, self.proc, self.project = conn, proc, project
        self.client = Reader(conn.recv, rest)
        self.pid = None
        self.sv = None
        self.exited = False
        self.finished = False
        self.ending = threading.Lock()
        self.ended = False
        self.cutting = None
        self.killed = False
        self.writing = threading.Lock()
        self.sending = threading.Lock()
        self.errors = b""
        # A send to a client that reads nothing fails in the end, so no send holds the broker.
        seconds = int(SEND_LIMIT)
        conn.setsockopt(socket.SOL_SOCKET, socket.SO_SNDTIMEO, struct.pack("ll", seconds, int((SEND_LIMIT - seconds) * 1e6)))

    def send(self, kind, body=b""):
        with self.sending:
            self.conn.sendall(frame(kind, body))

    def up(self):
        try:
            while True:
                got = self.client.frame(CLIENT_FRAMES)
                if got is None:
                    return self.end("the client left")
                with self.writing:
                    self.proc.stdin.write(frame(*got))
                    self.proc.stdin.flush()
        except ValueError as error:
            self.end(f"the client broke its stream: {error}")
        except OSError:
            self.end("the stream ended")

    def watch(self):
        """The client's leaving, seen even while up() is held on a write that the VM's side doesn't read."""
        watcher = select.poll()
        watcher.register(self.conn.fileno(), select.POLLRDHUP | select.POLLHUP | select.POLLERR)
        if watcher.poll():
            self.end("the client left")

    def down(self):
        """The supervisor's frames to the client, and its output read to the end even once there is no client: a
        supervisor whose output nobody reads can't finish killing, nor exit."""
        vm = Reader(self.proc.stdout.read1)
        client = True
        try:
            while True:
                got = vm.frame(VM_FRAMES)
                if got is None:
                    return
                kind, body = got
                if kind == b"S" and re.fullmatch(rb"[0-9]+ [0-9]+", body):
                    self.sv = tuple(body.decode().split())
                elif kind == b"P" and body.isdigit():
                    self.pid = int(body)
                self.exited = self.exited or kind == b"Z"
                if client:
                    try:
                        self.send(kind, body)
                    except OSError:
                        client = False
                        self.end("the client left")
        except ValueError as error:
            self.end(f"the VM's side broke its stream: {error}")
            for _ in iter(lambda: self.proc.stdout.read1(65536), b""):
                pass

    def stderr(self):
        for chunk in iter(lambda: self.proc.stderr.read1(4096), b""):
            self.errors = (self.errors + chunk)[-2048:]

    def end(self, why):
        """The exec cut off: its supervisor told to kill (a write that may wait on the VM's side, so on a thread of its
        own), and docker exec killed if it hasn't ended after the grace. Never waits itself."""
        with self.ending:
            if self.ended or self.finished:
                return
            self.ended = True
            # Begun before run() can see it: run() never joins a cut-off that hasn't started.
            self.cutting = threading.Thread(target=self.cut_off, daemon=True)
            self.cutting.start()
        log(self.project.zone, f"{self.project.container}: {why}")
        threading.Thread(target=self.tell_kill, daemon=True).start()

    def tell_kill(self):
        with self.writing:
            try:
                self.proc.stdin.write(frame(b"K"))
                self.proc.stdin.close()
            except OSError:
                pass

    def cut_off(self):
        try:
            self.proc.wait(GRACE)
        except subprocess.TimeoutExpired:
            self.proc.kill()
        try:
            self.conn.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass

    def kill_by_pid(self):
        """The supervisor killed in the VM, with every process under it, where it may not have ended them itself:
        docker exec ended with no exit for its command. By the pid and start time it reported, so never another
        process that took its pid; with none reported, stop is the one kill left, as it always is the one that never
        depends on the VM's side. Once."""
        if self.exited or self.killed:
            return
        self.killed = True
        if self.sv is None:
            log(self.project.zone, f"{self.project.container}: no supervisor's pid to kill; stop kills the VM")
            return
        log(self.project.zone, f"{self.project.container}: killing pid {self.sv[0]} and everything under it")
        user = f"{self.project.uid}:{self.project.gid}"
        args = ("exec", "--user", user, self.project.id, "python3", "/invz/sv.py", "--kill", *self.sv)
        try:
            docker(self.project.conf, *args, check=False)
        except Refused as error:
            log(self.project.zone, f"{self.project.container}: {error}")

    def run(self):
        threads = [threading.Thread(target=f, daemon=True) for f in (self.up, self.down, self.stderr, self.watch)]
        for thread in threads:
            thread.start()
        code = self.proc.wait()
        # The output relayed whole before a missing exit is called a failure: each send to a slow client ends within
        # SEND_LIMIT. Its pipes are docker exec's alone, but a stream left open by anything else holds no broker up.
        threads[1].join(GRACE + SEND_LIMIT)
        threads[2].join(GRACE)
        if threads[1].is_alive():
            # The relay still going at its limit: a client that takes the output too slowly, each send moving. Cancelled,
            # as a client that leaves is: a missing exit is never called a failure while it may still be on its way.
            self.end("the relay of its output outlasted its limit: the client reads too slowly")
        with self.ending:
            self.finished = True
        if self.cutting is not None:
            self.cutting.join(GRACE + 1)
        # The one place that kills by pid: here, once docker exec has ended, however it ended.
        self.kill_by_pid()
        if not self.exited and not self.ended:
            why = self.errors.decode("utf-8", "replace").strip() or f"docker exec ended: exit {code}"
            try:
                self.send(b"F", why.encode()[-2048:])
            except OSError:
                pass
        try:
            self.conn.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        threads[0].join(GRACE + 1)
        return 0 if self.exited and not self.ended else 1


def execute(conn, project, req, rest):
    cwd = req["cwd"]
    if not clean(cwd) or not (inside(cwd, project.path) or inside(cwd, project.worktrees)):
        raise Refused(f"cwd isn't in the project or its worktrees: {shown(cwd)}")
    project.there()
    with project:
        project.ensure()
        if not project.id:
            project.status()
        if not project.id:
            raise Refused("the VM has no ID to run in")
    # By the ID of the VM ensure checked: one made again under the same name since is never this exec's.
    command = [project.conf["docker"], "exec", "-i", "--user", f"{project.uid}:{project.gid}", "--workdir", cwd]
    command += [project.id, "python3", "/invz/sv.py", *(["--tty"] if req["tty"] else []), "--", *req["argv"]]
    proc = subprocess.Popen(
        command,
        env=docker_env(project.conf),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        start_new_session=True,
    )
    conn.sendall(b'{"ok":true}\n')
    log(project.zone, f"exec in {project.container}: {shown(os.path.basename(req['argv'][0]), 40)}")
    return Relay(conn, proc, project, rest).run()


def serve(conn, zone, conf_path):
    conf = config(zone, conf_path)
    try:
        user = pwd.getpwnam(conf["user"])
    except KeyError:
        raise Refused(f"no user {conf['user']}") from None
    if user.pw_uid == 0:
        raise Refused("the zone's user is never root")
    check_peer(conn, zone, user.pw_uid)
    line, rest = read_line(conn)
    req = request(line)
    project = Project(conf, zone, req["project"], user.pw_uid, user.pw_gid)
    if req["op"] == "exec":
        return execute(conn, project, req, rest)
    if req["op"] == "ensure":
        project.there()
        with project:
            said = project.ensure()
    else:
        said = "stopped"
        if project.known():
            with project:
                project.stop()
    log(zone, f"{req['op']} {project.path}: {said}")
    conn.sendall(json.dumps({"ok": True, "vm": said}).encode() + b"\n")
    return 0


def linger(conn):
    """The refusal read before the connection closes, whatever the client is still sending: at most 16 MiB, or 1 s in
    all."""
    conn.shutdown(socket.SHUT_WR)
    until = time.monotonic() + 1
    for _ in range(256):
        left = until - time.monotonic()
        if left <= 0:
            break
        conn.settimeout(left)
        if not conn.recv(65536):
            break


def main(argv):
    if len(argv) not in (2, 3) or ZONE.fullmatch(argv[1]) is None:
        print("usage: broker.py <zone> [<vm.conf>], with the connection as stdin", file=sys.stderr)
        return 2
    zone = argv[1]
    conn = socket.socket(fileno=0)
    try:
        return serve(conn, zone, argv[2] if len(argv) == 3 else f"/etc/invz-{zone}/vm.conf")
    except Exception as error:  # a refusal, or a bug: either way the request fails closed, and says so
        said = str(error) if isinstance(error, Refused) else f"the broker failed ({type(error).__name__})"
        log(zone, f"refused: {said}" if isinstance(error, Refused) else f"{said}: {error}")
        try:
            conn.sendall(json.dumps({"ok": False, "error": said}).encode() + b"\n")
            linger(conn)
        except OSError:
            pass
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
