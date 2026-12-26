/**
 * Full copies (CH.2, #1163): a whole state as compressed JSON, and when a
 * version gets one. No database.
 */
import { promisify } from 'util';
import { gunzip, gzip } from 'zlib';
import { runYielding, type Steps } from '../common/utils/yield-to-event-loop';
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
  const raw = await runYielding(rawSteps(state));
  return { data: await pack(raw), rawBytes: raw.length };
}

/** Items written as one piece of the JSON: a large state is not one string, nor one long block of the main thread. */
const PIECE_ITEMS = 500;

function* rawSteps(state: HistoryState): Steps<Buffer> {
  const pieces: Buffer[] = [Buffer.from(`{"format":${FORMAT},"items":[`)];
  let piece: string[] = [];
  let written = 0;
  const end = () => {
    if (piece.length > 0) pieces.push(Buffer.from(`${written > piece.length ? ',' : ''}${piece.join(',')}`, 'utf8'));
    piece = [];
  };
  for (const [lineageId, item] of state.items) {
    piece.push(JSON.stringify({ lineageId, ...item }));
    written++;
    if (piece.length === PIECE_ITEMS) {
      end();
      yield;
    }
  }
  end();
  pieces.push(Buffer.from(`],"order":${JSON.stringify(state.order)}}`, 'utf8'));
  return Buffer.concat(pieces);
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
