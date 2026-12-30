$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio/Installer/vswhere.exe"
$installation = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $installation) { throw "Visual Studio C++ x64 tools are required" }
$developerCommand = Join-Path $installation "Common7/Tools/VsDevCmd.bat"
$outputDirectory = Join-Path $repoRoot "out/windows-lnd-shutdown-tests"
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
$source = Join-Path $repoRoot "windows/tests/LndShutdownTests.cpp"
Push-Location $outputDirectory
$originalPath = $env:PATH
try {
  $env:PATH = (Split-Path -Parent $vswhere) + ";" + $env:PATH
  & $env:ComSpec /d /c "call `"$developerCommand`" -arch=x64 -host_arch=x64 >nul && cl /nologo /std:c++17 /EHsc /W4 /WX `"$source`" /Fe:LndShutdownTests.exe"
  if ($LASTEXITCODE -ne 0) { throw "Shutdown test compilation failed" }
  & (Join-Path $outputDirectory "LndShutdownTests.exe")
  if ($LASTEXITCODE -ne 0) { throw "Shutdown tests failed" }
} finally {
  $env:PATH = $originalPath
  Pop-Location
}
