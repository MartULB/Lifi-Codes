@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "PYTHONUTF8=1"
set "LIFI_PY=.venv\Scripts\python.exe"

if exist "%LIFI_PY%" goto deps
echo Preparation de LiFi...
py -3 -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>&1
if not errorlevel 1 goto create_py
where /q uv
if not errorlevel 1 goto create_uv
python -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>&1
if not errorlevel 1 goto create_python
echo Installez Python 3.10 ou plus recent, ou uv, puis relancez ce fichier.
goto failed

:create_uv
uv venv --python 3.12 .venv
if errorlevel 1 goto failed
goto deps

:create_py
py -3 -m venv .venv
if errorlevel 1 goto failed
goto deps

:create_python
python -m venv .venv
if errorlevel 1 goto failed

:deps
"%LIFI_PY%" -c "import flask, serial; from serial.tools import list_ports" >nul 2>&1
if not errorlevel 1 goto launch
echo Installation des dependances...
where /q uv
if errorlevel 1 goto install_pip
uv pip install --python "%LIFI_PY%" -r requirements.txt
if errorlevel 1 goto failed
goto launch

:install_pip
"%LIFI_PY%" -m pip --version >nul 2>&1
if errorlevel 1 (
    "%LIFI_PY%" -m ensurepip
    if errorlevel 1 goto failed
)
"%LIFI_PY%" -m pip install -r requirements.txt
if errorlevel 1 goto failed

:launch
"%LIFI_PY%" app.py --open-browser
if errorlevel 1 goto failed
popd
exit /b 0

:failed
echo.
echo Le demarrage a echoue. Consultez le message ci-dessus ou le fichier README.md.
pause
popd
exit /b 1
