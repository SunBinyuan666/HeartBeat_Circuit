@echo off
cd /d "%~dp0"
copy /b film.mp4.part0+film.mp4.part1+film.mp4.part2+film.mp4.part3 XinDongHuiLu_demo.mp4
if exist XinDongHuiLu_demo.mp4 del film.mp4.part0 film.mp4.part1 film.mp4.part2 film.mp4.part3
echo Done: XinDongHuiLu_demo.mp4
pause
