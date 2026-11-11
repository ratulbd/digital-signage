const ftp = require('basic-ftp');
const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const FTP_CONFIG = {
  host: process.env.FTP_HOST || 'jasmine-us-wz1.hostever.us',
  user: process.env.FTP_USER || 'deployer_sbmoffice.net',
  password: process.env.FTP_PASSWORD || 'Metal@#3579',
  secure: false,
};

const args = process.argv.slice(2);
const deployAll = args.length === 0 || args.includes('--all');
const deployCMS = deployAll || args.includes('--cms');
const deployTV = deployAll || args.includes('--tv');
const deployBackend = deployAll || args.includes('--backend');

async function main() {
  const rootDir = path.resolve(__dirname, '..');
  console.log('====================================================');
  console.log('🛡️  Safe Isolated Deploy — Digital Dashboard Only');
  console.log('====================================================\n');

  // 1. Build Web CMS
  if (deployCMS) {
    console.log('📦 [1/3] Building Web CMS (React / Vite)...');
    execSync('npm run build', { cwd: path.join(rootDir, 'web-cms'), stdio: 'inherit' });
    
    // Ensure .htaccess with no-cache headers for index.html is in dist
    const htaccessPath = path.join(rootDir, 'web-cms', 'dist', '.htaccess');
    fs.writeFileSync(htaccessPath, `<IfModule mod_rewrite.c>
  RewriteEngine On
  RewriteBase /
  RewriteCond %{HTTPS} off
  RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]
  RewriteRule ^index\\.html$ - [L]
  RewriteCond %{REQUEST_FILENAME} !-f
  RewriteCond %{REQUEST_FILENAME} !-d
  RewriteRule . /index.html [L]
</IfModule>

<Files "index.html">
  FileETag None
  Header unset ETag
  Header set Cache-Control "max-age=0, no-cache, no-store, must-revalidate"
  Header set Pragma "no-cache"
  Header set Expires "Wed, 11 Jan 1984 05:00:00 GMT"
</Files>\n`);
  }

  // 2. Build Backend
  if (deployBackend) {
    console.log('\n📦 [2/3] Building Backend (TypeScript / Prisma)...');
    execSync('npm run build', { cwd: path.join(rootDir, 'backend'), stdio: 'inherit' });
  }

  // 3. Connect to FTP and upload ONLY to target project directories
  console.log('\n📡 [3/3] Connecting to Hostever FTP Server...');
  const client = new ftp.Client();
  client.ftp.verbose = false;

  try {
    try {
      await client.access(FTP_CONFIG);
      console.log('✅ Connected to FTP as', FTP_CONFIG.user);
    } catch (err) {
      console.log('⚠️ Retrying with alternate username format (deployer@sbmoffice.net)...');
      await client.access({ ...FTP_CONFIG, user: 'deployer@sbmoffice.net' });
      console.log('✅ Connected to FTP as deployer@sbmoffice.net');
    }

    // 1. Safely upload Web CMS
    if (deployCMS) {
      console.log(`\n📤 Syncing Web CMS to /public_html/dash...`);
      await client.cd('/');
      await client.ensureDir('public_html/dash');
      await client.uploadFromDir(path.join(rootDir, 'web-cms', 'dist'));
      console.log('✅ Web CMS updated! (https://dash.sbmoffice.net)');
    }

    // 2. Safely upload TV Player
    if (deployTV) {
      console.log(`\n📤 Syncing TV Player to /public_html/tv...`);
      await client.cd('/');
      await client.ensureDir('public_html/tv');
      await client.uploadFromDir(path.join(rootDir, 'android-tv', 'public'));
      console.log('✅ TV Player updated! (https://tv.sbmoffice.net)');
    }

    // 3. Safely upload Backend compiled code
    if (deployBackend) {
      console.log(`\n📤 Syncing Backend compiled code to /backend/dist...`);
      await client.cd('/');
      await client.ensureDir('backend/dist');
      await client.uploadFromDir(path.join(rootDir, 'backend', 'dist'));
      await client.cd('/backend');
      await client.uploadFrom(path.join(rootDir, 'backend', 'index.js'), 'index.js');
      await client.uploadFrom(path.join(rootDir, 'backend', 'app.js'), 'app.js');
      await client.uploadFrom(path.join(rootDir, 'backend', 'prisma', 'schema.prisma'), 'prisma/schema.prisma');
      
      const remoteEnv = `PORT=30002
DATABASE_URL="postgresql://sbmoffic_dbuser:Metal%40%233579@localhost:5432/sbmoffic_signage?schema=public"
JWT_SECRET="digital_signage_production_secret_key_2026"
API_URL="https://api.sbmoffice.net"
PRISMA_CLIENT_ENGINE_TYPE="library"
MALLOC_ARENA_MAX=2
UV_THREADPOOL_SIZE=2

# Domain Email (Active & Local)
SMTP_HOST="mail.sbmoffice.net"
SMTP_PORT=465
MAIL_USER="dash@sbmoffice.net"
MAIL_PASS="Metal@#3579"
APP_NAME="Digital Signage"

# Gemini AI (Smart Content Generation & Narrative Extraction)
GEMINI_API_KEY="AIzaSyDrlnybbJBLGgoKWZFzKdtcK8y-wqlfNhI"

# S3 / MinIO Object Storage (Strictly Linux VM LUKS Vault — 202.74.241.50:8888)
S3_ENDPOINT="http://202.74.241.50:8888"
S3_PUBLIC_ENDPOINT="http://202.74.241.50:8888"
S3_REGION="us-east-1"
S3_ACCESS_KEY_ID="storeadmin"
S3_SECRET_ACCESS_KEY="MinioVault#edc376e29ae4fcd3ba22fb2f61ca9387"
S3_BUCKET_NAME="digital-signage-media"
S3_FORCE_PATH_STYLE="true"

`;
      const stream = require('stream');
      await client.uploadFrom(stream.Readable.from(Buffer.from(remoteEnv)), '.env');

      const startSh = `#!/bin/bash
cd /home/sbmoffic/backend
export PATH=/home/sbmoffic/bin:$PATH
export PORT=30002
export NODE_ENV=production
export DATABASE_URL="postgresql://sbmoffic_dbuser:Metal%40%233579@localhost:5432/sbmoffic_signage?schema=public"
export JWT_SECRET="digital_signage_production_secret_key_2026"
export API_URL="https://api.sbmoffice.net"
export PRISMA_CLIENT_ENGINE_TYPE="library"
export MALLOC_ARENA_MAX=2
export UV_THREADPOOL_SIZE=2
export S3_ENDPOINT="http://202.74.241.50:8888"
export S3_PUBLIC_ENDPOINT="http://202.74.241.50:8888"
export S3_REGION="us-east-1"
export S3_ACCESS_KEY_ID="storeadmin"
export S3_SECRET_ACCESS_KEY="MinioVault#edc376e29ae4fcd3ba22fb2f61ca9387"
export S3_BUCKET_NAME="digital-signage-media"
export S3_FORCE_PATH_STYLE="true"

NODE_BIN=$(which node 2>/dev/null || echo "/usr/local/apps/nodejs20/bin/node")
exec $NODE_BIN --max-old-space-size=256 dist/index.js >> /home/sbmoffic/backend/app.log 2>&1
`;
      await client.uploadFrom(stream.Readable.from(Buffer.from(startSh)), 'start.sh');
      
      console.log('✅ Backend code & environment updated! (https://api.sbmoffice.net)');

      // Restart backend Node.js process cleanly on port 30002
      try {
        const restartPhp = `<?php
header("Content-Type: text/plain");
// Kill old process
exec("pkill -9 -f 'node.*dist/index.js' 2>/dev/null");
sleep(1);
// Launch using standalone node binary
exec("/bin/bash /home/sbmoffic/backend/start.sh > /dev/null 2>&1 &");
sleep(2);

// Check port 30002
$fp = @fsockopen("127.0.0.1", 30002, $e, $s, 2);
if ($fp) {
  fclose($fp);
  echo "BACKEND_ACTIVE_ON_PORT_30002";
} else {
  echo "BACKEND_STARTING";
}
?>`;
        await client.uploadFrom(stream.Readable.from(Buffer.from(restartPhp)), '/public_html/api/restart_backend.php');
        const res = await fetch('https://api.sbmoffice.net/restart_backend.php').catch(() => null);
        if (res) {
          const text = await res.text();
          console.log('🔄 Process restart status: ' + text.trim());
        }
        await client.remove('/public_html/api/restart_backend.php').catch(() => null);
      } catch (e) {
        console.log('ℹ️ Note: automated process restart:', e.message);
      }
    }

    console.log('\n====================================================');
    console.log('🎉 DEPLOYMENT COMPLETE — NO OTHER APPS WERE TOUCHED');
    console.log('====================================================');
  } catch (err) {
    console.error('\n❌ Deployment error:', err.message);
  } finally {
    client.close();
  }
}

main();
