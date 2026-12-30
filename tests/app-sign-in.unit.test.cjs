const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createAppSignIn, page, CODE_MS } = require('../lib/app-sign-in');

const pair = () => { const v = crypto.randomBytes(32).toString('base64url'); return [v, crypto.createHash('sha256').update(v).digest('base64url')]; };
const code = (url) => new URL(url).searchParams.get('code');

test('a code works once, within its minute, and only for the app that began it', () => {
  let t = 1000;
  const s = createAppSignIn({ now: () => t });
  const [mine, challenge] = pair(), [other] = pair();
  const a = code(s.grant(challenge));
  assert.equal(s.redeem(a, mine), true);
  assert.equal(s.redeem(a, mine), false, 'once');
  const b = code(s.grant(challenge));
  assert.equal(s.redeem(b, other), false, 'another app');
  assert.equal(s.redeem(b, mine), false, 'and a wrong try spends it');
  const c = code(s.grant(challenge));
  t += CODE_MS + 1;
  assert.equal(s.redeem(c, mine), false, 'late');
  for (const bad of [undefined, '', 'x']) assert.equal(s.redeem(bad, mine), false);
});

test('only a real challenge reaches the page', () => {
  const s = createAppSignIn();
  assert.equal(s.validChallenge(pair()[1]), true);
  for (const bad of ['', 'x', '"</script>'.padEnd(43, 'a'), null, {}]) assert.equal(s.validChallenge(bad), false);
  assert.match(page({ challenge: 'c', ready: false }), /No passkey for this address yet/);
});
