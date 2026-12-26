/** A full copy of the state is stored every this many versions (docs/specs/CHANGE-HISTORY.md, "Full copies"). */
const FULL_COPY_EVERY = 25;

/** The one place that says how often. CH.10 (#1171) reads the setting here. */
export async function fullCopyEvery(): Promise<number> {
  return FULL_COPY_EVERY;
}
