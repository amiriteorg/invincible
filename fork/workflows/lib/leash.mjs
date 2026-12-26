// Loaded first into every research tool (contest.mjs, `runScript`). Its stdin is a pipe that whoever started it holds
// open and never writes to. A server that is killed lets go of it, and then the tool is asked to stop, as it would be if
// its step were: it is in a group of its own, and would go on beside whatever the server starts next.
process.stdin.once("close", () => process.kill(process.pid, "SIGTERM"));
process.stdin.resume();
// Nothing to wait for: a tool that is done ends.
process.stdin.unref();
