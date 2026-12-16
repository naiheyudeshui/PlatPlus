@echo off
if defined VIRTUAL_ENV goto activated
where py >nul 2>nul
if errorlevel 1 goto activated
py -3 "%~dp0..\workbench_app.py" learning-workbench %*
exit /b %errorlevel%
:activated
python "%~dp0..\workbench_app.py" learning-workbench %*
exit /b %errorlevel%
