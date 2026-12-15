<?php
declare(strict_types=1);
// Run against the Client's local MySQL port with an app token. The root
// encryption key never enters this process. Requires php-pdo-mysql.
if ($argc !== 4 || !preg_match('/^[0-9]{1,5}$/D', $argv[1])) {
    fwrite(STDERR, "Usage: php orders.php PORT APP_USER TOKEN_FILE\n");
    exit(2);
}
$token = trim((string) file_get_contents($argv[3]));
if (strlen($token) !== 43) throw new RuntimeException("Invalid app token");
$pdo = new PDO("mysql:host=127.0.0.1;port={$argv[1]};dbname=orders;charset=utf8mb4", $argv[2], $token, [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_EMULATE_PREPARES => false,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
]);
unset($token);
$pdo->exec('CREATE TABLE IF NOT EXISTS purchases (id INT PRIMARY KEY, item TEXT NOT NULL, amount INT NOT NULL)');
$pdo->beginTransaction();
try {
    $insert = $pdo->prepare("INSERT INTO purchases (item,amount) VALUES (?,?)");
    $insert->execute(["Alice's notebook ? 📓", 1250]);
    $id = (int) $pdo->lastInsertId();
    $pdo->exec('SAVEPOINT extra');
    $insert->execute(['discard this item', 17]);
    $pdo->exec('ROLLBACK TO SAVEPOINT extra');
    $pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    throw $e;
}
$get = $pdo->prepare('SELECT id,item,amount FROM purchases WHERE id=?');
$get->execute([$id]);
echo json_encode($get->fetch(), JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR), PHP_EOL;
