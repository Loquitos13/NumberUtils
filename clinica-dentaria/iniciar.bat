@echo off
title Clinica Dentaria - Servidor
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo O Node.js nao esta instalado. Instale a versao LTS 22 ou superior em https://nodejs.org e volte a executar.
  pause
  exit /b 1
)
if not exist "node_modules\@electric-sql\pglite" (
  echo A instalar as bibliotecas da base de dados ^(so da primeira vez, precisa de Internet^)...
  call npm install --omit=dev
  if errorlevel 1 (
    echo A instalacao falhou. Verifique a ligacao a Internet e volte a executar.
    pause
    exit /b 1
  )
)
set ENDERECO=http://localhost:3000
if exist "data\certificado.pem" if exist "data\chave.pem" set ENDERECO=https://localhost:3000
if defined HTTPS_CERT if defined HTTPS_KEY set ENDERECO=https://localhost:3000
start "" %ENDERECO%
node server.js
pause
