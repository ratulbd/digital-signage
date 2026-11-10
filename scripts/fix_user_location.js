const ftp = require('basic-ftp');

async function fixUserLocation() {
  const client = new ftp.Client();
  await client.access({
    host: 'jasmine-us-wz1.hostever.us',
    user: 'deployer_sbmoffice.net',
    password: 'Metal@#3579',
    secure: false
  });
  
  const php = `<?php
ini_set('display_errors', 1);
error_reporting(E_ALL);
header("Content-Type: text/plain");
try {
  $pdo = new PDO("pgsql:host=localhost;port=5432;dbname=sbmoffic_signage", "sbmoffic_dbuser", "Metal@#3579", [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION
  ]);
  
  $stmt = $pdo->prepare('UPDATE "User" SET "circleId" = NULL, "subcenterId" = NULL WHERE role = \\'COMPANY_ADMIN\\' AND ("circleId" IS NOT NULL OR "subcenterId" IS NOT NULL)');
  $stmt->execute();
  echo "Rows updated: " . $stmt->rowCount() . "\\n";

  $q = $pdo->query('SELECT u.id, u.name, u.email, u.role, u."companyId", u."circleId", c.name as company_name, circ.name as circle_name FROM "User" u LEFT JOIN "Company" c ON u."companyId" = c.id LEFT JOIN "Circle" circ ON u."circleId" = circ.id WHERE u.email IN (\\'hsse@dhalyinfratech.com\\', \\'razaul@dhalyinfratech.com\\')');
  echo json_encode($q->fetchAll(PDO::FETCH_ASSOC), JSON_PRETTY_PRINT);
} catch (Throwable $e) {
  echo "PHP Exception: " . $e->getMessage();
}
?>`;

  const stream = require('stream');
  await client.uploadFrom(stream.Readable.from(Buffer.from(php)), '/public_html/api/test_fix.php');
  client.close();

  const res = await fetch('https://api.sbmoffice.net/test_fix.php');
  console.log('STATUS:', res.status);
  const text = await res.text();
  console.log('OUTPUT:', text);
}

fixUserLocation().catch(console.error);
