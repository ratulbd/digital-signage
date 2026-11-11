# Learning 005: Permanent Direct Backend Proxy Stream, Webuzo Subdomain Integration & Zero-Hostever-Disk Architecture

## Context
1. **Cloudflare Quick Tunnel Expiration:** Ephemeral 24-hour unauthenticated tunnels (`trycloudflare.com`) expired, causing browser `net::ERR_NAME_NOT_RESOLVED` and triggering legacy hardcoded "Storj" error alerts in Web CMS.
2. **Missing Subdomain Registration in Webuzo:** Authoritative DNS (`jdns-js1.hostever.us`) lacked `A` records for `dash.sbmoffice.net` and `api.sbmoffice.net`, and LiteSpeed lacked virtual host bindings, returning 404.
3. **Strict Constraints:** Zero media storage on Hostever (5 GB total NVMe quota). All media must reside on Linux VM MinIO 100 GB LUKS encrypted vault (`/opt/vault-data/minio_data/`).

---

## Decided
1. **Permanent Direct Backend Streaming Architecture:**
   - **Uploads (`PUT /api/media/upload-direct/*`):** Browser streams upload directly via HTTPS to `https://api.sbmoffice.net`. In `backend/src/routes/media.ts`, the backend pipes incoming HTTP stream (`req`) in-memory directly to MinIO using `PutObjectCommand({ Body: req, ContentLength: ... })`. **Zero bytes are buffered or written to Hostever NVMe disk.**
   - **Streaming Playback (`GET /api/media/stream/*`):** Web CMS video requests route through `https://api.sbmoffice.net/api/media/stream/:key`. The backend proxies video bytes from MinIO with full HTTP `206 Partial Content` (Range request) support. Delivers 100% trusted HTTPS with Let's Encrypt certificates, completely preventing Chrome Mixed Content blocks without any temporary tunnels.
   - **TV High-Speed Playback:** Android TV units on Bangladesh local networks stream directly from `http://202.74.241.50:8888/` for maximum wire speed with zero latency.
2. **Webuzo Subdomain & LiteSpeed VirtualHost Setup:**
   - Subdomains `dash.sbmoffice.net` (path: `/home/sbmoffic/public_html/dash`) and `api.sbmoffice.net` (path: `/home/sbmoffic/public_html/api`) registered under Webuzo **Manage Domain** with Force HTTPS.
   - DNS zone `A` records mapped to `104.247.108.45`.
   - Auto-renewing Let's Encrypt SSL certificates issued and attached to LiteSpeed.
3. **UI/UX Consistency:**
   - **Company Admin Display:** Refactored `web-cms/src/pages/UsersPage.tsx` so any user with `COMPANY_ADMIN` role strictly displays Company Name (`HS Engineering And Technology Ltd`) instead of geographic circle name (`CHITTAGONG`).
   - **Hover View/Delete Action Overlay:** Center play icon on video thumbnail has `pointer-events-none group-hover:opacity-0 group-hover:scale-75 transition-all duration-200`, revealing the Action Overlay with View and Delete buttons (`z-20 opacity-0 group-hover:opacity-100 transition-opacity`).
   - **Clean Error Handling:** Purged all legacy mentions of "Storj" from `MediaPage.tsx`.

---

## Tried and Ruled Out
- **Ephemeral Cloudflare Quick Tunnels (`trycloudflare.com`):** Ruled out. Cloudflare automatically recycles/terminates anonymous tunnels within 24 hours.
- **Buffering / Storing Media on Hostever Disk:** Strictly ruled out. Hostever account quota is 5 GB; media library is 100+ GB.
- **Direct Browser Uploads to Port 8888:** Ruled out. Browsers on HTTPS web apps reject cross-origin HTTP PUT requests to raw IP addresses with Mixed Content and CORS errors.

---

## Watch Out
- When adding a subdomain in Webuzo, if an existing TXT (SPF) record with the same subdomain name exists in the DNS zone, Webuzo blocks creation with *"Cannot add this subdomain as a DNS record with the same name is already added"*. Delete the conflicting manual TXT record first so Webuzo can bind the VirtualHost and DNS record cleanly.
