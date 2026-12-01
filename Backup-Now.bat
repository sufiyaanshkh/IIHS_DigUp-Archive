@echo off
setlocal
cd /d "%~dp0"

echo Running safe SQLite API backup (keeping last 7 copies)...
backend\.venv\Scripts\python.exe -c "import pathlib, sqlite3, time; dst = pathlib.Path('backups') / time.strftime('%%Y%%m%%d-%%H%%M%%S'); dst.mkdir(parents=True, exist_ok=True); [ (lambda s, d: (sc := sqlite3.connect(f'file:{s}?mode=ro', uri=True), dc := sqlite3.connect(d), sc.backup(dc), dc.close(), sc.close()))(p, dst / p.name) for p in [pathlib.Path('var/auth.sqlite'), pathlib.Path('var/faces/faces.sqlite')] if p.is_file() ]; dirs = sorted(pathlib.Path('backups').iterdir()); [__import__('shutil').rmtree(old) for old in dirs[:-7]]"
echo Backup finished in backups\
