@echo off
setlocal

rem 获取传入的参数
set "url=%~1"

rem 如果没有传入参数则报错
if "%url%"=="" (
    echo 请传入一个参数
    pause
    exit /b 1
)

rem 调用 nextchat-console.bat 并传入 url 参数
call tools/nextchat-console/nextchat-console.bat --url %url%

endlocal