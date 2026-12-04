@echo off
rem NextChat admin console launcher (Windows)
rem Requires Python 3.8+. If python is not on PATH, edit PY_CMD below.
setlocal EnableExtensions
chcp 65001 >nul 2>&1

where python >nul 2>&1 && goto :try_python
where py >nul 2>&1 && goto :try_py

echo.
echo Python 3.8+ was not found on this computer.
echo Install it from https://www.python.org/downloads/
echo and remember to check "Add python.exe to PATH".
echo.
pause
exit /b 1

:try_python
python "%~dp0console.py" %*
goto :done

:try_py
py -3 "%~dp0console.py" %*
goto :done

:done
if errorlevel 1 pause
endlocal
