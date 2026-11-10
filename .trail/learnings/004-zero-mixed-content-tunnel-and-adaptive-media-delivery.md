# Learning 004: Zero-Mixed-Content Cloudflare Tunnel & Adaptive Media Delivery

## Decided
- **Automated Mixed-Content Resolution:** Google Chrome blocks HTTP resources inside HTTPS web apps (`https://dash.sbmoffice.net`). Because the Linux VM (`202.74.241.50`) is behind NAT with only port 8888 forwarded (ports 80 and 443 point to competitor web service), obtaining and terminating Let's Encrypt certificates directly on the VM was constrained.
- **Outbound Zero-Trust Cloudflare Tunnel:** Ran a lightweight `cloudflared` container (`sys-tunnel`) on the Linux VM. Because it initiates an outbound TLS connection over port 443, it bypasses incoming NAT restrictions completely and provides an official, trusted HTTPS hostname (`https://*.trycloudflare.com`).
- **Adaptive URL Resolution (`backend/src/services/s3.ts`):** 
  - If the client is the Web CMS (HTTPS origin/referer/header `dash.sbmoffice.net`), the backend dynamically serves the secure Cloudflare tunnel URL.
  - If the client is an Android TV (`/api/devices/:id/schedule`), the backend continues serving the direct local address `http://202.74.241.50:8888/digital-signage-media/uploads/...` to ensure wire-speed LAN playback with zero latency.
- **Autonomous Tunnel Synchronization Daemon:** Integrated `ensureTunnelContainer` and `checkAndSyncTunnel` into `sys-worker.service` (`/opt/sys-worker/worker.js`) on the Linux VM. The worker queries `docker logs sys-tunnel` and syncs the active tunnel URL with `POST /api/media/worker/tunnel-sync` authenticated via `x-worker-secret`.

## Tried and Ruled Out
- **Storing Media on Hostever NVMe Disk:** Explicitly forbidden. Hostever disk quota must remain clean and reserved solely for PostgreSQL and application code.
- **Third-Party Gateways (e.g. Storj / AWS S3):** Ruled out. Violates database isolation and data privacy requirements. All media must stay inside the 100 GB LUKS2 encrypted volume on the VM.
- **Manual Chrome Flags ("Allow insecure content"):** Ruled out by user. Solution had to be fully automatic and seamless for every user/browser.

## Watch Out
- In `MediaPage.tsx`, never load full `<video preload="metadata">` tags on all grid cards simultaneously. For 12+ large video files, this consumes enormous network bandwidth on page load. Use click-to-preview cards with play icons, and initialize the `<video>` element only when the cinema modal is opened.
