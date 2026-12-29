"""Data boundary, deletion, opt-in and clock-driven reporting."""
import json
import os
import sqlite3
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from contextlib import closing
import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

from usage_analytics import LocalUsage, ZONE, maintenance

class UsageLocalTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path=Path(temp.name)/'usage_analytics.sqlite3'
        self.now=datetime(2026,12,26,18,30,tzinfo=ZONE)
        self.u=LocalUsage(self.path, clock=lambda:self.now)
        self.addCleanup(self.u.close)

    def enable(self):
        return self.u.settings({'enabled':True,'weekly':True})['epoch']

    def event(self,epoch,**changes):
        evt=dict(kind='view',area='work',action='view',previous='home',ms=300)
        evt.update(changes)
        return self.u.enqueue({'epoch':epoch,'events':[evt]})

    def test_off_is_quiet_and_unsupported_values_rejected(self):
        self.assertFalse(self.u.status()['enabled'])
        self.assertEqual(self.u.summary(7)['saves'],0)
        self.assertFalse(self.path.exists())
        epoch=self.enable()
        for field,value in [('kind','save'),('kind','error'),('name','PRIVATE'),('action','PRIVATE'),
                            ('actor','codex'),('ms',True),('area',{}),('n',0),('previous','PRIVATE')]:
            with self.assertRaises(ValueError):self.event(epoch,**{field:value})
        self.event(epoch)
        self.assertEqual(self.u.summary(7)['views'],1)
        self.assertNotIn(b'PRIVATE',self.path.read_bytes())
        if _sys.platform != 'win32':
            self.assertEqual(self.path.stat().st_mode & 0o077,0)

    def test_pause_reenable_clear_and_old_tab(self):
        old=self.enable()
        self.event(old)
        paused=self.u.settings({'enabled':False,'weekly':False})
        self.assertFalse(paused['weekly'])
        self.assertEqual(self.u.summary(7)['views'],1)
        new=self.enable()
        self.assertNotEqual(new,old)
        self.assertEqual(self.event(old)['accepted'],0)
        self.event(new)
        self.assertEqual(self.u.summary(7)['views'],2)
        with self.assertRaises(ValueError):self.u.clear({})
        self.u.clear({'confirm':True})
        self.assertFalse(self.u.status()['enabled'])
        self.assertEqual(self.event(new)['accepted'],0)
        self.assertEqual(self.u.summary(7)['views'],0)
        self.assertEqual(self.u.reports()['reports'],[])

    def test_monday_catch_up_and_idempotency(self):
        e=self.enable()
        self.event(e)
        self.now=datetime(2026,12,28,8,59,tzinfo=ZONE)
        self.event(e)
        self.assertEqual(self.u.reports()['reports'],[])
        self.now+=timedelta(minutes=1)
        maintenance(self.path,self.now)
        first=self.u.reports()['reports']
        self.assertEqual(len(first),1)
        self.assertEqual(first[0]['start'],'2026-12-21')
        self.assertEqual(first[0]['end'],'2026-12-27')
        detail=self.u.reports(first[0]['start'])
        self.assertEqual(detail['report']['views'],1)
        self.assertIn('2026-12-27',detail['markdown'])
        maintenance(self.path,self.now+timedelta(minutes=5))
        self.assertEqual(first,self.u.reports()['reports'])
        self.now+=timedelta(days=16)
        self.assertEqual(len(self.u.reports()['reports']),3)
        self.u.clear({'confirm':True})
        self.assertEqual(self.u.reports()['reports'],[])

    def test_30_and_180_day_limits(self):
        e=self.enable();self.event(e);self.u.summary(7)
        self.now+=timedelta(days=29);self.assertEqual(self.u.summary(30)['views'],1)
        self.now+=timedelta(days=1);self.assertEqual(self.u.summary(30)['views'],0)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM raw').fetchone()[0],0)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM daily').fetchone()[0],1)
        self.now+=timedelta(days=151);self.u.summary(7)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM daily').fetchone()[0],0)
        self.assertNotIn('2026-12-21',json.dumps(self.u.reports()))

    def test_pausing_stops_reports_and_skips_paused_weeks(self):
        self.event(self.enable())
        self.u.settings({'enabled':False,'weekly':False})
        self.now+=timedelta(days=22)
        maintenance(self.path,self.now)
        self.assertEqual(self.u.reports()['reports'],[])
        self.enable()
        self.assertEqual(self.u.reports()['reports'],[])

    def test_corrupt_db_does_not_change_command(self):
        self.u.close()
        self.path.write_bytes(b'NO-DB')
        usage=LocalUsage(self.path)
        self.addCleanup(usage.close)
        self.assertFalse(usage.status()['available'])
        self.assertFalse(usage.status()['enabled'])
        self.assertEqual(self.path.read_bytes(),b'NO-DB')

    def test_mixed_batches_and_agent_actions_share_one_classifier(self):
        from usage_analytics import category
        self.enable()
        count={'action':'activity','payload':{'kind':'count','details':'NEVER-SAVE-THIS'}}
        group={'action':'well_group_save','payload':{}}
        self.assertEqual(category('batch_commit',{'items':[count,group]}),'quick')
        self.assertEqual(category('batch_commit',{'items':[group,count]}),'quick')
        for url,body,actor in [
                ('/api/v1/actions/batch-commit',{'items':[count,count]},'unknown'),
                ('/api/command',{'action':'batch_commit','payload':{'items':[count]}},'manual')]:
            self.u.reset_request()
            self.u.begin(url,body,actor)
            self.u.finish(True)
            self.u.finish(True)
        self.u.begin('/api/command',{'action':'rename','payload':{}},'manual')
        self.u.finish(False,http_status=409)
        s=self.u.summary(7)
        self.assertEqual((s['agent_saves'],s['manual_saves']),(1,1))
        self.assertEqual(s['error_types'][0]['kind'],'conflict')
        self.assertEqual(next(a for a in s['actions'] if a['action']=='count')['saves'],2)
        self.assertNotIn(b'NEVER-SAVE-THIS',self.path.read_bytes())

    def test_workspace_isolation_and_external_aliases(self):
        from usage_analytics import local_path
        root = self.path.parent / 'profile'
        target = local_path(root)
        self.assertEqual(target, root.resolve() / 'Usage' / 'usage_analytics.sqlite3')
        self.assertNotEqual(target, local_path(root.parent / 'other'))
        self.assertFalse(target.exists())
        outside = root.parent / 'outside'
        outside.mkdir()
        root.mkdir()
        try:
            target.parent.symlink_to(outside, target_is_directory=True)
        except OSError:
            self.skipTest('Symlink creation is unavailable on this system')
        with closing(LocalUsage(target)) as blocked:
            self.assertFalse(blocked.status()['available'])
            with self.assertRaises(OSError):
                blocked.settings(dict(enabled=True, weekly=True))
        self.assertEqual(list(outside.iterdir()), [])

    def test_routes_do_not_admit_identifiers(self):
        epoch=self.enable()
        for path in ('home','labs/ID-123','home/today/labs/work/animals','home//work'):
            with self.assertRaises(ValueError):
                self.event(epoch,kind='route',previous=path,ms=0)
        self.event(epoch,kind='route',previous='home/today',ms=0)
        self.assertEqual(self.u.summary(7)['paths'][0]['steps'],['home','today','work'])

    def test_database_and_sidecar_may_not_alias_another_file(self):
        outside = self.path.parent / 'other-file'
        outside.write_bytes(b'unchanged')
        for suffix in ('', '-journal', '-wal', '-shm'):
            with self.subTest(suffix=suffix):
                folder = self.path.parent / ('profile' + suffix)
                folder.mkdir()
                target = folder / self.path.name
                try:
                    os.link(outside, target.with_name(target.name + suffix))
                except OSError:
                    self.skipTest('Hard links unavailable on this filesystem')
                with closing(LocalUsage(target)) as guarded:
                    with self.assertRaises(OSError):
                        guarded.settings(dict(enabled=True, weekly=True))
                self.assertEqual(outside.read_bytes(), b'unchanged')

    def test_storage_stop_restart_preserves_reports_and_settings(self):
        epoch=self.enable(); self.event(epoch)
        self.u.close()
        self.now+=timedelta(days=3)
        with closing(LocalUsage(self.path,clock=lambda:self.now)) as after:
            self.assertEqual(after.status()['epoch'],epoch)
            self.assertTrue(after.status()['weekly'])
            self.assertEqual(after.reports('2026-12-21')['report']['views'],1)
            after.clear({'confirm':True})
        with closing(LocalUsage(self.path,clock=lambda:self.now)) as fresh:
            self.assertFalse(fresh.status()['enabled'])
            self.assertEqual(fresh.reports()['reports'],[])
            self.assertTrue(fresh.summary(30)['empty'])

    def test_anonymous_edits_and_by_action_comparison(self):
        epoch=self.enable()
        self.event(epoch,kind='edit',action='count',previous='volume',ms=0,n=3)
        with self.assertRaises(ValueError):
            self.event(epoch,kind='edit',previous='my-private-label',ms=0)
        for actor in ['manual','codex','agent','unknown']:
            self.u.begin('/api/command',{'action':'activity','payload':{'kind':'count'}},actor)
            self.u.finish(True)
        row=self.u.summary(7)['actions'][0]
        self.assertEqual(row['edit_types'],[{'label':'体积','count':3}])
        self.assertEqual((row['manual_saves'],row['agent_saves'],row['other_saves']),(1,2,1))
        self.now+=timedelta(days=3)
        report=self.u.reports('2026-12-21')['markdown']
        self.assertIn('跨板计数 | 1 | 2 | 1',report)
        self.assertNotIn('my-private-label',report)

    def test_late_commit_and_disabled_part_of_same_request(self):
        self.enable()
        self.u.begin('/api/command',{'action':'rename'},'codex')
        self.u.clear({'confirm':True});self.enable()
        self.u.finish(True)
        self.assertTrue(self.u.summary(7)['empty'])
        self.u.begin('/api/command',{'action':'rename'},'manual')
        self.u.reset_request()
        self.u.finish(True)
        self.assertTrue(self.u.summary(7)['empty'])
