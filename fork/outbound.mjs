// Loaded with `node --import` by fork/no-phone-home.test.ts: every outbound attempt of the process that isn't to this
// machine is written to OUTBOUND_FILE and refused, so nothing leaves while the test runs.
import * as NodeChildProcess from "node:child_process";
import * as NodeDgram from "node:dgram";
import * as NodeDns from "node:dns";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";

// A module namespace is read-only; the module object behind it (its default) isn't, and syncBuiltinESMExports carries
// what is set on it to the named exports other modules import.
const net = NodeNet.default;
const dns = NodeDns.default;
const dgram = NodeDgram.default;
const childProcess = NodeChildProcess.default;

const file = process.env.OUTBOUND_FILE;
const local = (host) =>
  host === "" ||
  host === "localhost" ||
  host === "::1" ||
  host === "0.0.0.0" ||
  host.startsWith("127.") ||
  host.endsWith(".localhost") ||
  host.startsWith("/");
const note = (kind, what) =>
  file && NodeFS.appendFileSync(file, `${JSON.stringify({ kind, what })}\n`);
const refused = (host, code) => Object.assign(new Error(`outbound refused: ${host}`), { code });

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options =
    typeof first === "object" && first !== null
      ? first
      : { host: typeof args[1] === "string" ? args[1] : "" };
  const host = String(options.path ?? options.host ?? options.hostname ?? "");
  if (local(host)) return connect.apply(this, args);
  note("connect", host);
  process.nextTick(() => this.destroy(refused(host, "ECONNREFUSED")));
  return this;
};
const lookup = dns.lookup;
dns.lookup = function (host, options, callback) {
  if (local(String(host))) return lookup.apply(this, arguments);
  note("dns", String(host));
  const done = typeof options === "function" ? options : callback;
  process.nextTick(() => done(refused(host, "ENOTFOUND")));
};
for (const target of [dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype, dns])
  for (const name of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny"]) {
    if (target === dns && name === "lookup") continue;
    const original = target[name];
    if (typeof original !== "function") continue;
    target[name] = function (host, ...rest) {
      if (local(String(host))) return original.call(this, host, ...rest);
      note("dns", String(host));
      const done = rest.find((one) => typeof one === "function");
      if (!done) return Promise.reject(refused(host, "ENOTFOUND"));
      process.nextTick(() => done(refused(host, "ENOTFOUND")));
    };
  }
const send = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function (...args) {
  const host = args.find((one, index) => index > 0 && typeof one === "string");
  if (host === undefined || local(host)) return send.apply(this, args);
  note("udp", host);
};
// What it starts, since a program it starts (a package manager asked for a version, say) can reach out on its own.
const spawn = childProcess.ChildProcess.prototype.spawn;
childProcess.ChildProcess.prototype.spawn = function (options) {
  note("spawn", [options.file, ...(options.args ?? []).slice(1)].join(" "));
  return spawn.call(this, options);
};
NodeModule.syncBuiltinESMExports();
