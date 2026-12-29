"""Opt-in local counters. This module never opens or imports the experiment store."""
from contextlib import closing, contextmanager
from datetime import datetime, timedelta
from pathlib import Path
import json
import os
import queue
import secrets
import sqlite3
import stat
import threading
import time
from platform_config import TZ as ZONE
RAW_DAYS = 30
SUMMARY_DAYS = 180
KINDS = frozenset("view route active click flow preview back edit cancel abandon finish validation".split())
AREAS = frozenset("home work today labs animals freezes drugs history events backup faq other".split())
ACTIONS = frozenset(("view quick create work daily count layout recipes origin stock documents transfer "
                     "activity check wells lab_record animal freeze import export undo copy settings search select other").split())
ACTORS = frozenset("manual agent codex antigravity import system unknown".split())
V1 = {'batch-commit':'daily','culture-check':'check','cryo-store':'stock','cryo-withdraw':'stock',
      'record-save':'lab_record','record-export-word':'export','undo':'undo'}


def local_path(directory):
    return Path(directory).resolve() / "Usage" / "usage_analytics.sqlite3"


def _safe_path(path):
    # SQLite can open companion files as well as the main database. Reject
    # aliases, including Windows junctions, before following any of them.
    companions = [path.with_name(path.name + suffix) for suffix in ('-journal', '-wal', '-shm')]
    for candidate in (path.parent, path, *companions):
        try:
            info = candidate.lstat()
        except FileNotFoundError:
            continue
        if (stat.S_ISLNK(info.st_mode)
                or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
                or (candidate == path.parent and not stat.S_ISDIR(info.st_mode))
                or (candidate != path.parent and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1))):
            raise OSError('使用统计路径不可用')


def local_now():
    return datetime.now(ZONE)


def category(action, payload):
    # Neither arbitrary command names nor any payload values leave this function.
    if not isinstance(action,str) or not isinstance(payload,dict):
        return 'other'
    if action == 'activity':
        return 'count' if payload.get('kind') == 'count' else 'activity'
    if action == 'batch_commit':
        items=payload.get('items')
        if not isinstance(items,list) or not 1<=len(items)<=300:return 'daily'
        kinds=set()
        for item in items:
            if not isinstance(item,dict):return 'daily'
            part=item.get('payload')
            if item.get('action') in ('well_group_save','plate_contents'):kinds.add('layout')
            elif item.get('action')=='activity' and isinstance(part,dict) and part.get('kind')=='count':kinds.add('count')
            else:kinds.add('daily')
        if len(kinds)==1:return next(iter(kinds))
        return 'quick'
    if action in ('create','wells','check','undo','transfer','freeze'):return action
    if action in ('rename','member_status','status','clear'):return 'wells'
    if action == 'cryo_stock_import':return 'import'
    if action.startswith(('cryo_','frozen_')):return 'stock'
    if action.startswith(('lab_','plate_experiment','pbmc_')):return 'lab_record'
    if action.startswith('word_'):return 'export'
    if action.startswith('document_'):return 'documents'
    if action.startswith('recipe_'):return 'recipes'
    if action.startswith('provenance_'):return 'origin'
    if action.startswith('animal_'):return 'animal'
    if action.startswith('well_group') or action=='plate_contents':return 'layout'
    if action in ('relocate','replate'):return 'transfer'
    return 'other'


def validate(event):
    if not isinstance(event,dict) or set(event)-{'kind','area','action','ms','n','previous'}:
        raise ValueError('统计事件仅支持固定字段')
    kind,area,action=(event.get(k) for k in ('kind','area','action'))
    previous=event.get('previous','')
    ms=event.get('ms',0)
    n=event.get('n',1)
    if (not all(isinstance(k,str) for k in (kind,area,action,previous))
        or kind not in KINDS or area not in AREAS or action not in ACTIONS
        or (kind=='route' and (not 2<=len(previous.split('/'))<=4
                               or any(x not in AREAS for x in previous.split('/')) or ms))
        or (kind=='edit' and previous not in ('','volume','quantity','exponent','unit','time','choice','other'))
        or (kind not in ('route','edit') and previous and (previous not in AREAS or kind!='view'))
        or type(ms) is not int or not 0<=ms<=86400000 or type(n) is not int or not 1<=n<=1000):
        raise ValueError('统计事件类型或范围无效')
    return (kind,area,action,'manual',ms,n,previous)


@contextmanager
def _db(path, create=False):
    _safe_path(path)
    if create:
        path.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        try:
            fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
        except FileExistsError:
            pass
        else:
            os.close(fd)
    if path.is_symlink() or not path.is_file():
        raise OSError('使用统计路径不可用')
    with closing(sqlite3.connect(path.as_uri()+'?mode=rw',uri=True,timeout=5)) as con:
        con.row_factory=sqlite3.Row
        con.execute('PRAGMA secure_delete=ON')
        with con:
            con.execute('BEGIN IMMEDIATE')
            if create:
                con.execute('CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER, weekly INTEGER, epoch TEXT, next_monday TEXT)')
                con.execute('CREATE TABLE IF NOT EXISTS raw(day TEXT, kind TEXT, area TEXT, action TEXT, actor TEXT, ms INTEGER, n INTEGER, previous TEXT)')
                con.execute('CREATE INDEX IF NOT EXISTS raw_day ON raw(day)')
                con.execute('CREATE TABLE IF NOT EXISTS daily(day TEXT PRIMARY KEY, body TEXT)')
                con.execute('CREATE TABLE IF NOT EXISTS reports(start TEXT PRIMARY KEY, end TEXT, generated_at TEXT, body TEXT)')
                con.execute('INSERT OR IGNORE INTO preferences VALUES (1,0,0,?,NULL)',(secrets.token_hex(12),))
            yield con


def _config(con):
    row=con.execute('SELECT enabled,weekly,epoch,next_monday FROM preferences WHERE id=1').fetchone()
    if row is None:raise ValueError('统计设置不可用')
    return row


def _encode(data):
    return json.dumps(data,ensure_ascii=False,separators=(',',':'),allow_nan=False)


def _summary(con,start,end):
    from usage_reports import summarize
    a,b=start.isoformat(),end.isoformat()
    days={row[0]:json.loads(row[1]) for row in con.execute(
        'SELECT day,body FROM daily WHERE day BETWEEN ? AND ? ORDER BY day',(a,b))}
    return summarize(days,a,b)


def _rollup(con):
    # A write invalidates only the affected day. Rebuild that small part on demand.
    from usage_reports import aggregate_day
    for (day,) in con.execute('SELECT DISTINCT day FROM raw EXCEPT SELECT day FROM daily').fetchall():
        rows=[dict(r) for r in con.execute(
            'SELECT kind,area,action,actor,ms,n,previous FROM raw WHERE day=?',(day,))]
        con.execute('INSERT INTO daily VALUES (?,?)',(day,_encode(aggregate_day(rows))))


def _maintain(con,now,flush_summary=False):
    cfg=_config(con)
    today=now.date()
    earliest=today-timedelta(days=SUMMARY_DAYS-1)
    cutoff=today-timedelta(days=RAW_DAYS-1)
    con.execute('DELETE FROM raw WHERE day<?',(earliest.isoformat(),))
    con.execute('DELETE FROM daily WHERE day<?',(earliest.isoformat(),))
    con.execute('DELETE FROM reports WHERE start<?',(earliest.isoformat(),))
    due=datetime.fromisoformat(cfg['next_monday']).date() if cfg['enabled'] and cfg['weekly'] else None
    eligible=today if now.hour>=9 else today-timedelta(days=1)
    if flush_summary or (due and due<=eligible) or con.execute(
            'SELECT 1 FROM raw WHERE day<? LIMIT 1',(cutoff.isoformat(),)).fetchone():
        _rollup(con)
    con.execute('DELETE FROM raw WHERE day<?',(cutoff.isoformat(),))
    if not due or due>eligible:return 0
    generated=0
    due=max(due,earliest+timedelta(days=7+(-earliest.weekday())%7))
    while due<=eligible:
        a,b=due-timedelta(days=7),due-timedelta(days=1)
        report=_summary(con,a,b)
        generated+=con.execute('INSERT OR IGNORE INTO reports VALUES (?,?,?,?)',
            (a.isoformat(),b.isoformat(),now.isoformat(timespec='seconds'),_encode(report))).rowcount
        due+=timedelta(days=7)
    con.execute('UPDATE preferences SET next_monday=? WHERE id=1',(due.isoformat(),))
    return generated


def maintenance(path,now=None):
    """Perform due rollups in the running workspace, serialized by SQLite."""
    if not path.exists():return 0
    with _db(path) as con:
        return _maintain(con,now or local_now())


class LocalUsage:
    def __init__(self,path,clock=local_now):
        self.path=Path(path).absolute()
        self.clock=clock
        self._lock=threading.RLock()
        self._events=queue.Queue(maxsize=4096)
        self._wake=threading.Event()
        self._stop=threading.Event()
        self._thread=None
        self._request=threading.local()
        self._available=True
        self._prefs=(False,False,secrets.token_hex(12))
        if self.path.exists() or self.path.is_symlink() or self.path.parent.is_symlink():
            try:
                self._read_preferences()
            except Exception:
                self._available=False
            self._start()

    def _read_preferences(self):
        # A busy or damaged analytics DB must never stall application startup.
        _safe_path(self.path)
        with closing(sqlite3.connect(self.path.as_uri()+'?mode=ro',uri=True,timeout=.025)) as con:
            con.row_factory=sqlite3.Row
            self._load(con)

    def _load(self,con):
        cfg=_config(con)
        self._prefs=(bool(cfg['enabled']),bool(cfg['weekly']),cfg['epoch'])

    def status(self):
        enabled,weekly,epoch=self._prefs
        return dict(enabled=enabled and self._available,weekly=weekly and self._available,
                    epoch=epoch,available=self._available,raw_days=RAW_DAYS,aggregate_days=SUMMARY_DAYS)

    def _start(self):
        if self._thread is None:
            self._thread=threading.Thread(target=self._run,daemon=True,name='local-usage')
            self._thread.start()

    def settings(self,data):
        if set(data)!={'enabled','weekly'} or not all(type(x) is bool for x in data.values()):
            raise ValueError('请核对使用分析设置')
        enabled,weekly=data['enabled'],data['enabled'] and data['weekly']
        with self._lock:
            self._flush()
            epoch=secrets.token_hex(12)
            with _db(self.path,create=True) as con:
                old=_config(con)
                d=self.clock().date()
                next_run=(d+timedelta(days=7-d.weekday())).isoformat()
                if old['weekly'] and weekly:next_run=old['next_monday']
                if enabled==bool(old['enabled']):epoch=old['epoch']
                con.execute('UPDATE preferences SET enabled=?,weekly=?,epoch=?,next_monday=? WHERE id=1',
                            (enabled,weekly,epoch,next_run if weekly else None))
            self._prefs=(enabled,weekly,epoch)
            self._available=True
            self._start()
            self._wake.set()
            return self.status()

    def clear(self,data):
        if data!={'confirm':True} or data.get('confirm') is not True:raise ValueError('请先确认清空使用分析')
        with self._lock:
            epoch=secrets.token_hex(12)
            if self.path.exists():
                with _db(self.path) as con:
                    for name in ('raw','daily','reports'):con.execute('DELETE FROM '+name)
                    con.execute('UPDATE preferences SET enabled=0,weekly=0,epoch=?,next_monday=NULL WHERE id=1',(epoch,))
            self._prefs=(False,False,epoch)
            self._drain()
            return self.status()

    def _enqueue(self,rows,epoch):
        if not self._available or not self._prefs[0] or epoch!=self._prefs[2] or self._stop.is_set():return 0
        try:
            self._events.put_nowait((epoch,self.clock().date().isoformat(),rows))
            if self._events.qsize()>=16:self._wake.set()
            return len(rows)
        except queue.Full:
            return 0

    def enqueue(self,data):
        if set(data)!={'epoch','events'} or not isinstance(data['epoch'],str) or not isinstance(data['events'],list) or not 1<=len(data['events'])<=64:
            raise ValueError('请核对统计批次内容或数量')
        rows=[validate(x) for x in data['events']]
        n=self._enqueue(rows,data['epoch'])
        return dict(self.status(),accepted=n)

    def reset_request(self):
        self._request.pending=None

    def begin(self,route,data,actor):
        # Only authenticated local write routes set this thread-local flag.
        self._request.pending=None
        if not self._available or not self._prefs[0]:return
        if route=='/api/command':
            what=category(data.get('action'),data.get('payload',{}))
            if what=='import':actor='import'
        elif route=='/api/lab/word':
            what,actor='export','manual'
        elif route.startswith('/api/v1/actions/') and route.rsplit('/',1)[-1] in V1:
            what,actor=V1[route.rsplit('/',1)[-1]],'agent'
            if route.endswith('/batch-commit'):what=category('batch_commit',data)
            if route.endswith('/culture-check') and data.get('mode') in ('medium','medium_change','topup','half'):what='activity'
        else:return
        self._request.pending=(self._prefs[2],what,actor if actor in ACTORS else 'unknown')

    def finish(self,success,*,http_status=0,undone_action=''):
        context=getattr(self._request,'pending',None)
        self._request.pending=None
        if context is None:return
        epoch,what,actor=context
        kind='error' if not success else 'undo' if what=='undo' else 'save'
        if kind=='undo' and undone_action:
            what=category(undone_action,{})
        reason=''
        if not success:
            reason=('conflict' if http_status==409 else 'validation' if http_status in (400,422)
                    else 'temporary' if http_status in (502,503,504) else 'other')
        self._enqueue([(kind,'other',what,actor,0,1,reason)],epoch)

    def _drain(self):
        batches=[]
        for _ in range(self._events.qsize()):
            try:batches.append(self._events.get_nowait())
            except queue.Empty:break
        return batches

    def _flush(self):
        if self._events.empty():return
        batches=self._drain()
        if not batches:return
        try:
            with _db(self.path) as con:
                cfg=_config(con)
                if not cfg['enabled']:return
                changed=set()
                for epoch,day,rows in batches:
                    if epoch!=cfg['epoch']:continue
                    changed.add(day)
                    con.executemany('INSERT INTO raw VALUES (?,?,?,?,?,?,?,?)',((day,)+row for row in rows))
                con.executemany('DELETE FROM daily WHERE day=?',[(d,) for d in changed])
        except Exception:
            for batch in batches:
                try:self._events.put_nowait(batch)
                except queue.Full:break
            raise

    def _run(self):
        next_check=0
        while not self._stop.is_set():
            try:
                with self._lock:
                    if not self._available:self._read_preferences()
                    self._flush()
                    if time.monotonic()>=next_check:
                        maintenance(self.path,self.clock())
                        next_check=time.monotonic()+60
                    self._available=True
            except Exception:
                self._available=False
            self._wake.wait(1 if self._available else 5)
            self._wake.clear()

    def summary(self,days):
        from usage_reports import summarize
        if days not in (7,14,30):raise ValueError('请选择 7、14 或 30 天')
        with self._lock:
            self._flush()
            now=self.clock()
            start=now.date()-timedelta(days=days-1)
            if not self.path.exists():return summarize({},start.isoformat(),now.date().isoformat())
            with _db(self.path) as con:
                _maintain(con,now,True)
                return _summary(con,start,now.date())

    def reports(self,start=None):
        from usage_reports import markdown
        with self._lock:
            self._flush()
            if not self.path.exists():return {'reports':[]}
            with _db(self.path) as con:
                _maintain(con,self.clock())
                if start is None:
                    return {'reports':[dict(r) for r in con.execute(
                        'SELECT start,end,generated_at FROM reports ORDER BY start DESC LIMIT 27')]}
                row=con.execute('SELECT start,end,generated_at,body FROM reports WHERE start=?',(start,)).fetchone()
                if not row:raise ValueError('未找到这份周报')
                report=json.loads(row['body'])
                return dict(start=row['start'],end=row['end'],generated_at=row['generated_at'],
                            report=report,markdown=markdown(report))

    def close(self):
        self._stop.set()
        self._wake.set()
        if self._thread is not None:self._thread.join(timeout=2)
        try:
            with self._lock:self._flush()
        except Exception:
            self._available=False
