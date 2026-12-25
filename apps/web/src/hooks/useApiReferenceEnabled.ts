import { useEffect, useState } from 'react';

import { getApiDocsStatus } from '../services/apiDocs';

/** True once the API says its reference is on; false while loading, when it is off and when the call fails. */
export function useApiReferenceEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let active = true;
    getApiDocsStatus()
      .then((status) => {
        if (active) setEnabled(status?.enabled === true);
      })
      .catch(() => {
        // Only a link depends on this: no link, and nothing to report.
      });
    return () => {
      active = false;
    };
  }, []);

  return enabled;
}
