/**
 * Opens the concept form from anywhere inside the ontology's Graph tab
 * (BF.4, #1231): the toolbar's "New concept", the drawer's "Edit", or an
 * empty state.
 *
 *     const { openNew, openEdit } = useConceptForm();
 *
 * The panel that owns the screen passes handlers once
 * (`useConceptForm({ onSaved, onOpenYaml })`), so an opener needs none. After
 * a save the confirmation links to the version it stored in the history.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Snackbar } from '@mui/material';
import type { MappingStatus } from '../../../../services/businessOntology';
import { businessHistoryPaths } from '../../../history/historyPaths';
import { savedText } from './conceptFormModel';
import { ConceptFormDrawer, VersionLink, type ConceptFormRequest, type ConceptFormSaved } from './ConceptFormDrawer';

export interface ConceptFormHandlers {
  onSaved: (saved: ConceptFormSaved) => void;
  /** Open the YAML tab of a concept. */
  onOpenYaml: (name: string) => void;
}

export interface ConceptFormOpener {
  /** `domain`: chosen when the form opens. Anything but a name (a click event) is ignored. */
  openNew: (domain?: string | null) => void;
  /** `status`: the concept's data status, shown in the form. */
  openEdit: (name: string, status?: MappingStatus | null) => void;
}

interface ContextValue extends ConceptFormOpener {
  handlers: React.MutableRefObject<ConceptFormHandlers | null>;
}

const ConceptFormContext = createContext<ContextValue | null>(null);

export function ConceptFormProvider({ ontologyId, children }: { ontologyId: string; children: ReactNode }) {
  const navigate = useNavigate();
  const handlers = useRef<ConceptFormHandlers | null>(null);
  const [open, setOpen] = useState(false);
  // Each opening is a form of its own; the last request stays while the panel slides away.
  const [request, setRequest] = useState<{ key: number; value: ConceptFormRequest }>({ key: 0, value: { mode: 'new' } });
  const [saved, setSaved] = useState<ConceptFormSaved | null>(null);

  const start = useCallback((value: ConceptFormRequest) => {
    setSaved(null);
    setRequest((r) => ({ key: r.key + 1, value }));
    setOpen(true);
  }, []);
  const value = useMemo<ContextValue>(
    () => ({ handlers, openNew: (domain) => start({ mode: 'new', domain: typeof domain === 'string' ? domain : null }), openEdit: (name, status) => start({ mode: 'edit', name, status }) }),
    [start],
  );
  const openVersion = (version: number) => navigate(businessHistoryPaths(ontologyId).version(version));

  return (
    <ConceptFormContext.Provider value={value}>
      {children}
      <ConceptFormDrawer
        key={request.key}
        ontologyId={ontologyId}
        open={open}
        request={request.value}
        onClose={() => setOpen(false)}
        onSaved={(result) => {
          if (!result.another) {
            setOpen(false);
            setSaved(result);
          }
          handlers.current?.onSaved(result);
        }}
        onOpenYaml={(name) => {
          setOpen(false);
          handlers.current?.onOpenYaml(name);
        }}
        onOpenVersion={openVersion}
      />
      <Snackbar open={saved !== null} autoHideDuration={10000} onClose={(_e, reason) => reason !== 'clickaway' && setSaved(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity="success" variant="filled" onClose={() => setSaved(null)} sx={{ width: '100%', alignItems: 'center', overflowWrap: 'anywhere' }}>
          {saved?.unchanged && `${saved.concept.displayName ?? saved.concept.name} is as it was: nothing changed, so there is no new version.`}
          {saved && !saved.unchanged && (
            <>
              {savedText(saved.concept)} <VersionLink onClick={() => openVersion(saved.concept.layerVersion)} />
            </>
          )}
        </Alert>
      </Snackbar>
    </ConceptFormContext.Provider>
  );
}

/** The opener of the concept form. Handlers are given once, by the panel that owns the screen. */
export function useConceptForm(own?: ConceptFormHandlers): ConceptFormOpener {
  const context = useContext(ConceptFormContext);
  if (!context) throw new Error('useConceptForm needs a ConceptFormProvider above it');
  const { handlers } = context;
  useEffect(() => {
    if (own) handlers.current = own;
  });
  return context;
}
