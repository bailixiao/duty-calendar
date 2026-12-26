@echo off
chcp 65001 >nul
title Claude 重新登入（AI 門口用）
cd /d "%~dp0..\.."
node tools\local-ai\gateway.js --login
pause
