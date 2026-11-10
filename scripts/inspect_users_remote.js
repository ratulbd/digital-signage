const ftp = require('basic-ftp');

async function inspectUsersRemote() {
  const client = new ftp.Client();
  await client.access({
    host: 'jasmine-us-wz1.hostever.us',
    user: 'deployer_sbmoffice.net',
    password: 'Metal@#3579',
    secure: false
  });
  
  const php = `<?php
header("Content-Type: text/plain");
$node = "/home/sbmoffic/bin/node";
if (!file_exists($node)) $node = "/usr/local/apps/nodejs20/bin/node";
$script = <<<'NODE'
const { PrismaClient } = require('/home/sbmoffic/backend/node_modules/@prisma/client');
const prisma = new PrismaClient({
  datasources: { db: { url: "postgresql://sbmoffic_dbuser:Metal%40%233579@localhost:5432/sbmoffic_signage?schema=public" } }
});
async function run() {
  const users = await prisma.user.findMany({
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      companyId: true,
      circleId: true,
      subcenterId: true,
      company: { select: { id: true, name: true } },
      circle: { select: { id: true, name: true } },
      subcenter: { select: { id: true, name: true } },
    }
  });
  console.log(JSON.stringify(users, null, 2));
  await prisma.$disconnect();
}
run().catch(console.error);
NODE;

file_put_contents("/home/sbmoffic/inspect_users.js", $script);
echo shell_exec("$node /home/sbmoffic/inspect_users.js 2>&1");
unlink("/home/sbmoffic/inspect_users.js");
?>`;

  const stream = require('stream');
  await client.uploadFrom(stream.Readable.from(Buffer.from(php)), '/public_html/api/inspect_u.php');
  client.close();

  const res = await fetch('https://api.sbmoffice.net/inspect_u.php');
  const text = await res.text();
  console.log('OUTPUT:', text);

  // Clean up
  const cleanup = new ftp.Client();
  await cleanup.access({
    host: 'jasmine-us-wz1.hostever.us',
    user: 'deployer_sbmoffice.net',
    password: 'Metal@#3579',
    secure: false
  });
  try {
    await cleanup.remove('/public_html/api/inspect_u.php');
  } catch {}
  cleanup.close();
}

inspectUsersRemote().catch(console.error);
