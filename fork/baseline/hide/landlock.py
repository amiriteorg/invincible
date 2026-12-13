# landlock.py <hidden> <hidden> <command> [<argument>…]: runs a command under a Landlock ruleset that hides two folders
# (the installed agent's and its cache) from it and everything it starts (fork/baseline/hide/, TEAM-BENCH.md "What is
# counted"). It handles every file system right the kernel's Landlock ABI has (read, write, truncate, execute, make,
# remove, refer, device ioctl): all of them beneath every path but the hidden ones, none in those, so the installed agent
# can't be read, changed, removed or run; the folders on the way to them keep traversal (cd, a path through them) and
# nothing else, so nothing on the way can be renamed or made in. A link is never granted (a path through one resolves to
# its target, whose own ancestors decide), paths are compared by their real paths, and a hidden folder, or a folder on the
# way to one, that is a link, or one given relative, refuses the run. No ruleset, no command: it never runs one unhidden.
# x86_64 syscall numbers (Ultra). `landlock.py --rights <abi>` prints what it would handle under that ABI, and runs nothing.
import ctypes, os, struct, sys

def refuse(why):
    sys.exit(f"landlock: refused: {why}")

# The file system rights of each Landlock ABI, and those a file (not a folder) may be granted.
EXECUTE, WRITE_FILE, READ_FILE, READ_DIR = 1 << 0, 1 << 1, 1 << 2, 1 << 3
REFER, TRUNCATE, IOCTL_DEV = 1 << 13, 1 << 14, 1 << 15

def rights(abi):
    handled = (1 << 13) - 1  # ABI 1: EXECUTE to MAKE_SYM
    if abi >= 2: handled |= REFER
    if abi >= 3: handled |= TRUNCATE
    if abi >= 5: handled |= IOCTL_DEV
    return handled, handled & (EXECUTE | WRITE_FILE | READ_FILE | TRUNCATE | IOCTL_DEV)

if len(sys.argv) == 3 and sys.argv[1] == "--rights":
    handled, file_rights = rights(int(sys.argv[2]))
    print(f"handled {handled:#x} folder {handled:#x} file {file_rights:#x}")
    sys.exit(0)

if len(sys.argv) < 4:
    refuse("landlock.py <hidden> <hidden> <command> [<argument>…]")
given = sys.argv[1:3]
argv = sys.argv[3:]
for path in given:
    if not path.startswith("/"):
        refuse(f"{path} isn't absolute")
    at = ""
    for part in path.strip("/").split("/"):
        at += "/" + part
        if os.path.islink(at):
            refuse(f"{at} is a link, on the way to {path}")
    if not os.path.isdir(path):
        refuse(f"{path} isn't a folder")
hidden = [os.path.realpath(path) for path in given]

libc = ctypes.CDLL(None, use_errno=True)
CREATE, ADD, RESTRICT = 444, 445, 446

def failed(what):
    refuse(f"{what}: {os.strerror(ctypes.get_errno())}")

abi = libc.syscall(CREATE, None, 0, 1)
if abi < 1:
    failed("no Landlock ABI")
HANDLED, FILE_RIGHTS = rights(abi)
attr = struct.pack("Q", HANDLED)
ruleset = libc.syscall(CREATE, attr, len(attr), 0)
if ruleset < 0:
    failed("create_ruleset")

def in_hidden(real):
    return any(real == h or real.startswith(h + "/") for h in hidden)

def on_the_way(real):
    return any(h.startswith(real.rstrip("/") + "/") for h in hidden)

def grant(path, access):
    fd = os.open(path, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC)
    rule = struct.pack("=Qi", access, fd)
    if libc.syscall(ADD, ruleset, 1, rule, 0) < 0:
        failed(f"add_rule {path}")
    os.close(fd)

def walk(folder):
    for name in sorted(os.listdir(folder)):
        path = os.path.join(folder, name)
        if os.path.islink(path):
            continue
        real = os.path.realpath(path)
        if in_hidden(real):
            continue
        if on_the_way(real) and os.path.isdir(path):
            walk(path)
        else:
            try:
                grant(path, HANDLED if os.path.isdir(path) else FILE_RIGHTS)
            except FileNotFoundError:
                pass

walk("/")
if libc.prctl(38, 1, 0, 0, 0) != 0:  # PR_SET_NO_NEW_PRIVS: the unit sets it; set again, as Landlock needs it
    failed("no_new_privs")
if libc.syscall(RESTRICT, ruleset, 0) < 0:
    failed("restrict_self")
os.execvp(argv[0], argv)
