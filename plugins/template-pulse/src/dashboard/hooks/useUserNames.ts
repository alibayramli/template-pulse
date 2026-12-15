import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '@backstage/frontend-plugin-api';
import type {
  Execution,
  ExecutionRollup,
} from '@abayramli/backstage-plugin-template-pulse-common';
import { executionsApiRef } from '../../api/ExecutionsApi';

export function useUserNames(
  selectedUser: string,
  choices: string[],
  users: ExecutionRollup[] | undefined,
  runs: Execution[] | undefined,
  revision: number,
) {
  const api = useApi(executionsApiRef);
  const [userNames, setUserNames] = useState<Record<string, string>>({});
  const resolved = useRef(new Set<string>());
  const userRefs = useMemo(() => {
    const refs = new Set(choices);
    if (selectedUser !== 'any') refs.add(selectedUser);
    return [...refs];
  }, [choices, selectedUser]);

  useEffect(() => {
    resolved.current.clear();
    setUserNames({});
  }, [api, revision]);

  useEffect(() => {
    if (!api.getUserNames) return undefined;
    const refs = new Set(userRefs);
    users?.forEach(row => refs.add(row.id));
    runs?.forEach(row => {
      if (row.userRef) refs.add(row.userRef);
    });
    refs.delete('unknown');
    const missing = [...refs].filter(ref => !resolved.current.has(ref));
    if (!missing.length) return undefined;
    const controller = new AbortController();
    api
      .getUserNames(missing, controller.signal)
      .then(names => {
        if (controller.signal.aborted) return;
        resolved.current = refs;
        setUserNames(previous => {
          const next = { ...names };
          for (const ref of refs) {
            if (!next[ref] && previous[ref]) next[ref] = previous[ref];
          }
          return next;
        });
      })
      .catch(() => {
        // Retained runs remain usable by reference when the catalog is down.
      });
    return () => controller.abort();
  }, [api, userRefs, users, runs, revision]);

  return { userRefs, userNames };
}
