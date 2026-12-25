"""本机编译并推送两个独立镜像。构建上下文只含发布产物，不传仓库和私有配置。"""
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import deploy


def build_image(component, image):
    """复用生产依赖导出和 junction 转换，保持工作区根文件及共享契约的解析路径。"""
    with tempfile.TemporaryDirectory(dir=deploy.ROOT / '.cache') as tmp:
        root = Path(tmp)
        context = root / 'image'
        context.mkdir()
        if component == 'api':
            deploy.ensure_image(deploy.NODE_IMAGE)
            output = root / 'runtime'
            output.mkdir()
            deploy.export_api(output / 'api')
            deploy.pack_context(output, context / 'runtime.tar')
            shutil.copyfile(deploy.ROOT / 'pnpm-workspace.yaml', context / 'pnpm-workspace.yaml')
            dockerfile = f'''FROM {deploy.NODE_IMAGE}
WORKDIR /app
COPY pnpm-workspace.yaml ./
ADD runtime.tar /app/apps/
USER node
RUN node -e "require.resolve('@ntfs/contracts',{{paths:['/app/apps/api']}})"
CMD ["node", "apps/api/dist/main.js"]
'''
        elif component == 'web':
            deploy.ensure_image(deploy.WEB_IMAGE)
            shutil.copytree(deploy.ROOT / 'apps/web/dist', context / 'web')
            shutil.copyfile(deploy.ROOT / 'deploy/nginx.conf', context / 'nginx.conf')
            dockerfile = f'''FROM {deploy.WEB_IMAGE}
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY web/ /usr/share/nginx/html/
'''
        else:
            raise ValueError('Unknown component')
        (context / 'Dockerfile').write_text(dockerfile, encoding='utf-8')
        deploy.run(['docker', 'build', '--network=none', '--platform=linux/amd64', '-t', image, context])


def push(image):
    """只发布本次推送返回的不可变摘要，并与本地 Docker 的仓库摘要交叉核对。"""
    result = subprocess.run(['docker', 'push', image], check=True, stdout=subprocess.PIPE, text=True)
    match = re.search(r'digest: (sha256:[0-9a-f]{64})', result.stdout)
    if not match:
        raise RuntimeError('Missing push digest')
    ref = image.rsplit(':', 1)[0] + '@' + match[1]
    saved = subprocess.check_output(['docker', 'image', 'inspect', image, '--format', '{{json .RepoDigests}}'], text=True)
    if '"' + ref + '"' not in saved:
        raise RuntimeError('Unexpected local repo digest')
    return ref
