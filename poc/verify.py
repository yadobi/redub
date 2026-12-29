"""Check packaged audio for timing, silence and missing files."""
import sys
from pathlib import Path
import subprocess
import numpy as np

import libstore

folder = Path(sys.argv[1])
clips = libstore.load_clips(folder)
assert clips and len(clips)==len(list(folder.glob('*.mp3')))
previous=0
for index,(start,end,text,mp3) in enumerate(clips):
    assert previous <= start < end and text.strip(), (index,start,end)
    previous=end
    audio=subprocess.check_output(['ffmpeg','-loglevel','error','-i',str(mp3),
                                   '-f','s16le','-ar','16000','-ac','1','-'])
    samples=np.frombuffer(audio,dtype='<i2')
    assert .05 < len(samples)/16000 <= end-start+.08, (index,len(samples)/16000,end-start)
    assert np.max(np.abs(samples)) > 100,index
print('PASS',len(clips),'cues through',previous,'seconds')
