# The App Review zone

A zone of its own on Ultra, `inv2r`, for Apple's reviewers to test the iPhone and iPad app against: main's release, one
demo project, one cheap agent with hard spending caps, reachable from the internet at `https://review.invincible.sh`,
and none of the owner's sign-ins or keys. It goes on the owner's word once the app is approved (`teardown.sh`).

- **Reachable** through a Cloudflare Tunnel: cloudflared dials out from Ultra, so no port opens there, and its one public
  hostname routes to the zone's port on loopback. Its own egress rule lets it reach nothing else on loopback or on a
  private network, whatever its dashboard names. The app's socket pings when idle every 10 seconds, so Cloudflare's
  100-second idle close never comes.
- **The agent** is Invincible-Agent with DeepSeek's deepseek-flash, `--max-budget-usd 0.25` a session. Its requests go
  through a metering proxy of the review's own, which holds the review's DeepSeek key and the caps: $2 a day, $20 in
  all. The zone holds only the proxy run's token: one run, one token for the whole review.
- **A restart of the proxy** ends its run. Its opener opens the next one with what is left, at once, unless something
  was spent that UTC day: a run with a day cap opens only where a whole day's cap is free, so then it opens at 00:00
  UTC. A restart before the day's first spend costs the review nothing.
- **The zone** has inv2a's walls (the internet, no private, Tailscale or container network, no other zone), runs small
  beside the rig, keeps its agents and release fixed through review, and sends nothing offsite. Guest links, linked
  servers, the MCP gateway, workflows and prompt suggestions are off (`fork/ultra/zone-policy.json`).
- **Pairing** is by one-time codes, each lasting 30 days: one a device, in App Store Connect's review notes.

## Steps

Each is a root script, read before it runs, outside the TB2 repeats. From a root-owned copy of the commit:

1. The owner's side, through the orchestrator: the review's own DeepSeek key as `/root/invz-review/deepseek`, and the
   tunnel's token as `/root/invz-review/tunnel-token`, each root's alone (0600). The tunnel's public hostname,
   `review.invincible.sh`, routes to `http://127.0.0.1:7492`, with no Access policy.
2. `INVAPP_ZONE=inv2r INVAPP_PORT=7492 INVAPP_PUBLIC_URL=https://review.invincible.sh INVAPP_METER_PORT=8788 bash
   fork/ultra/setup.sh`: the zone, its egress letting the proxy's port through.
3. The zone's first release, main's (`fork/sync-ultra.sh --gate`, then `fork/release-ultra.sh` with `INVAPP_ZONE=inv2r
   INVAPP_PORT=7492`). It is never listed in `/etc/invz-deploy.zones`, so CI doesn't deploy to it.
4. `bash fork/ultra/review/agent.sh`: Invincible-Agent built into the zone at the pinned commit.
5. `bash fork/ultra/review/meter.sh`: the review's metering proxy, Invincible-Agent's at a pinned commit with its files
   checked by their sums, and its run: $20 less what the review has spent, at most $2 a UTC day.
6. `bash fork/ultra/review/extras.sh`: the agent's launcher and the zone's review settings, the zone restarted.
7. `bash fork/ultra/review/demo.sh`: the demo project.
8. `bash fork/ultra/review/tunnel.sh`: the tunnel. From outside, `https://review.invincible.sh/.well-known/t3/environment`
   answers.
9. Proof before the codes: a device paired, one turn answered, its spend in the proxy's ledger.
10. `bash fork/ultra/review/pair.sh 4`: the review's codes.

On the owner's word: `bash fork/ultra/review/teardown.sh --remove`, then the tunnel, its DNS record and the review's
DeepSeek key removed on the owner's side.
