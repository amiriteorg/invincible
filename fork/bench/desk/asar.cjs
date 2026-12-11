// asar.cjs <app.asar> list|get <path>: list files with sizes, or print one file.
const fs = require("fs");
const [file, cmd, arg] = process.argv.slice(2);
const fd = fs.openSync(file, "r");
const b = Buffer.alloc(16);
fs.readSync(fd, b, 0, 16, 0);
const hs = b.readUInt32LE(12);
const h = Buffer.alloc(hs);
fs.readSync(fd, h, 0, hs, 16);
const j = JSON.parse(h.toString());
const base = 8 + b.readUInt32LE(4);
if (cmd === "list") {
  const out = [];
  (function walk(n, p) {
    for (const k in n.files) {
      const c = n.files[k];
      if (c.files) walk(c, p + k + "/");
      else out.push([c.size, p + k, !!c.unpacked]);
    }
  })(j, "");
  out.sort((a, b) => b[0] - a[0]);
  for (const [s, p, u] of out.slice(0, Number(arg || 40)))
    console.log(String(s).padStart(10), u ? "U" : " ", p);
} else {
  let n = j;
  for (const s of arg.split("/")) n = n.files[s];
  // An unpacked entry has no offset: its file sits beside the archive, under app.asar.unpacked/.
  if (n.unpacked) process.stdout.write(fs.readFileSync(`${file}.unpacked/${arg}`));
  else {
    const out = Buffer.alloc(n.size);
    fs.readSync(fd, out, 0, n.size, base + Number(n.offset));
    process.stdout.write(out);
  }
}
