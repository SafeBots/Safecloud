<?php
declare(strict_types=1);
// Issue a receipt for a committed order. Retrying the same row writes the
// same bytes to the same content-addressed key. No distributed transaction.
if ($argc !== 7 || !preg_match('/^[0-9]+$/D', $argv[1]) || !preg_match('/^[0-9]+$/D', $argv[4]) || !preg_match('/^[0-9]+$/D', $argv[6])) {
    fwrite(STDERR, "Usage: php receipt.php MYSQL_PORT APP_USER SQL_TOKEN_FILE S3_PORT ACCESS_FILE ORDER_ID\n");
    exit(2);
}
$token = trim((string)file_get_contents($argv[3]));
$pdo = new PDO("mysql:host=127.0.0.1;port={$argv[1]};dbname=orders;charset=utf8mb4", $argv[2], $token, [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_EMULATE_PREPARES => false,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
]);
unset($token);
$stmt = $pdo->prepare('SELECT id,item,amount FROM purchases WHERE id=?');
$stmt->execute([(int)$argv[6]]);
$row = $stmt->fetch();
if (!$row) throw new RuntimeException('Order not found');
$receipt = json_encode(['order' => (int)$row['id'], 'amount' => (int)$row['amount'], 'item' => $row['item']],
    JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
$access = json_decode((string)file_get_contents($argv[5]), true, 16, JSON_THROW_ON_ERROR);
$host = '127.0.0.1:' . (int)$argv[4];
$key = 'checkout/' . hash('sha256', $receipt) . '.json';
if ($access['bucket'] !== 'receipts' || $access['prefix'] !== 'checkout/' || $access['region'] !== 'us-east-1') {
    throw new RuntimeException('Expected a local receipt writer');
}
function requestObject(array $access, string $host, string $method, string $key, string $bytes = ''): string {
    $path = '/receipts/' . implode('/', array_map('rawurlencode', explode('/', $key)));
    $date = gmdate('Ymd\THis\Z');
    $day = substr($date, 0, 8);
    $scope = "$day/us-east-1/s3/aws4_request";
    $digest = hash('sha256', $bytes);
    $fields = 'host;x-amz-content-sha256;x-amz-date';
    $headers = "host:$host\nx-amz-content-sha256:$digest\nx-amz-date:$date\n";
    $canonical = "$method\n$path\n\n$headers\n$fields\n$digest";
    $signingKey = 'AWS4' . $access['secretAccessKey'];
    foreach (explode('/', $scope) as $part) {
        $signingKey = hash_hmac('sha256', $part, $signingKey, true);
    }
    $sig = hash_hmac('sha256', "AWS4-HMAC-SHA256\n$date\n$scope\n" . hash('sha256', $canonical), $signingKey);
    $auth = "AWS4-HMAC-SHA256 Credential={$access['accessKeyId']}/$scope, SignedHeaders=$fields, Signature=$sig";
    $context = stream_context_create(['http' => [
        'method' => $method, 'follow_location' => 0, 'max_redirects' => 0, 'timeout' => 5, 'ignore_errors' => true,
        'header' => ["Host: $host", "X-Amz-Content-Sha256: $digest", "X-Amz-Date: $date",
            "Authorization: $auth", 'Content-Type: application/octet-stream', 'Connection: close'],
        'content' => $bytes,
    ]]);
    $result = file_get_contents("http://$host$path", false, $context, 0, 262145);
    $response = function_exists('http_get_last_response_headers') ? http_get_last_response_headers() : $http_response_header;
    if ($result === false || !preg_match('/^HTTP\/1\.[01] 200 /D', $response[0] ?? '')) {
        throw new RuntimeException("Local object store rejected $method");
    }
    return $result;
}
requestObject($access, $host, 'PUT', $key, $receipt);
$received = requestObject($access, $host, 'GET', $key);
if (!hash_equals($receipt, $received)) throw new RuntimeException('Receipt mismatch');
echo json_encode(['key' => $key, 'bytes' => strlen($receipt), 'verified' => true], JSON_THROW_ON_ERROR), PHP_EOL;
