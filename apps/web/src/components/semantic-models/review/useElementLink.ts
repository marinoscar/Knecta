/**
 * `?element=<key>` on the Metrics and Relationships tabs opens that element's
 * panel: the address `elementLink` builds and the Ontology Doctor links to
 * (OD.8). The element is looked up by its key, also when it is not on the
 * page of the list on screen. The param is dropped once read, so closing the
 * panel stays closed.
 */
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { listElements, type ModelElement } from '../../../services/semanticModelElements';
import { kindWord } from '../../shell/flowText';

export interface ElementLinkOptions {
  modelId: string;
  kind: 'metric' | 'relationship';
  onFound: (element: ModelElement) => void;
  onMissing: (message: string) => void;
}

export function useElementLink({ modelId, kind, onFound, onMissing }: ElementLinkOptions): void {
  const [params, setParams] = useSearchParams();
  const key = params.get('element');
  const handlers = useRef({ onFound, onMissing });
  handlers.current = { onFound, onMissing };

  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    // The key of a metric declared on a dataset is `dataset::name`; the search reads names.
    const name = key.split('::').pop() ?? key;
    listElements(modelId, { kind, q: name, pageSize: 100 })
      .then((page) => {
        if (!live) return;
        const found = page.items.find((e) => e.key === key);
        if (found) handlers.current.onFound(found);
        else handlers.current.onMissing(`The ${kindWord(kind)} ${name} is not in this model any more`);
      })
      .catch(() => live && handlers.current.onMissing(`The ${kindWord(kind)} ${name} could not be opened`))
      .finally(() => {
        if (!live) return;
        setParams(
          (cur) => {
            const next = new URLSearchParams(cur);
            next.delete('element');
            return next;
          },
          { replace: true },
        );
      });
    return () => {
      live = false;
    };
  }, [modelId, kind, key, setParams]);
}
