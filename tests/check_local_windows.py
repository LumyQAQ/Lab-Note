"""Check a temporary notebook only, via the packaged user's normal CMD entry."""
import base64
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.request import ProxyHandler, build_opener, Request
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'app'))
from platform_config import TZ
from datetime import datetime


def main():
    if sys.platform!='win32':
        raise SystemExit('请在 Windows 上运行这项自检。')
    assert datetime(2026,7,1,tzinfo=TZ).utcoffset().total_seconds()==8*3600
    http=build_opener(ProxyHandler({}))
    actual=0
    with tempfile.TemporaryDirectory(prefix='Lab Note check ') as tmp:
        data=Path(tmp)/'临时空白记录'
        command=['cmd.exe','/d','/c','Start-Lab-Note.cmd','--data-dir',str(data)]
        def run(*args):
            subprocess.run(command+list(args),cwd=ROOT,check=True,timeout=30,stdin=subprocess.DEVNULL)
        try:
            run('--no-open')
            info=json.loads((data/'server.json').read_text(encoding='ascii'))
            actual=info['port']
            run('--no-open')
            assert info==json.loads((data/'server.json').read_text(encoding='ascii'))
            base=f'http://127.0.0.1:{actual}'
            with http.open(base+'/api/state',timeout=8) as res:
                boot=json.load(res)
            assert Path(boot['data_dir'])==data.resolve() and not boot['state']['containers'] and not boot['state'].get('lab_records',[])
            assert not boot['state'].get('frozen_batches') and not boot['state'].get('cryo_storage', {}).get('devices')
            installed = (ROOT/'VERSION').read_text(encoding='ascii').strip()
            with http.open(base+'/api/version',timeout=8) as response:
                assert json.load(response)['version']==installed==boot['app_version']
            import re
            assert re.fullmatch(r'\d+\.\d+\.\d+-preview\.\d+', installed), installed
            cli=subprocess.check_output(command+['--version'],cwd=ROOT,encoding='utf-8')
            assert installed in cli, cli
            with http.open(base+'/api/storage-stats',timeout=8) as response:
                assert json.load(response)['total_events']==0
            with http.open(base+'/api/sharing',timeout=20) as res: sharing=json.load(res)
            assert not sharing['active'] and not sharing['auto_start']
            for route in ('/devices','/devices.js','/devices.css','/devices/qr.js','/sw.js','/cryo-storage.js', '/cryo-storage.css','/theme.js','/theme-dark.css','/cryo-print.js','/automation.js','/automation.css','/backup-import.js','/backup-import.css'):
                with http.open(base+route,timeout=8) as asset:
                    assert asset.status==200 and asset.read(32)
            # Exercise new commands on the isolated database through the embedded Python runtime.
            command_data=json.dumps({'action':'cryo_device_save','revision':boot['state']['revision'],
                                     'client_request_id':'windows-check-inventory',
                                     'payload':{'name':'Test storage','kind':'custom'}}).encode()
            for attempt in range(2):
                req=Request(base+'/api/command',data=command_data,headers={'Content-Type':'application/json','X-Lab-Token':boot['token']})
                with http.open(req,timeout=10) as res: updated=json.load(res)['state']
                assert len(updated['cryo_storage']['devices'])==1 and updated['revision']==boot['state']['revision']+1
            # Confirm free-text fields survive a real save with the bundled Windows runtime.
            lot_data={'name':'Inventory check','at':'2020-01-01','vials':1,'storage_stage':'unassigned',
                      'cell_kind':'Custom category','resistance_tags':['Test tag']}
            req=Request(base+'/api/command',data=json.dumps({'action':'cryo_stock_create','revision':updated['revision'],
                        'payload':lot_data}).encode(),headers={'Content-Type':'application/json','X-Lab-Token':boot['token']})
            with http.open(req,timeout=10) as res: lot=json.load(res)['state']['frozen_batches'][0]
            assert lot['cell_kind']==lot_data['cell_kind'] and lot['resistance_tags']==lot_data['resistance_tags']
            with http.open(base+'/api/word-templates',timeout=10) as res:
                catalogue=json.load(res)
            builtins=[t for t in catalogue['templates'] if t['builtin']]
            assert len(builtins)==3
            templates=ROOT/'app/templates'
            expected={'Transwell_初始实验记录模版_V1.0_六栏目.docx': 'b795ba90894786ffa98eea6b859cf356e3df4285ead993dc3988fb41df7cd9e2', '类器官培养与共培养_初始实验记录模版_V1.0_六栏目.docx': '435fcefe19514d5b240b126948715a52d5c7adcac7b7f39d2184a2449a0c0d9b', 'LabNote_标准实验记录模版_V1.0_六栏目.docx': '467b4475606db79ea4393236d53ebde465ab952ecfa87040f3c3275d20ac996c'}
            assert {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in templates.glob('*.docx')}==expected
            def post(route,body):
                req=Request(base+route,data=json.dumps(body).encode(),headers={'Content-Type':'application/json','X-Lab-Token':boot['token']})
                with http.open(req,timeout=15) as res:return json.load(res)
            automation = {'archive_enabled':False, 'archive_time':'08:35', 'update_check_enabled':False}
            assert post('/api/automation', automation)['settings']['archive_time'] == '08:35'
            with http.open(base+'/api/automation',timeout=8) as res:
                assert json.load(res)['settings'] == {**automation, 'timezone':'Asia/Shanghai'}
            with http.open(base+'/api/state',timeout=8) as res: current=json.load(res)['state']
            saved=post('/api/command',{'action':'lab_record_save','revision':current['revision'],
                      'payload':{'type':'flow','variant':'assay','title':'Template smoke check','record_date':'2020-01-01','status':'draft'}})['state']
            rec=saved['lab_records'][-1]
            for template in builtins:
                result=post('/api/lab/word',{'record_id':rec['id'],'version':rec['version'],
                           'record_updated_at':rec['updated_at'],'revision':saved['revision'],'template_id':template['id']})
                saved=result['state']
                with ZipFile(io.BytesIO(base64.b64decode(result['document']))) as document:
                    assert 'word/document.xml' in document.namelist()
            path=str(Path(tmp)/'Custom backup 测试')
            assert post('/api/backup-dir',{'path':path})['is_custom_backup_dir']
            req=Request(base+'/api/backup',data=b'{}',headers={'Content-Type':'application/json','X-Lab-Token':boot['token']})
            with http.open(req,timeout=10) as res:backup=json.load(res)
            with http.open(base+backup['url'],timeout=10) as res: blob=res.read()
            with ZipFile(io.BytesIO(blob)) as z:
                assert hashlib.sha256(z.read('culture.sqlite3')).hexdigest()==z.read('original-file.sha256').decode().split()[0]
            req=Request(base+'/api/backup-import/preview',data=blob,
                        headers={'Content-Type':'application/zip','X-Lab-Token':boot['token']})
            with http.open(req,timeout=15) as res: preview=json.load(res)
            assert preview['summary']['lab_records'] == 1
            restored=post('/api/backup-import/commit', {'import_id':preview['import_id'],
                          'revision':preview['current_revision'], 'confirm_replace':True})
            assert restored['imported'] and restored['state']['lab_records'][0]['id'] == rec['id']
            assert restored['recovery_backup']
            with http.open(base+'/api/automation',timeout=8) as res:
                assert json.load(res)['settings'] == {**automation, 'timezone':'Asia/Shanghai'}
        finally:
            if (data/'server.json').exists():run('--stop')
    print(f'自检通过：北京时间、临时库启动、端口 {actual}、重复启动、空白记录、模板导出、自动任务设置、备份校验与恢复和停止服务。')


if __name__=='__main__':
    main()
