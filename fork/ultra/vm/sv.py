#!/usr/bin/env python3
# The supervisor of one command in a project's VM: fork/ultra/vm/broker.py starts it by docker exec, as the zone's user,
# from root's read-only copy mounted at /invz/sv.py, run by the image's python3.
#   sv.py [--tty] [--held-open <s>] -- <argv...>   runs argv with the environment of the stream's first frame, as its
#                                subreaper; --held-open, for tests, is how long an output may bring nothing once the
#                                command and what it started are gone
#   sv.py --kill <pid> <start>   kills that supervisor and every process under it, if it is still the process that
#                                started then (/proc/<pid>/stat's 22nd field): the broker's way when docker exec is gone
# Frames on stdin and stdout: [type: 1 byte][length: 4 bytes, big-endian][payload, at most 64 KiB].
#   in:  E the environment (a JSON object of strings), first and once; I stdin's bytes; C stdin's end (a pipe's EOF;
#        on a terminal, --tty, a typed Ctrl-D, which a program reads as EOF at a line's start only); R a terminal's
#        rows and columns (2 bytes each); K kill
#   out: S its own pid and start; P the command's pid; O its stdout; X its stderr; Z its exit status (4 bytes, signed:
#        -N for signal N);
#        F why not
# Its own stdin is always read to the end, whatever the command does with its own, because Kata's shim holds every other
# exec of the VM while a closed stdin still has bytes in flight (CloseIO). An end that comes in frames (C) is the
# command's only stdin EOF: Kata doesn't pass one on. K, or the end of its own stdin (the broker gone), kills every
# process under it, whatever group or session it made for itself: orphans come to it, as their subreaper.
import collections
import ctypes
import fcntl
import json
import os
import select
import signal
import struct
import subprocess
import sys
import termios
import threading
import time

FRAME_MAX = 1 << 16
PENDING_MAX = 16 << 20
# How long the command's processes get after SIGTERM before SIGKILL.
TERM_GRACE = 2.0
# Once it kills, the supervisor exits within this whatever it is held on (an output nobody reads, say).
EXIT_DEADLINE = 10.0
# Once the command and what it started are gone, how long an output may bring nothing before it counts as held open
# by something the kill missed. Only bytes from the command reset it: a client that reads slowly never trips it.
HELD_OPEN = 30.0
PR_SET_CHILD_SUBREAPER = 36

out_lock = threading.Lock()


def send(kind, body=b""):
    data = kind + struct.pack(">I", len(body)) + body
    with out_lock:
        view = memoryview(data)
        while view:
            view = view[os.write(1, view) :]


def exact(fd, n):
    data = b""
    while len(data) < n:
        chunk = os.read(fd, n - len(data))
        if not chunk:
            return None
        data += chunk
    return data


def read_frame():
    head = exact(0, 5)
    if head is None:
        return None
    size = struct.unpack(">I", head[1:])[0]
    if size > FRAME_MAX:
        raise ValueError(f"a frame of {size} bytes")
    body = exact(0, size)
    if body is None:
        raise ValueError("a frame cut short")
    return head[:1], body


def processes():
    """Each live process's parent, and the zombies, from /proc."""
    parents, zombies = {}, []
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            with open(f"/proc/{entry}/stat", "rb") as stat:
                fields = stat.read().rsplit(b")", 1)[1].split()
        except (OSError, IndexError):
            continue
        if fields[0] == b"Z":
            zombies.append((int(entry), int(fields[1])))
        else:
            parents[int(entry)] = int(fields[1])
    return parents, zombies


def started(pid):
    """A process's start, in clock ticks since boot (/proc/<pid>/stat's 22nd field): with its pid, which process it is."""
    try:
        with open(f"/proc/{pid}/stat", "rb") as stat:
            return stat.read().rsplit(b")", 1)[1].split()[19].decode()
    except (OSError, IndexError):
        return None


def descendants(root):
    children = collections.defaultdict(list)
    for pid, parent in processes()[0].items():
        children[parent].append(pid)
    found, frontier = [], [root]
    while frontier:
        frontier = [child for parent in frontier for child in children[parent]]
        found += frontier
    return found


def kill_tree(root, grace=TERM_GRACE, reap=lambda: None):
    """Every process under root, SIGTERM and after the grace SIGKILL, till two scans running apart find none (one can
    miss a child whose parent ended as it was read; the next finds it come up to the subreaper): at most 10 s. A process
    that forks and ends during every scan can still outrun them: stop, which ends the VM, is the kill nothing outruns."""
    until = time.monotonic() + grace
    sig = signal.SIGTERM if grace > 0 else signal.SIGKILL
    empty = 0
    for _ in range(400):
        pids = descendants(root)
        empty = 0 if pids else empty + 1
        if empty == 2:
            return
        for pid in pids:
            try:
                os.kill(pid, sig)
            except ProcessLookupError:
                pass
        reap()
        if time.monotonic() >= until:
            sig = signal.SIGKILL
        time.sleep(0.025)


class Session:
    def __init__(self, argv, env, tty, held_open=HELD_OPEN):
        self.tty = tty
        self.held_open = held_open
        # Wakes the pumps once the command and what it started are gone; from then on each waits HELD_OPEN at most.
        self.wake_r, self.wake_w = os.pipe()
        self.draining = False
        self.held = False
        self.pending = collections.deque()
        self.size = 0
        self.closing = False
        self.cond = threading.Condition()
        self.killed = threading.Event()
        if tty:
            master, slave = os.openpty()
            self.proc = subprocess.Popen(
                argv, stdin=slave, stdout=slave, stderr=slave, env=env, start_new_session=True,
                preexec_fn=lambda: fcntl.ioctl(0, termios.TIOCSCTTY, 0),
            )  # fmt: skip
            os.close(slave)
            self.stdin_fd, self.outputs = master, [(master, b"O")]
        else:
            self.proc = subprocess.Popen(
                argv,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=env,
                start_new_session=True,
            )
            self.stdin_fd = self.proc.stdin.fileno()
            self.outputs = [(self.proc.stdout.fileno(), b"O"), (self.proc.stderr.fileno(), b"X")]

    def say(self, kind, body=b""):
        try:
            send(kind, body)
            return True
        except OSError:
            threading.Thread(target=self.kill, daemon=True).start()
            return False

    def reap(self):
        """The orphans that came to this, as their subreaper, reaped once they end: never the command, whose exit is
        Popen's to read."""
        me = os.getpid()
        for pid, parent in processes()[1]:
            if parent == me and pid != self.proc.pid:
                try:
                    os.waitpid(pid, os.WNOHANG)
                except ChildProcessError:
                    pass

    def kill(self):
        if self.killed.is_set():
            return
        self.killed.set()
        deadline = threading.Timer(EXIT_DEADLINE, os._exit, args=(1,))
        deadline.daemon = True
        deadline.start()
        kill_tree(os.getpid(), reap=self.reap)

    def reader(self):
        """The stream's frames, read as they come: data waits here for the command, never in the pipe behind."""
        failure = None
        try:
            while True:
                got = read_frame()
                if got is None:
                    break
                kind, body = got
                if kind == b"I" and body:
                    with self.cond:
                        # After stdin's end, nothing more is the command's.
                        if self.closing:
                            continue
                        # Each entry counts its own weight too, so no number of small frames grows it without bound.
                        if self.size + len(body) + 64 > PENDING_MAX:
                            failure = b"the command's stdin has 16 MiB waiting: killed"
                            break
                        self.pending.append(body)
                        self.size += len(body) + 64
                        self.cond.notify()
                elif kind == b"C":
                    with self.cond:
                        self.closing = True
                        self.cond.notify()
                elif kind == b"R" and len(body) == 4 and self.tty:
                    rows, cols = struct.unpack(">HH", body)
                    fcntl.ioctl(self.stdin_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
                elif kind == b"K":
                    break
                elif kind not in (b"R", b"I"):
                    failure = f"no frame of type {kind!r} after the first".encode()
                    break
        except (OSError, ValueError) as error:
            failure = f"the stream broke: {error}".encode()
        # The kill first, its deadline with it: a diagnostic can wait on an output nobody reads.
        threading.Thread(target=self.kill, daemon=True).start()
        with self.cond:
            self.closing = True
            self.cond.notify()
        if failure is not None:
            self.say(b"F", failure)
        # The rest of the stream is read and dropped: bytes left unread behind a close hold every exec of the VM.
        try:
            while os.read(0, 65536):
                pass
        except OSError:
            pass

    def writer(self):
        while True:
            with self.cond:
                while not self.pending and not self.closing:
                    self.cond.wait()
                if not self.pending:
                    break
                body = self.pending.popleft()
                self.size -= len(body) + 64
            try:
                view = memoryview(body)
                while view:
                    view = view[os.write(self.stdin_fd, view) :]
            except OSError:
                with self.cond:
                    self.pending.clear()
                    self.size = 0
        if self.tty:
            try:
                os.write(self.stdin_fd, b"\x04")
            except OSError:
                pass
        else:
            try:
                self.proc.stdin.close()
            except OSError:
                pass

    def pump(self, fd, kind):
        watched = [fd, self.wake_r]
        while True:
            ready, _, _ = select.select(watched, [], [], self.held_open if self.draining else None)
            if not ready:
                self.held = True
                return
            if self.wake_r in ready:
                watched = [fd]  # the wake byte stays, for the other pump
                if fd not in ready:
                    continue
            try:
                chunk = os.read(fd, FRAME_MAX)
            except OSError:  # a terminal's master reads EIO once its last slave is closed
                return
            if not chunk or not self.say(kind, chunk):
                return

    def run(self):
        self.say(b"P", str(self.proc.pid).encode())
        threading.Thread(target=self.reader, daemon=True).start()
        threading.Thread(target=self.writer, daemon=True).start()
        pumps = [threading.Thread(target=self.pump, args=output, daemon=True) for output in self.outputs]
        for pump in pumps:
            pump.start()
        while True:
            try:
                code = self.proc.wait(1)
                break
            except subprocess.TimeoutExpired:
                self.reap()
        # What the command left running, in its own groups and sessions too, goes with it.
        kill_tree(os.getpid(), reap=self.reap)
        # Z last, after every byte of output, however slowly the stream takes it: each pump ends at its output's end,
        # which comes once nothing the command started holds it. An output that brings nothing for HELD_OPEN after the
        # kill is held by something the kill missed: that ends in F, never a wait for the client to go.
        self.draining = True
        os.write(self.wake_w, b"!")
        for pump in pumps:
            pump.join()
        if self.held:
            why = f"exit {code}, but its output was held open after it ended: something it started outlived the kill"
            self.say(b"F", why.encode())
            return 1
        self.say(b"Z", struct.pack(">i", code))
        return 0


def environment(body):
    env = json.loads(body)
    if not isinstance(env, dict) or not all(
        isinstance(k, str) and isinstance(v, str) and k and "=" not in k and "\0" not in k + v for k, v in env.items()
    ):
        raise ValueError("the environment is an object of names (no = or NUL) and strings (no NUL)")
    for name, value in env.items():
        name.encode("utf-8"), value.encode("utf-8")
    return env


def main(argv):
    if argv[1:2] == ["--kill"]:
        if len(argv) != 4 or not (argv[2].isdigit() and argv[3].isdigit()):
            return 2
        target = int(argv[2])
        # A handle on the process first: the last kill goes through it, so it never reaches a process that took the pid
        # since, however long the sweep takes.
        try:
            handle = os.pidfd_open(target)
        except ProcessLookupError:
            return 0  # gone
        try:
            if started(target) != argv[3]:
                return 0  # its pid is another process's now
            # Everything under it first, while it still holds its orphans; then itself.
            kill_tree(target, grace=0)
            try:
                signal.pidfd_send_signal(handle, signal.SIGKILL)
            except ProcessLookupError:
                pass
            return 0
        finally:
            os.close(handle)
    try:
        send(b"S", f"{os.getpid()} {started(os.getpid())}".encode())
    except OSError:
        return 2
    tty, held_open, rest = False, HELD_OPEN, argv[1:]
    while rest[:1] in (["--tty"], ["--held-open"]):
        if rest[0] == "--tty":
            tty, rest = True, rest[1:]
            continue
        try:
            held_open, rest = float(rest[1]), rest[2:]
        except (IndexError, ValueError):
            rest = []
    if rest[:1] != ["--"] or len(rest) < 2 or not held_open > 0:
        send(b"F", b"usage: sv.py [--tty] [--held-open <s>] -- <argv...>")
        return 2
    try:
        if ctypes.CDLL(None, use_errno=True).prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
            raise OSError(ctypes.get_errno(), "no subreaper")
        first = read_frame()
        if first is None or first[0] != b"E":
            raise ValueError("the first frame is the environment (E)")
        env = environment(first[1])
    except (OSError, ValueError) as error:
        send(b"F", str(error).encode())
        return 2
    try:
        session = Session(rest[1:], env, tty, held_open)
    except OSError as error:
        send(b"F", f"{rest[1]}: {error.strerror}".encode())
        send(b"Z", struct.pack(">i", 127))
        return 0
    return session.run()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
