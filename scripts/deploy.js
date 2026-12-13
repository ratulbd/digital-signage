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
      if (fs.existsSync(path.join(rootDir, 'backend', 'index.js'))) {
        await client.uploadFrom(path.join(rootDir, 'backend', 'index.js'), 'index.js');
      }
      if (fs.existsSync(path.join(rootDir, 'backend', 'app.js'))) {
        await client.uploadFrom(path.join(rootDir, 'backend', 'app.js'), 'app.js');
      }
      await client.uploadFrom(path.join(rootDir, 'backend', 'prisma', 'schema.prisma'), 'prisma/schema.prisma');
      
      const remoteEnv = `PORT=30009
DATABASE_URL="postgresql://sbmoffic_dbuser:Metal%40%233579@127.0.0.1:5432/sbmoffic_signage?schema=public&connection_limit=5&pool_timeout=20"
JWT_SECRET="digital_signage_production_secret_key_2026"
API_URL="https://api.sbmoffice.net"
PRISMA_CLIENT_ENGINE_TYPE="library"
MALLOC_ARENA_MAX=2
UV_THREADPOOL_SIZE=1
TOKIO_WORKER_THREADS=1
RAYON_NUM_THREADS=1
GOMAXPROCS=1
SKIP_S3_STARTUP_SETUP="true"
WORKER_HMAC_SECRET="ds_wrk_dde26ace0114eb0d249324b4e2970eae885b31d90213b5cc6ff3134d40097569"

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

`.replace(/\r\n/g, '\n');
      const stream = require('stream');
      await client.uploadFrom(stream.Readable.from(Buffer.from(remoteEnv)), '.env');

      console.log('✅ Backend code & environment updated! (https://api.sbmoffice.net)');

      // Trigger Phusion Passenger graceful reload via /backend/tmp/restart.txt
      try {
        await client.ensureDir('/backend/tmp');
        await client.uploadFrom(
          stream.Readable.from(Buffer.from(new Date().toISOString() + '\n')),
          '/backend/tmp/restart.txt'
        );
        const res = await fetch('https://api.sbmoffice.net/health').catch((err) => ({
          status: 0,
          text: async () => err.message,
        }));
        const text = await res.text();
        console.log(`🔄 Passenger reload status (HTTP ${res.status}): ${text.trim()}`);
      } catch (e) {
        console.log('ℹ️ Note: automated Passenger reload:', e.message);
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
