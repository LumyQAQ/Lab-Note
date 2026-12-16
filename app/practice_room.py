"""Self-contained tutorial document. No state, session tokens, variable paths or user content."""
import secrets
from pathlib import Path

STATIC = Path(__file__).resolve().parent / 'static'
BUNDLES = ('plate','work','records','stock','system')
ASSETS = frozenset('/practice' + suffix + '.' + ext
                   for suffix in ('', *('-'+name for name in BUNDLES)) for ext in ('js','css')) | {'/practice-coach.js'}
TOPICS = ('culture','work','batch','quick','files','records','cryo','drugs','prep',
          'animals','history','backup','shortcuts')


def practice_document():
    # Both sandbox and CSP apply even if the document is opened outside its parent.
    nonce = secrets.token_urlsafe(24)
    policy = ("sandbox allow-scripts; default-src 'none'; base-uri 'none'; form-action 'none'; "
              "frame-ancestors 'self'; connect-src 'none'; style-src 'unsafe-inline'; "
              f"script-src 'nonce-{nonce}'")
    styles = ['style.css','well-groups.css','theme-dark.css','theme-palettes.css','practice.css']
    scripts = ['selection.js','well-groups.js','relocation.js','cell-prep/engine.js','desk-language.js','practice-coach.js','practice.js']
    for name in BUNDLES:
        stem = 'practice-' + name
        # A missing bundle must never open the corresponding real module.
        if (STATIC / (stem+'.js')).is_file() and (STATIC / (stem+'.css')).is_file():
            scripts.append(stem+'.js')
            styles.append(stem+'.css')

    def source(name, tag):
        text = (STATIC / name).read_text(encoding='utf-8')
        if '</'+tag in text.lower():
            raise ValueError('练习资源内容无效')
        return f'<{tag} nonce="{nonce}">\n{text}\n</{tag}>'

    document = ('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
                '<meta name="viewport" content="width=device-width,initial-scale=1">'
                '<title>Lab Note · 练习模式</title>' +
                ''.join(source(name,'style') for name in styles) +
                '</head><body>' +
                ''.join(source(name,'script') for name in scripts) +
                '</body></html>')
    return document, policy
