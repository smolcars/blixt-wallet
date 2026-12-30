$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio/Installer/vswhere.exe"
$installation = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $installation) { throw "Visual Studio C++ x64 tools are required" }
$developerCommand = Join-Path $installation "Common7/Tools/VsDevCmd.bat"
$outputDirectory = Join-Path $repoRoot "out/windows-tray-tests"
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
$source = Join-Path $repoRoot "windows/tests/PersistentWindowTests.cpp"
$resources = Join-Path $repoRoot "windows/BlixtWallet"
Push-Location $outputDirectory
$originalPath = $env:PATH
try {
  $env:PATH = (Split-Path -Parent $vswhere) + ";" + $env:PATH
  & $env:ComSpec /d /c "call `"$developerCommand`" -arch=x64 -host_arch=x64 >nul && rc /nologo /i `"$resources`" /fo BlixtWallet.res `"$resources\BlixtWallet.rc`" && cl /nologo /std:c++17 /EHsc /W4 /WX /DUNICODE /D_UNICODE `"$source`" BlixtWallet.res /Fe:PersistentWindowTests.exe /link user32.lib gdi32.lib shell32.lib comctl32.lib"
  if ($LASTEXITCODE -ne 0) { throw "Tray test compilation failed" }
  & (Join-Path $outputDirectory "PersistentWindowTests.exe") (Join-Path $repoRoot "windows/BlixtWallet/BlixtTray.ico")
  if ($LASTEXITCODE -ne 0) { throw "Tray tests failed" }
} finally {
  $env:PATH = $originalPath
  Pop-Location
}
