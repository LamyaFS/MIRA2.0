@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop-mira2.ps1" %*
