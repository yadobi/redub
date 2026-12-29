"""Join rendered audio segments, refusing missing, short or silent segments."""
from pathlib import Path
import subprocess
import sys
import wave
import numpy as np

folder = Path(sys.argv[1])
duration = int(sys.argv[2])
parts = []
for start in range(0,duration,30):
    size = min(30,duration-start) * 16000
    data = subprocess.check_output(['ffmpeg','-loglevel','error','-i',str(folder/f'{start}.webm'),
                                    '-ac','1','-ar','16000','-f','s16le','-'])
    samples = np.frombuffer(data,dtype='<i2')
    if abs(len(samples)-size) > 16000*.35 or np.max(np.abs(samples)) < 100:
        raise ValueError(f'Check segment at {start}s: {len(samples)/16000}s')
    print(start,round(len(samples)/16000,2))
    parts.append(data[:size*2].ljust(size*2,b'\0'))
with wave.open(str(folder/'input.wav'),'wb') as wav:
    wav.setparams((1,2,16000,0,'NONE',''))
    wav.writeframes(b''.join(parts))
