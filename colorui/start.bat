@echo off
setlocal
cd /d "%~dp0.."

set "PY="
if defined COLORUI_PYTHON set "PY=%COLORUI_PYTHON%"
if not defined PY (
  python -c "import uvicorn, starlette" >nul 2>nul && set "PY=python"
)

if not defined PY (
  echo.
  echo No Python environment with uvicorn/starlette found.
  echo Install them with:  python -m pip install uvicorn starlette Pillow
  echo Or edit this file and set the interpreter path.
  echo.
  pause
  exit /b 1
)

echo Using: %PY%
echo Starting colorui on http://127.0.0.1:8765/
echo Close this window to stop the server.
echo.
"%PY%" -m colorui --port 8765 %*
echo.
echo Server stopped. Press any key to close.
pause >nul
