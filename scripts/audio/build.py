"""Cut the recordings into the files the game plays. Their sources are in CREDITS.md.

    python3 -I scripts/audio/build.py <raw-folder> [public/audio]

Needs numpy and ffmpeg. Missing recordings are downloaded into <raw-folder>,
except the two from Freesound, which asks scripts to stay away: download those by
hand from the pages in CREDITS.md and save them as shuttle.mp3 and canaveral.mp3.

affirmations.mp3 is not made here. It is the download from its page in CREDITS.md, through
    ffmpeg -i <download> -map 0:a -map_metadata 0 -c:a libmp3lame -q:a 2 public/audio/affirmations.mp3
"""
import json, os, re, subprocess, sys, urllib.parse
from concurrent.futures import ThreadPoolExecutor
import numpy as np

RAW, OUT = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else 'public/audio'
RATE = 48000
LOOP_MARGIN = 0.25
NASA = 'https://images-assets.nasa.gov/audio/'
ARTEMIS = 'KSC-20260401-AU-LMM01-0001-Artemis_II_Live_Launch_Coverage_'
FALCON = 'KSC-20250226-AU-ILW01-0002-SpaceX_CLPS_IM-2_Live_Launch_Coverage_PadMic-1_PadMic-2'
CREW = 'KSC-20261001-AU-LMM01-0001-SpaceX_Crew_13_Live_Launch_Coverage_%s_Landing-M26153'
SELFIE = 'JPL-20210625-M2020f-0001-Taking%20a%20Selfie%20on%20Mars%20UHD'
NPS = 'https://www.nps.gov/nps-audiovideo/legacy/mp3/'
VSCO = 'https://raw.githubusercontent.com/sgossner/VSCO-2-CE/master/'


def nasa(name): return f'{NASA}{name}/{name}~orig.wav'


# file name: (address, first second to keep, seconds to keep)
SOURCES = {
    'azimuth1.wav': (nasa(ARTEMIS + 'Azimuth_1'), 455, 50),
    'pad1.wav': (nasa(ARTEMIS + 'Pad_CS1'), 455, 50),
    'pad2.wav': (nasa(ARTEMIS + 'Pad_CS2'), 455, 50),
    'falcon.wav': (nasa(FALCON), 0, 260),
    # The booster coming back: three cracks, then its engine.
    'boom.wav': (nasa(CREW % 'NASA_Causeway_Gantry'), 248.2, 3),
    'landing.wav': (nasa(CREW % 'Pad_UCS3'), 246.5, 16),
    # Perseverance's arm turning on Mars: first a dry whir, then motors that sing.
    'arm.wav': (f'https://images-assets.nasa.gov/video/{SELFIE}/{SELFIE}~orig.mp4', 89, 20.2),
    'vent.mp3': (NPS + 'imr/avElement/yell-050101NorrisGeyserBasinPorcelainBasinOverlookingHurricaneVentBinaural0101.mp3', 0, 97),
    'growler.mp3': (NPS + 'imr/avElement/yell-NorrisBlackGrowler.mp3', 0, 31),
    'fumaroles.mp3': (NPS + 'imr/avElement/yell-NorrisPorcelainBasinFumarolesSmall.mp3', 0, 59),
    'cannon.mp3': (NPS + 'nri/avElement/nri-cannon.mp3', 0, 2),
    'thunder.mp3': (NPS + 'nri/avElement/nri-Thunder.mp3', 0, 46),
}


def run(*args, stdin=None):
    done = subprocess.run(args, input=stdin, capture_output=True)
    if done.returncode: raise SystemExit(f'{args[0]} failed: {done.stderr.decode()[-400:]}')
    return done.stdout


def fetch(name, url, start=None, seconds=None):
    path = os.path.join(RAW, name)
    if os.path.exists(path): return path
    os.makedirs(os.path.dirname(path), exist_ok=True)
    part = f'{path}.part.wav'
    cut = [] if start is None else ['-ss', str(start), '-t', str(seconds)]
    run('ffmpeg', '-v', 'error', '-y', *cut, '-i', url, '-c:a', 'pcm_f32le', part)
    os.replace(part, path)
    return path


def read(path, channel=None):
    """One channel as 48 kHz floats; the channels averaged when none is named."""
    pick = f'pan=mono|c0=c{channel}' if channel is not None else 'aformat=channel_layouts=mono'
    return np.frombuffer(run('ffmpeg', '-v', 'error', '-i', path, '-af', pick, '-ar', str(RATE), '-f', 'f32le', '-'), np.float32).astype(float)


def raw(name, start=0, seconds=None, channel=None):
    x = read(os.path.join(RAW, name), channel)
    return x[int(start * RATE):None if seconds is None else int((start + seconds) * RATE)]


def write(name, x, kbps):
    os.makedirs(OUT, exist_ok=True)
    run('ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(RATE), '-ac', '1', '-i', '-', '-map_metadata', '-1',
        '-fflags', '+bitexact', '-c:a', 'libopus', '-b:a', f'{kbps}k', os.path.join(OUT, name + '.ogg'), stdin=x.astype(np.float32).tobytes())


def write_loop(name, x, db, kbps):
    """Compression smears the first and last moments of a file, which clicks when
    it repeats. So the sound runs on past both ends, and the game (Mixer.loop)
    repeats only the part between."""
    x, n = level(x, db), int(LOOP_MARGIN * RATE)
    write(name, np.concatenate([x[-n:], x, x[:n]]), kbps)


def level(x, db):
    """Set the average loudness, and round off any peak that would clip."""
    x = x * 10 ** (db / 20) / (np.sqrt(np.mean(x ** 2)) + 1e-12)
    over = np.abs(x) > 0.8
    x[over] = np.sign(x[over]) * (0.8 + 0.19 * np.tanh((np.abs(x[over]) - 0.8) / 0.19))
    return x


def steady(x, window=2.0):
    """Take out the slow rise and fall, which would pulse when looped."""
    n = int(window * RATE)
    padded = np.pad(x ** 2, n // 2, mode='reflect')
    total = np.cumsum(np.insert(padded, 0, 0))
    mean = (total[n:] - total[:-n])[:len(x)] / n
    return x / np.sqrt(mean + 1e-12)


def loop(x, fade=1.5):
    """Fold the end over the start, so the last sample runs on into the first."""
    n = int(fade * RATE)
    t = np.linspace(0, np.pi / 2, n)
    body = x[:-n].copy()
    body[:n] = x[:n] * np.sin(t) + x[-n:] * np.cos(t)
    return body


def faster(x, by):
    return np.interp(np.arange(0, len(x) - 1, by), np.arange(len(x)), x)


def begin(x):
    """Recordings wait a moment before the hit; the game's hits must not."""
    return x[max(0, int(np.argmax(np.abs(x) > .1 * np.abs(x).max())) - int(.005 * RATE)):]


def mix(seconds, *parts):
    """parts: (sound, starts at, loudness of its peak)"""
    out = np.zeros(int(seconds * RATE))
    for x, at, peak in parts:
        x = begin(x)
        i = int(at * RATE); x = x[:len(out) - i]
        out[i:i + len(x)] += x / np.abs(x).max() * peak
    n = int(min(.3, seconds / 3) * RATE); out[-n:] *= np.linspace(1, 0, n)
    return out


def lowpass(x, hz):
    spectrum = np.fft.rfft(x)
    return np.fft.irfft(spectrum / np.sqrt(1 + (np.fft.rfftfreq(len(x), 1 / RATE) / hz) ** 4), len(x))


def highpass(x, hz):
    return x - lowpass(x, hz)


def fade_out(x, seconds):
    return x * np.exp(-np.arange(len(x)) / RATE / seconds)


def sounds():
    write_loop('engine-near-artemis', loop(steady(raw('azimuth1.wav', 10, 17))), -20, 128)
    write_loop('engine-near-shuttle', loop(steady(raw('shuttle.mp3', 50, 18))), -20, 128)
    write_loop('engine-body', loop(steady(raw('pad1.wav', 16, 13))), -20, 96)
    write_loop('engine-deep', loop(steady(raw('pad2.wav', 18, 17))), -20, 96)
    write_loop('engine-far', loop(steady(raw('canaveral.mp3', 20, 24))), -20, 96)
    write_loop('air-vent', loop(steady(raw('vent.mp3', 5, 20))), -22, 96)
    write_loop('air-fumaroles', loop(steady(raw('fumaroles.mp3', 5, 20))), -22, 96)
    write_loop('air-pad', loop(steady(raw('falcon.wav', 205, 20, channel=0))), -22, 96)
    write_loop('thruster', loop(steady(raw('growler.mp3', 2, 14))), -20, 96)
    roar = raw('landing.wav', channel=1)
    # Shaking comes in uneven beats, some ten a second, each a little different.
    beats = np.random.default_rng(7).uniform(.15, 1, int(len(roar) / RATE * 11) + 2)
    write_loop('buffet', loop(steady(lowpass(roar, 300)) * np.interp(np.arange(len(roar)) * 11 / RATE, np.arange(len(beats)), beats)), -17, 96)
    write('sonic-boom', mix(2.9, (raw('boom.wav', channel=1), 0, .9)), 128)
    hit = {n: read(fetch(f'vsco/{os.path.basename(p)}', VSCO + urllib.parse.quote(p))) for n, p in {
        'anvil': 'Percussion/Anvil_Hit1_v3_Sum.wav',
        'scrape': 'VSCO 1 Percussion/varMetal/Cymbals/susp/susp_FX_scrape_1.wav', 'gong': 'VSCO 1 Percussion/varMetal/Gong/gong_hit_f.wav'}.items()}
    cannon, thunder, steam = raw('cannon.mp3'), raw('thunder.mp3', 0, 12), raw('growler.mp3', 5, 3)
    write('staging-bolts', mix(3, (cannon, 0, .8), (faster(hit['anvil'], .6), 0.01, .35), (fade_out(steam, .5), .05, .3)), 96)
    write('staging-clamp', mix(3, (faster(hit['anvil'], .4), 0, .7), (faster(hit['anvil'], .55), .09, .4), (fade_out(steam, .8), .1, .45)), 96)
    write('staging-heavy', mix(5, (faster(cannon, .5), 0, .85), (faster(hit['gong'], .5), .02, .2), (fade_out(steam, .7), .1, .25)), 96)
    write('crash', mix(9, (faster(cannon, .6), 0, .6), (thunder, .05, .7), (faster(hit['anvil'], .3), .12, .25), (faster(hit['gong'], .4), .2, .2)), 96)
    write('break-1', mix(2, (faster(hit['anvil'], .5), 0, .55), (faster(cannon, .9), .01, .5), (faster(hit['scrape'], .6), .05, .2)), 96)
    write('break-2', mix(2, (faster(hit['gong'], .8), 0, .4), (faster(cannon, 1.2), .01, .55), (faster(hit['anvil'], .7), .07, .3)), 96)
    write('break-3', mix(2, (faster(cannon, .75), 0, .6), (faster(hit['anvil'], .35), .02, .4), (faster(hit['anvil'], .9), .16, .2)), 96)
    # Pieces landing: fewer and softer as they settle.
    chance = np.random.default_rng(5)
    falls = np.sort(3.5 * chance.random(22) ** 1.7)
    write('debris', mix(5, *((faster(hit['anvil'], chance.uniform(.45, 1.5)), t, .5 * np.exp(-t / 1.5) * chance.uniform(.3, 1)) for t in falls)), 96)
    write('touchdown', mix(2.5, (faster(cannon, .4), 0, .6), (faster(hit['anvil'], .35), .03, .22), (fade_out(steam, .4), .1, .1)), 96)
    write('hull-creak', mix(4, (faster(hit['scrape'], .35), 0, .6)), 96)
    arm = highpass(raw('arm.wav'), 200)
    write_loop('servo-fin', loop(steady(arm[int(1 * RATE):int(3.25 * RATE)], .2), .4), -22, 96)
    write_loop('servo-engine', loop(steady(faster(arm[int(16 * RATE):int(20 * RATE)], .6), .5), .8), -22, 96)
    interface(arm)


def interface(arm):
    """Buttons: dry and short, so that many in a row don't tire the ear."""
    tap = {n: read(fetch(f'vsco/{os.path.basename(p)}', VSCO + urllib.parse.quote(p))) for n, p in {
        'click': 'VSCO 1 Percussion/drums/snare/drum2/sfx_click.wav', 'claves': 'Percussion/Claves1_Hit_v1_rr1_Sum.wav',
        'rim': 'Percussion/Snare2-taps_v2_rr1_Sum.wav', 'rim2': 'Percussion/Snare2-taps_v2_rr2_Sum.wav',
        'drum': 'Percussion/Snare2-HitNS_v1_rr1_Sum.wav'}.items()}
    dry = lambda name, by=1, seconds=.02: fade_out(begin(faster(tap[name], by)), seconds)
    write('click-1', mix(.35, (dry('click'), 0, .5)), 96)
    write('click-2', mix(.35, (dry('claves', 1.5, .008), 0, .3), (dry('click', 1.3), 0, .3)), 96)
    write('click-3', mix(.35, (dry('rim', 1.2), 0, .4), (dry('click', 1.6), .004, .2)), 96)
    write('click-4', mix(.35, (dry('rim2', .9), 0, .4), (dry('claves', 2, .006), .002, .2)), 96)
    # Two contacts, as in a real switch: the second higher going on, lower going off.
    write('switch-on', mix(.4, (dry('click', .9), 0, .35), (dry('claves', 1.5, .012), .055, .4)), 96)
    write('switch-off', mix(.4, (dry('claves', 1.3, .012), 0, .35), (dry('click', .7), .055, .4)), 96)
    write('confirm', mix(.6, (dry('drum', .6, .05), 0, .5), (dry('click'), 0, .3), (dry('claves', 1.2, .02), .07, .35)), 96)
    write('denied', mix(.5, (dry('drum', .8, .03), 0, .45), (dry('drum', .7, .03), .1, .45)), 96)
    # A switch, then a motor settling at its new speed. The fin servo has gears to hear; a purer tone would slide like a whistle.
    t = np.arange(int(.315 * RATE)) / RATE
    settle = np.exp(-t / .0675)
    for name, by in (('time-faster', -.25), ('time-slower', .33)):
        at = (RATE + np.cumsum(.225 * (1 + by * settle)))
        motor = lowpass(np.interp(at, np.arange(len(arm)), arm), 1400) * np.minimum(1, t / .015) * np.minimum(1, (.315 - t) / .1875)
        write(name, mix(.375, (dry('click', .4), 0, .4), (motor, .015, .3)), 96)


# --- The orchestra ------------------------------------------------------------

def every(names): return names.split()


# name: (folder, file pattern, notes, seconds kept, held notes loop)
INSTRUMENTS = {
    'violins': ('Strings/Violin Section/susVib', 'VlnEns_susVib_{}_v1.wav', every('G2 B2 D3 F#3 A3 C4 E4 G4 B4 D5'), 5, True),
    'cellos': ('Strings/Cello Section/susvib', 'susvib_{}_v1_1.wav', every('C1 E1 G1 B1 D2 F2 A2 C3 E3 G3 B3'), 5, True),
    'spiccato': ('Strings/Cello Section/spic', 'spic_{}_v2_RR1.wav', every('C1 E1 G1 B1 D2 F2 A2 C3 E3 G3 B3 D4 F4'), 1.2, False),
    'bass': ('Strings/Solo Contrabass/SusVib', 'BKCtbss_SusVib_{}_v1_rr1.wav', every('F#0 A#0 D1 F#1 A1 C#2 E2'), 4, True),
    'horn': ('Brass/F Horn/sus', 'MOHorn_sus_{}.wav', every('G1_v2_1 A#1_v2_1 D2_v2_1 F2_v2_1 A2_v2_1 C3_v2_1 D4_v1_1 F4_v1_1'), 5, True),
    'flute': ('Woodwinds/Flute/susvib', 'LDFlute_susvib_{}_v1_1.wav', every('C3 E3 A3 C4 E4 A4 C5 E5 A5 C6'), 4, True),
    'clarinet': ('Woodwinds/Clarinet/susLong', 'DCClar_susLong_{}_v2_rr1_sum.wav', every('D2 F2 A#2 D3 F3 A#3 D4 F4 A#4 D5 F#5'), 4, True),
    'harp': ('Strings/Harp', 'KSHarp_{}_mf.wav', every('D2 A2 E3 B3 F4 C5 G5 D6'), 4, False),
    'piano': ('Keys/Upright Piano', 'Player_dyn2_rr1_{}.wav', every('002 004 006 008 010 012 014 016 018 020 022 024 026 028 030 032 034 036'), 5, False),
    'organ': ('Keys/Organ/Quiet', 'NT5_PedalQuiet_{}_rr1.wav', every('064 067 070 073 076 079 082 085 088 091 094'), 5, True),
    'timpani': ('Percussion/Timpani', 'Timpani{}_Hit_v3_rr1_Sum.wav', every('1 2 3 4 5'), 3, False),
}
STEP = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}


def named_midi(note):
    m = re.match(r'([A-G])(#?)(\d)(?:_|$)', note)
    return m and STEP[m[1]] + bool(m[2]) + 12 * (int(m[3]) + 1)


def heard_midi(x, lowest=24, highest=100):
    """The pitch actually in the recording (the YIN method), in MIDI note numbers."""
    # Short strokes are over before the usual stretch begins.
    s = x[int(.4 * RATE):int(1.0 * RATE)] if len(x) > 1.5 * RATE else x[int(.03 * RATE):int(.4 * RATE)]
    short, long = int(RATE / 440 * 2 ** ((69 - highest) / 12)), int(RATE / 440 * 2 ** ((69 - lowest) / 12))
    n = len(s) - long
    size = 2 ** int(np.ceil(np.log2(2 * len(s))))
    cross = np.fft.irfft(np.conj(np.fft.rfft(s[:n], size)) * np.fft.rfft(s, size))[:long]
    power = np.cumsum(np.insert(s ** 2, 0, 0))
    d = power[n] + (power[n:n + long] - power[:long]) - 2 * cross
    d = d * np.arange(long) / np.maximum(np.cumsum(d), 1e-12); d[:short] = 1
    dips = np.flatnonzero(d < max(.12, d[short:].min() * 1.5))
    lag = dips[0]
    while lag + 1 < long and d[lag + 1] < d[lag]: lag += 1
    a, b, c = d[lag - 1:lag + 2] if lag + 1 < long else (1, 0, 1)
    return 69 + 12 * np.log2(RATE / (lag + .5 * (a - c) / (a - 2 * b + c + 1e-12)) / 440)


def instrument(name):
    folder, pattern, notes, seconds, holds = INSTRUMENTS[name]
    with ThreadPoolExecutor(4) as pool:
        paths = list(pool.map(lambda n: fetch(f'vsco/{pattern.format(n)}', VSCO + urllib.parse.quote(f'{folder}/{pattern.format(n)}')), notes))
    clips = []
    for path in paths:
        x = read(path)
        begins = max(0, int(np.argmax(np.abs(x) > .05 * np.abs(x).max())) - int(.02 * RATE))
        clips.append(x[begins:begins + int(seconds * RATE)])
    heard = [heard_midi(x) for x in clips]
    named = [named_midi(n) for n in notes]
    if named[0] is not None:
        # The files' octave numbers follow more than one convention: trust the
        # letters, and take the octave most of the recordings agree on.
        octave = 12 * round(float(np.median([h - n for h, n in zip(heard, named)])) / 12)
        pitches = [h if abs(h - n - octave) < 1 else n + octave for h, n in zip(heard, named)]
    else:
        pitches = heard
    print(name, ' '.join(f'{n}={h:.2f}>{p:.2f}' for n, h, p in zip(notes, heard, pitches)))
    at, index, out = 0.0, [], []
    for x, pitch in zip(clips, pitches):
        x = level(x.copy(), -22)
        entry = {'midi': round(float(pitch), 2), 'at': round(at, 4)}
        if holds:
            fade, start = int(.8 * RATE), int(1.2 * RATE)
            end = min(len(x), int(seconds * RATE)) - int(.05 * RATE)
            t = np.linspace(0, np.pi / 2, fade)
            x[end - fade:end] = x[end - fade:end] * np.cos(t) + x[start - fade:start] * np.sin(t)
            entry['loop'] = [round(start / RATE, 4), round(end / RATE, 4)]
        else:
            n = int(.5 * RATE); x[-n:] *= np.linspace(1, 0, n)
        entry['seconds'] = round(len(x) / RATE, 4)
        index.append(entry); out += [x, np.zeros(int(.1 * RATE))]; at += (len(x) + int(.1 * RATE)) / RATE
    write('orchestra-' + name, np.concatenate(out), 80)
    return index


if __name__ == '__main__':
    with ThreadPoolExecutor(4) as pool: list(pool.map(lambda kv: fetch(kv[0], *kv[1]), SOURCES.items()))
    sounds()
    # A soft wooden tap. It has no pitch of its own, and nor has the snare, so each stands for one note.
    tap = mix(.3, (fade_out(begin(read(fetch('vsco/Claves1_Hit_v1_rr2_Sum.wav', VSCO + 'Percussion/Claves1_Hit_v1_rr2_Sum.wav'))), .03), 0, .5))
    write('orchestra-tick', lowpass(tap, 2500), 80)
    snare = begin(read(fetch('vsco/Snare2-HitSN_v5_rr1_Sum.wav', VSCO + 'Percussion/Snare2-HitSN_v5_rr1_Sum.wav')))[:int(.8 * RATE)]
    write('orchestra-snare', mix(.9, (fade_out(snare, .2), 0, .6)), 80)
    taps = {'tick': [{'midi': 76, 'at': 0, 'seconds': .3}], 'snare': [{'midi': 60, 'at': 0, 'seconds': .9}]}
    json.dump({n: instrument(n) for n in INSTRUMENTS} | taps, open(f'{OUT}/orchestra.json', 'w'))
