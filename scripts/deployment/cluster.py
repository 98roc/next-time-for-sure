"""用项目证书操作指定命名空间，固定两个服务名及单实例发布边界。"""
import base64
import json
import os
import re
import subprocess
import time
from pathlib import Path
from urllib.parse import urlparse

OWNER = 'next-time-for-sure'
SECRET = 'ntfs-api-env'
LABEL = 'app.kubernetes.io/part-of'


def runtime_env(values):
    """只允许 API 实际使用的变量，排除 SSH 和初始化账号。"""
    return {key: values[key] for key in ('DB_HOST', 'DB_PORT', 'DB_USERNAME', 'DB_PASSWORD', 'DB_DATABASE',
                                         'API_HOST', 'API_PORT', 'NODE_ENV')}


def metadata(name):
    return {'name': name, 'labels': {LABEL: OWNER, 'app': name}}


def service(component):
    """Web 的 NodePort 首次由集群分配，后续只读，API 始终使用 ClusterIP。"""
    name = 'ntfs-' + component
    port = 80 if component == 'web' else 3100
    return dict(apiVersion='v1', kind='Service', metadata=metadata(name),
                spec=dict(type='NodePort' if component == 'web' else 'ClusterIP',
                          selector=metadata(name)['labels'], ports=[dict(port=port, targetPort=port)]))


def workload(component, image, pull_secret, web_node):
    """API 只允许一个写入实例。Web 固定在入口节点，滚动更新时先让新副本就绪。"""
    api = component == 'api'
    name = 'ntfs-' + component
    port = 3100 if api else 80
    def http(path):
        return dict(httpGet=dict(path=path, port=port), periodSeconds=5, timeoutSeconds=5, failureThreshold=4)
    container = dict(name=name, image=image, imagePullPolicy='IfNotPresent', ports=[dict(containerPort=port)],
                     resources=dict(requests=dict(cpu='50m', memory='128Mi' if api else '32Mi'),
                                    limits=dict(memory='512Mi' if api else '128Mi')),
                     securityContext=dict(allowPrivilegeEscalation=False),
                     readinessProbe=http('/api/v1/health/ready' if api else '/healthz'),
                     livenessProbe=http('/api/v1/health/live' if api else '/healthz'))
    if api:
        container['envFrom'] = [dict(secretRef=dict(name=SECRET))]
        container['securityContext'].update(runAsNonRoot=True, runAsUser=1000, readOnlyRootFilesystem=True,
                                            capabilities=dict(drop=['ALL']))
        container['env'] = [dict(name='NTFS_WEB_PROXY', value='ntfs-web-peers')]
    labels = metadata(name)['labels']
    pod = dict(automountServiceAccountToken=False, imagePullSecrets=[dict(name=pull_secret)],
               containers=[container], terminationGracePeriodSeconds=35)
    strategy = dict(type='Recreate')
    if not api:
        pod['nodeSelector'] = {'kubernetes.io/hostname': web_node}
        strategy = dict(type='RollingUpdate', rollingUpdate=dict(maxUnavailable=0, maxSurge=1))
    return dict(apiVersion='apps/v1', kind='Deployment', metadata=metadata(name),
                spec=dict(replicas=1, strategy=strategy, revisionHistoryLimit=4,
                          selector=dict(matchLabels=labels), template=dict(metadata=dict(labels=labels), spec=pod)))


class Cluster:
    """所有调用显式使用同一份配置和上下文，拒绝误操作同名资源。"""
    def __init__(self, cfg):
        self.cfg = cfg
        home = Path.home() / '.kube'
        self.command = [str(home / 'ntfs/kubectl.exe'), '--kubeconfig', str(home / 'config'),
                        '--context', self.cfg['context'], '-n', self.cfg['namespace'], '--request-timeout=20s']
        self.env = dict(os.environ, NO_PROXY=urlparse(self.cfg['server']).hostname)
        server = self.call('config', 'view', '--minify', '-o', 'jsonpath={.clusters[0].cluster.server}')
        if server != self.cfg['server']:
            raise RuntimeError('Cluster endpoint mismatch')

    def call(self, *args, data=None):
        """通过标准输入传配置，失败时不回显可能包含私有字段的命令输出。"""
        r = subprocess.run(self.command + list(args), env=self.env, input=json.dumps(data) if data else None,
                           text=True, encoding='utf-8', capture_output=True, timeout=40)
        if r.returncode:
            raise RuntimeError('kubectl failed: ' + ' '.join(args[:2]) + (' (forbidden)' if 'Forbidden' in r.stderr else ''))
        return r.stdout.strip()

    def get(self, kind, name):
        raw = self.call('get', kind, name, '-o', 'json', '--ignore-not-found')
        if not raw:
            return None
        obj = json.loads(raw)
        if obj['metadata'].get('labels', {}).get(LABEL) != OWNER:
            raise RuntimeError('Resource owner mismatch: ' + name)
        return obj

    def database_env(self):
        """仅后端发布读取本项目 Secret。独立核对数据库目标，凭据只在本次进程中使用。"""
        obj = self.get('secret', SECRET)
        if not obj:
            raise RuntimeError('Missing API configuration')
        env = runtime_env({k: base64.b64decode(v).decode() for k, v in obj['data'].items()})
        expected = dict(DB_DATABASE='next_time_for_sure', DB_HOST=self.cfg['dbHost'], DB_PORT=str(self.cfg['dbPort']),
                        NODE_ENV='production', API_HOST='0.0.0.0', API_PORT='3100')
        if any(env[k] != value for k, value in expected.items()) or not all(env.values()):
            raise RuntimeError('API configuration mismatch')
        return env

    def endpoint(self):
        svc = self.get('service', 'ntfs-web')
        if svc['spec']['ports'][0]['nodePort'] != self.cfg['nodePort']:
            raise RuntimeError('Unexpected public port')
        return 'http://' + self.cfg['node'] + ':' + str(svc['spec']['ports'][0]['nodePort'])

    def update(self, component, image, *, expected):
        """只更新目标 Deployment。资源版本冲突时让操作者核对，不重试覆盖。"""
        prefix = self.cfg['repository'] + '/ntfs-' + component + '@sha256:'
        if not image.startswith(prefix) or not re.fullmatch('[a-f0-9]{64}', image[len(prefix):]):
            raise ValueError('Expected immutable image from project repository')
        name = 'ntfs-' + component
        obj = workload(component, image, self.cfg['pullSecret'], self.cfg['webNode'])
        old = self.get('deployment', name)
        if not old or old['metadata']['generation'] != expected:
            raise RuntimeError('Missing or changed deployment: ' + name)
        self.patch(old, obj['spec'])
        self.wait(name, image)

    def patch(self, old, spec):
        patch = dict(metadata=dict(resourceVersion=old['metadata']['resourceVersion']), spec=spec)
        self.call('patch', 'deployment', old['metadata']['name'], '--type=merge', '-p', json.dumps(patch))

    def wait(self, name, image, seconds=210):
        """等待新一代实际就绪，避免旧副本或探针尚未生效时误判成功。"""
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            obj = self.get('deployment', name)
            status = obj.get('status', {})
            if obj['spec']['template']['spec']['containers'][0]['image'] != image:
                raise RuntimeError('Concurrent image change: ' + name)
            if (status.get('observedGeneration') == obj['metadata']['generation']
                    and all(status.get(k) == 1 for k in ('replicas', 'updatedReplicas', 'readyReplicas', 'availableReplicas'))):
                return
            time.sleep(3)
        raise RuntimeError('Readiness timeout: ' + name)

    def stop_api(self, old):
        """等待旧 Pod 完全消失后才允许备份或恢复另一套 API，避免后台写入重叠。"""
        self.patch(old, {'replicas': 0})
        for _ in range(45):
            if not self.call('get', 'pods', '-l', 'app=ntfs-api,' + LABEL + '=' + OWNER, '-o', 'name'):
                return
            time.sleep(2)
        raise RuntimeError('Previous API pod still exists')
