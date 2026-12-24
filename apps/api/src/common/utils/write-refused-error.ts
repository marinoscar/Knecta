/**
 * Whoever asked for a long work may no longer write what it is about to write
 * (#772): thrown by a hook of the caller, inside or before a write. It ends the
 * work and reaches the caller as it is; no step takes it for a batch that failed.
 */
export class WriteRefusedError extends Error {}
