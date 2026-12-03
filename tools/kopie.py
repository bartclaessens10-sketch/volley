"""Volley: een eigen kopie van elk gedeeld filmpje, alleen voor Bart.

Hoe het loopt:
1. Deelt Bart een filmpje naar Volley, dan zet het script Volley (Apps Script) een klein
   bestand <id>.link in de map "Volley kopieen" in zijn Google Drive. Daarin staat de link.
2. Google Drive voor computer zet die map ook op deze computer (G:\\Mijn Drive\\Volley kopieën).
3. Dit programma vindt de .link-bestanden, haalt het filmpje op met yt-dlp, maakt het klein met
   ffmpeg (korte zijde 480 pixels) en zet <id>.mp4 in dezelfde map. Het .link-bestand gaat weg.
4. Het script Volley geeft die kopie aan de app, alleen met de sleutel van Bart.

De kopieen blijven in Barts eigen Drive. Ze komen nooit in de (openbare) code op GitHub.
Wat er gebeurt, staat in tools\\werk\\kopie.log. Informatie over elk filmpje (titel, tekst
eronder, duur) komt in tools\\werk\\info\\<id>.json.

Gebruik: python kopie.py          (alles wat wacht)
         python kopie.py --stil   (zelfde, zonder uitleg op het scherm; voor de geplande taak)
"""
import datetime
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

MAP = Path(os.environ.get('VOLLEY_MAP', r'G:\Mijn Drive\Volley kopieën'))
WERK = Path(__file__).resolve().parent / 'werk'
INFO = WERK / 'info'
FOUTEN = WERK / 'fouten'
LOG = WERK / 'kopie.log'
SLOT = WERK / 'bezig.slot'
MAX_POGINGEN = 3
STIL = '--stil' in sys.argv

FORMAAT = 'best[ext=mp4][height<=720]/best[height<=720]/best'

# De geplande taak start dit met pythonw (zonder venster). Voor yt-dlp en pip gebruiken we gewoon
# python, en geen enkel hulpprogramma mag een zwart venster openen.
PY = sys.executable[:-5] + '.exe' if sys.executable.lower().endswith('pythonw.exe') else sys.executable
ZONDER_VENSTER = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


def log(tekst):
    regel = f'{datetime.datetime.now():%Y-%m-%d %H:%M:%S}  {tekst}'
    WERK.mkdir(parents=True, exist_ok=True)
    with open(LOG, 'a', encoding='utf-8') as f:
        f.write(regel + '\n')
    if not STIL:
        print(regel, flush=True)


def neem_slot():
    """Twee keer tegelijk draaien heeft geen zin; een oud slot (ouder dan een uur) telt niet."""
    WERK.mkdir(parents=True, exist_ok=True)
    if SLOT.exists() and time.time() - SLOT.stat().st_mtime < 3600:
        return False
    SLOT.write_text(str(os.getpid()), encoding='utf-8')
    return True


def ytdlp(link, tmp):
    cmd = [PY, '-m', 'yt_dlp', '--no-playlist', '--quiet', '--no-warnings',
           '--no-progress', '-f', FORMAAT, '--write-info-json', '-o', str(tmp / 'bron.%(ext)s'), link]
    r = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=600,
                       creationflags=ZONDER_VENSTER)
    bestanden = [p for p in tmp.iterdir() if p.name.startswith('bron.') and not p.name.endswith('.json')]
    if r.returncode != 0 or not bestanden:
        raise RuntimeError((r.stderr or r.stdout or 'onbekende fout').strip().splitlines()[-1][:300])
    info = {}
    for p in tmp.glob('*.info.json'):
        try:
            j = json.loads(p.read_text(encoding='utf-8'))
            info = {k: j.get(k) for k in ('title', 'description', 'duration', 'uploader', 'uploader_id',
                                          'webpage_url', 'width', 'height', 'like_count')}
        except Exception:
            pass
    return bestanden[0], info


_bijgewerkt = False


def werk_ytdlp_bij():
    """Instagram, TikTok en Facebook veranderen vaak; een nieuwe yt-dlp lost dat meestal op."""
    global _bijgewerkt
    if _bijgewerkt:
        return False
    _bijgewerkt = True
    log('yt-dlp bijwerken')
    r = subprocess.run([PY, '-m', 'pip', 'install', '-U', '--quiet', 'yt-dlp'],
                       capture_output=True, text=True, timeout=300, creationflags=ZONDER_VENSTER)
    return r.returncode == 0


def verklein(bron, doel):
    schaal = "scale='if(lt(iw,ih),min(480,iw),-2)':'if(lt(iw,ih),-2,min(480,ih))'"
    cmd = ['ffmpeg', '-y', '-loglevel', 'error', '-i', str(bron), '-vf', schaal,
           '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p',
           '-c:a', 'aac', '-b:a', '64k', '-ac', '2', '-movflags', '+faststart', str(doel)]
    r = subprocess.run(cmd, capture_output=True, text=True, errors='replace', timeout=900,
                       creationflags=ZONDER_VENSTER)
    if r.returncode != 0 or not doel.exists() or doel.stat().st_size < 10_000:
        raise RuntimeError('ffmpeg: ' + (r.stderr or 'geen bestand').strip()[-300:])


def pogingen(fid):
    p = FOUTEN / f'{fid}.txt'
    return len(p.read_text(encoding='utf-8').splitlines()) if p.exists() else 0


def noteer_fout(fid, tekst):
    FOUTEN.mkdir(parents=True, exist_ok=True)
    with open(FOUTEN / f'{fid}.txt', 'a', encoding='utf-8') as f:
        f.write(f'{datetime.datetime.now():%Y-%m-%d %H:%M}  {tekst}\n')


def kopieer(fid, link):
    doel = MAP / f'{fid}.mp4'
    with tempfile.TemporaryDirectory(prefix='volley-') as t:
        tmp = Path(t)
        try:
            bron, info = ytdlp(link, tmp)
        except Exception as e:
            if werk_ytdlp_bij():
                for p in tmp.iterdir():
                    p.unlink()
                bron, info = ytdlp(link, tmp)
            else:
                raise e
        klein = tmp / 'klein.mp4'
        verklein(bron, klein)
        INFO.mkdir(parents=True, exist_ok=True)
        info['link'] = link
        info['kopie_kb'] = klein.stat().st_size // 1024
        (INFO / f'{fid}.json').write_text(json.dumps(info, ensure_ascii=False, indent=1), encoding='utf-8')
        tussen = MAP / f'{fid}.mp4.deel'
        shutil.copyfile(klein, tussen)
        os.replace(tussen, doel)
    return info


def main():
    if not MAP.exists():
        log(f'De map {MAP} bestaat niet. Staat Google Drive voor computer aan?')
        return 1
    if not neem_slot():
        log('Er loopt al een kopieerronde.')
        return 0
    try:
        wachtend = sorted(MAP.glob('*.link'), key=lambda p: p.stat().st_mtime)
        if not wachtend:
            if not STIL:
                log('Niets te kopieren.')
            return 0
        log(f'{len(wachtend)} filmpje(s) te kopieren')
        gelukt = 0
        for p in wachtend:
            fid = p.stem
            link = p.read_text(encoding='utf-8').strip().splitlines()[0].strip()
            if (MAP / f'{fid}.mp4').exists():
                p.unlink()
                continue
            if pogingen(fid) >= MAX_POGINGEN:
                continue
            try:
                info = kopieer(fid, link)
                p.unlink()
                gelukt += 1
                log(f'ok    {fid}  {info.get("kopie_kb")} kB  {(info.get("title") or "")[:60]}')
            except Exception as e:
                noteer_fout(fid, str(e))
                log(f'fout  {fid}  {link}  {e}')
            time.sleep(2)  # rustig aan, anders blokkeert Instagram
        log(f'klaar: {gelukt} van {len(wachtend)} gekopieerd')
        return 0
    finally:
        try:
            SLOT.unlink()
        except FileNotFoundError:
            pass


if __name__ == '__main__':
    sys.exit(main())
