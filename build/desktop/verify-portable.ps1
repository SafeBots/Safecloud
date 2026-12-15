# Extract the exact reviewed ZIP in a fresh directory, then compare every byte.
param(
  [Parameter(Mandatory=$true)][string]$Archive,
  [Parameter(Mandatory=$true)][string]$Source,
  [Parameter(Mandatory=$true)][string]$Destination
)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $Destination) { throw 'Use a fresh extraction path' }
Expand-Archive -LiteralPath $Archive -DestinationPath $Destination
$expected = @('Safecloud.exe', 'safecloud-client.exe', 'safecloud-jet.exe', 'START-HERE.txt')
$entries = @(Get-ChildItem -LiteralPath $Destination -Force)
if ($entries.Count -ne $expected.Count) { throw 'Unexpected number of portable files' }
foreach ($file in $entries) {
  if ($file.PSIsContainer -or $expected -cnotcontains $file.Name) { throw 'Unexpected portable entry' }
  $before = Get-FileHash -LiteralPath (Join-Path $Source $file.Name) -Algorithm SHA256
  $after = Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256
  if ($file.Length -eq 0 -or $before.Hash -ne $after.Hash) { throw "Portable hash mismatch for $($file.Name)" }
}
Write-Host 'Verified the extracted launcher, Client, Jet and guide.'
