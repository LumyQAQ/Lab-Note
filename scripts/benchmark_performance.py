"""Exercise public HTTP routes against a disposable, synthetic Lab Note notebook."""
import argparse
from contextlib import contextmanager
import gzip
from http.client import HTTPConnection
import json
import math
from pathlib import Path
import shutil
from statistics import median
import sys
import tempfile
import threading
import time

APP = Path(__file__).resolve().parents[1] / 'app'
sys.path.insert(0, str(APP))


def make_seed(directory, events, containers):
    from store import Store, current_time
    store = Store(directory)
    try:
        revision = 0
        ids = []
        for number in range(containers):
            state = store.mutate('create', {'type':'6孔板', 'name':f'Synthetic plate {number+1}'}, revision)
            revision += 1
            ids.append(state['containers'][-1]['id'])
        state = store.mutate('lab_record_save', {'type':'flow', 'variant':'assay', 'status':'draft',
                             'title':'Synthetic benchmark record', 'record_date':current_time().date().isoformat()}, revision)
        revision += 1
        while revision < events:
            cid = ids[revision % containers]
            state = store.mutate('rename', {'id':cid, 'name':f'Synthetic plate change {revision}'}, revision)
            revision += 1
        store.snapshot()
        stats = {'events':revision, 'containers':len(ids), 'records':len(state['lab_records']),
                 'state_bytes':len(json.dumps(state, ensure_ascii=False, separators=(',',':')).encode())}
        return stats, state['lab_records'][0], ids[0]
    finally:
        store.stop_history_warmup()


def clock(fn):
    start = time.perf_counter()
    result = fn()
    return (time.perf_counter() - start) * 1000, result


def distribution(samples):
    ordered = sorted(samples)
    return {'median_ms': round(median(ordered), 2), 'p95_ms': round(ordered[math.ceil(.95 * len(ordered))-1], 2),
            'samples_ms': [round(v, 2) for v in samples]}


@contextmanager
def service(seed, root):
    from server import make_server
    with tempfile.TemporaryDirectory(prefix='lab-bench-', dir=root) as tmp:
        data = Path(tmp)
        shutil.copyfile(seed, data/'culture.sqlite3')
        server = make_server(data, 0, mobile_port=0)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server
        finally:
            server.shutdown()
            thread.join()
            server.server_close()


def request(server, route, payload=None, encoding='gzip'):
    headers = {'Accept-Encoding':encoding}
    body = None
    if payload is not None:
        body = json.dumps(payload,ensure_ascii=False,separators=(',',':')).encode()
        headers.update({'Content-Type':'application/json','X-Lab-Token':server.api_token})
    def exchange():
        conn = HTTPConnection('127.0.0.1', server.server_port, timeout=90)
        try:
            conn.request('POST' if body is not None else 'GET',route,body,headers)
            res = conn.getresponse()
            return res.status, res.getheader('Content-Encoding'), res.read()
        finally:
            conn.close()
    ms, (status, codec, wire) = clock(exchange)
    decoded = gzip.decompress(wire) if codec == 'gzip' else wire
    if status != 200:
        raise ValueError(f'基准请求 {route} 返回 HTTP {status}')
    return ms, json.loads(decoded), {'wire_bytes':len(wire), 'json_bytes':len(decoded), 'encoding':codec or 'identity'}


def save_form(record, revision):
    form = {k: record[k] for k in ('id','type','variant','status','record_date','experiment','title','data','tables','files')}
    form.update(notes=record.get('notes','') + '\n[隔离性能测试]', base_revision=revision,
                base_version=record['version'], base_updated_at=record['updated_at'],
                cell_sources=[{k:s[k] for k in ('container_id','well','snapshot_id') if s.get(k)}
                              for s in record.get('cell_sources',[])],
                record_refs=[r['id'] for r in record.get('record_refs',[])])
    return {'action':'lab_record_save','revision':revision,'payload':form}


def wait_ready(server):
    t0 = time.monotonic()
    while time.monotonic() - t0 < 120:
        if request(server,'/api/pulse',encoding='identity')[1].get('history_ready', True):
            return round((time.monotonic()-t0)*1000,2)
        time.sleep(.05)
    raise TimeoutError('历史索引未就绪')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--events', type=int, default=500)
    parser.add_argument('--containers', type=int, default=50)
    parser.add_argument('--samples', type=int, default=7)
    parser.add_argument('--enforce', action='store_true')
    args = parser.parse_args()
    if args.samples < 1 or args.containers < 1 or args.events <= args.containers:
        parser.error('samples and containers must be positive and events must exceed containers')
    with tempfile.TemporaryDirectory(prefix='lab-note-benchmark-') as temporary:
        root = Path(temporary)
        seed_dir = root / 'seed'
        stats, record, cid = make_seed(seed_dir, args.events, args.containers)
        metrics = {}
        with service(seed_dir / 'culture.sqlite3', root) as server:
            revision = stats['events']
            def save():
                nonlocal record, revision
                ms, response, _ = request(server, '/api/command', save_form(record, revision))
                latest = next(r for r in response['state']['lab_records'] if r['id'] == record['id'])
                assert latest['version'] == record['version'] + 1 and response['state']['revision'] == revision + 1
                record, revision = latest, revision + 1
                return ms
            metrics['cold_first_save'] = distribution([save()])
            wait_ready(server)
            for name, route in [('pulse','/api/pulse'), ('events_feed','/api/events?mode=feed&limit=100'),
                                ('state','/api/state'), ('workday','/api/workday'), ('transfers','/api/transfers?container='+cid)]:
                request(server, route)
                metrics[name] = distribution([request(server, route)[0] for _ in range(args.samples)])
            server.store.undo_info()
            metrics['undo_info'] = distribution([clock(server.store.undo_info)[0] for _ in range(args.samples)])
            metrics['save'] = distribution([save() for _ in range(args.samples)])
            metrics['saved_record_bytes'] = len(json.dumps(record, ensure_ascii=False, separators=(',',':')).encode())
            metrics['state_response'] = request(server, '/api/state')[2]
        limits = {'pulse':15, 'events_feed':20, 'undo_info':5, 'save':300, 'state':300, 'cold_first_save':1000}
        gate = {name: metrics[name]['p95_ms'] < threshold for name, threshold in limits.items()}
        gate['saved_record_bytes'] = metrics['saved_record_bytes'] < 200000
        print(json.dumps({'fixture':stats, 'metrics':metrics, 'gate':gate}, indent=2))
        if args.enforce and not all(gate.values()):
            sys.exit(1)


if __name__ == '__main__':
    main()
