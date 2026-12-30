/**
 * Whether a new warehouse session is marked as Knecta's (#1349). Drivers are
 * made without the settings, so the application says how to find out
 * (`SessionTagSwitch`). Until it does, and when that fails, no session is
 * marked: it then sends exactly the statements it was opened for.
 */
type Asked = () => Promise<boolean>;

let asked: Asked | null = null;

export function askBeforeTagging(ask: Asked): void {
  asked = ask;
}

/** Only for the one who asked: another application of the process keeps its own. */
export function stopTagging(ask: Asked): void {
  if (asked === ask) asked = null;
}

export async function sessionsAreTagged(): Promise<boolean> {
  try {
    return asked ? await asked() : false;
  } catch {
    return false;
  }
}
