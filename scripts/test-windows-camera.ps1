$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio/Installer/vswhere.exe"
$installation = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $installation) { throw "Visual Studio C++ x64 tools are required" }
$developerCommand = Join-Path $installation "Common7/Tools/VsDevCmd.bat"
$outputDirectory = Join-Path $repoRoot "out/windows-camera-tests"
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
node (Join-Path $PSScriptRoot 'generate-windows-camera-fixtures.mjs') (Join-Path $outputDirectory 'fixtures')
if ($LASTEXITCODE -ne 0) { throw "Camera fixture generation failed" }
$source = Join-Path $repoRoot "windows/tests/CameraQrTests.cpp"
$quirc = Join-Path $repoRoot "windows/camera/native/quirc"
Push-Location $outputDirectory
$originalPath = $env:PATH
try {
  $env:PATH = (Split-Path -Parent $vswhere) + ";" + $env:PATH
  & $env:ComSpec /d /c "call `"$developerCommand`" -arch=x64 -host_arch=x64 >nul && cl /nologo /c /O2 /DQUIRC_MAX_REGIONS=4096 /D_CRT_SECURE_NO_WARNINGS /TC `"$quirc/quirc.c`" `"$quirc/decode.c`" `"$quirc/identify.c`" `"$quirc/version_db.c`" && cl /nologo /std:c++17 /EHsc /W4 `"$source`" quirc.obj decode.obj identify.obj version_db.obj /Fe:CameraQrTests.exe"
  if ($LASTEXITCODE -ne 0) { throw "Camera test compilation failed" }
  & (Join-Path $outputDirectory 'CameraQrTests.exe') (Join-Path $outputDirectory 'fixtures')
  if ($LASTEXITCODE -ne 0) { throw "Camera tests failed" }
} finally {
  $env:PATH = $originalPath
  Pop-Location
}
