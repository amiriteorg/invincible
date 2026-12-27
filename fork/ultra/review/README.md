# The App Review zone

A zone of its own on Ultra, `inv2r`, for Apple's reviewers to test the iPhone and iPad app against: main's release, one
demo project, one cheap agent with hard spending caps, reachable from the internet at `https://review.invincible.sh`,
and none of the owner's sign-ins or keys. It goes on the owner's word once the app is approved (`teardown.sh`).

- **Reachable** through a Cloudflare Tunnel: cloudflared dials out from Ultra to Cloudflare's tunnel edge alone (7844),
  and its one public hostname routes to the zone's port on loopback.
  - What it carries in lands on the zone's own server, never on a listener another user put on that port.
  - Whatever its dashboard names, it reaches nothing else: no other host on the internet, no other zone, no host daemon,
    no private, Tailscale, link-local or ULA network.
  - Its sockets take no connection, its metrics listener among them (cloudflared always opens one on loopback).
  - The app's socket pings when idle every 10 seconds, so Cloudflare's 100-second idle close never comes.
- **The agent** is Invincible-Agent with DeepSeek's deepseek-flash, `--max-budget-usd 0.25` a session. Its requests go
  through a metering proxy of the review's own, which holds the review's DeepSeek key and the caps: $2 a day, $20 in
  all. The zone holds only the proxy run's token: one run, one token for the whole review. Its connections to the proxy
  land on the proxy alone.
- **A restart of the proxy** ends its run. Its opener opens the next one at once, with what is left of the review's $20
  and of the UTC day's $2: the proxy counts what the run's name spent that day. Only a day spent past its cap holds it
  back, till 00:00 UTC. An agent already running sends the new token from its next request on: it reads the token's
  file at each request, so nothing restarts.
- **The zone** has inv2a's walls (the internet, no private, Tailscale or container network, no other zone), runs small
  beside the rig, keeps its agents and release fixed through review, and sends nothing offsite. Guest links, workflows
  and prompt suggestions are off (`fork/ultra/zone-policy.json`).
  - **The MCP gateway and linked servers** have no setting any more: only the machine's managed policy,
    `/etc/invincible-app/policy.json`, turns them off, for every zone at once. The zones' policy asks it of the gateway,
    as `"settings": {"mcpGatewayEnabled": {"value": false, "locked": true}}`, which older releases take too. Nothing
    asks it of linked servers, so they are on.
  - **Its home** is a file system of its own, 20 GiB, so nothing written there can fill Ultra's disk.
  - **No namespaces and no mounts:** its one agent needs no bubblewrap.
  - **No login and no schedule of its own:** setup.sh puts every zone's user in `/etc/cron.deny` (and `/etc/at.deny`
    where at is installed), and an sshd drop-in denies every zone's group.
- **Pairing** is by one-time codes, each lasting 30 days: one a device, in App Store Connect's review notes.

## Steps

Each is a root script, read before it runs, outside the TB2 repeats. From a root-owned copy of the commit:

1. The owner's side, through the orchestrator: the review's own DeepSeek key as `/root/invz-review/deepseek`, and the
   tunnel's token as `/root/invz-review/tunnel-token`, each root's alone (0600). The tunnel's public hostname,
   `review.invincible.sh`, routes to `http://127.0.0.1:7492`, with no Access policy.
2. `INVAPP_ZONE=inv2r INVAPP_PORT=7492 INVAPP_PUBLIC_URL=https://review.invincible.sh INVAPP_METER_PORT=8788 bash
   fork/ultra/setup.sh`: the zone, its egress letting the proxy's port through.
3. `bash fork/ultra/review/home.sh`: the zone's home on a file system of its own, before anything fills it.
4. The zone's first release, main's (`fork/sync-ultra.sh --gate`, then `fork/release-ultra.sh` with `INVAPP_ZONE=inv2r
   INVAPP_PORT=7492`). It is never listed in `/etc/invz-deploy.zones`, so CI doesn't deploy to it.
5. `bash fork/ultra/review/agent.sh`: Invincible-Agent built into the zone at the pinned commit. On a zone already set up,
   a new pin takes agent.sh and then extras.sh again; the old copy stays until extras.sh's launcher names the new one.
6. `bash fork/ultra/review/meter.sh`: the review's metering proxy, Invincible-Agent's at a pinned commit with its files
   checked by their sums, and its run: $20 less what the review has spent, at most $2 a UTC day.
7. `bash fork/ultra/review/extras.sh`: the agent's launcher and the zone's review settings, the zone restarted.
8. `bash fork/ultra/review/demo.sh`: the demo project.
9. `bash fork/ultra/review/tunnel.sh`: the tunnel. It asks `https://review.invincible.sh/.well-known/t3/environment`
   through Cloudflare, and fails unless that answers.
10. Proof before the codes: a device paired, and one turn that runs a command in the demo project (its tests, say), so
    the agent's tool runs are shown to work without namespaces; its spend in the proxy's ledger.
11. `bash fork/ultra/review/pair.sh 4`: the review's codes.

On the owner's word: `bash fork/ultra/review/teardown.sh --remove`, then the tunnel, its DNS record and the review's
DeepSeek key removed on the owner's side. It lists what the zone has in the offsite bucket; deleting that is a root step
of its own.
