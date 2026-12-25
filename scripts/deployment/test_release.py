"""验证日常发布的目标、停写和恢复边界，不连接生产。"""
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).parent))
import cluster
import release


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        self.cluster = Mock()
        self.old = {'metadata': {'generation': 5}}
        self.state = {'api': self.old, 'web': self.old}
        for name in ('check', 'backup', 'database_cli', 'verify'):
            mock = self.enterContext(patch.object(release, name))
            setattr(self, name, mock)
        self.check.return_value = self.state
        self.database_cli.return_value = False
        self.enterContext(patch.object(release.subprocess, 'run', return_value=Mock(returncode=0)))

    def test_web_only_does_not_stop_or_migrate(self):
        release.publish(self.cluster, {'web': 'web-image'}, 'test')
        self.cluster.database_env.assert_not_called()
        self.cluster.stop_api.assert_not_called()
        self.database_cli.assert_not_called()
        self.backup.assert_not_called()
        self.cluster.update.assert_called_once_with('web', 'web-image', expected=5)

    @patch.object(release, 'restore')
    def test_backup_failure_recovers_before_ddl(self, restore):
        self.backup.side_effect = RuntimeError('backup failed')
        with self.assertRaisesRegex(RuntimeError, 'backup failed'):
            release.publish(self.cluster, {'api': 'api-image'}, 'test')
        self.cluster.stop_api.assert_called_once_with(self.old)
        self.database_cli.assert_called_once_with('api-image', self.cluster.database_env.return_value, 'status')
        restore.assert_called_once()
        self.cluster.update.assert_not_called()

    @patch.object(release, 'restore')
    def test_partial_migration_never_restores_previous_image(self, restore):
        self.database_cli.side_effect = [True, RuntimeError('partial migration')]
        with self.assertRaisesRegex(RuntimeError, 'partial migration'):
            release.publish(self.cluster, {'api': 'api-image'}, 'test')
        self.backup.assert_called_once()
        restore.assert_not_called()
        self.cluster.update.assert_not_called()

    def test_restore_refuses_unrelated_rollout(self):
        self.cluster.get.return_value = {'metadata': {'generation': 9}, 'spec': {'replicas': 1}}
        with self.assertRaisesRegex(RuntimeError, 'Concurrent release'):
            release.restore(self.cluster, self.state, {'api': 'api-image'})
        self.cluster.patch.assert_not_called()

    def test_internal_api_and_pinned_gateway(self):
        self.assertEqual(cluster.service('api')['spec']['type'], 'ClusterIP')
        self.assertEqual(cluster.service('web')['spec']['type'], 'NodePort')
        api = cluster.workload('api', 'image', 'pull', 'worker')['spec']
        self.assertEqual(api['strategy']['type'], 'Recreate')
        pod = api['template']['spec']
        self.assertFalse(pod['automountServiceAccountToken'])
        self.assertEqual(pod['containers'][0]['env'][0]['value'], 'ntfs-web-peers')
        web = cluster.workload('web', 'image', 'pull', 'worker')['spec']
        self.assertEqual(web['template']['spec']['nodeSelector']['kubernetes.io/hostname'], 'worker')
        self.assertEqual(web['strategy']['rollingUpdate']['maxUnavailable'], 0)
