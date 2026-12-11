#!/usr/bin/env python3
# The zone's way into a project's microVM for one command: the server runs it, as the zone's user, in place of an agent the
# zone's route sends to the VM (apps/server/src/fork/vmScope.ts). Root's copy, run with python3 -I. It runs nothing on the
# host: a route it can't take ends it, saying why, with exit 78.
#   client.py <route file> <project>
#   client.py <route file> <project> --git-upload-pack
# The route file is root's (/etc/invz-<zone>/vm-route.json): {"socket": ..., "routes": [{"project", "argv", "env", "pass"}]}.
# The command is the project's entry's argv, run in the folder this was started in, which must be the project or its
# worktrees; its environment is the entry's env, and the variables its pass names, from this process's own: nothing else.
# With --git-upload-pack it is `git upload-pack --strict <project>/.git` alone, in the project, with the entry's env and none
# passed: what the host's own repository fetches the VM's commits through (fork/adr/0006, git-remote-invz).
# It asks the zone's broker (broker.py) for it in one line and, once answered, speaks the supervisor's frames (sv.py): its
# stdin goes as I and its end as C; O and X come back as stdout and stderr, Z as its exit. SIGTERM, SIGINT or SIGHUP send K
# and wait for the end; however this ends, the end of its connection is the broker's sign to kill the command.
import json
import os
import re
import signal
import socket
import struct
import sys
import threading
import time

FRAME_MAX = 1 << 16
LINE_MAX = 1 << 20
# Long enough for the broker to start a cold VM; a broker that says nothing by then is taken as gone.
ANSWER = 300.0
# How long a kill may take before this ends anyway, its connection with it.
KILL_WAIT = 10.0
NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
REFUSED = 78
GIT_UPLOAD_PACK = "--git-upload-pack"
# Set once the host's git is sound in a routed project (fork/adr/0005, "Not covered yet"): it follows links the VM makes
# in .git, and the VM can race its checks, so sandbox step 2b's hardening isn't enough. Until then no VM starts through
# here, and the broker starts none for an ask that doesn't say so ("hostHardened").
HOST_HARDENED = False
STOPS = (signal.SIGTERM, signal.SIGINT, signal.SIGHUP)


class Refused(Exception):
    pass


def refuse(why):
    print(f"invz-vm client: {why}", file=sys.stderr, flush=True)
    sys.exit(REFUSED)


def plain_path(value):
    return isinstance(value, str) and value.startswith("/") and "\0" not in value and os.path.normpath(value) == value


def inside(path, folder):
    return path == folder or path.startswith(folder + "/")


def route_for(route_file, project):
    try:
        with open(route_file, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError) as error:
        raise Refused(f"the route file can't be read: {error}") from None
    if not isinstance(data, dict) or not plain_path(data.get("socket")) or not isinstance(data.get("routes"), list):
        raise Refused("the route file has no socket and routes")
    for entry in data["routes"]:
        if isinstance(entry, dict) and entry.get("project") == project:
            argv, env, keys = entry.get("argv"), entry.get("env", {}), entry.get("pass", [])
            if not (
                plain_path(project)
                and isinstance(argv, list)
                and argv
                and all(isinstance(arg, str) and "\0" not in arg for arg in argv)
                and isinstance(env, dict)
                and all(isinstance(k, str) and NAME.fullmatch(k) and isinstance(v, str) for k, v in env.items())
                and isinstance(keys, list)
                and all(isinstance(k, str) and NAME.fullmatch(k) for k in keys)
            ):
                raise Refused(f"the route for {project} isn't one this can take")
            return data["socket"], argv, env, keys
    raise Refused(f"no route for {project}")


def frame(kind, body=b""):
    return kind.encode("ascii") + struct.pack(">I", len(body)) + body


class Link:
    """The connection, read through one buffer: what comes in the same read as the broker's answer is its first frames."""

    def __init__(self, sock):
        self.sock = sock
        self.lock = threading.Lock()
        self.buffer = b""

    def send(self, kind, body=b""):
        with self.lock:
            self.sock.sendall(frame(kind, body))

    def exact(self, n):
        while len(self.buffer) < n:
            chunk = self.sock.recv(max(n - len(self.buffer), 4096))
            if not chunk:
                return None
            self.buffer += chunk
        data, self.buffer = self.buffer[:n], self.buffer[n:]
        return data

    def line(self):
        while b"\n" not in self.buffer:
            if len(self.buffer) > LINE_MAX:
                raise Refused("the broker's answer is too long")
            chunk = self.sock.recv(4096)
            if not chunk:
                raise Refused("the broker closed the connection without an answer")
            self.buffer += chunk
        end = self.buffer.index(b"\n") + 1
        data, self.buffer = self.buffer[:end], self.buffer[end:]
        return data


def pump_stdin(link):
    try:
        while True:
            data = os.read(0, FRAME_MAX)
            if not data:
                link.send("C")
                return
            link.send("I", data)
    except OSError:
        # The connection is gone: the main thread sees it and ends.
        return


def ended_later():
    time.sleep(KILL_WAIT)
    os._exit(1)


def stopper(link, woken):
    """K at the first stop, and this ended KILL_WAIT later however the kill goes, its connection with it: the wait starts
    before K is sent, which a broker that reads nothing could hold, with the stdin pump's send, forever."""
    os.read(woken, 1)
    threading.Thread(target=ended_later, daemon=True).start()
    try:
        link.send("K")
    except OSError:
        pass


def main(argv):
    upload_pack = len(argv) == 4 and argv[3] == GIT_UPLOAD_PACK
    if len(argv) != 3 and not upload_pack:
        refuse(f"usage: client.py <route file> <project> [{GIT_UPLOAD_PACK}]")
    route_file, project = argv[1], argv[2]
    if not HOST_HARDENED:
        refuse("no VM until the host is hardened for it: fork/adr/0005, not covered yet")
    try:
        address, command, fixed, keys = route_for(route_file, project)
    except Refused as why:
        refuse(why)
    if upload_pack:
        # --strict takes no folder for its git directory: the project's own .git, named.
        command, keys, cwd = ["git", "upload-pack", "--strict", os.path.join(project, ".git")], [], project
    else:
        cwd = os.getcwd()
        worktrees = os.path.join(os.path.dirname(project), ".worktrees", os.path.basename(project))
        if not (inside(cwd, project) or inside(cwd, worktrees)):
            refuse(f"{cwd} isn't in the project or its worktrees")
    env = dict(fixed)
    env.update({key: os.environ[key] for key in keys if key in os.environ})
    # Sent as one frame, so checked before the broker is asked anything.
    env_body = json.dumps(env).encode()
    if len(env_body) > FRAME_MAX:
        refuse(f"the route's environment is {len(env_body)} bytes, more than a frame may hold ({FRAME_MAX})")

    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        sock.settimeout(ANSWER)
        sock.connect(address)
        link = Link(sock)
        request = {"op": "exec", "project": project, "cwd": cwd, "argv": command, "tty": False}
        request["hostHardened"] = HOST_HARDENED
        sock.sendall(json.dumps(request).encode() + b"\n")
        answer = json.loads(link.line())
    except (OSError, ValueError) as error:
        refuse(f"can't reach the project's VM through {address}: {error}")
    except Refused as why:
        refuse(why)
    if not isinstance(answer, dict) or answer.get("ok") is not True:
        error = answer.get("error") if isinstance(answer, dict) else None
        refuse(f"the project's VM refused it: {error if isinstance(error, str) else answer!r}")
    # Python runs a handler only in its main thread, once that is out of a blocking call, which a signal another thread
    # took never ends: the wakeup fd is written by whichever thread takes it, and stopper() sends K from there.
    # Installed before E, so a stop as the command starts is a K too, not the default's death.
    woken, wake = os.pipe()
    os.set_blocking(wake, False)
    signal.set_wakeup_fd(wake, warn_on_full_buffer=False)
    for signum in STOPS:
        signal.signal(signum, lambda _signum, _frame: None)
    sock.settimeout(None)
    try:
        link.send("E", env_body)
    except OSError as error:
        refuse(f"the project's VM went before the command's environment reached it: {error}")
    threading.Thread(target=stopper, args=(link, woken), daemon=True).start()
    threading.Thread(target=pump_stdin, args=(link,), daemon=True).start()

    out, err = sys.stdout.buffer, sys.stderr.buffer
    while True:
        try:
            head = link.exact(5)
        except OSError:
            head = None
        if head is None:
            print("invz-vm client: the broker ended the connection", file=sys.stderr, flush=True)
            return 1
        kind, size = chr(head[0]), struct.unpack(">I", head[1:])[0]
        # Its header first: a frame the client can't take is never read, nor waited for.
        if size > FRAME_MAX:
            refuse(f"a {kind!r} frame of {size} bytes from the broker, longer than a frame may be")
        if kind not in ("O", "X", "Z", "F", "S", "P"):
            refuse(f"a frame of type {kind!r} from the broker, which sends none")
        if kind == "Z" and size != 4:
            refuse(f"the command's exit isn't 4 bytes but {size}: the broker's stream is broken")
        body = link.exact(size) if size else b""
        if body is None:
            print("invz-vm client: a broken frame from the broker", file=sys.stderr, flush=True)
            return 1
        if kind == "O":
            out.write(body)
            out.flush()
        elif kind == "X":
            err.write(body)
            err.flush()
        elif kind == "Z":
            code = struct.unpack(">i", body)[0]
            return code if code >= 0 else 128 - code
        elif kind == "F":
            print(f"invz-vm client: the VM couldn't run it: {body.decode(errors='replace')}", file=sys.stderr, flush=True)
            return 1
        # S and P (the supervisor's and the command's pids) are the broker's to use.


if __name__ == "__main__":
    sys.exit(main(sys.argv))
