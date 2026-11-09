# Learning 002: Zero-Breach Database Isolation (B+A Architecture) & LUKS Media Vault

## Context
When deploying to a third-party or competitor-managed Linux VM (`202.74.241.50:8888`), the host infrastructure provider retains physical/hypervisor root access, enabling live RAM inspection and offline filesystem snapshots. To ensure zero exposure of business databases, user hashes, and admin credentials, the database must not reside on the provider's hardware.

## Decided
1. **Split-Architecture (B + A Protocol):**
   - **Database & Backend API (Controlled Host):** Hosted on `jasmine-us-wz1.hostever.us` (`api.sbmoffice.net`), connecting to PostgreSQL 18.1 (`sbmoffic_signage`) strictly on `localhost:5432`. Zero database binaries, connection strings, or credentials exist on the competitor VM.
   - **Web CMS (Controlled Host):** Served statically from `https://dash.sbmoffice.net`, calling `https://api.sbmoffice.net/api`. Admin logins never pass through the competitor VM.
   - **Local Encrypted Media Vault (VM):** Media files (MinIO) are stored in a 100 GB sparse LUKS2 encrypted volume (`/opt/sys-vault.img`) mounted at `/opt/vault-data/minio_data`. The decryption key exists only in volatile RAM (`/dev/shm/.sys-vault-key`). Offline disk snapshots by the host provider yield ciphertext.
   - **DB-less Transcode Worker (VM):** Headless background service (`sys-worker.service`) polls `https://api.sbmoffice.net/api/media/worker/pending` with an HMAC token (`x-worker-secret`), converts videos and `.pptx` presentations locally using ffmpeg/LibreOffice, and reports completion without touching any database.
   - **TV Reverse Proxy (VM):** Nginx on `202.74.241.50:8888` proxies `/api` and `/socket.io` to `https://api.sbmoffice.net`, allowing Android TVs running v1.5 to maintain single-port operation without configuration changes, while streaming media directly from MinIO at zero latency in Bangladesh.

## Tried and Ruled Out
1. **Direct VM-to-Hostever Remote PostgreSQL (Port 5432):**
   - *Attempted:* Pointing VM backend container directly to Hostever PostgreSQL.
   - *Ruled Out:* Port 5432 is closed by firewall and PostgreSQL `listen_addresses` is bound to `localhost` on shared cPanel hosting. Opening port 5432 globally would expose shared ERP databases.
2. **Backend API on Hostever Calling MinIO on VM Port 8888:**
   - *Attempted:* Running S3 bucket setup calls (`setupS3Bucket`) from Hostever Node backend to `http://202.74.241.50:8888`.
   - *Ruled Out:* Hostever's CSF firewall strictly blocks all outgoing TCP connections to non-standard ports (e.g. 8888).
   - *Fix:* AWS SDK client-side presigning (`getSignedUrl`) and public URL formatting are 100% offline mathematical HMAC operations that require zero outbound network calls.
3. **Leaving DB Volumes on VM Disk After Cutover:**
   - *Ruled Out:* `sys-runtime_db_data`, `sys-runtime_cache_data`, and `sys-runtime_uploads_data` were securely wiped with `shred -u -z` and removed.

## Watch Out
1. **VM Cold Reboot:**
   - If the competitor VM reboots, `/dev/shm` is wiped and the LUKS volume `/opt/vault-data` remains locked.
   - *Recovery:* Run `/opt/sys-runtime/unlock-vault.sh <passphrase>` via SSH (or send unlock command). TVs continue playing cached media from local flash in the interim.
2. **Nightly Database Backups:**
   - Automated script `/home/sbmoffic/backend/backup_nightly.sh` dumps `sbmoffic_signage` with `pg_dump`, encrypts with OpenSSL AES-256-CBC, and maintains 7-day rotation in `/home/sbmoffic/backups/signage/`.
