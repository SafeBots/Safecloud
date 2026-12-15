param([switch]$Sign, [string]$Source = 'dist\native', [string]$Output = 'dist-desktop')
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
Set-Location $root
if ($env:GITHUB_ACTIONS -and $Sign) { throw 'Use a local release signing machine.' }
$sourceDir = (Resolve-Path $Source).Path
$stage = Join-Path $root ('dist\desktop-' + [guid]::NewGuid())
$null = New-Item -ItemType Directory -Path $stage
$null = New-Item -ItemType Directory -Path $Output -Force
$out = (Resolve-Path $Output).Path
$client = Join-Path $stage 'safecloud-client.exe'
$jet = Join-Path $stage 'safecloud-jet.exe'
$launcher = Join-Path $stage 'Safecloud.exe'
$signer = Join-Path $root 'scripts\sign-windows.ps1'
$nsis = "${env:ProgramFiles(x86)}\NSIS\makensis.exe"
if (!(Test-Path $nsis)) { $nsis = (Get-Command makensis.exe).Source }
$compiler = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$base = if ($Sign) { 'Safecloud-windows-x64' } else { 'Safecloud-windows-x64-beta' }
$setup = Join-Path $out "$base-Setup.exe"
Copy-Item "$PSScriptRoot\START-HERE.txt" $stage
Copy-Item "$sourceDir\safecloud-client.exe" $client
Copy-Item "$sourceDir\safecloud-jet.exe" $jet
& $compiler /nologo /optimize+ /target:winexe /platform:x64 /reference:System.Windows.Forms.dll "/win32icon:$PSScriptRoot\Safecloud.ico" "/out:$launcher" "$PSScriptRoot\WindowsLauncher.cs"
if ($LASTEXITCODE) { throw 'Windows launcher compilation failed' }
$names = @('Safecloud.exe','safecloud-client.exe','safecloud-jet.exe')
$options = @("/DOUTPUT=$setup","/DCLIENT=$client","/DJET=$jet","/DLAUNCHER=$launcher")
if ($Sign) {
  foreach ($name in $names) { & $signer -FileToSign (Join-Path $stage $name) }
  $options += "/DSIGN_UNINSTALLER=$signer"
}
& $nsis @options "$PSScriptRoot\Safecloud.nsi"
if ($LASTEXITCODE) { throw 'NSIS failed' }
if ($Sign) { & $signer -FileToSign $setup }
Copy-Item $jet (Join-Path $out 'safecloud-jet-windows-x64.exe')
$archive = Join-Path $out "$base-portable.zip"
$portable = Join-Path $stage "Alex's portable ZIP"
Compress-Archive -Path "$stage\*.exe","$stage\START-HERE.txt" -DestinationPath $archive -Force
& "$PSScriptRoot\verify-portable.ps1" -Archive $archive -Source $stage -Destination $portable
node tests/desktop_packaged_5.js "$portable\safecloud-client.exe" "$portable\safecloud-jet.exe"
if ($LASTEXITCODE) { throw 'Packaged desktop test failed' }
# The per-user installation changes Start menu and registry entries. Do this
# only in the disposable, native GitHub-hosted runner.
if ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted') {
  # Exercise the GUI from an extracted path containing spaces and an apostrophe.
  node tests/desktop_shell_5.cjs "$portable\Safecloud.exe" "$portable\safecloud-client.exe"
  if ($LASTEXITCODE) { throw 'Portable Windows GUI launch failed' }
  $install = Join-Path $env:RUNNER_TEMP 'Safecloud installed'
  $p = Start-Process -FilePath $setup -ArgumentList "/S /D=$install" -PassThru -Wait
  if ($p.ExitCode -ne 0) { throw 'NSIS installation failed' }
  foreach ($name in ($names + 'START-HERE.txt')) {
    if ((Get-FileHash "$install\$name").Hash -ne (Get-FileHash "$stage\$name").Hash) { throw "Incorrect installed $name" }
  }
  $link = Join-Path ([Environment]::GetFolderPath('Programs')) 'Safecloud\Safecloud.lnk'
  $target = (New-Object -ComObject WScript.Shell).CreateShortcut($link).TargetPath
  if ($target -ne "$install\Safecloud.exe") { throw 'Incorrect Windows shortcut' }
  node tests/desktop_packaged_5.js "$install\safecloud-client.exe" "$install\safecloud-jet.exe"
  if ($LASTEXITCODE) { throw 'Installed desktop test failed' }
  node tests/desktop_launch_5.cjs "$install\safecloud-client.exe"
  if ($LASTEXITCODE) { throw 'Installed desktop browser test failed' }
  node tests/desktop_shell_5.cjs $link "$install\safecloud-client.exe"
  if ($LASTEXITCODE) { throw 'Start menu launch failed' }
  $settings = Join-Path $env:LOCALAPPDATA 'Safecloud'
  $null = New-Item -ItemType Directory -Path $settings -Force
  $sentinel = Join-Path $settings ('retain-' + [guid]::NewGuid())
  Set-Content -Path $sentinel -Value 'test'
  Start-Sleep -Seconds 1
  $p = Start-Process -FilePath "$install\Uninstall.exe" -ArgumentList "/S _?=$install" -PassThru -Wait
  if ($p.ExitCode -ne 0 -or (Test-Path $link) -or (Test-Path "$install\safecloud-client.exe")) { throw 'Uninstall failed' }
  if (!(Test-Path $sentinel)) { throw 'Uninstaller removed user data' }
  Remove-Item -LiteralPath $sentinel
}
if ($Sign) {
  Get-ChildItem $out -File | Where-Object Name -Match '\.(exe|zip)$' | ForEach-Object {
    (Get-FileHash -Algorithm SHA256 $_.FullName).Hash.ToLower() + '  ' + $_.Name
  } | Set-Content -Encoding ascii -Path "$out\Safecloud-windows-x64-signed-checksums.txt"
}
