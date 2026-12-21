#!/usr/bin/env python3
"""Build Stave's grand-piano sample set from the Salamander Grand Piano V3 SFZ.

Usage:
    python3 tools/build-piano-samples.py <path-to-SalamanderGrandPiano-clone> <output-dir>

    e.g.  git clone --filter=blob:none --no-checkout \\
              https://github.com/sfzinstruments/SalamanderGrandPiano sgp
          python3 tools/build-piano-samples.py sgp web/audio/piano

The clone may be a normal checkout or a blobless/no-checkout clone: files are
read from the working tree when present, otherwise from HEAD via git.

Requires: Python 3.9+, numpy, scipy, soundfile (libsndfile >= 1.1 for FLAC levels).

What it does (see web/audio/piano/README.md for the reasoning):
  * Parses the SFZ (notes.txt / region.txt / vel_NN.txt / tune_nat.txt /
    hammer.txt) for the sampled pitches, velocity ranges and release samples.
  * Keeps 8 of the 16 velocity layers (v2, v4, ... v16) and re-partitions
    MIDI velocity 1..127 across them from the SFZ ranges.
  * Per file: finds the hammer attack, keeps PREROLL_S before it (1 ms
    raised-cosine fade-in over pre-attack noise only), trims the tail to a
    register-dependent length with a raised-cosine fade that ends at exactly 0.
  * Lowers the (badly sharp) C8 samples by 50 cents with a polyphase resampler.
  * Applies ONE global gain to every file (sustain + release) so the loudest
    file peaks at TARGET_PEAK_DBFS; layers keep their natural relative level.
  * Quantises to 16-bit with seeded TPDF dither (deterministic) and writes
    48 kHz stereo FLAC plus manifest.json.
"""

import json
import math
import os
import re
import subprocess
import sys
import zlib

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

SR = 48000
CHOSEN_LAYERS = [2, 4, 6, 8, 10, 12, 14, 16]  # SFZ vel_NN groups kept
PREROLL_S = 0.002          # audio kept before the detected attack onset
FADE_IN_S = 0.001          # raised-cosine fade-in at the very start (pre-attack noise only)
TARGET_PEAK_DBFS = -1.0    # loudest file after the global gain
FADE_FRACTION = 0.35       # tail fade = this fraction of the kept length ...
MIN_FADE_S = 1.0           # ... but at least this long
SHORT_SOURCE_FADE_S = 0.5  # fade used when the source is shorter than the target
REL_FADE_OUT_S = 0.08      # release-noise end fade (sources stop at about -45 dB re their peak)
REL_ONSET_DB = -45.0       # release noises: leading silence ends where the level first
                           # comes within this many dB of the file's loudest 1 ms
# Pitch corrections (MIDI pitch_keycenter -> resampling ratio up/down; output is
# up/down times longer, i.e. 1200*log2(up/down) cents lower).  The C8 samples
# (keys 107-108) measure +86..+100 cents above equal temperament, far outside the
# recording's own stretch (D#7 +20, F#7 +27, A7 +38 cents).  35/34 lowers them by
# 50.2 cents to about +40..+50 cents, continuing the natural stretch curve.
PITCH_FIX = {108: (35, 34)}
# Kept length (seconds from file start) by MIDI note; geometric interpolation
# between anchors.  Tuned against the RMS envelopes (README: "Tails").
TAIL_ANCHORS = [(21, 18.0), (33, 16.5), (45, 13.5), (57, 10.5),
                (69, 8.5), (84, 6.0), (96, 5.0), (108, 4.0)]
NOTE_PC = {'C': 0, 'C#': 1, 'D': 2, 'D#': 3, 'E': 4, 'F': 5, 'F#': 6,
           'G': 7, 'G#': 8, 'A': 9, 'A#': 10, 'B': 11}


# --------------------------------------------------------------------------
# Source access
# --------------------------------------------------------------------------
class Source:
    def __init__(self, root):
        self.root = os.path.abspath(root)
        self._tree = None

    def read(self, rel):
        p = os.path.join(self.root, rel)
        if os.path.isfile(p):
            with open(p, 'rb') as f:
                return f.read()
        return subprocess.run(['git', '-C', self.root, 'show', 'HEAD:' + rel],
                              check=True, capture_output=True).stdout

    def text(self, rel):
        return self.read(rel).decode('utf-8', 'replace')

    def audio(self, rel):
        import io
        data, sr = sf.read(io.BytesIO(self.read(rel)), dtype='float64', always_2d=True)
        if sr != SR:
            raise SystemExit(f'{rel}: expected {SR} Hz, got {sr}')
        if data.shape[1] != 2:
            raise SystemExit(f'{rel}: expected stereo, got {data.shape[1]} ch')
        return data


def parse_defines(text):
    return dict(re.findall(r'#define\s+(\$\w+)\s+(\S+)', text))


def parse_sfz(src):
    sfz = src.text('Salamander Grand Piano V3.sfz')
    if '#include "Data/tune_nat.txt"' not in sfz or '#include "Data/notes.txt"' not in sfz:
        raise SystemExit('unexpected SFZ structure')

    # velocity layers: notes.txt lines "<group> #include "Data/vel_NN.txt" lovel=a hivel=b ..."
    layers = {}
    for inc, lo, hi in re.findall(
            r'#include\s+"Data/(vel_\d+)\.txt"\s+lovel=(\d+)\s+hivel=(\d+)', src.text('Data/notes.txt')):
        d = parse_defines(src.text(f'Data/{inc}.txt'))
        v = int(d['$VEL'].lstrip('v'))
        layers[v] = {'lo': int(lo), 'hi': int(hi), 'offsets': d}
    if sorted(layers) != list(range(1, 17)):
        raise SystemExit(f'expected 16 velocity layers, got {sorted(layers)}')

    # sampled notes: region.txt
    regions = []
    for m in re.finditer(r'<region>[^\n]*?region_label=(\d+)[^\n]*?lokey=(\d+)\s+hikey=(\d+)\s+'
                         r'pitch_keycenter=(\d+)\s+sample=([A-G]#?)(\d)\$VEL\.\$EXT',
                         src.text('Data/region.txt')):
        label, lo, hi, kc, name, octv = m.groups()
        midi = 12 * (int(octv) + 1) + NOTE_PC[name]
        if midi != int(kc):
            raise SystemExit(f'note name {name}{octv} -> {midi} != pitch_keycenter {kc}')
        regions.append({'label': int(label), 'lokey': int(lo), 'hikey': int(hi),
                        'midi': midi, 'name': f'{name}{octv}'})
    if len(regions) != 30:
        raise SystemExit(f'expected 30 regions, got {len(regions)}')

    tune_nat = parse_defines(src.text('Data/tune_nat.txt'))
    tune_ret = parse_defines(src.text('Data/tune_ret.txt'))
    if any(float(v) != 0 for v in tune_nat.values()):
        raise SystemExit('tune_nat.txt is not all zero; natural tuning would need resampling')

    hammer = src.text('Data/hammer.txt')
    rel_vol = float(re.search(r'group_label=rel\s+amp_veltrack=(\S+)\s+volume=(\S+)\s+rt_decay=(\S+)',
                              hammer).group(2))
    rel_map = {int(k): f'rel{n}' for k, n in re.findall(r'key=(\d+)\s+sample=rel(\d+)\.\$EXT', hammer)}
    if sorted(rel_map) != list(range(21, 109)):
        raise SystemExit('release map does not cover 21..108')

    return {'layers': layers, 'regions': regions, 'rel_volume_db': rel_vol,
            'rel_map': rel_map, 'tune_ret': tune_ret}


# --------------------------------------------------------------------------
# DSP
# --------------------------------------------------------------------------
def frame_db(x, win=48, hop=12):
    """Short-time power (dB re full scale) of the channel-averaged signal."""
    p = (x * x).mean(axis=1)
    c = np.concatenate([[0.0], np.cumsum(p)])
    n = max(0, (len(p) - win) // hop + 1)
    starts = np.arange(n) * hop
    e = (c[starts + win] - c[starts]) / win
    return 10 * np.log10(e + 1e-20), hop


def detect_onset(x, search_s=0.3):
    """Sample index where the attack starts.

    1. Main attack t_a: first 1 ms frame within 20 dB of the loudest frame in
       the first `search_s` seconds.
    2. Noise floor: median frame level between 2 ms and t_a - 3 ms.
    3. Walk back from t_a while frames stay above max(floor + 6 dB, max - 40 dB):
       the attack's rising edge (hammer/string contact) is kept whole; isolated
       pre-attack noise further back is not.  Backtrack capped at 30 ms.
    """
    seg = x[:int(search_s * SR)]
    db, hop = frame_db(seg)
    mx = db.max()
    ta = int(np.argmax(db >= mx - 20))
    lo, hi = int(0.002 * SR / hop), ta - int(0.003 * SR / hop)
    floor = float(np.median(db[lo:hi])) if hi - lo >= 8 else -80.0
    thr = max(floor + 6.0, mx - 40.0)
    w = ta
    limit = max(0, ta - int(0.030 * SR / hop))
    while w - 1 >= limit and db[w - 1] >= thr:
        w -= 1
    return w * hop, ta * hop


def resampling_filter(up, down):
    """Linear-phase Kaiser low-pass for resample_poly: flat to 20 kHz (< 0.01 dB),
    >= 100 dB down from 24 kHz, 128 taps per polyphase branch."""
    from scipy.signal import firwin
    nyq_up = SR * up / 2.0
    return firwin(2 * 64 * max(up, down) + 1, 22000.0 / nyq_up, window=('kaiser', 10.0))


def raised_cosine(n):
    """1 -> 0 over n samples, last sample exactly 0."""
    if n <= 1:
        return np.zeros(n)
    t = np.arange(n) / (n - 1)
    return 0.5 * (1.0 + np.cos(np.pi * t))


def target_length_s(midi):
    for (m0, l0), (m1, l1) in zip(TAIL_ANCHORS, TAIL_ANCHORS[1:]):
        if m0 <= midi <= m1:
            f = (midi - m0) / (m1 - m0)
            return l0 * (l1 / l0) ** f
    raise ValueError(midi)


def shape(x, kind, midi=None):
    """Trim + fade. Returns (float signal, envelope used for dither scaling, onset index in output)."""
    if kind == 'release':
        db, hop = frame_db(x)
        onset = int(np.argmax(db >= db.max() + REL_ONSET_DB)) * hop
    else:
        onset, _ = detect_onset(x)
    start = max(0, onset - int(round(PREROLL_S * SR)))
    y = x[start:]
    # drop trailing content that is below 1/4 LSB of 16-bit (pure silence)
    a = np.abs(y).max(axis=1)
    nz = np.nonzero(a > 2.0 ** -17)[0]
    src_len = int(nz[-1]) + 1 if len(nz) else len(y)
    if kind == 'sustain':
        want = int(round(target_length_s(midi) * SR))
        if src_len > want:
            n = want
            fade = max(int(FADE_FRACTION * n), int(MIN_FADE_S * SR))
        else:
            n = src_len
            fade = int(SHORT_SOURCE_FADE_S * SR)
    else:
        n = src_len
        fade = int(REL_FADE_OUT_S * SR)
    y = y[:n].copy()
    env = np.ones(n)
    env[n - fade:] = raised_cosine(fade)
    fin = int(FADE_IN_S * SR)
    env[:fin] *= 1.0 - raised_cosine(fin)  # 0 -> 1
    y *= env[:, None]
    return y, env, onset - start


def quantize(y, env, gain, seed_name):
    rng = np.random.default_rng(zlib.crc32(seed_name.encode()))
    tpdf = rng.random(y.shape) - rng.random(y.shape)       # triangular, +/-1 LSB
    tpdf *= env[:, None]                                    # no dither where the signal is faded to 0
    q = np.round(y * gain * 32768.0 + tpdf)
    if q.max() > 32767 or q.min() < -32768:
        raise SystemExit(f'{seed_name}: would clip')
    q = q.astype(np.int16)
    q[0] = 0
    q[-1] = 0
    return q


def format_manifest(man):
    """Readable, diff-friendly JSON: one line per note / layer."""
    c = lambda v: json.dumps(v, separators=(', ', ': '))
    parts = []
    for k, v in man.items():
        if isinstance(v, dict):
            body = ',\n'.join(f'    {c(kk)}: {c(vv)}' for kk, vv in v.items())
            parts.append(f'  {c(k)}: {{\n{body}\n  }}')
        elif isinstance(v, list) and v and isinstance(v[0], dict):
            body = ',\n'.join(f'    {c(x)}' for x in v)
            parts.append(f'  {c(k)}: [\n{body}\n  ]')
        else:
            parts.append(f'  {c(k)}: {c(v)}')
    text = '{\n' + ',\n'.join(parts) + '\n}\n'
    if json.loads(text) != man:
        raise SystemExit('manifest formatting error')
    return text


def url_name(note_name):
    return note_name.replace('#', 's')


# --------------------------------------------------------------------------
def main(argv):
    if len(argv) != 3:
        print(__doc__)
        return 2
    src, out = Source(argv[1]), os.path.abspath(argv[2])
    os.makedirs(out, exist_ok=True)
    meta = parse_sfz(src)
    regions, layers = meta['regions'], meta['layers']

    jobs = []  # (kind, midi, src_rel, out_name)
    for r in regions:
        for v in CHOSEN_LAYERS:
            jobs.append(('sustain', r['midi'], f"Samples/{r['name']}v{v}.flac",
                         f"{url_name(r['name'])}v{v}.flac"))
    for key in range(21, 109):
        jobs.append(('release', key, f"Samples/{meta['rel_map'][key]}.flac",
                     f"{meta['rel_map'][key]}.flac"))

    # pass 1: shape everything, find the global peak
    peak = 0.0
    def load(kind, midi, rel):
        x = src.audio(rel)
        if kind == 'sustain' and midi in PITCH_FIX:
            up, down = PITCH_FIX[midi]
            x = resample_poly(x, up, down, axis=0, window=resampling_filter(up, down))
        return x

    for kind, midi, rel, name in jobs:
        y, _, _ = shape(load(kind, midi, rel), kind, midi)
        peak = max(peak, float(np.abs(y).max()))
    gain_db = round(TARGET_PEAK_DBFS - 20 * math.log10(peak), 2)
    gain = 10 ** (gain_db / 20)
    print(f'source peak {20 * math.log10(peak):.2f} dBFS -> global gain {gain_db:+.2f} dB')

    # pass 2: write
    res = {}
    for kind, midi, rel, name in jobs:
        y, env, onset = shape(load(kind, midi, rel), kind, midi)
        q = quantize(y, env, gain, name)
        sf.write(os.path.join(out, name), q, SR, format='FLAC', subtype='PCM_16',
                 compression_level=1.0)
        res[name] = {'dur': round(len(q) / SR, 4), 'onset': round(onset / SR, 4),
                     'peak': round(float(np.abs(q.astype(np.int32)).max()) / 32768.0, 4)}
        print(f'{name:14s} {res[name]}')

    # velocity re-partition: each kept layer covers up to its own SFZ hivel
    man_layers, prev_hi = [], 0
    for v in CHOSEN_LAYERS:
        L = layers[v]
        man_layers.append({'source': f'v{v}', 'velLo': prev_hi + 1, 'velHi': L['hi'],
                           'velocity': int(math.floor((L['lo'] + L['hi']) / 2 + 0.5))})
        prev_hi = L['hi']
    if prev_hi != 127:
        raise SystemExit('velocity ranges do not reach 127')

    notes = sorted(r['midi'] for r in regions)
    by_midi = {r['midi']: r for r in regions}
    def files(m):
        return [f"{url_name(by_midi[m]['name'])}v{v}.flac" for v in CHOSEN_LAYERS]
    manifest = {
        'version': 1,
        'name': 'Salamander Grand Piano V3',
        'attribution': 'Salamander Grand Piano V3 by Alexander Holm, CC BY 3.0 '
                       '(https://creativecommons.org/licenses/by/3.0/)',
        'format': 'flac',
        'sampleRate': SR,
        'notes': notes,
        'layers': man_layers,
        'samples': {str(m): files(m) for m in notes},
        'durations': {str(m): [res[f]['dur'] for f in files(m)] for m in notes},
        'onsets': {str(m): [res[f]['onset'] for f in files(m)] for m in notes},
        'peaks': {str(m): [res[f]['peak'] for f in files(m)] for m in notes},
        'release': {str(k): f"{meta['rel_map'][k]}.flac" for k in range(21, 109)},
        'releaseGainDb': meta['rel_volume_db'],
        'tuning': 'natural',
        'globalGainDb': gain_db,
    }
    with open(os.path.join(out, 'manifest.json'), 'w') as f:
        f.write(format_manifest(manifest))
    total = sum(os.path.getsize(os.path.join(out, n)) for n in res)
    print(f'{len(res)} files, {total / 1e6:.1f} MB')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
