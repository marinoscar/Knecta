/**
 * A new semantic model from a workbook (#1266): the import dialog with a name
 * and, when the file's sources are not known, the question which connection
 * each one is. Mounted while open.
 */
import { useState } from 'react';
import { TextField } from '@mui/material';
import { useCatalogTree } from '../semantic-models/wizard/useCatalogTree';
import { NewModelSourceStep } from '../semantic-models/interchange/NewModelSourceStep';
import { answersForRequest, isAnswered, MAX_MODEL_NAME, mergeAsked, resolveAnswers, UNNAMED, type SourceName } from '../semantic-models/interchange/newModelSources';
import type { ExcelReport } from '../../services/excelWorkbooks';
import { ExcelImportDialog, type ExcelImportDialogProps } from './ExcelImportDialog';

/** The report's sources without a connection, as the source question asks them. */
export function unmappedSources(unmapped: ExcelReport['unmapped']): SourceName[] {
  return (unmapped ?? []).map(({ key, datasets }) => ({
    name: key || UNNAMED,
    databases: key ? [key] : [],
    datasets: Array.isArray(datasets) ? datasets : [],
  }));
}

export function NewModelExcelDialog(props: ExcelImportDialogProps) {
  const tree = useCatalogTree();
  const [name, setName] = useState('');
  const [ownName, setOwnName] = useState(false);
  const [asked, setAsked] = useState<SourceName[]>([]);
  const [connectionOf, setConnectionOf] = useState<ReadonlyMap<string, string>>(new Map());
  const [databaseOf, setDatabaseOf] = useState<ReadonlyMap<string, string>>(new Map());

  const unmapped = props.check.job?.report?.unmapped;
  const [seen, setSeen] = useState<ExcelReport['unmapped']>(undefined);
  // Adjusted while rendering: what was asked before stays, so its answers go with the import
  if (unmapped && unmapped !== seen) {
    setSeen(unmapped);
    setAsked((before) => mergeAsked(before, unmappedSources(unmapped)));
  }

  const usable = tree.connections.filter((c) => c.capabilities.discovery);
  const answers = resolveAnswers(asked, { connections: connectionOf, databases: databaseOf }, usable, tree.databases);

  return (
    <ExcelImportDialog
      {...props}
      newSubject={{
        ready: !!name.trim(),
        sourcesReady: answers.every(isAnswered),
        request: () => ({ ...(name.trim() ? { name: name.trim() } : {}), ...answersForRequest(answers) }),
        onFile: (file) => {
          if (!ownName) setName(file.name.replace(/\.xlsx$/i, '').slice(0, MAX_MODEL_NAME));
        },
        fields: (
          <TextField
            label="Name of the model"
            required
            fullWidth
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setOwnName(e.target.value !== '');
            }}
            inputProps={{ maxLength: MAX_MODEL_NAME }}
          />
        ),
        sources:
          asked.length > 0 ? (
            <NewModelSourceStep
              answers={answers}
              tree={tree}
              usable={usable}
              disabled={false}
              onConnection={(source, connectionId) => {
                setConnectionOf(new Map(connectionOf).set(source.name, connectionId));
                const databases = new Map(databaseOf);
                databases.delete(source.name);
                setDatabaseOf(databases);
              }}
              onDatabase={(source, database) => setDatabaseOf(new Map(databaseOf).set(source.name, database))}
            />
          ) : null,
      }}
    />
  );
}
