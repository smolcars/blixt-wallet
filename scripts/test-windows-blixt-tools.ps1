$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio/Installer/vswhere.exe"
$installation = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $installation) {
  throw "Visual Studio C++ x64 tools are required"
}
$developerCommand = Join-Path $installation "Common7/Tools/VsDevCmd.bat"
$outputDirectory = Join-Path $repoRoot "out/windows-blixt-tools-tests"
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
$source = Join-Path $repoRoot "windows/tests/BlixtToolsPlatformTests.cpp"

Push-Location $outputDirectory
$originalPath = $env:PATH
try {
  $env:PATH = (Split-Path -Parent $vswhere) + ";" + $env:PATH
  # cmd is used only to import the compiler environment and invoke cl; no filesystem mutations are delegated to it.
  & $env:ComSpec /d /c "call `"$developerCommand`" -arch=x64 -host_arch=x64 >nul && cl /nologo /std:c++17 /EHsc /W4 /WX /utf-8 `"$source`" /Fe:BlixtToolsPlatformTests.exe /link bcrypt.lib crypt32.lib"
  if ($LASTEXITCODE -ne 0) { throw "Native test compilation failed" }
  & (Join-Path $outputDirectory "BlixtToolsPlatformTests.exe")
  if ($LASTEXITCODE -ne 0) { throw "Native BlixtTools tests failed" }
} finally {
  $env:PATH = $originalPath
  Pop-Location
}
