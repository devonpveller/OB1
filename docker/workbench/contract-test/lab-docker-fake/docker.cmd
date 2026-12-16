@echo off
rem a fake docker for lab-docker.test.ps1: every call is answered from the plan in %FAKE_DOCKER_PLAN% (see fake-docker.ps1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0fake-docker.ps1" %*
exit /b %ERRORLEVEL%
