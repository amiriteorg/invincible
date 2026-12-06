#!/usr/bin/env python3
# The supervisor of one command in a project's VM: fork/ultra/vm/broker.py starts it by docker exec, as the zone's user,
# from root's read-only copy mounted at /invz/sv.py, run by the image's python3.
#   sv.py [--tty] -- <argv...>   runs argv in a session of its own, with the environment of the stream's first frame
#   sv.py --kill <pid>           kills that command's session: the broker's way when docker exec is gone
# Frames on stdin and stdout: [type: 1 byte][length: 4 bytes, big-endian][payload, at most 64 KiB].
#   in:  E the environment (a JSON object of strings), first and once; I stdin's bytes; C stdin's end;
#        R a terminal's rows and columns (2 bytes each); K kill
#   out: P the command's pid; O its stdout; X its stderr; Z its exit status (4 bytes, signed: -N for signal N); F why not
# Its own stdin is always read to the end, whatever the command does with its own, because Kata's shim holds every other
# exec of the VM while a closed stdin still has bytes in flight (CloseIO). An end that comes in frames (C) is the
# command's only stdin EOF: Kata doesn't pass one on. K, or the end of its own stdin (the broker gone), kills the session.
import collections
import fcntl
import json
import os
import signal
import struct
import subprocess
import sys
import termios
import threading

FRAME_MAX = 1 << 16
PENDING_MAX = 16 << 20
# How long the session gets after SIGTERM before SIGKILL.
TERM_GRACE = 2.0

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


class Session:
    def __init__(self, argv, env, tty):
        self.tty = tty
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

    def kill(self):
        if self.killed.is_set():
            return
        self.killed.set()
        for sig, after in ((signal.SIGTERM, TERM_GRACE), (signal.SIGKILL, None)):
            try:
                os.killpg(self.proc.pid, sig)
            except ProcessLookupError:
                return
            if after is not None:
                try:
                    self.proc.wait(after)
                    return
                except subprocess.TimeoutExpired:
                    pass

    def reader(self):
        """The stream's frames, read as they come: data waits here for the command, never in the pipe behind."""
        try:
            while True:
                got = read_frame()
                if got is None:
                    break
                kind, body = got
                if kind == b"I":
                    with self.cond:
                        if self.size + len(body) > PENDING_MAX:
                            self.say(b"F", b"the command's stdin has 16 MiB waiting: killed")
                            break
                        self.pending.append(body)
                        self.size += len(body)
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
                elif kind != b"R":
                    self.say(b"F", f"no frame of type {kind!r} after the first".encode())
                    break
        except (OSError, ValueError) as error:
            self.say(b"F", f"the stream broke: {error}".encode())
        threading.Thread(target=self.kill, daemon=True).start()
        with self.cond:
            self.closing = True
            self.cond.notify()

    def writer(self):
        while True:
            with self.cond:
                while not self.pending and not self.closing:
                    self.cond.wait()
                if not self.pending:
                    break
                body = self.pending.popleft()
                self.size -= len(body)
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
        while True:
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
        code = self.proc.wait()
        # What the command left running in its session goes with it.
        try:
            os.killpg(self.proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        for pump in pumps:
            pump.join(TERM_GRACE)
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
    if argv[1:2] == ["--kill"] and len(argv) == 3 and argv[2].isdigit():
        try:
            os.killpg(int(argv[2]), signal.SIGKILL)
        except ProcessLookupError:
            pass
        return 0
    tty = argv[1:2] == ["--tty"]
    rest = argv[2:] if tty else argv[1:]
    if rest[:1] != ["--"] or len(rest) < 2:
        send(b"F", b"usage: sv.py [--tty] -- <argv...>")
        return 2
    try:
        first = read_frame()
        if first is None or first[0] != b"E":
            raise ValueError("the first frame is the environment (E)")
        env = environment(first[1])
    except (OSError, ValueError) as error:
        send(b"F", str(error).encode())
        return 2
    try:
        session = Session(rest[1:], env, tty)
    except OSError as error:
        send(b"F", f"{rest[1]}: {error.strerror}".encode())
        send(b"Z", struct.pack(">i", 127))
        return 0
    return session.run()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
