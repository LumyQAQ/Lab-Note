"""Synthetic temporary notebooks only; no real network."""
import json
import os
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
from store import Store
from platform_config import TZ


def settings(**changes):
    return {**dict(archive_enabled=True, archive_time='22:00', update_check_enabled=True), **changes}


def at(value):
    return datetime.fromisoformat(value).replace(tzinfo=TZ)


class AutomationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = Store(self.tmp.name)

    def config(self):
        from automation import AutomationSettings
        return AutomationSettings(self.store.directory)

    def scheduler(self, checker):
        from automation import AutomationScheduler
        return AutomationScheduler(self.store, checker=checker)

    def used(self):
        self.store.mutate('create', {'name':'Synthetic', 'type':'T25'}, 0)

    def test_settings_persist_strictly_and_isolated(self):
        config = self.config()
        self.assertEqual(config.status(), {'settings':{**settings(), 'timezone':'Asia/Shanghai'}, 'last_update_check':None})
        config.save(settings(archive_enabled=False, archive_time='08:35'))
        self.assertEqual(self.config().status()['settings']['archive_time'], '08:35')
        invalid = [settings(archive_time=t) for t in ['8:35','24:00','12:60','22:00\n',123,None]]
        invalid += [settings(archive_enabled=1),settings(update_check_enabled='false'),{}, {**settings(),'timezone':'UTC'}]
        for value in invalid:
            with self.assertRaises(ValueError): config.save(value)
        self.assertFalse(self.config().status()['settings']['archive_enabled'])
        other = Store(Path(self.tmp.name) / 'other')
        from automation import AutomationSettings
        self.assertTrue(AutomationSettings(other.directory).status()['settings']['archive_enabled'])
        if os.name != 'nt':
            self.assertEqual((Path(self.tmp.name)/'automation_settings.json').stat().st_mode & 0o777, 0o600)

    def test_daily_minute_boundary_timezone_once_and_restart(self):
        self.used()
        self.config().save(settings(archive_time='21:35'))
        self.assertIsNone(self.store.daily(at('2026-06-05T21:34:59')))
        snap = self.store.daily(datetime(2026,6,5,13,35,tzinfo=timezone.utc))
        self.assertIsNotNone(snap)
        self.assertEqual(snap['at'], '2026-06-05T21:35:00+08:00')
        self.assertIsNone(Store(self.tmp.name).daily(at('2026-06-05T23:59')))
        Store(self.tmp.name).daily(at('2026-06-09T23:00'))
        self.assertEqual({s['date'] for s in self.store.snapshots()}, {'2026-06-05','2026-06-09'})

    def test_disabled_daily_does_not_disable_manual(self):
        self.used()
        self.config().save(settings(archive_enabled=False))
        self.assertIsNone(self.store.daily(at('2026-06-05T23:00')))
        self.assertIsNotNone(self.store.snapshot(at('2026-06-05T23:00')))
        self.assertEqual([s['source'] for s in self.store.snapshots()], ['manual'])

    def test_update_without_archive_and_offline_once_per_day_across_restart(self):
        calls = []
        def checker(**kwargs):
            calls.append(kwargs)
            raise OSError('offline fixture')
        self.used()
        self.config().save(settings(archive_enabled=False, archive_time='21:35'))
        scheduler = self.scheduler(checker)
        scheduler.tick(at('2026-06-05T21:34:59'))
        self.assertEqual(calls, [])
        scheduler.tick(at('2026-06-05T21:35'))
        self.scheduler(checker).tick(at('2026-06-05T23:50'))
        self.assertEqual(calls, [{'force':True}])
        self.assertEqual(self.config().status()['last_update_check']['status'], 'offline')
        self.assertEqual(self.store.snapshots(), [])
        self.scheduler(checker).tick(at('2026-06-09T23:50'))
        self.assertEqual(len(calls), 2)

    def test_archive_without_update(self):
        self.used()
        self.config().save(settings(update_check_enabled=False))
        def forbidden(**kwargs): self.fail('disabled background check ran')
        self.scheduler(forbidden).tick(at('2026-06-05T23:00'))
        self.assertEqual(len(self.store.snapshots()), 1)
        self.assertIsNone(self.config().status()['last_update_check'])

    def test_backup_retry_does_not_duplicate_snapshot_or_check(self):
        self.used()
        calls = []
        def checker(**kwargs):
            calls.append(kwargs)
            return {'status':'ok','has_update':True,'checked_at':'2026-06-05T14:00:00Z'}
        scheduler = self.scheduler(checker)
        with self.assertLogs('automation', level='ERROR'), patch.object(self.store, 'backup', side_effect=OSError('disk fixture')):
            scheduler.tick(at('2026-06-05T22:00'))
            scheduler.tick(at('2026-06-05T22:01'))
        scheduler.tick(at('2026-06-05T22:02'))
        self.assertEqual(len(self.store.snapshots()), 1)
        with self.store.connect() as conn:
            self.assertEqual(conn.execute('SELECT count(*) FROM snapshot_backups').fetchone()[0], 1)
        self.assertEqual(len(calls), 1)
        self.assertTrue(self.config().status()['last_update_check']['has_update'])

    def test_check_runs_after_backup_without_store_or_template_lock(self):
        import word_templates
        self.used()
        checked = []
        def checker(**kwargs):
            def read():
                with self.store.lock, word_templates._registry_lock:
                    with self.store.connect() as conn:
                        checked.append(conn.execute('SELECT count(*) FROM snapshot_backups').fetchone()[0])
            worker = threading.Thread(target=read, daemon=True)
            worker.start(); worker.join(2)
            self.assertFalse(worker.is_alive(), 'network held a data/template lock')
            return {'status':'ok','has_update':False}
        self.scheduler(checker).tick(at('2026-06-05T22:00'))
        self.assertEqual(checked, [1])

    def test_blank_notebook_checks_without_archive_and_concurrent_ticks(self):
        from concurrent.futures import ThreadPoolExecutor
        calls = []
        scheduler = self.scheduler(lambda **kwargs: calls.append(kwargs) or {'status':'ok'})
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(scheduler.tick, [at('2026-06-05T22:00')]*4))
        self.assertEqual(self.store.snapshots(), [])
        self.assertEqual(calls, [{'force':True}])

    def test_recovery_and_corrupt_settings_fail_closed(self):
        calls=[]
        scheduler=self.scheduler(lambda **kwargs: calls.append(kwargs) or {'status':'ok'})
        self.store._import_unavailable=True
        scheduler.tick(at('2026-06-05T22:00'))
        self.store._import_unavailable=False
        (self.store.directory/'automation_settings.json').write_text('{broken')
        with self.assertLogs('automation', level='ERROR'):
            scheduler.tick(at('2026-06-05T22:00'))
        self.assertEqual(calls, [])
        self.assertEqual(self.store.snapshots(), [])

    def test_midnight_and_live_schedule_changes(self):
        calls=[]
        self.used()
        self.config().save(settings(archive_time='23:59',update_check_enabled=False))
        self.store.daily(at('2026-06-05T23:58:59'))
        self.assertEqual(self.store.snapshots(), [])
        self.store.daily(at('2026-06-05T23:59'))
        self.config().save(settings(archive_time='00:00'))
        scheduler=self.scheduler(lambda **kwargs: calls.append(kwargs) or {'status':'ok'})
        scheduler.tick(at('2026-06-06T00:00'))
        self.assertEqual({s['date'] for s in self.store.snapshots()}, {'2026-06-05','2026-06-06'})
        self.assertEqual(len(calls),1)
        self.config().save(settings(archive_enabled=False,update_check_enabled=False,archive_time='00:00'))
        scheduler.tick(at('2026-06-07T00:00'))
        self.assertEqual(len(calls),1)
        self.assertEqual(len(self.store.snapshots()),2)

    def test_failed_atomic_write_preserves_previous_settings(self):
        import automation
        self.config().save(settings(archive_time='08:35'))
        with patch.object(automation.os, 'replace', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                self.config().save(settings(archive_enabled=False))
        self.assertEqual(self.config().status()['settings']['archive_time'],'08:35')
        self.assertTrue(self.config().status()['settings']['archive_enabled'])
        self.assertEqual(list(self.store.directory.glob('.automation_settings.json-*')),[])

    def test_state_write_failure_never_starts_network(self):
        import automation
        calls=[]
        self.config().save(settings(archive_enabled=False))
        scheduler=self.scheduler(lambda **kwargs: calls.append(kwargs) or {'status':'ok'})
        with self.assertLogs('automation', level='ERROR'), patch.object(automation.os,'replace',side_effect=OSError('full')):
            scheduler.tick(at('2026-06-05T22:00'))
        self.assertEqual(calls,[])
        self.assertIsNone(self.config().status()['last_update_check'])

    def test_daily_cli_respects_saved_archive_opt_out_and_time(self):
        import subprocess
        self.used()
        command=[sys.executable,str(Path(__file__).resolve().parents[1]/'app'/'server.py'),
                 '--data-dir',str(self.store.directory),'--daily']
        self.config().save(settings(archive_enabled=False,archive_time='00:00'))
        result=subprocess.run(command,capture_output=True,text=True,check=True,timeout=10)
        self.assertFalse(json.loads(result.stdout)['created'])
        self.config().save(settings(archive_time='00:00'))
        result=subprocess.run(command,capture_output=True,text=True,check=True,timeout=10)
        self.assertTrue(json.loads(result.stdout)['created'])
        self.assertEqual(len(self.store.snapshots()),1)
        self.assertIsNone(self.config().status()['last_update_check'])

    def test_stop_returns_promptly_while_fetch_blocked_and_discards_late_result(self):
        from automation import AutomationScheduler
        entered,release,stopped=threading.Event(),threading.Event(),threading.Event()
        def checker(**kwargs):
            entered.set()
            release.wait(5)
            return {'status':'ok','has_update':True}
        scheduler=AutomationScheduler(self.store,checker=checker,clock=lambda: at('2026-06-05T22:00'))
        scheduler.start()
        self.assertTrue(entered.wait(2))
        def stop():
            scheduler.stop()
            stopped.set()
        stopper=threading.Thread(target=stop,daemon=True)
        stopper.start()
        try:
            self.assertTrue(stopped.wait(0.75),'shutdown waited for a blocked network request')
            self.assertIsNone(self.config().status()['last_update_check'])
        finally:
            release.set()
            stopper.join(2)
            scheduler.thread.join(2)
        self.assertFalse(scheduler.thread.is_alive())
        self.assertIsNone(self.config().status()['last_update_check'])

    def test_disable_after_daily_attempt_claim_prevents_network(self):
        calls=[]
        scheduler=self.scheduler(lambda **kwargs: calls.append(kwargs) or {'status':'ok'})
        begin=scheduler.config.begin_check
        def disable(day):
            claimed=begin(day)
            self.config().save(settings(update_check_enabled=False))
            return claimed
        with patch.object(scheduler.config,'begin_check',side_effect=disable):
            scheduler.tick(at('2026-06-05T22:00'))
        self.assertEqual(calls,[])
        self.assertIsNone(self.config().status()['last_update_check'])

    def test_stop_wakes_scheduler_without_another_check(self):
        scheduler = self.scheduler(lambda **kwargs: self.fail('disabled check ran'))
        self.config().save(settings(archive_enabled=False,update_check_enabled=False))
        scheduler.start(); scheduler.stop()
        self.assertFalse(scheduler.thread.is_alive())

    def test_corrupt_state_cache_recovers_without_blocking_status(self):
        (self.store.directory / 'automation_state.json').write_text('{corrupt')
        with self.assertLogs('automation', level='WARNING'):
            status = self.config().status()
        self.assertIsNone(status['last_update_check'])
        self.assertEqual(status['settings']['archive_time'], '22:00')

    def test_repeated_archive_failures_back_off_after_second_attempt_and_reset(self):
        self.used()
        self.config().save(settings(update_check_enabled=False))
        scheduler = self.scheduler(lambda **kwargs: {'status': 'ok'})
        with patch.object(self.store, 'backup', side_effect=OSError('disk offline')) as mocked_backup:
            with self.assertLogs('automation', level='WARNING'):
                scheduler.tick(at('2026-06-05T22:00'))
                scheduler.tick(at('2026-06-05T22:01'))
                scheduler.tick(at('2026-06-05T22:02'))  # 3rd failure triggers 120s backoff
                scheduler.tick(at('2026-06-05T22:03'))  # skipped during backoff window
            self.assertEqual(mocked_backup.call_count, 3)
        # After backoff expires (22:05 > 22:02 + 2m) and disk returns, archive succeeds and resets backoff.
        scheduler.tick(at('2026-06-05T22:05'))
        self.assertEqual(len(self.store.snapshots()), 1)
        self.assertEqual(scheduler._archive_failures, 0)


class AutomationHTTPTests(unittest.TestCase):
    def setUp(self):
        import server
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.server=server.make_server(self.tmp.name, 0)
        self.addCleanup(self.server.server_close)
        self.worker=threading.Thread(target=self.server.serve_forever, daemon=True)
        self.worker.start()
        self.addCleanup(self.server.shutdown)

    def request(self, method, path, data=None, token=None, headers=None):
        connection=HTTPConnection('127.0.0.1',self.server.server_port,timeout=3)
        h={'Content-Type':'application/json', **(headers or {})}
        if token: h['X-Lab-Token']=token
        connection.request(method,path,None if data is None else json.dumps(data),h)
        response=connection.getresponse()
        body=json.loads(response.read()); status=response.status
        connection.close()
        return status,body

    def test_boot_cached_status_auth_validation_and_recovery(self):
        status,body=self.request('GET','/api/automation')
        self.assertEqual(status,200)
        self.assertEqual(body['settings']['timezone'],'Asia/Shanghai')
        self.assertEqual(self.request('GET','/api/state')[1]['automation'],body)
        self.assertEqual(self.request('POST','/api/automation',settings())[0],403)
        token=self.server.api_token
        self.assertEqual(self.request('POST','/api/automation',settings(archive_time='08:35'),token)[0],200)
        self.assertEqual(self.request('POST','/api/automation',settings(archive_enabled=1),token)[0],400)
        self.assertEqual(self.request('GET','/api/automation')[1]['settings']['archive_time'],'08:35')
        self.server.store._import_unavailable=True
        self.assertEqual(self.request('POST','/api/automation',settings(),token)[0],503)
        self.server.store._import_unavailable=False
        self.assertEqual(self.request('GET','/api/automation')[1]['settings']['archive_time'],'08:35')

    def test_settings_wait_for_data_lock_and_recheck_recovery(self):
        done=threading.Event()
        response=[]
        def save():
            response.append(self.request('POST','/api/automation',settings(archive_enabled=False),self.server.api_token))
            done.set()
        with self.server.store.lock:
            worker=threading.Thread(target=save,daemon=True)
            worker.start()
            self.assertFalse(done.wait(0.1))
            self.server.store._import_unavailable=True
        worker.join(3)
        self.assertEqual(response[0][0],503)
        self.server.store._import_unavailable=False
        self.assertTrue(self.request('GET','/api/automation')[1]['settings']['archive_enabled'])

    def test_status_poll_never_fetches_and_server_close_stops_scheduler(self):
        with patch('update_check.check_for_updates',side_effect=AssertionError('status fetched network')):
            for _ in range(3):
                self.assertEqual(self.request('GET','/api/automation')[0],200)
        self.server.store.automation.save(settings(archive_enabled=False,update_check_enabled=False))
        self.server.automation_scheduler.start()
        self.server.server_close()
        self.assertFalse(self.server.automation_scheduler.thread.is_alive())

    def test_disabled_startup_check_has_no_network_but_manual_still_works(self):
        self.server.store.automation.save(settings(update_check_enabled=False))
        calls=[]
        def checker(**kwargs):
            calls.append(kwargs)
            return {'status':'ok','has_update':True,'latest_version':'99.0.0'}
        with patch('update_check.check_for_updates',side_effect=checker):
            status,body=self.request('GET','/api/update-check?automatic=1')
            self.assertEqual(status,200)
            self.assertEqual(body['status'],'disabled')
            self.assertEqual(calls,[])
            self.assertEqual(self.request('GET','/api/update-check?force=1')[1]['latest_version'],'99.0.0')
            self.assertEqual(calls,[{'force':True}])

    def test_mobile_cannot_read_or_write_automation(self):
        import server
        self.server.origin=f'https://127.0.0.1:{self.server.server_port}'
        with patch.object(server,'MobileListener',type(self.server)):
            self.assertEqual(self.request('GET','/api/automation')[0],403)
            self.assertEqual(self.request('POST','/api/automation',settings(),self.server.api_token,
                {'Origin':self.server.origin})[0],403)


if __name__=='__main__': unittest.main()
