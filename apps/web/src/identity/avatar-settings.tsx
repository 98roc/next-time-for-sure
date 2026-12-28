import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Identity } from '@ntfs/contracts';
import { Dialog } from '../layout/dialog';
import { changeAvatar } from './api';
import { Avatar, PatternPicker } from '../layout/portraits';

/** 打开时保留账号版本，跨设备修改后保留原草稿并提示冲突。 */
export function AvatarSettings({ user }: { user: Identity }) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<{ avatar: number | null; version: number }>();
  const save = useMutation({
    mutationFn: changeAvatar,
    onSuccess(result) {
      client.setQueryData(['identity'], result);
      void client.invalidateQueries({ predicate: (query) => query.queryKey[0] !== 'identity' });
      setDraft(undefined);
    },
  });
  const portrait = <Avatar account={user} size={58} />;
  if (user.mustChangePassword || user.version === undefined) return portrait;
  function show() {
    save.reset();
    if (user.version !== undefined) setDraft({ avatar: user.avatar ?? null, version: user.version });
  }
  return <div className="avatar-edit">
    <button className="avatar-trigger" type="button" aria-label="更换头像" title="更换头像" aria-haspopup="dialog" onClick={show}>
      {portrait}<span>更换</span>
    </button>
    {draft && <Dialog title="选择头像" className="avatar-palette" busy={save.isPending} onClose={() => setDraft(undefined)}>
      <fieldset disabled={save.isPending}>
        <div className="avatar-preview">
          <Avatar account={{ id: user.id, avatar: draft.avatar }} size={64} />
          <div><strong>{user.displayName}</strong><p>{draft.avatar === null ? '已按账号自动分配' : '在工作空间中显示'}</p></div>
          <button type="button" aria-pressed={draft.avatar === null} onClick={() => setDraft({ ...draft, avatar: null })}>自动分配</button>
        </div>
        <PatternPicker kind="avatar" value={draft.avatar} onChange={(avatar) => setDraft({ ...draft, avatar })} />
        {save.error && <p role="alert" className="form-error">{save.error.message}</p>}
        <div className="avatar-footer">
          <button type="button" onClick={() => setDraft(undefined)}>取消</button>
          <button type="button" className="primary-button" disabled={draft.avatar === (user.avatar ?? null)}
            onClick={() => save.mutate({ ...draft, csrf: user.csrfToken })}>{save.isPending ? '保存中…' : '保存头像'}</button>
        </div>
      </fieldset>
    </Dialog>}
  </div>;
}
