"""Maakt van elke kopie een contactblad: zes beelden uit het filmpje naast elkaar.
Zo kan Vik zien wat er in een oefening gebeurt, om een fiche voor te stellen.
Uitvoer: tools\\werk\\blad\\<id>.jpg (niet in de code op GitHub).
"""
import json
import subprocess
import sys
from pathlib import Path

MAP = Path(r'G:\Mijn Drive\Volley kopieën')
UIT = Path(__file__).resolve().parent / 'werk' / 'blad'


def duur(p):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', str(p)],
                       capture_output=True, text=True)
    return float(json.loads(r.stdout)['format']['duration'])


def blad(p, doel):
    d = duur(p)
    tijden = [d * x for x in (0.08, 0.24, 0.4, 0.56, 0.72, 0.88)]
    filters = []
    inputs = []
    for i, t in enumerate(tijden):
        inputs += ['-ss', f'{t:.2f}', '-i', str(p)]
        filters.append(f'[{i}:v]scale=-2:400,crop=min(iw\\,226):400,setsar=1[v{i}]')
    stapel = ''.join(f'[v{i}]' for i in range(6)) + 'xstack=inputs=6:layout=0_0|w0_0|w0+w1_0|0_h0|w0_h0|w0+w1_h0[uit]'
    cmd = ['ffmpeg', '-y', '-loglevel', 'error', *inputs, '-filter_complex', ';'.join(filters) + ';' + stapel,
           '-map', '[uit]', '-frames:v', '1', '-q:v', '5', str(doel)]
    subprocess.run(cmd, check=True, timeout=120)


def main():
    UIT.mkdir(parents=True, exist_ok=True)
    n = 0
    for p in sorted(MAP.glob('*.mp4')):
        doel = UIT / f'{p.stem}.jpg'
        if doel.exists():
            continue
        try:
            blad(p, doel)
            n += 1
        except Exception as e:
            print('fout', p.name, e)
    print(n, 'bladen gemaakt in', UIT)


if __name__ == '__main__':
    sys.exit(main())
