# Learning 003: Strict B+A Architecture — Linux VM MinIO LUKS Media Vault Restoration

## Context
During deployment updates in commit `ad1c1f3`, external Storj S3 gateway credentials (`gateway.storjshare.io`) were accidentally configured in `start.sh` and `deploy.js`. This caused the backend to generate presigned GET URLs pointing to Storj instead of the Linux VM's MinIO service (`http://202.74.241.50:8888/digital-signage-media/uploads/...`).
Because the actual media assets resided exclusively in the LUKS2 encrypted volume on the Linux VM, Storj returned `403 Forbidden (AccessDenied)`, resulting in "Unable to load video stream" in the Web CMS and playback failure on Android TVs.

## Decided
1. **Strictly Linux VM Storage for All Uploads (Zero Hostever Disk Consumption):**
   - Hostever NVMe disk (`jasmine-us-wz1.hostever.us`) is dedicated exclusively to PostgreSQL 18.1 and the Node.js API runtime. Zero video/media files are stored on Hostever disk.
   - All media assets reside strictly inside the 100 GB LUKS2 encrypted container (`/opt/sys-vault.img`) mounted at `/opt/vault-data/minio_data` on the Linux VM (`202.74.241.50:8888`).
2. **Permanent Direct MinIO URL Resolution:**
   - `S3_ENDPOINT` and `S3_PUBLIC_ENDPOINT` are locked to `http://202.74.241.50:8888`.
   - `S3_BUCKET_NAME` is locked to `digital-signage-media`.
   - `resolveMediaUrl()` in `backend/src/services/s3.ts` directly returns:
     `http://202.74.241.50:8888/digital-signage-media/uploads/<filename>`
   - Removed external cloud presigning (Storj/AWS) and disabled aggressive S3 existence filtering (`filterExisting`) that dropped valid DB items on 403 errors.
3. **Database Isolation Preserved (B+A Protocol):**
   - PostgreSQL stays on Hostever `localhost:5432`.
   - The Linux VM holds zero database data, zero credentials, and zero access tokens.
4. **Purged Leftover Web CMS Static Build on VM:**
   - Deleted `/usr/share/nginx/html/*` and configured Nginx `location / { return 404; }` inside `sys-runtime-svc-web-1`.
   - Visiting `http://202.74.241.50:8888/` now returns `404 Not Found`.
   - Web CMS is strictly accessible at `https://dash.sbmoffice.net`.
   - VM exclusively serves `/digital-signage-media/` (MinIO), `/tv/` (TV web player), and `/api/` (TV proxy).

## Tried and Ruled Out
- **External Cloud Storage (Storj S3 Gateway):**
  - *Ruled Out:* Adding external 3rd-party cloud gateways introduces unwanted dependencies, credential revocation risks, and 403 access barriers. All media must stay within the user's private encrypted Linux VM.
- **Using Hostever Shared Disk for Media:**
  - *Ruled Out:* User explicitly mandated zero Hostever storage consumption for media.

## Watch Out
- Do NOT replace `http://` with `https://` for `202.74.241.50:8888` when incoming requests carry `x-forwarded-proto: https`. Port 8888 on the VM is an HTTP multiplexed gateway; forcing HTTPS to raw IP:8888 causes SSL handshake failures in clients.
