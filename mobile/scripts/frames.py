#!/usr/bin/env python3
"""The motions people see most, with the time between their frames on an Android device.

    python3 mobile/scripts/frames.py [-s SERIAL] [-v] [ROUNDS]

Run it on the emulator before a phone build: signed in, upright at 1080x2520 with density 480, both sidebars closed, on a
conversation with to-dos, and the computer awake with little else to do. It taps the app's own buttons and leaves
everything as it was. A frame takes 17 ms; `late` counts gaps above 25 ms inside a motion. The time before a motion's
first frame and the last frame after it, which only tidies up, are listed apart, since neither is a stutter.
"""
import subprocess
import sys

args = sys.argv[1:]
serial = args.pop(args.index('-s') + 1) if '-s' in args else 'emulator-5554'
verbose = '-v' in args
rounds = next((int(a) for a in args if a.isdigit()), 3)

# Name, where to tap, and how long the motion may take in ms.
MOTIONS = [
    ('left sidebar opens', '108 240', 700), ('left sidebar closes', '972 240', 700),
    ('right sidebar opens', '827 240', 700), ('right sidebar closes', '827 240', 700),
    ('+ menu opens', '155 2295', 600), ('+ menu closes', '540 1000', 600),
    ('avatar menu opens', '972 240', 600), ('Settings open', '495 855', 900), ('Settings close', '987 240', 900),
    ('to-dos open', '960 1941', 700), ('to-dos close', '960 1540', 700),
]


def shell(command):
    return subprocess.run(['adb', '-s', serial, 'shell', command], capture_output=True, text=True).stdout


def frames(tap, ms):
    """Times in ms at which frames were due after a tap, the tap being 0, and how long each took."""
    out = shell(f'dumpsys gfxinfo io.aeven.app reset >/dev/null; cut -d" " -f1 /proc/uptime; input tap {tap}; sleep {ms / 1000 + .5}; dumpsys gfxinfo io.aeven.app framestats')
    begin, *lines = out.splitlines()
    rows, head, on = set(), None, False
    for line in lines:
        if line.startswith('---PROFILEDATA---'):
            on, head = not on, None
        elif on and head is None:
            head = line.split(',')
        elif on:
            row = dict(zip(head, line.split(',')))
            if row.get('Flags') == '0':
                rows.add((int(row['IntendedVsync']) / 1e6, int(row['FrameCompleted']) / 1e6))
    start = float(begin) * 1000
    return [(due - start, done - due) for due, done in sorted(rows)]


def measure(name, tap, ms):
    """First frame, frames, late ones, longest gap, and the wait before a frame that only tidies up; None without motion."""
    due = [at for at, _ in frames(tap, ms)]
    if len(due) < 2:
        return None
    gaps, tidy = [b - a for a, b in zip(due, due[1:])], 0
    while len(gaps) > 6 and max(gaps[-3:]) > 25:
        cut = max(i for i, gap in enumerate(gaps) if gap > 25)
        gaps, tidy = gaps[:cut], gaps[cut]
    return due[0], len(gaps) + 1, sum(gap > 25 for gap in gaps), max(gaps), tidy, ' '.join(f'{gap:.0f}' for gap in gaps)


runs = {name: [] for name, *_ in MOTIONS}
for _ in range(rounds):
    for motion in MOTIONS:
        runs[motion[0]].append(measure(*motion))
print(f'{"worst of " + str(rounds):22}{"first frame":>12}{"frames":>8}{"late":>6}{"longest gap":>13}{"tidied after":>14}')
for name, found in runs.items():
    if None in found:
        print(f'{name:22}  nothing moved in {found.count(None)} of {rounds}')
        continue
    first, count, late, longest, tidy = (max(run[k] for run in found) for k in range(5))
    print(f'{name:22}{first:>9.0f} ms{count:>8}{late:>6}{longest:>10.0f} ms{f"{tidy:.0f} ms" if tidy else "":>14}')
    if verbose:
        for run in found:
            print(f'{"":6}{run[0]:.0f} | {run[5]}')
