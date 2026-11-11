@echo off
:: Check for admin rights
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo Requesting Administrator permissions...
    powershell -Command "Start-Process '%~f0' -Verb RunAs"
    exit /b
)

echo ========================================================
echo   Updating Windows Hosts File for sbmoffice.net
echo ========================================================
echo.

:: Remove any old IP mappings for sbmoffice subdomains
powershell -Command "(Get-Content '%SystemRoot%\System32\drivers\etc\hosts') | Where-Object { $_ -notmatch 'sbmoffice.net' -and $_ -notmatch '172.96.172.133' } | Set-Content '%SystemRoot%\System32\drivers\etc\hosts'"

:: Add current Hostever server IP mapping (104.247.108.45)
echo 104.247.108.45 dash.sbmoffice.net api.sbmoffice.net tv.sbmoffice.net >> "%SystemRoot%\System32\drivers\etc\hosts"
echo [OK] Added 104.247.108.45 mapping to hosts file.

echo.
echo Flushing DNS cache...
ipconfig /flushdns

echo.
echo ========================================================
echo   SUCCESS! DNS is now fixed.
echo   Please reopen https://dash.sbmoffice.net in Chrome.
echo ========================================================
pause
