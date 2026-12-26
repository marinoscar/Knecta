/**
 * Full copies (CH.2, #1163): a whole state as compressed JSON, and when a
 * version gets one. No database.
 */
import { promisify } from 'util';
import { gunzip, gzip } from 'zlib';
import { HistoryStateError, type ChangeAction, type HistoryItem, type HistoryState } from './change-types';

const pack = promisify<Buffer, Buffer>(gzip);
const unpack = promisify<Buffer, Buffer>(gunzip);

/** The layout of the JSON. A reader refuses another one. */
const FORMAT = 1;

export interface PackedState {
  data: Buffer;
  rawBytes: number;
}

export async function packState(state: HistoryState): Promise<PackedState> {
  const items = [...state.items].map(([lineageId, item]) => ({ lineageId, ...item }));
  const raw = Buffer.from(JSON.stringify({ format: FORMAT, items, order: state.order }), 'utf8');
  return { data: await pack(raw), rawBytes: raw.length };
}

export async function unpackState(data: Uint8Array): Promise<HistoryState> {
  let copy: { format?: number; items: ({ lineageId: string } & HistoryItem)[]; order: HistoryState['order'] };
  try {
    copy = JSON.parse((await unpack(Buffer.from(data))).toString('utf8'));
  } catch {
    throw new HistoryStateError('snapshot_unreadable');
  }
  if (copy?.format !== FORMAT || !Array.isArray(copy.items)) throw new HistoryStateError('snapshot_unreadable');
  return { items: new Map(copy.items.map(({ lineageId, ...item }) => [lineageId, item])), order: copy.order };
}

/** Versions that replace much at once, and those that start a history. */
const FULL_COPY_ACTIONS: readonly ChangeAction[] = ['created', 'baseline', 'imported', 'restored', 'regenerated'];

/** The rules of the spec that need no comparison of states; `insertVersion` adds the others. */
export const wantsFullCopy = (version: number, action: ChangeAction, fullCopyEvery: number): boolean =>
  version % fullCopyEvery === 0 || FULL_COPY_ACTIONS.includes(action);
