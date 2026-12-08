import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import metadata from '../package.json';
import { ACTION_ID, ACTION_NAME } from '../src/model';

export const subActionId = '6c4913c3-6177-40eb-a365-a434bf52e1e8';
export const references = [
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\mscorlib.dll',
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.dll',
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.Core.dll',
  '.\\Newtonsoft.Json.dll',
];
export const readSource = () =>
  readFileSync(new URL('../streamerbot/action.cs', import.meta.url), 'utf8').replace(
    /\r\n?/g,
    '\n',
  );

export function encodeImport() {
  const document = {
    data: {
      actions: [
        {
          actionGroups: [],
          actions: [
            {
              byteCode: Buffer.from(readSource()).toString('base64'),
              delayStart: false,
              description: 'Persistent local stream plan API',
              enabled: true,
              id: subActionId,
              index: 0,
              name: 'STREAM PLAN API router',
              parentId: null,
              precompile: true,
              references,
              saveResultToVariable: false,
              saveToVariable: null,
              type: 99_999,
              weight: 0,
            },
          ],
          alwaysRun: false,
          collapsedGroups: [],
          concurrent: false,
          enabled: true,
          excludeFromHistory: true,
          group: 'STREAM PLAN',
          id: ACTION_ID,
          name: ACTION_NAME,
          queue: null,
          randomAction: false,
          triggers: [],
        },
      ],
      commands: [],
      queues: [],
      timers: [],
      websocketClients: [],
      websocketServers: [],
    },
    exportedFrom: '1.0.7',
    meta: {
      author: 'maseaaao.tv',
      autoRunAction: null,
      description: 'Локальный API «План эфира».',
      minimumVersion: '1.0.6',
      name: ACTION_NAME,
      version: metadata.version,
    },
    minimumVersion: '1.0.6',
    version: 10,
  };
  const compressed = gzipSync(Buffer.from(JSON.stringify(document)));
  compressed[9] = 255; // Reproducible OS byte, as in Stream Info.
  return `${Buffer.concat([Buffer.from('SBAE'), compressed]).toString('base64')}\n`;
}

export function decodeImport(code: string) {
  const buffer = Buffer.from(code.trim(), 'base64');
  if (buffer.subarray(0, 4).toString() !== 'SBAE') {
    throw new Error('Нет заголовка SBAE.');
  }
  return JSON.parse(gunzipSync(buffer.subarray(4)).toString());
}
