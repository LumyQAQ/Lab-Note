#!/usr/bin/env python3
"""Stream command output, retain a full log, and annotate failures in CI."""
import argparse
from collections import deque
from concurrent.futures import ThreadPoolExecutor, as_completed
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time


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


def _run_module(test_file):
    started = time.monotonic()
    proc = subprocess.run(
        [sys.executable, '-B', '-m', 'unittest', 'discover', '-s', str(test_file.parent), '-p', test_file.name, '-q'],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding='utf-8', errors='replace',
    )
    elapsed = time.monotonic() - started
    return test_file, proc.returncode, elapsed, proc.stdout


def run_parallel_tests(tests_dir, workers, record):
    files = sorted(Path(tests_dir).glob('test_*.py'))
    if not files:
        record(f'No test_*.py files found under {tests_dir}\n')
        return 1
    started = time.monotonic()
    failures = []
    record(f'Running {len(files)} Python test modules with {workers} parallel workers...\n')
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(_run_module, item) for item in files]
        for fut in as_completed(futures):
            test_file, code, elapsed, output = fut.result()
            status = 'PASS' if code == 0 else f'FAIL (exit {code})'
            record(f'[{status}] {test_file.as_posix()} ({elapsed:.2f}s)\n')
            if code != 0:
                failures.append((test_file, code, output))
    total = time.monotonic() - started
    if failures:
        record(f'\n--- {len(failures)} test module(s) failed ({total:.2f}s total) ---\n')
        for test_file, code, output in sorted(failures, key=lambda x: x[0].as_posix()):
            record(f'\n=== {test_file.as_posix()} (exit {code}) ===\n')
            for line in output.splitlines(keepends=True):
                record(line)
        return 1
    record(f'All {len(files)} Python test modules passed in {total:.2f}s.\n')
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--log', type=Path, default=Path('python-preflight.log'))
    parser.add_argument('--parallel', type=int, default=1,
                        help='Run default tests/test_*.py modules in N parallel worker processes')
    parser.add_argument('--tests-dir', type=Path, default=Path('tests'),
                        help='Directory containing test_*.py modules when using --parallel')
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command
    if command[:1] == ['--']:
        command = command[1:]
    tail = deque(maxlen=70)
    args.log.parent.mkdir(parents=True, exist_ok=True)
    with args.log.open('w', encoding='utf-8') as log:
        def record(line):
            sys.stdout.write(line)
            sys.stdout.flush()
            log.write(line)
            log.flush()
            tail.append(line.rstrip('\r\n'))
        if not command and args.parallel > 1:
            result = run_parallel_tests(args.tests_dir, args.parallel, record)
        else:
            command = command or [sys.executable, '-B', '-m', 'unittest', 'discover', '-s', str(args.tests_dir), '-q']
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
