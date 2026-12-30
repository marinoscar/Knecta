import { Chip } from '@mui/material';
import { EditOutlined, GroupOutlined, LockOutlined, PublicOutlined, VisibilityOutlined } from '@mui/icons-material';

import type { GrantLevel, ItemAccess } from '../../types';

export const LEVEL_LABEL: Record<GrantLevel, string> = { use: 'Can use', edit: 'Can edit' };
const LEVEL_ICON = { use: VisibilityOutlined, edit: EditOutlined };

const SHARED = {
  private: { label: 'Private', Icon: LockOutlined },
  some: { label: 'Shared', Icon: GroupOutlined },
  everyone: { label: 'Everyone', Icon: PublicOutlined },
};

/** Whom the reader's own item reaches, or what they may do with someone else's. */
export function AccessChip({ access, size = 'small' }: { access: ItemAccess | undefined; size?: 'small' | 'medium' }) {
  if (!access) return null;
  const { label, Icon } =
    access.level === 'owner' ? SHARED[access.shared ?? 'private'] : { label: LEVEL_LABEL[access.level], Icon: LEVEL_ICON[access.level] };
  return <Chip size={size} variant="outlined" icon={<Icon />} label={label} />;
}
