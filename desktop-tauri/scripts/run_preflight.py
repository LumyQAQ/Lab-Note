#!/usr/bin/env python3
"""Stream command output, retain a full log, and annotate failures in CI."""
import argparse
from collections import deque
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys


def resolve_command(command, *, windows=None, environment=None):
    """Resolve PATH explicitly; batch shims need cmd.exe, never Git Bash/WSL."""
    windows = os.name == 'nt' if windows is None else windows
    environment = os.environ if environment is None else environment
    executable = shutil.which(command[0])
    if executable is None:
        raise FileNotFoundError(f'Command not found on PATH: {command[0]}')
    resolved = [executable, *command[1:]]
    if windows and executable.lower().endswith(('.cmd', '.bat')):
        comspec = environment.get('COMSPEC') or environment.get('ComSpec') or 'cmd.exe'
        shell = shutil.which(comspec)
        if shell is None:
            raise FileNotFoundError(f'Windows command processor not found: {comspec}')
        # Pass a raw Windows command line. Passing the /c string as an element
        # of a Popen list adds CRT backslash quoting that cmd.exe does not parse.
        # /s strips exactly the enclosing quotes around the complete command.
        inner = subprocess.list2cmdline(resolved)
        return subprocess.list2cmdline([shell, '/d', '/s', '/c']) + ' "' + inner + '"'
    return resolved


def annotation_text(lines):
    detail = '\n'.join(lines)[-24000:]
    detail = re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]', '', detail)
    detail = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', '', detail)
    return detail.replace('%', '%25').replace('\r', '%0D').replace('\n', '%0A')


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
        def record(line):
            sys.stdout.write(line)
            sys.stdout.flush()
            log.write(line)
            log.flush()
            tail.append(line.rstrip('\r\n'))
        try:
            resolved = resolve_command(command)
            with subprocess.Popen(resolved, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                  text=True, encoding='utf-8', errors='replace', bufsize=1) as process:
                for line in process.stdout:
                    record(line)
                result = process.wait()
        except (OSError, ValueError) as error:
            record(f'Command launch failed: {type(error).__name__}: {error}\n')
            result = 127
    if result:
        print(f'::error title=Preflight command failed (exit {result})::{annotation_text(tail)}', flush=True)
    return result if result >= 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
