@echo off
cd /d "%~dp0"
python -m PyInstaller --clean --noconfirm --onefile --name T3CodeViewer-x64 --add-data "index.html;." --add-data "app.js;." --add-data "style.css;." viewer.py
