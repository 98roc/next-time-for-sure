import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientAddress } from './client-address.js';

test('直连、未受信代理及多值头不能指定来源', async () => {
  const peer = '192.0.2.10';
  const user = '198.51.100.20';
  assert.equal(await clientAddress(peer, user, undefined), peer);
  assert.equal(await clientAddress(peer, user, async () => ['192.0.2.11']), peer);
  assert.equal(await clientAddress(peer, [user, user], async () => [peer]), peer);
  assert.equal(await clientAddress(peer, user + ', ' + peer, async () => [peer]), peer);
  assert.equal(await clientAddress(peer, user, async () => { throw new Error('DNS unavailable'); }), peer);
});

test('只有来源为 Web Pod 且网关覆盖的单一合法 IP 才可用作来源', async () => {
  const trusted = async () => ['192.0.2.10', '192.0.2.11'];
  assert.equal(await clientAddress('::ffff:192.0.2.10', '198.51.100.20', trusted), '198.51.100.20');
  assert.equal(await clientAddress('192.0.2.11', '2001:db8::5', trusted), '2001:db8::5');
  assert.equal(await clientAddress('192.0.2.11', 'invalid', trusted), '192.0.2.11');
});
