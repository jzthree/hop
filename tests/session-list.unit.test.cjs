'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createSingleFlight } = require('../lib/hay-host-watchdog');

// Exercise the CLI functions with a countable host and hook records.
const source = fs.readFileSync(path.join(__dirname, '..', 'hop'), 'utf8');
function functions(names, context) {
    const code = names.map(name => {
        const start = source.search(new RegExp('^(?:async )?function[*]? ' + name + '\\(', 'm'));
        assert.notEqual(start, -1, name);
        return source.slice(start, source.indexOf('\n}', start) + 2);
    }).join('\n');
    return vm.runInNewContext(code + '\n({' + names.join(',') + '})', context);
}

function runtimeFixture() {
    const host = { pid: 10, port: 1000, homeHash: 'local' };
    const state = { inspections: 0, recoveries: 0, available: true, rooms: [] };
    const context = {
        reconcileCached: {},
        isExternalTerminalBackend: () => true, hayHostEnsureFlight: createSingleFlight(),
        hayHostState: host, HAY_HOST_HOME_HASH: host.homeHash,
        inspectExternalHayHosts: async () => {
            state.inspections++;
            if (state.invalidate && state.inspections === 1) {
                context.reconcileCached = {};
                return [{ host, rooms: [{ id: 'outdated' }] }];
            }
            return [
                { host: { ...host, homeHash: 'elsewhere' }, rooms: [{ id: 'other' }] },
                ...(state.available ? [{ host, rooms: state.rooms }] : [])
            ];
        },
        markExternalHayHostResponsive: h => h,
        recoverExternalHayHost: async h => { state.recoveries++; state.available = true; return h; },
        readDurableIdentity: () => null, getSessionConfig: () => null, getRuntimeSessionMetadata: () => null,
        activeSessions: {}, runtimeSessionMetadata: new Map(), reportedNameCollisions: new Map(),
        toDisplaySessionName: s => s, rememberRuntimeSessionMetadata() {}, rememberExternalRuntimeSession() {},
        writeHayHostStateFile() {}, resolveSessionWorkspaceName() {}, defaultAgentPermitted() { return false; },
        log() {}, YELLOW: ''
    };
    const api = functions([
        'reconcileExternalRuntimeSessionsUncached', 'ensureExternalHayHostReadyOnce',
        'ensureExternalHayHostReady', 'fetchExternalHayRuntimeRooms', 'hostBelongsToCurrentHome',
        'choosePreferredHayHost'
    ], context);
    return { state, host, api };
}

test('a healthy host supplies rooms once per reconciliation, even alongside another ready check', async () => {
    const { state, host, api } = runtimeFixture();
    state.rooms = [{ id: 'first' }];
    const [result, ready] = await Promise.all([api.reconcileExternalRuntimeSessionsUncached(), api.ensureExternalHayHostReady()]);
    assert.equal(ready, host);
    assert.equal(result.rooms.length, 1);
    assert.equal(result.rooms[0].id, 'first');
    assert.equal(state.inspections, 1);
    state.rooms = [{ id: 'second' }];
    const next = await api.reconcileExternalRuntimeSessionsUncached();
    assert.equal(next.rooms[0].id, 'second');
    assert.equal(state.inspections, 2);
    assert.equal(state.recoveries, 0);
});

test('a room change during a host read prevents the obsolete result from being used', async () => {
    const { state, api } = runtimeFixture();
    state.invalidate = true;
    state.rooms = [{ id: 'current' }];
    const result = await api.reconcileExternalRuntimeSessionsUncached();
    assert.equal(result.rooms[0].id, 'current');
    assert.equal(state.inspections, 2);
});

test('a poll joining a health check started before a room change still sees the new room', async () => {
    const { state, api } = runtimeFixture();
    state.invalidate = true;
    state.rooms = [{ id: 'current' }];
    const ready = api.ensureExternalHayHostReady();
    // Start the poll after invalidation but before the shared probe returns.
    await Promise.resolve();
    assert.equal(state.inspections, 1);
    const result = await api.reconcileExternalRuntimeSessionsUncached();
    await ready;
    assert.equal(result.rooms[0].id, 'current');
    assert.equal(state.inspections, 2);
});

test('an empty healthy host is valid and recovery gets a fresh room list', async () => {
    const { state, api } = runtimeFixture();
    assert.equal((await api.reconcileExternalRuntimeSessionsUncached()).runtimeAvailable, true);
    assert.equal(state.inspections, 1);
    state.available = false;
    state.rooms = [{ id: 'restored' }];
    const result = await api.reconcileExternalRuntimeSessionsUncached();
    assert.equal(result.rooms[0].id, 'restored');
    assert.equal(state.inspections, 3);
    assert.equal(state.recoveries, 1);
});

test('a session row reads each agent record once and the next row sees a changed conversation', () => {
    const hits = { turn: 0, claude: 0, agy: 0 };
    let claude = null, agy = null;
    const api = functions(['sessionAgentFields', 'sessionAgentKind', 'sessionAgentSource', 'modelTranscript', 'sessionAgentModel', 'sessionAgentHome'], {
        getRuntimeSessionMetadata: () => null,
        pluginRecordIsCurrent: () => null, agents: require('../lib/agents'),
        agyRecordIsCurrent: () => { hits.agy++; return agy; },
        readClaudeSessionRecord: () => { hits.claude++; return claude; },
        readTurnInfo: () => ({ sessionId: 'turn-' + ++hits.turn, agent: 'codex' }),
        agentModelPathCache: new Map(), findCodexRolloutById: id => id, tailModel: file => file,
        resolveClaudeTranscriptPath: rec => rec.sessionId, agyHomeDirOf: () => null, GEMINI_HOME: '/agy',
        agentHomesLib: { describeAgentHome: dir => dir }, os: { homedir: () => '/home' }, fs: { existsSync: () => true }
    });
    assert.equal(api.sessionAgentFields('x', {}).agentModel, 'turn-1');
    assert.equal(api.sessionAgentFields('x', {}).agentModel, 'turn-2');
    claude = { sessionId: 'third', configDir: '/account' };
    const row = api.sessionAgentFields('x', {});
    assert.equal(row.agent, 'claude');
    assert.equal(row.agentHome, '/account');
    assert.equal(row.agentModel, 'third');
    agy = { model: 'fourth' };
    assert.equal(api.sessionAgentFields('x', {}).agentModel, 'fourth');
    assert.deepEqual(hits, { turn: 2, claude: 3, agy: 4 });
});

test('phase checks use the known host, sharing a screen read and falling back when it fails', async () => {
    const reads = [], probes = [];
    const api = functions(['screenWorkingOf', 'readComposerScreen'], {
        screenWorkingMemo: new Map(), screenSaysWorking: require('../lib/agent-phase').screenSaysWorking,
        stripAnsiForSearch: s => s, isExternalTerminalBackend: () => true,
        hayHostState: { pid: 10 }, isProcessAlive: () => true,
        fetchHayRoomSerializedScreen: async id => {
            reads.push(id);
            return id === 'first' ? { data: 'esc to interrupt' } : null;
        },
        callExternalHayHostApi: async url => {
            probes.push(url);
            return { data: { data: 'done' } };
        }
    });
    assert.deepEqual(await Promise.all([api.screenWorkingOf('first'), api.screenWorkingOf('first')]), [true, true]);
    assert.equal(await api.screenWorkingOf('second'), false);
    assert.deepEqual(reads, ['first', 'second']);
    assert.deepEqual(probes, ['/rooms/second/serialized']);
});

function modelReader() {
    let data, bytes;
    const api = functions(['tailModel', 'lastModelIn'], {
        agentModelCache: new Map(), Buffer,
        fs: {
            statSync: () => ({ size: data.length }),
            openSync: () => 1, closeSync() {},
            readSync(fd, dst, offset, count, start) {
                bytes += count;
                return data.copy(dst, offset, start, start + count);
            }
        }
    });
    return text => {
        data = Buffer.from(text);
        bytes = 0;
        return { model: api.tailModel('log'), bytes };
    };
}

test('first model read is small and a later switch is visible without rescanning the file', () => {
    const read = modelReader();
    const text = '{"model":"first"}' + ' '.repeat(2 * 1024 * 1024) +
        '{"model":"second"}\n{"model":"<synthetic>"}\n{"model":"auto-review"}';
    assert.deepEqual(read(text), { model: 'second', bytes: 32 * 1024 });
    assert.deepEqual(read(text), { model: 'second', bytes: 0 });
    const next = read(text + '\n{"model":"third"}');
    assert.equal(next.model, 'third');
    assert.ok(next.bytes < 1024);
    assert.equal(read('{"model":"after-truncation"}').model, 'after-truncation');
});

test('the small read falls back across chunk boundaries and long stretches of tool output', () => {
    for (const length of [32 * 1024 - 8, 1024 * 1024 - 8, 3 * 1024 * 1024]) {
        const read = modelReader();
        const text = '{"model":"previous"}\n{"model":"current"}' + ' '.repeat(length);
        assert.equal(read(text).model, 'current');
    }
});

function startupFixture() {
    const state = { turns: 0, scanned: 0, labels: [], files: new Set(), now: 0 };
    const agentModelPathCache = new Map();
    const records = new Map([['live', { sessionId: 'a', cwd: 'expected' }], ['parked', { sessionId: 'b', cwd: 'expected' }]]);
    const folders = Array.from({ length: 90 }, (_, i) => 'dir-' + i);
    const api = functions(['warmSessionModels', 'scanInSlices', 'scanSessionModels', 'scanStoppedDurableSessions', 'finishScan',
        'listStoppedDurableSessions', 'resolveClaudeTranscriptPath', 'claudeTranscriptSearch', 'modelTranscript', 'sessionAgentModel'], {
        runtimeSessionMetadata: new Map([['live', {}]]), sessionStore: { sessions: { live: {}, saved: {} } },
        stoppedDurableCache: {}, CLAUDE_SESSIONS_DIR: 'meta', SESSION_NAME_RE: /^\w+$/,
        readClaudeSessionMeta: name => ({ archived: name === 'parked' }),
        fs: {
            statSync: () => ({ mtimeMs: 9 }),
            readdirSync: dir => dir === 'meta' ? ['parked.meta', 'other.meta'] : folders,
            existsSync: file => state.files.has(file)
        },
        path, agentModelPathCache, transcriptWalks: new Map(),
        sessionAgentSource(name) {
            return records.has(name) ? { agent: 'claude', claude: records.get(name) }
                : { agent: 'codex', turn: { sessionId: name } };
        },
        claudeProjectDirCandidates: cwd => [cwd], claudeConfigRootsForRestore: () => ['/base'],
        findClaudeTranscriptIn(dir, id) {
            state.scanned++;
            const file = path.join(dir, id);
            return state.files.has(file) ? file : null;
        },
        findCodexRolloutById: id => '/codex/' + id,
        tailModel: file => { state.labels.push(file); return file; },
        Date: { now: () => state.now }, performance: { now: () => state.scanned },
        setImmediate: fn => { state.turns++; setImmediate(fn); }
    });
    return { api, state, records, agentModelPathCache };
}

test('startup yields during a long search and covers live, saved and parked sessions once', async () => {
    const { api, state, records } = startupFixture();
    state.files.add('/base/projects/dir-89/a');
    state.files.add('/base/projects/expected/b');
    await api.warmSessionModels();
    assert.ok(state.turns > 1);
    assert.deepEqual(state.labels, ['/base/projects/dir-89/a', '/codex/saved', '/base/projects/expected/b']);
    assert.deepEqual([...api.listStoppedDurableSessions()], ['parked']);
    assert.equal(api.resolveClaudeTranscriptPath(records.get('live')), '/base/projects/dir-89/a');
});

test('a warmup miss neither masks a new transcript nor changes a full restore search', async () => {
    const { api, state, records } = startupFixture();
    await api.warmSessionModels();
    const rec = records.get('live');
    const source = { agent: 'claude', claude: rec };
    const before = state.scanned;
    assert.equal(api.sessionAgentModel('live', source), null);
    assert.equal(state.scanned - before, 1, 'reuse the deep miss but check the expected folder');
    assert.equal(api.sessionAgentModel('live', source), null);
    assert.equal(state.scanned - before, 1, 'ordinary polls do not repeat the miss');
    state.files.add('/base/projects/dir-55/a');
    assert.equal(api.resolveClaudeTranscriptPath(rec), '/base/projects/dir-55/a');
    state.files.add('/base/projects/expected/a');
    state.now += 15_001;
    assert.equal(api.sessionAgentModel('live', source), '/base/projects/expected/a');
});

test('an expired transcript miss retries once in slices while restore can still search immediately', async () => {
    const { api, state, records } = startupFixture();
    await api.warmSessionModels();
    const rec = records.get('live');
    const poll = () => api.resolveClaudeTranscriptPath(rec, { recentMiss: true });
    state.now += 21 * 60_000;
    const before = state.scanned;
    const turns = state.turns;
    assert.equal(poll(), null);
    assert.equal(poll(), null);
    assert.equal(state.scanned, before + 2, 'only check the expected folder on the polling turn');
    assert.equal(state.turns, turns + 1, 'one retry for both polls');
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(state.scanned > before + 2 && state.scanned < before + 90);
    // The background walk already passed dir-0. A full search finds the new
    // transcript and the older walk must not replace that result with a miss.
    state.files.add('/base/projects/dir-0/a');
    assert.equal(api.resolveClaudeTranscriptPath(rec), '/base/projects/dir-0/a');
    for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(poll(), '/base/projects/dir-0/a');
});

test('overlapping polls share local work and keep linked machines out of local-only results', async () => {
    let captures = 0, renders = 0;
    const api = functions(['pollSessionList'], {
        sessionPollFlight: createSingleFlight(),
        listAllSessionEntriesRuntimeFirst: async () => {
            captures++;
            return { activeDisplayNames: ['local'], runtimeAvailable: true };
        },
        localSessionRows: async () => { renders++; return [{ displayName: 'local' }]; },
        machines: { remoteSessions: async () => [{ displayName: 'other', active: true }] }
    });
    const [a, b, local] = await Promise.all([api.pollSessionList(true), api.pollSessionList(true), api.pollSessionList(false)]);
    assert.equal(captures, 1);
    assert.equal(renders, 1);
    for (const result of [a, b]) {
        assert.deepEqual([...result.activeSessionNames], ['local', 'other']);
        assert.deepEqual(result.sessions.map(s => s.displayName), ['local', 'other']);
    }
    assert.deepEqual([...local.activeSessionNames], ['local']);
    assert.deepEqual(local.sessions.map(s => s.displayName), ['local']);
});

test('a poll during a slow screen read captures a newer list', async () => {
    let release, name = 'before';
    const gate = new Promise(resolve => { release = resolve; });
    const api = functions(['pollSessionList'], {
        sessionPollFlight: createSingleFlight(),
        listAllSessionEntriesRuntimeFirst: async () => ({ activeDisplayNames: [name] }),
        localSessionRows: async snapshot => {
            if (snapshot.activeDisplayNames[0] === 'before') await gate;
            return snapshot.activeDisplayNames;
        }
    });
    const earlier = api.pollSessionList(false);
    await new Promise(resolve => setImmediate(resolve));
    name = 'after';
    const newer = await api.pollSessionList(false);
    release();
    assert.deepEqual(newer.sessions, ['after']);
    assert.deepEqual((await earlier).sessions, ['before']);
});
