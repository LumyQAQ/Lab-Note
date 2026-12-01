"""Compatibility entry point for the hash-locked desktop resource assembler."""
from pathlib import Path
import runpy

if __name__ == '__main__':
    runpy.run_path(str(Path(__file__).with_name('scripts')/'prepare_backend.py'), run_name='__main__')
