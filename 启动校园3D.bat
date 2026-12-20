@echo off
chcp 65001 >nul
setlocal
set "ROOT=%~dp0"
if exist "%ROOT%app\dist\index.html" (
  set "WEBROOT=%ROOT%app\dist"
) else if exist "%ROOT%index.html" (
  set "WEBROOT=%ROOT%"
) else (
  echo 未找到构建产物 dist\index.html，请先在 app 目录执行 npm run build。
  pause
  exit /b 1
)

set "PORT=14173"
set "URL=http://127.0.0.1:%PORT%/"

where python >nul 2>nul
if errorlevel 1 (
  echo 未检测到 Python，请安装 Python 3 或运行 app 目录下的 npm run preview。
  pause
  exit /b 1
)

echo 正在启动 东南大学九龙湖校区 3D 建模软件 v1.1.0 ...
start "" /b python -m http.server %PORT% --bind 127.0.0.1 --directory "%WEBROOT%" >nul 2>nul
timeout /t 1 /nobreak >nul

if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
  start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" --app=%URL%
) else if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" (
  start "" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" --app=%URL%
) else if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
  start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" --app=%URL%
) else (
  start "" %URL%
)
echo 应用窗口已启动：%URL%
echo 如需退出后台服务，请关闭本命令行窗口。
pause >nul
