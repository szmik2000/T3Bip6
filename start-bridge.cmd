@echo off
rem Starts the T3Bip6 bridge (installs deps on first run).
cd /d "%~dp0bridge"
if not exist node_modules call npm install --no-audit --no-fund
node src\server.js
