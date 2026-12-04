@echo off
rem NextChat 管理控制台启动器（Windows）
rem 需要 Python 3.8+；如果 python 不在 PATH 里，把下面这行改成完整路径
setlocal
chcp 65001 >nul

set "PY="
where python >nul 2>nul && set "PY=python"
if not defined PY (
  where py >nul 2>nul && set "PY=py -3"
)

if not defined PY (
  echo.
  echo 找不到 Python。请先安装 Python 3.8+ 并勾选 "Add python.exe to PATH"。
  echo https://www.python.org/downloads/
  echo.
  pause
  exit /b 1
)

%PY% "%~dp0console.py" %*
if errorlevel 1 pause
endlocal
