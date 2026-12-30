/**
 * Whether "How it fits together" is open, remembered in this browser per person
 * (as `insightsPrefs.ts` does). Without a choice it is open, and closed on a
 * phone. A browser that refuses storage keeps the default.
 */
import { useContext, useState } from 'react';
import { useMediaQuery, useTheme } from '@mui/material';
import { AuthContext } from '../../contexts/AuthContext';

const key = (userId: string | undefined) => `knecta.dataFlow.${userId || 'anonymous'}`;

export function useDataFlowOpen(): [boolean, (open: boolean) => void] {
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const userId = useContext(AuthContext)?.user?.id;
  const [chosen, setChosen] = useState<boolean | null>(null);

  let stored: boolean | null = null;
  try {
    const raw = window.localStorage.getItem(key(userId));
    stored = raw === 'open' ? true : raw === 'closed' ? false : null;
  } catch {
    stored = null;
  }

  const set = (open: boolean) => {
    setChosen(open);
    try {
      window.localStorage.setItem(key(userId), open ? 'open' : 'closed');
    } catch {
      /* the choice lasts for this visit */
    }
  };
  return [chosen ?? stored ?? !phone, set];
}
