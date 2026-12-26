@echo off
cd /d "%~dp0.."
node parser\src\cli\audit-batch.js %*
