'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const names = require('../lib/session-names');

const store = () => names.normalize(null);

test('a rename keeps the name it had, and coming back to it forgets it as former', () => {
    const s = store();
    assert.equal(names.note(s, 's_01', 'atlas-codex'), true);
    assert.equal(names.note(s, 's_01', 'atlas-codex'), false);
    names.note(s, 's_01', 'atlas-two');
    names.note(s, 's_01', 'atlas');
    assert.deepEqual(s.sessions.s_01.was, ['atlas-two', 'atlas-codex']);
    assert.equal(names.renames(s).get('atlas-codex'), 'atlas');
    names.note(s, 's_01', 'atlas-codex');
    assert.equal(names.renames(s).has('atlas-codex'), false);
    assert.equal(names.renames(s).get('atlas'), 'atlas-codex');
});

test('a session born with a name for an id counts that as a former name', () => {
    const s = store();
    names.note(s, 'Rigel', 'survey');
    assert.equal(names.renames(s).get('Rigel'), 'survey');
});

test('a name another session goes by, or that two sessions had, says nothing', () => {
    const s = store();
    names.note(s, 's_01', 'one-a'); names.note(s, 's_01', 'one-b');
    names.note(s, 's_02', 'one-a');
    assert.equal(names.renames(s).has('one-a'), false);
    names.note(s, 's_02', 'two-b');
    assert.equal(names.renames(s).has('one-a'), false, 'both had it');
});

test('text: only a whole name that cannot be a word, never in a path or a file name', () => {
    const say = names.speaker(new Map([['atlas-codex', 'survey'], ['Atlas', 'orbit'], ['Rigel', 'fits'], ['atlas-codex-cont', 'survey-2']]));
    assert.equal(say.text('Ask atlas-codex, or atlas-codex-cont.'), 'Ask survey, or survey-2.');
    assert.equal(say.text('Atlas data, from Rigel'), 'Atlas data, from fits', 'a star name hop gave is a name; one that is also a word is not');
    assert.equal(say.text('~/Code/atlas-codex/x atlas-codex.md atlas-codex-old'), '~/Code/atlas-codex/x atlas-codex.md atlas-codex-old');
    assert.equal(say.label('Atlas'), 'orbit');
    assert.equal(say.label('Atlas (codex)'), 'orbit (codex)');
    assert.equal(say.label('someone else'), 'someone else');
    assert.equal(say.label(null), null);
});

test('a page: what is read changes; tags, scripts and text as typed do not', () => {
    const say = names.speaker(new Map([['atlas-codex', 'survey']]));
    const page = '<h1 title="a > atlas-codex">atlas-codex</h1><script>var a="atlas-codex<b>"</script><pre>atlas-codex</pre><p>by <code>atlas-codex</code></p>';
    assert.equal(say.html(page), '<h1 title="a > atlas-codex">survey</h1><script>var a="atlas-codex<b>"</script><pre>atlas-codex</pre><p>by <code>survey</code></p>');
});

test('a script with quotes and tags in it cannot swallow the page after it', () => {
    const say = names.speaker(new Map([['atlas-codex', 'survey']]));
    const page = `<script>if (a<b) { x='</p>' + "it's" }</script><p>atlas-codex</p>`;
    assert.equal(say.html(page), `<script>if (a<b) { x='</p>' + "it's" }</script><p>survey</p>`);
});
