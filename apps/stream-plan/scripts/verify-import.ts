import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import metadata from '../package.json';
import { ACTION_ID, ACTION_NAME } from '../src/model';
import { decodeImport, readSource, references, subActionId } from './import-code';

const path =
  process.argv[2] ?? new URL('../../../dist/stream-plan/streamerbot-import.txt', import.meta.url);
const decoded = decodeImport(readFileSync(path, 'utf8'));
assert.equal(decoded.exportedFrom, '1.0.7');
assert.equal(decoded.minimumVersion, '1.0.6');
assert.equal(decoded.meta.minimumVersion, decoded.minimumVersion);
assert.equal(decoded.meta.version, metadata.version);
assert.equal(decoded.meta.autoRunAction, null);
assert.equal(decoded.data.actions.length, 1);
assert.deepEqual(decoded.data.queues, []);
assert.deepEqual(decoded.data.commands, []);
assert.deepEqual(decoded.data.timers, []);
const [action] = decoded.data.actions;
assert.equal(action.id, ACTION_ID);
assert.equal(action.name, ACTION_NAME);
assert.equal(action.enabled, true);
assert.equal(action.concurrent, false);
assert.equal(action.queue, null);
assert.deepEqual(action.triggers, []);
assert.equal(action.actions.length, 1);
const [code] = action.actions;
assert.equal(code.id, subActionId);
assert.equal(code.type, 99_999);
assert.equal(code.precompile, true);
assert.deepEqual(code.references, references);
assert.equal(Buffer.from(code.byteCode, 'base64').toString(), readSource());
console.log(
  'Импорт Streamer.bot: SBAE, версии, GUID, очередь, триггеры, C# и references проверены.',
);
