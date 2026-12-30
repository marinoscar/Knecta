import type { ItemAccess } from '../../types';
import { useMyId } from './useItemAccess';

/** Whose an item is, in a list: "You", a name, or a dash when nobody owns it. */
export function OwnerName({ access }: { access: ItemAccess | undefined }) {
  const myId = useMyId();
  if (!access?.owner) return <>-</>;
  return <>{access.owner.id === myId ? 'You' : (access.owner.displayName ?? 'Name not known')}</>;
}
