# Learning 004: Cloudflare Tunnel Persistence, Continuous Worker Sync, and LUKS Vault Auto-Mount

## Context
When Web CMS was accessed at `https://dash.sbmoffice.net/media`, Chrome blocked video playback with:
`Mixed Content: The page at 'https://dash.sbmoffice.net/media' was loaded over HTTPS, but requested an insecure element 'http://202.74.241.50:8888/digital-signage-media/uploads/...'`

## Decided
1. **Persistent Tunnel URL Cache on Hostever:**
   - In `backend/src/services/s3.ts`, save incoming Cloudflare Tunnel URLs to `.tunnel_url` file on disk.
   - On server startup / Passenger process reload, immediately restore `activeTunnelUrl` from `.tunnel_url` so there is zero window where `activeTunnelUrl` is null.
2. **Continuous Sync from VM Worker:**
   - In `/opt/sys-worker/worker.js`, report the active tunnel URL to `/api/media/worker/tunnel-sync` on every loop cycle (every 15s) rather than only on URL changes. This guarantees that newly spawned backend processes receive the tunnel URL within seconds.
3. **Nginx Virtual Host vs Path-Style MinIO Forwarding:**
   - In `sys-runtime-svc-web-1` (Nginx), set `proxy_set_header Host svc-store:9000` rather than `$http_host` when proxying `/digital-signage-media/uploads/` to MinIO. This prevents MinIO from mistaking tunnel domain names for non-existent bucket names (which triggered HTTP 403 / 530).
4. **Permanent LUKS Vault Auto-Mount on Boot:**
   - In `/usr/local/sbin/sys-ram-init.sh`, automatically unlock `/opt/sys-vault.img` and mount to `/opt/vault-data` before Docker starts. This prevents MinIO from starting on an unmounted empty directory after VM reboots.
5. **Strict HTTPS Fail-Safe for Web CMS:**
   - In `getPublicFileUrl()`, HTTPS clients (`dash.sbmoffice.net`) are never served raw insecure HTTP endpoints. If the tunnel is ever uninitialized, the request routes to a streaming proxy endpoint (`/api/media/stream/:key`), preventing browser Mixed Content blocking permanently while keeping zero media files on Hostever disk.
6. **TV Players Keep Direct LAN URLs:**
   - Android TV devices (`/api/devices/:id/schedule`) continue resolving direct `http://202.74.241.50:8888/...` URLs for maximum local network streaming speeds.

## Tried and Ruled Out
- **Manual Chrome Site Settings:** Ruled out. End-users must never be asked to change browser security flags; the architecture must serve trusted HTTPS automatically.
- **Serving Media Files from Hostever Disk:** Ruled out. Hostever NVMe disk capacity is strictly limited (5 GB total account quota). All media files (100 GB) must remain exclusively on the Linux VM LUKS encrypted volume.

## Watch Out
- Whenever the Linux VM reboots, Cloudflare's quick tunnel generates a new `trycloudflare.com` domain. The worker reports it automatically within 15 seconds, and MinIO must have its volume mounted to prevent 403 Forbidden.
