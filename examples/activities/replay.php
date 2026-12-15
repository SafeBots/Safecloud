<?php
declare(strict_types=1);
// Run a bounded conformance trace against a reviewed local package. The
// caller supplies the trusted manifest CID. A trace cannot supply code or a
// file name. Use a separate unprivileged CLI, never an HTTP upload handler.
if (PHP_SAPI !== 'cli' || $argc !== 3 || !preg_match('/^sha256:[0-9a-f]{64}$/D', $argv[2])) {
    throw new RuntimeException('Usage: php replay.php TRUSTED_PACKAGE.json MANIFEST_CID');
}
$base = __DIR__ . '/../../upstream/safescript-php/src/';
require_once $base . 'SyntaxErrorEx.php';
spl_autoload_register(static function(string $class) use ($base): void {
    if (preg_match('/^SafeScript\\\\([A-Za-z]+)$/D', $class, $parts)) {
        require_once $base . $parts[1] . '.php';
    }
});
function digest(string $bytes): string { return 'sha256:' . hash('sha256', $bytes); }
function canonical(mixed $value): string {
    if ($value instanceof stdClass) {
        $items = (array)$value;
        ksort($items, SORT_STRING);
        $members = [];
        foreach ($items as $key => $v) $members[] = canonical((string)$key) . ':' . canonical($v);
        return '{' . implode(',', $members) . '}';
    }
    if (is_array($value)) return '[' . implode(',', array_map('canonical', $value)) . ']';
    if (is_float($value)) throw new RuntimeException('Float outside portable profile');
    return json_encode($value, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_LINE_TERMINATORS);
}
$package = json_decode(file_get_contents($argv[1], false, null, 0, 2097153), false, 32, JSON_THROW_ON_ERROR);
if ($package->cid !== $argv[2] || digest(canonical($package->manifest)) !== $argv[2]) {
    throw new RuntimeException('Unverified package');
}
$methods = [];
foreach ($package->manifest->types as $type) {
    foreach ($type->methods as $method) {
        foreach ($method as $phase => $id) $methods[$phase][$id] = true;
    }
}
$trace = json_decode(stream_get_contents(STDIN, 4194305), true, 32, JSON_THROW_ON_ERROR);
if (!array_is_list($trace) || count($trace) > 256) throw new RuntimeException('Invalid trace');
$result = [];
foreach ($trace as $entry) {
    $id = $entry['cid'];
    if (!isset($methods[$entry['phase']][$id])) throw new RuntimeException('Unapproved phase');
    $source = $package->objects->$id;
    if (strlen($source) > 16384 || digest($source) !== $id) throw new RuntimeException('Invalid handler');
    $value = SafeScript\SafeScript::run($source, $entry['scope'], ['timeout' => 1, 'maxOps' => 20000, 'seed' => 0]);
    $result[] = ['phase' => $entry['phase'], 'value' => $value];
}
echo json_encode($result, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), PHP_EOL;
