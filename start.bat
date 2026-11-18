@echo off
chcp 65001 >nul
title QueryRay Doctor — SQL X-Ray & 500k Benchmark Lab (Port 4220)
cd /d "%~dp0"
echo ======================================================================
echo   🗄️⚡ QueryRay Doctor — May Chup X-Quang SQL ^& Index Lab (Port 4220)
echo   Mo trinh duyet tai: http://localhost:4220
echo ======================================================================
node --experimental-sqlite --no-warnings server.js
pause
