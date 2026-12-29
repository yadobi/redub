"""Export the current pack as WebVTT and a Thai-only audio track."""
import subprocess
import sys
from pathlib import Path

import libstore

folder = Path(sys.argv[1])
duration = float(sys.argv[2])
clips = libstore.load_clips(folder)
rate=22050
pcm=bytearray(round(duration*rate)*2)
def stamp(time):
    hours,rest=divmod(round(time*1000),3600000)
    minutes,rest=divmod(rest,60000)
    seconds,millis=divmod(rest,1000)
    return f'{hours:02}:{minutes:02}:{seconds:02}.{millis:03}'
with open('redub-th.vtt','w',encoding='utf-8') as vtt:
    vtt.write('WEBVTT\n\n')
    for a, b, line, mp3 in clips:
        assert 0<=a<b<=duration
        vtt.write(f'{stamp(a)} --> {stamp(b)}\n{line}\n\n')
        audio=subprocess.check_output(['ffmpeg','-loglevel','error','-i',str(mp3),
                                       '-f','s16le','-ar',str(rate),'-ac','1','-'])
        first=round(a*rate)*2
        last=min(first+len(audio),round(b*rate)*2)
        pcm[first:last]=audio[:last-first]
subprocess.run(['ffmpeg','-loglevel','error','-y','-f','s16le','-ar',str(rate),'-ac','1','-i','-',
                '-b:a','64k','redub-th.mp3'],input=pcm,check=True)
