#!/usr/bin/env python3
"""Stream preflight output, retain a full log, annotate its failure tail in CI."""
import argparse
from collections import deque
from pathlib import Path
import subprocess
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--log', type=Path, default=Path('python-preflight.log'))
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command
    if command[:1] == ['--']:
        command = command[1:]
    command = command or [sys.executable, '-B', '-m', 'unittest', 'discover', '-s', 'tests', '-q']
    tail = deque(maxlen=70)
    args.log.parent.mkdir(parents=True, exist_ok=True)
    with args.log.open('w', encoding='utf-8') as log:
        with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              text=True, encoding='utf-8', errors='replace', bufsize=1) as process:
            for line in process.stdout:
                sys.stdout.write(line)
                sys.stdout.flush()
                log.write(line)
                log.flush()
                tail.append(line.rstrip('\r\n'))
            result = process.wait()
    if result:
        detail = '\n'.join(tail)[-24000:]
        detail = detail.replace('%', '%25').replace('\r', '%0D').replace('\n', '%0A')
        print(f'::error title=Python preflight failed (exit {result})::{detail}', flush=True)
    return result if result >= 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
