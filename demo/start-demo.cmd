@echo off
title DEYRON demo
where node >nul 2>nul || (echo Node.js 24 or newer is needed: https://nodejs.org & pause & exit /b 1)
where git >nul 2>nul || (echo Git is needed: https://git-scm.com & pause & exit /b 1)
node "%~dp0server.ts" %* || pause
