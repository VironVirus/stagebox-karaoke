@echo off
setlocal
title StageBox Karaoke - Windows Installer

echo.
echo ============================================
echo   StageBox Karaoke - Windows Installer
echo ============================================
echo.

set "SRC=%~dp0"
set "DEST=%LOCALAPPDATA%\StageBox Karaoke"

echo Installing to: "%DEST%"
if not exist "%DEST%" mkdir "%DEST%"

robocopy "%SRC%." "%DEST%" /E /NFL /NDL /NJH /NJS /XF "Install StageBox Karaoke.bat" "Uninstall StageBox Karaoke.bat" >nul
if %ERRORLEVEL% GEQ 8 (
  echo Installation failed while copying files.
  pause
  exit /b 1
)

echo Creating Start Menu and Desktop shortcuts...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ws = New-Object -ComObject WScript.Shell; " ^
  "$exe = '%DEST%\StageBox Karaoke.exe'; " ^
  "$desktop = [Environment]::GetFolderPath('Desktop'); " ^
  "$sc1 = $ws.CreateShortcut((Join-Path $desktop 'StageBox Karaoke.lnk')); " ^
  "$sc1.TargetPath = $exe; $sc1.WorkingDirectory = '%DEST%'; $sc1.IconLocation = $exe; $sc1.Save(); " ^
  "$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'; " ^
  "$sc2 = $ws.CreateShortcut((Join-Path $startMenu 'StageBox Karaoke.lnk')); " ^
  "$sc2.TargetPath = $exe; $sc2.WorkingDirectory = '%DEST%'; $sc2.IconLocation = $exe; $sc2.Save();"

echo.
echo Installed successfully! Launching StageBox Karaoke...
start "" "%DEST%\StageBox Karaoke.exe"
exit /b 0
