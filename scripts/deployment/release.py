"""本地生产发布。构建先于停写，数据库结构变化后不做自动降级。"""
import argparse
import gzip
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

import deploy
import images
from cluster import Cluster, runtime_env, service

MYSQL = 'mysql:5.7.43'


def database_cli(image, values, action):
    """用待部署镜像检查或迁移专用库，命令行不含凭据，过滤目标地址。"""
    env = runtime_env(values)
    result = subprocess.run(['docker', 'run', '--rm', *['-e' + key for key in env], image,
                             'node', 'apps/api/dist/database/cli.js', action],
                            env={**os.environ, **env}, capture_output=True, text=True, timeout=600)
    lines = result.stdout.splitlines()
    for line in lines:
        if line.startswith(('Pending migrations:', 'Applied migrations:', 'Chinese schema comments:')):
            print(line)
    if result.returncode or not {'Pending migrations: false', 'Pending migrations: true'}.intersection(lines):
        raise RuntimeError('Database command failed: ' + action)
    if action == 'migrate' and 'Pending migrations: false' not in lines:
        raise RuntimeError('Migrations still pending')
    return 'Pending migrations: true' in lines


def backup(values, release):
    """停写后导出 SQL，校验 gzip、结束标记及持久化文件摘要。"""
    folder = Path.home() / '.kube/ntfs/backups'
    folder.mkdir(exist_ok=True)
    path = folder / (release + '.sql.gz')
    partial = path.with_suffix('.partial')
    command = """umask 077
cat >/dev/shm/my.cnf
mysqldump --defaults-extra-file=/dev/shm/my.cnf --single-transaction --routines --events --triggers \
--hex-blob --set-gtid-purged=OFF --databases next_time_for_sure | gzip"""
    with partial.open('xb') as output:
        subprocess.run(['docker', 'run', '--rm', '-i', MYSQL, 'bash', '-eo', 'pipefail', '-c', command],
                       input=deploy.mysql_config(values), stdout=output, stderr=subprocess.PIPE, check=True, timeout=1800)
    tail = b''
    with gzip.open(partial) as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            tail = (tail + chunk)[-2048:]
    if b'-- Dump completed' not in tail:
        raise RuntimeError('Incomplete database backup')
    with partial.open('rb') as source:
        digest = hashlib.file_digest(source, 'sha256').hexdigest()
    partial.rename(path)
    path.with_suffix('.gz.sha256').write_text(digest + '  ' + path.name + '\n', encoding='ascii')
    with path.open('rb') as source:
        if hashlib.file_digest(source, 'sha256').hexdigest() != digest:
            raise RuntimeError('Backup checksum mismatch')
    print('Verified backup', path)


def verify(endpoint, compare_web=False):
    """经实际 NodePort 验证网页、认证边界、API 和数据库基线。"""
    http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for route in ['/', '/reports', '/api/v1/health/live', '/api/v1/health/ready', '/api/v1/v2/workspace']:
        try:
            with http.open(endpoint + route, timeout=12) as response:
                body = response.read()
                if response.status != 200 or response.url != endpoint + route or route.endswith('/workspace'):
                    raise RuntimeError('Unexpected response: ' + route)
                if route.endswith('/ready') and json.loads(body).get('migrations') != 'current':
                    raise RuntimeError('Database not ready')
                if route.endswith('/live') and json.loads(body).get('service') != 'next-time-for-sure':
                    raise RuntimeError('Wrong service')
                if route in ('/', '/reports'):
                    if b'id="root"' not in body or 'no-store' not in response.headers.get('Cache-Control', ''):
                        raise RuntimeError('Unexpected web entry or cache policy')
                    if compare_web and body != (deploy.ROOT / 'apps/web/dist/index.html').read_bytes():
                        raise RuntimeError('Web version mismatch')
        except urllib.error.HTTPError as error:
            if error.code != 401 or not route.endswith('/workspace'):
                raise
            error.close()
    print('Verified web, API, database and anonymous access:', endpoint)


def current_image(obj):
    return obj['spec']['template']['spec']['containers'][0]['image']


def check(cluster):
    """检查已接管的单实例部署，拒绝在停写或未完成的发布上继续覆盖。"""
    state = {}
    for component in ('api', 'web'):
        name = 'ntfs-' + component
        svc = cluster.get('service', name)
        expected = service(component)['spec']
        if (not svc or any(svc['spec'][k] != expected[k] for k in ('selector', 'type'))
                or any(svc['spec']['ports'][0][k] != p for k, p in expected['ports'][0].items())):
            raise RuntimeError('Unexpected service: ' + name)
        obj = cluster.get('deployment', name)
        if component == 'web' and svc['spec'].get('externalTrafficPolicy') != 'Local':
            raise RuntimeError('Web service does not preserve client IP')
        strategy = 'Recreate' if component == 'api' else 'RollingUpdate'
        if not obj or obj['spec']['replicas'] != 1 or obj['spec']['strategy']['type'] != strategy:
            raise RuntimeError('Unexpected deployment state: ' + name)
        if component == 'web' and obj['spec']['template']['spec'].get('nodeSelector', {}).get('kubernetes.io/hostname') != cluster.cfg['webNode']:
            raise RuntimeError('Unexpected web node')
        cluster.wait(name, current_image(obj), seconds=20)
        state[component] = obj
        print(name, current_image(obj).split('@')[-1])
    verify(cluster.endpoint())
    return state


def restore(cluster, previous, attempted):
    """仅恢复本次已变更且未被其他发布接管的镜像。"""
    for component in ('api', 'web'):
        if component not in attempted:
            continue
        old = previous[component]
        now = cluster.get('deployment', 'ntfs-' + component)
        delta = now['metadata']['generation'] - old['metadata']['generation']
        if not delta:
            continue
        stopped = component == 'api' and delta == 1 and now['spec']['replicas'] == 0
        if not stopped and (delta != (2 if component == 'api' else 1) or current_image(now) != attempted[component]):
            raise RuntimeError('Concurrent release; inspect before recovery')
        cluster.patch(now, dict(replicas=1, template=old['spec']['template']))
        cluster.wait('ntfs-' + component, current_image(old))


def publish(cluster, refs, release):
    """仅在 API 发版时停写。迁移一旦开始，失败后保留现场，不自动切回旧应用。"""
    pending = False
    if 'api' in refs:
        values = cluster.database_env()
        pending = database_cli(refs['api'], values, 'status')
        if subprocess.run(['docker', 'image', 'inspect', MYSQL], stdout=subprocess.DEVNULL).returncode:
            deploy.run(['docker', 'pull', MYSQL])
    previous = check(cluster)
    attempted = {}
    migration_started = False
    try:
        if 'api' in refs:
            if cluster.database_env() != values:
                raise RuntimeError('Database configuration changed before shutdown')
            old = previous['api']
            attempted['api'] = refs['api']
            cluster.stop_api(old)
            backup(values, release)
            if pending:
                migration_started = True
                database_cli(refs['api'], values, 'migrate')
            cluster.update('api', refs['api'], expected=old['metadata']['generation'] + 1)
        if 'web' in refs:
            attempted['web'] = refs['web']
            cluster.update('web', refs['web'], expected=previous['web']['metadata']['generation'])
        verify(cluster.endpoint(), compare_web='web' in refs)
    except Exception:
        if migration_started:
            print('Migration started. Inspect backup and schema before any downgrade.', file=sys.stderr)
        else:
            restore(cluster, previous, attempted)
            verify(cluster.endpoint())
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', type=str.lower, choices=['check', 'validate', 'deploy'])
    parser.add_argument('target', type=str.lower, choices=['web', 'api', 'all'])
    parser.add_argument('config', type=Path)
    args = parser.parse_args()
    config = json.loads(args.config.read_text(encoding='utf-8-sig'))
    if args.action != 'validate':
        cluster = Cluster(config)
        check(cluster)
        if args.action == 'check':
            return

    # 同一台发布机串行构建，防止两个进程交叉覆盖 dist 目录。
    import msvcrt
    with (deploy.ROOT / '.cache/ntfs-release.lock').open('a+b') as handle:
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        revision = subprocess.check_output(['git', 'rev-parse', '--short=12', 'HEAD'], text=True).strip()
        release = time.strftime('%Y%m%d-%H%M%S-') + revision + '-' + uuid.uuid4().hex[:6]
        print('Building working tree:', release, flush=True)
        deploy.build_packages(args.target.title())
        tags = {}
        for component in (['api', 'web'] if args.target == 'all' else [args.target]):
            tag = config['repository'] + '/ntfs-' + component + ':' + release
            images.build_image(component, tag)
            tags[component] = tag
            if component == 'web':
                deploy.run(['docker', 'run', '--rm', '--network=none', '--add-host=ntfs-api:127.0.0.1',
                            tag, 'nginx', '-t'])
            else:
                deploy.run(['docker', 'run', '--rm', '--network=none', tag, 'node', '--input-type=module',
                            '-e', "await import('./apps/api/dist/app.module.js')"])
        if args.action == 'validate':
            return
        refs = {component: images.push(tag) for component, tag in tags.items()}
        publish(cluster, refs, release)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Release stopped:', str(error) if isinstance(error, RuntimeError) else type(error).__name__, file=sys.stderr)
        sys.exit(1)
