@echo off
cd /d "%~dp0"
py -3 -c "import sys; sys.exit(sys.version_info < (3,10))" >nul 2>&1
if not errorlevel 1 (
  py -3 viewer.py
) else (
  python -c "import sys; sys.exit(sys.version_info < (3,10))" >nul 2>&1
  if errorlevel 1 (
    echo Python 3.10+ is required. Or download the Windows EXE from GitHub Releases.
    pause
    exit /b 1
  )
  python viewer.py
)
if errorlevel 1 pause
