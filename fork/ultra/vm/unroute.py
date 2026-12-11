#!/usr/bin/env python3
# Root's: takes a project's route out of its zone's route file (fork/adr/0006), so the host's git takes the project
# back, unhardened. Under the broker's own lock (vm.conf's state, zone.lock), so no VM starts meanwhile: the project's
# VM is stopped, Docker is asked that it's gone, and the project is checked as the VM left it. Only a project whose .git
# and folders the host's git can open without running or reading anything the VM chose is unrouted: its route file is
# written again, whole, without its route. Anything else is refused, saying what, and the route file stays as it was.
# Nothing is written into the project. Run with python3 -I, broker.py beside it.
# Usage: unroute.py <zone> <project> [<vm.conf>] (default /etc/invz-<zone>/vm.conf, the broker's).
import importlib.util
import itertools
import json
import os
import pwd
import re
import stat
import subprocess
import sys

REFUSED = 78
# The route is out of the route file, but what follows its rename failed: the file is to be looked at, and synced.
UNCONFIRMED = 74
# Root's folder holds no cache of broker.py's: nothing is written beside it.
sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location(
    "broker", os.path.join(os.path.dirname(os.path.realpath(__file__)), "broker.py")
)
broker = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(broker)
Refused = broker.Refused


class Removed(Exception):
    """The route is out of the route file, renamed over it, but what follows failed: never said as a refusal."""


LIST =os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
READ = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
# A repository's .git, loose objects and all, and the project's folders with its worktrees: walked once, by descriptor.
GIT_ENTRIES_MAX = 1 << 20
TREE_ENTRIES_MAX = 1 << 22
DEPTH_MAX = 256
SMALL_MAX = 4096
# In .git, what the host's git would take its config, hooks, refs or objects from, which its VM could have written.
NOT_IN_GIT = {
    "commondir": "a project's own repository has none, and git would take its config, hooks and refs from where it "
    "names",
    "config.worktree": "a worktree's own config, which its VM could write, and the host's git would read",
    "objects/info/alternates": "git would read objects from where it names as the project's own",
    "objects/info/http-alternates": "git would read objects from where it names as the project's own",
}
# A lone surrogate, as a route file may hold (\ud800, which the server takes), has no UTF-8: written back as its escape.
SURROGATE = re.compile("[\ud800-\udfff]")
# What an operation in progress keeps in a git folder, the project's or a worktree's, which the VM wrote: what it does
# next (an exec in a rebase's todo list, say) runs on the host at the user's next --continue.
IN_PROGRESS =("rebase-merge", "rebase-apply", "sequencer", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG")
# The names that make a folder one git, run in it, takes for a repository of its own, and reads the config of: HEAD,
# with objects and refs, or a commondir naming where they are (setup.c, is_git_directory).
REPOSITORY = {"HEAD", "objects", "refs", "commondir"}
# What a .gitattributes names that has the host's git run, or convert by, what its own config defines under the name
# the VM chose: a filter's clean and smudge, a diff's command or textconv, a merge's driver, an encoding. Only a value
# selects one (diff=x): set or unset (diff, -diff, !diff, binary, and -diff=x, whose value git drops) selects none.
ATTRIBUTES = {b"filter", b"diff", b"merge", b"working-tree-encoding"}
ATTRIBUTES_MAX = 1 << 20
# The config keys that name what git runs for an attribute's value: a filter's, a diff's or a merge's driver. With none
# defined, no attribute the VM chose runs anything, in a .gitattributes, an index or a commit; setup.sh warns of one by
# this pattern.
DRIVER = re.compile(r"filter\..*\.(clean|smudge|process)|diff\..*\.(command|textconv)|merge\..*\.driver", re.S)
# The environment of git reading that config, the zone's user's home added: nothing of the caller's.
GIT_ENV = {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}


def attributes(fd, name, where):
    """Refused where the attributes file name, in the folder open as fd, at where, gives one of ATTRIBUTES a value, or
    can't be read so: read as git reads one, a line's blank-separated words after its pattern, with no link followed."""
    path = f"{where}/{name}"
    try:
        file = os.open(name, READ, dir_fd=fd)
    except OSError as error:
        raise Refused(f"{shown(path)} can't be read with no link followed: {error.strerror}") from None
    try:
        if not stat.S_ISREG(os.fstat(file).st_mode):
            raise Refused(f"{shown(path)} isn't a file")
        data = b""
        while len(data) <= ATTRIBUTES_MAX:
            chunk = os.read(file, ATTRIBUTES_MAX + 1 - len(data))
            if not chunk:
                break
            data += chunk
    finally:
        os.close(file)
    if len(data) > ATTRIBUTES_MAX:
        raise Refused(f"{shown(path)} is larger than {ATTRIBUTES_MAX} bytes, too large to check")
    for line in data.split(b"\n"):
        words = line.replace(b"\t", b" ").replace(b"\r", b" ").split(b" ")
        words = [word for word in words if word]
        if not words or words[0].startswith(b"#"):
            continue
        # A quoted pattern may hold blanks: its words are checked too, which fails closed.
        for word in words if words[0].startswith(b'"') else words[1:]:
            if word.startswith((b"-", b"!")) or b"=" not in word:
                continue
            attribute = word.split(b"=", 1)[0].lower()
            if attribute in ATTRIBUTES:
                raise Refused(
                    f"{shown(path)} names {attribute.decode()}, as its VM wrote it: the host's git would run or "
                    "convert by what its own config defines for it"
                )


def home_of(user):
    return user.pw_dir


def drivers(vm, home):
    """Refused where the config the host's git reads for the project's repository (the system's, its user's own and
    the project's .git/config, includes followed) defines a driver an attribute's value selects: one the VM chose, in a
    .gitattributes, its index or a commit, would have it run. Read by git, as the zone's user, for that repository."""
    as_user = {"user": vm.uid, "group": vm.gid, "extra_groups": []} if os.geteuid() == 0 else {}
    read = ["git", f"--git-dir={vm.path}/.git", "config", "--list", "--name-only", "--null", "--includes"]
    try:
        ran = subprocess.run(read, capture_output=True, timeout=30, cwd="/", env={**GIT_ENV, "HOME": home}, **as_user)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise Refused(f"the git config {shown(vm.path)}'s repository reads can't be read: {error}") from None
    if ran.returncode != 0:
        why = ran.stderr.decode("utf-8", "replace").strip()[-200:] or f"exit {ran.returncode}"
        raise Refused(f"the git config {shown(vm.path)}'s repository reads isn't one git can read: {why}")
    names = ran.stdout.decode("utf-8", "replace").split("\0")
    # The project's own, read as itself too: git reads it only while it takes .git for a repository, which a VM that
    # took HEAD away keeps it from now, and not once the user puts it back.
    config = os.open(f"{vm.path}/.git/config", broker.FILE)
    try:
        names += broker.config_names(config, vm.path)
    finally:
        os.close(config)
    for name in names:
        if DRIVER.fullmatch(name):
            raise Refused(
                f"the git config {shown(vm.path)}'s repository reads defines {name}: an attribute its VM chose, in a "
                ".gitattributes, its index or a commit, would have the host's git run it"
            )


def repository(where, names):
    """Refused where the folder at where holds names (of REPOSITORY's) that git would take it for a repository by."""
    if "HEAD" in names and ("commondir" in names or {"objects", "refs"} <= names):
        held = "HEAD and a commondir" if "commondir" in names else "HEAD, objects and refs"
        raise Refused(
            f"{shown(where)} holds {held}: git run in it would take it for a repository of its own, and read a config "
            "its VM wrote"
        )


def in_progress(fd, where):
    """Refused where the git folder open as fd, at where, holds an operation in progress."""
    for name in IN_PROGRESS:
        if there(fd, name):
            raise Refused(
                f"{shown(where)}/{name} is there: an operation the VM left in progress, whose next step would run on "
                "the host: finish or abort it in the VM first"
            )


def there(fd, path):
    """Whether path, under the folder open as fd, is there, as itself: a link is, whatever it names."""
    try:
        os.stat(path, dir_fd=fd, follow_symlinks=False)
        return True
    except FileNotFoundError:
        return False


def holds_any(fd, name):
    """Whether the folder name, under the folder open as fd, holds anything: a link or a file there is the walk's to
    refuse, or nothing git reads."""
    if not there(fd, name) or not stat.S_ISDIR(os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode):
        return False
    folder = os.open(name, LIST, dir_fd=fd)
    try:
        with os.scandir(folder) as entries:
            return next(entries, None) is not None
    finally:
        os.close(folder)


def shown(path):
    return broker.shown(path if isinstance(path, str) else path.decode("utf-8", "replace"), 200)


def named_by(fd, name, where, prefix=b""):
    """Where the small file name in the folder open as fd, at where, sends git: as git reads a .git file or a commondir,
    its bytes after prefix, but for trailing CR and LF, from where if relative, resolved. Read with no link followed,
    never waited on. None where it doesn't start with prefix."""
    try:
        file = os.open(name, READ, dir_fd=fd)
    except OSError as error:
        raise Refused(f"{shown(where)}/{name} can't be read with no link followed: {error.strerror}") from None
    try:
        if not stat.S_ISREG(os.fstat(file).st_mode):
            raise Refused(f"{shown(where)}/{name} isn't a file")
        data = os.read(file, SMALL_MAX + 1)
    finally:
        os.close(file)
    if len(data) > SMALL_MAX:
        raise Refused(f"{shown(where)}/{name} is larger than {SMALL_MAX} bytes, more than a file naming a folder holds")
    if b"\0" in data:
        raise Refused(f"{shown(where)}/{name} holds a NUL, where git would cut the path it names short")
    if not data.startswith(prefix):
        return None
    return os.path.realpath(os.path.join(os.fsencode(where), data[len(prefix) :].rstrip(b"\r\n")))


def walk_git(fd, where, depth=0, seen=None, role="git"):
    """Refused where the .git folder open as fd holds a link, anything but files and folders, a folder git would take
    for a repository of its own but .git and its worktrees' folders (role), or more than can be checked: git would
    follow a link out of the project, wait on a FIFO, and read such a folder's config."""
    seen = seen if seen is not None else [0]
    names = set()
    with os.scandir(fd) as entries:
        for entry in entries:
            seen[0] += 1
            if seen[0] > GIT_ENTRIES_MAX:
                raise Refused(f"the .git holds more than {GIT_ENTRIES_MAX} entries, too many to check")
            if entry.name in REPOSITORY:
                names.add(entry.name)
            path = f"{where}/{entry.name}"
            if entry.is_symlink():
                raise Refused(f"{shown(path)} is a symlink, which the host's git would follow out of the project")
            if entry.is_dir(follow_symlinks=False):
                if depth >= DEPTH_MAX:
                    raise Refused(f"{shown(path)} is more than {DEPTH_MAX} folders deep, too deep to check")
                # A worktree's folder, in .git/worktrees, is check_git's to check.
                held = "admin" if role == "worktrees" else None
                if role == "git" and entry.name == "worktrees":
                    held = "worktrees"
                below = os.open(entry.name, LIST, dir_fd=fd)
                try:
                    walk_git(below, path, depth + 1, seen, held)
                finally:
                    os.close(below)
            elif not entry.is_file(follow_symlinks=False):
                raise Refused(f"{shown(path)} is neither a file nor a folder")
    if role not in ("git", "admin"):
        repository(where, names)


def check_git(project, path):
    """Refused unless the project's .git, open by descriptor from its folder, is one the host's git can take back as is:
    nothing in NOT_IN_GIT, no submodule's own git, no include in its config, no link and nothing but files and folders,
    and each linked worktree's folder naming this .git its common one, with no config of its own. Their names."""
    git_path = f"{path}/.git"
    try:
        git = os.open(".git", LIST, dir_fd=project)
    except OSError as error:
        raise Refused(f"{git_path} isn't a folder with no link: {error.strerror}") from None
    try:
        for name, why in NOT_IN_GIT.items():
            if there(git, name):
                raise Refused(f"{git_path}/{name} is there: {why}")
        in_progress(git, git_path)
        if holds_any(git, "modules"):
            raise Refused(
                f"{git_path}/modules holds a submodule's own git, whose config its VM could write: "
                "the host's git would read it"
            )
        for name in ("remotes", "branches"):
            if holds_any(git, name):
                raise Refused(
                    f"{git_path}/{name} isn't empty: the host's git takes a remote its config doesn't name from a "
                    "file there, which its VM could write, and would fetch from or push to where it says"
                )
        config = os.open("config", broker.FILE, dir_fd=git)
        try:
            if not stat.S_ISREG(os.fstat(config).st_mode):
                raise Refused(f"{git_path}/config isn't a file")
            if any(name.startswith(("include.", "includeif.")) for name in broker.config_names(config, path)):
                raise Refused(
                    f"{git_path}/config includes other files ([include] or [includeIf]), which its VM could write"
                )
        finally:
            os.close(config)
        walk_git(git, git_path)
        # Read by git as a .gitattributes is, over the project's: walked, it holds no link.
        if there(git, "info") and there(git, "info/attributes"):
            info = os.open("info", LIST, dir_fd=git)
            try:
                attributes(info, "attributes", f"{git_path}/info")
            finally:
                os.close(info)
        admins = set()
        if there(git, "worktrees"):
            folder = os.open("worktrees", LIST, dir_fd=git)
            try:
                for name in sorted(os.listdir(folder)):
                    # Git takes a folder there for a worktree's, by a .git file naming it: anything else it doesn't.
                    if not stat.S_ISDIR(os.stat(name, dir_fd=folder, follow_symlinks=False).st_mode):
                        continue
                    admin = os.open(name, LIST, dir_fd=folder)
                    where = f"{git_path}/worktrees/{name}"
                    try:
                        in_progress(admin, where)
                        if there(admin, "config.worktree"):
                            raise Refused(f"{shown(where)}/config.worktree is there: {NOT_IN_GIT['config.worktree']}")
                        if not there(admin, "commondir"):
                            raise Refused(
                                f"{shown(where)} has no commondir: git would take it for a repository of its own"
                            )
                        named = named_by(admin, "commondir", where)
                        if named != os.fsencode(git_path):
                            raise Refused(f"{shown(where)}/commondir names {shown(named)}, not {git_path}")
                    finally:
                        os.close(admin)
                    admins.add(name)
            finally:
                os.close(folder)
        return admins
    except OSError as error:
        raise Refused(f"{git_path} can't be checked: {error.strerror}") from None
    finally:
        os.close(git)


def check_git_file(fd, where, git_path, admins):
    """Refused unless the .git in the folder open as fd, at where, is a file naming one of the project's worktrees by
    gitdir, its folder in .git/worktrees, where git goes by it."""
    path = f"{where}/.git"
    if not stat.S_ISREG(os.stat(".git", dir_fd=fd, follow_symlinks=False).st_mode):
        raise Refused(
            f"{shown(path)} isn't a file naming one of the project's worktrees: a repository of its own there"
        )
    named = named_by(fd, ".git", where, b"gitdir: ")
    worktrees = os.fsencode(f"{git_path}/worktrees")
    if named is None or os.path.dirname(named) != worktrees or os.fsdecode(os.path.basename(named)) not in admins:
        raise Refused(f"{shown(path)} names {shown(named or b'no gitdir')}, not one of the project's worktrees")


def walk_tree(fd, where, git_path, admins, depth=0, seen=None, top=False):
    """Refused where the project's folders, open as fd, hold a .git but its own or one naming one of its worktrees, or
    a folder git would take for a repository of its own: the host's git there, or in a submodule the index names, would
    read a config its VM wrote. And where they hold a .gitattributes naming a driver (attributes), or a .lfsconfig,
    whose settings git-lfs would take."""
    seen = seen if seen is not None else [0]
    names = set()
    with os.scandir(fd) as entries:
        for entry in entries:
            seen[0] += 1
            if seen[0] > TREE_ENTRIES_MAX:
                raise Refused(f"the project's folders hold more than {TREE_ENTRIES_MAX} entries, too many to check")
            if entry.name in REPOSITORY:
                names.add(entry.name)
            if entry.name == ".git":
                if not top:
                    check_git_file(fd, where, git_path, admins)
            elif entry.name == ".gitattributes":
                attributes(fd, entry.name, where)
            elif entry.name == ".lfsconfig":
                raise Refused(f"{shown(f'{where}/.lfsconfig')} is there: git-lfs would take its settings, its VM wrote")
            elif entry.is_dir(follow_symlinks=False):
                path = f"{where}/{entry.name}"
                if depth >= DEPTH_MAX:
                    raise Refused(f"{shown(path)} is more than {DEPTH_MAX} folders deep, too deep to check")
                below = os.open(entry.name, LIST, dir_fd=fd)
                try:
                    walk_tree(below, path, git_path, admins, depth + 1, seen)
                finally:
                    os.close(below)
    repository(where, names)


def check(vm):
    """Refused unless the project, as its stopped VM left it, is one the host's git can take back as is (check_git and
    walk_tree), its worktrees folder too."""
    projects = broker.walk(vm.conf["projects"])
    try:
        project = broker.walk(vm.name, projects)
        try:
            admins = check_git(project, vm.path)
            listing = os.open(".", LIST, dir_fd=project)
            try:
                walk_tree(listing, vm.path, f"{vm.path}/.git", admins, top=True)
            finally:
                os.close(listing)
        finally:
            os.close(project)
        if there(projects, f".worktrees/{vm.name}"):
            worktrees = broker.walk(f".worktrees/{vm.name}", projects)
            try:
                listing = os.open(".", LIST, dir_fd=worktrees)
                try:
                    walk_tree(listing, vm.worktrees, f"{vm.path}/.git", admins)
                finally:
                    os.close(listing)
            finally:
                os.close(worktrees)
    except OSError as error:
        raise Refused(f"{vm.path} can't be checked: {error.strerror}") from None
    finally:
        os.close(projects)


def rewrite(conf, project):
    """The route file again, whole, without project's route: written beside it with the owner, group and mode the file
    has, readable by no one else meanwhile, synced, then renamed over it, so a reader sees the old file or the new,
    never part of one. Refused, with nothing left beside it, until the rename; Removed where what follows it fails."""
    route = conf["route"]
    data, held = broker.route_file(conf)
    data["routes"] = [one for one in data["routes"] if one["project"] != project]
    # As UTF-8, not \u escapes, which could make a file within the bound one past it; and no Infinity, which isn't JSON.
    # Counted as it's made, and refused once past the readers' bound: a nested field, indented, could make one far
    # larger, held whole while the zone's lock is.
    encoder = json.JSONEncoder(indent=2, ensure_ascii=False, allow_nan=False)
    parts, size = [], 0
    for chunk in itertools.chain(encoder.iterencode(data), ["\n"]):
        part = SURROGATE.sub(lambda one: f"\\u{ord(one.group()):04x}", chunk).encode()
        size += len(part)
        if size > broker.ROUTE_MAX:
            raise Refused(
                f"the zone's route file {route}, written again without the route, would be more than the "
                f"{broker.ROUTE_MAX} bytes its readers take"
            )
        parts.append(part)
    text = b"".join(parts)
    name = os.path.basename(route)
    temp = f".{name}.unroute"
    folder = broker.route_folder(route)
    try:
        try:
            if there(folder, temp):
                os.unlink(temp, dir_fd=folder)
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC
            file = os.open(temp, flags, 0o600, dir_fd=folder)
            try:
                os.fchown(file, held.st_uid, held.st_gid)
                os.fchmod(file, stat.S_IMODE(held.st_mode))
                view = memoryview(text)
                while view:
                    view = view[os.write(file, view) :]
                os.fsync(file)
            finally:
                os.close(file)
            os.rename(temp, name, src_dir_fd=folder, dst_dir_fd=folder)
        except BaseException:
            try:
                os.unlink(temp, dir_fd=folder)
            except OSError:
                pass
            raise
        try:
            synced = os.open(".", os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC, dir_fd=folder)
            try:
                os.fsync(synced)
            finally:
                os.close(synced)
        except OSError as error:
            raise Removed(
                f"its folder couldn't be synced ({error.strerror}): a crash before it is could bring the route back"
            ) from None
    except OSError as error:
        raise Refused(f"the zone's route file {route} couldn't be written again: {error.strerror}") from None
    finally:
        os.close(folder)


def unroute(zone, project, conf_path):
    conf = broker.config(zone, conf_path)
    try:
        user = pwd.getpwnam(conf["user"])
    except KeyError:
        raise Refused(f"no user {conf['user']}") from None
    if user.pw_uid == 0:
        raise Refused("the zone's user is never root")
    vm = broker.Project(conf, zone, project, user.pw_uid, user.pw_gid)
    vm.there()
    with vm:
        if project not in broker.routed_projects(conf):
            raise Refused(f"{broker.shown(project, 200)} isn't routed: the zone's route file names no route for it")
        vm.stop()
        if vm.status() is not None:
            raise Refused(f"{vm.container} is still there after it was stopped")
        check(vm)
        drivers(vm, home_of(user))
        rewrite(conf, project)
        try:
            still = project in broker.routed_projects(conf)
        except Exception as error:
            raise Removed(f"reading it back failed: {error}") from None
        if still:
            raise Refused(f"the zone's route file {conf['route']} still routes {project} after it was written again")


def main(argv):
    if len(argv) not in (3, 4) or broker.ZONE.fullmatch(argv[1]) is None:
        print("usage: unroute.py <zone> <project> [<vm.conf>]", file=sys.stderr)
        return 2
    zone, project = argv[1], argv[2]
    try:
        unroute(zone, project, argv[3] if len(argv) == 4 else f"/etc/invz-{zone}/vm.conf")
    except Refused as error:
        print(f"unroute: refused, and the route stays: {error}", file=sys.stderr)
        return REFUSED
    except Removed as error:
        print(f"unroute: {project}'s route is out of the zone's route file, its VM gone, but {error}", file=sys.stderr)
        return UNCONFIRMED
    except Exception as error:
        print(f"unroute: refused, and the route stays: {type(error).__name__}: {error}", file=sys.stderr)
        return REFUSED
    print(f"unroute: {project} is unrouted: its VM is gone, and the host's git takes it back")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
