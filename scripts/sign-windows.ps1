# Uses a Current User certificate backed by a hardware token or SSL.com eSigner CKA.
param([Parameter(Mandatory=$true)][string]$FileToSign)
$ErrorActionPreference = 'Stop'
$thumb = $env:SAFECLOUD_CERT_THUMBPRINT -replace '\s',''
if ($thumb -notmatch '^[0-9a-fA-F]{40}$') { throw 'Set SAFECLOUD_CERT_THUMBPRINT to the public certificate thumbprint.' }
$certificate = Get-Item "Cert:\CurrentUser\My\$thumb"
if (!$certificate.HasPrivateKey -or $certificate.NotAfter -le (Get-Date)) { throw 'Signing identity unavailable or expired' }
$tool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" |
  Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
if (!$tool) { throw 'Install the Windows SDK signing tools.' }
$target = (Resolve-Path -LiteralPath $FileToSign).Path
& $tool.FullName sign /s My /sha1 $thumb /fd SHA256 /tr http://ts.ssl.com /td SHA256 /d Safecloud $target
if ($LASTEXITCODE) { throw "Authenticode signing failed for $target" }
& $tool.FullName verify /pa /all /v /tw $target
if ($LASTEXITCODE) { throw "Authenticode verification failed for $target" }
$signature = Get-AuthenticodeSignature -LiteralPath $target
if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate -or $signature.SignerCertificate.Thumbprint -ne $thumb) {
  throw 'Unexpected signer, missing timestamp, or invalid signature'
}
