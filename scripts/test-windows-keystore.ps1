$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio/Installer/vswhere.exe"
$installation = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $installation) { throw "Visual Studio C++ x64 tools are required" }
$developerCommand = Join-Path $installation "Common7/Tools/VsDevCmd.bat"
$outputDirectory = Join-Path $repoRoot "out/windows-keystore-tests"
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
$source = Join-Path $repoRoot "windows/tests/BlixtKeystoreTests.cpp"
$originalPath = $env:PATH
Push-Location $outputDirectory
try {
  $env:PATH = (Split-Path -Parent $vswhere) + ";" + $env:PATH
  & $env:ComSpec /d /c "call `"$developerCommand`" -arch=x64 -host_arch=x64 >nul && cl /nologo /std:c++20 /EHsc /W4 /WX /utf-8 `"$source`" /Fe:BlixtKeystoreTests.exe /link bcrypt.lib crypt32.lib windowsapp.lib"
  if ($LASTEXITCODE -ne 0) { throw "Native keystore test compilation failed" }
  & (Join-Path $outputDirectory "BlixtKeystoreTests.exe")
  if ($LASTEXITCODE -ne 0) { throw "Native keystore tests failed" }

  # Same format and API as Electrobun; isolated generated fixture, no app data.
  $fixtureDirectory = Join-Path $outputDirectory ("interop-" + [Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $fixtureDirectory | Out-Null
  $fixtureFile = Join-Path $fixtureDirectory "keystore.dpapi"
  $bytes = [Text.Encoding]::UTF8.GetBytes('{"interop":"synthetic-dotnet"}')
  $encrypted = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  [IO.File]::WriteAllText($fixtureFile, [Convert]::ToBase64String($encrypted))
  & (Join-Path $outputDirectory "BlixtKeystoreTests.exe") $fixtureDirectory
  if ($LASTEXITCODE -ne 0) { throw "DPAPI interoperability read failed" }
  $ciphertext = [Convert]::FromBase64String([IO.File]::ReadAllText($fixtureFile))
  $decrypted = [Security.Cryptography.ProtectedData]::Unprotect($ciphertext, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  $result = [Text.Encoding]::UTF8.GetString($decrypted) | ConvertFrom-Json
  if ($result.interop -ne "synthetic-native") { throw "DPAPI interoperability write failed" }
  Write-Output "Electrobun/.NET DPAPI interoperability passed in both directions"
} finally {
  $env:PATH = $originalPath
  Pop-Location
}
