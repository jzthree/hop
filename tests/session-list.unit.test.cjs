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
        const start = source.search(new RegExp('^(?:async )?function ' + name + '\\(', 'm'));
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
    const api = functions(['sessionAgentFields', 'sessionAgentKind', 'sessionAgentSource', 'sessionAgentModel', 'sessionAgentHome'], {
        getRuntimeSessionMetadata: () => null,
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
