/**
 * A new semantic model from a workbook (#1266) or a YAML or JSON file (OSL.14): the import dialog with a name
 * and, when the file's sources are not known, the question which connection
 * each one is. Mounted while open.
 */
import { useRef, useState } from 'react';
import { TextField } from '@mui/material';
import { useCatalogTree } from '../semantic-models/wizard/useCatalogTree';
import { NewModelSourceStep } from '../semantic-models/interchange/NewModelSourceStep';
import { answersForRequest, isAnswered, MAX_MODEL_NAME, mergeAsked, resolveAnswers, UNNAMED, modelNameFrom, withDatabases, type SourceAnswer, type SourceName } from '../semantic-models/interchange/newModelSources';
import type { ExcelReport, NewModelExcelFields } from '../../services/excelWorkbooks';
import { ExcelImportDialog, type ExcelImportDialogProps } from './ExcelImportDialog';

/** Stands for "no earlier report": the first check of a fresh dialog is then read. */
const NO_REPORT: ExcelReport = { valid: false, file: { name: '' } };

/** The report's sources without a connection, as the source question asks them. */
export function unmappedSources(unmapped: ExcelReport['unmapped']): SourceName[] {
  return (unmapped ?? []).map(({ key, datasets, databases }) => ({ name: key || UNNAMED, databases: databases ?? [], datasets: datasets ?? [] }));
}

/** What is asked after a check: its unmapped sources, and those that have to keep their databases. */
function askedAfter(before: readonly SourceName[], report: ExcelReport): SourceName[] {
  let asked = mergeAsked(before, unmappedSources(report.unmapped));
  for (const { key, databases } of report.severalDatabases ?? []) {
    const name = key || UNNAMED;
    asked = asked.some((s) => s.name.toLowerCase() === name.toLowerCase())
      ? withDatabases(asked, { name, databases })
      : [...asked, { name, databases, datasets: [] }];
  }
  return asked;
}

/** What an earlier check was told, with what the person answered since on top. */
function requestOf(name: string, answers: SourceAnswer[], carried: ExcelReport['choices']): NewModelExcelFields {
  const given = answersForRequest(answers);
  const sourceMap = { ...carried?.sourceMap, ...given.sourceMap };
  const defaultSource = given.defaultSource ?? carried?.defaultSource;
  return {
    ...(name.trim() ? { name: name.trim() } : {}),
    ...(Object.keys(sourceMap).length > 0 ? { sourceMap } : {}),
    ...(defaultSource ? { defaultSource } : {}),
  };
}

export function NewModelExcelDialog(props: ExcelImportDialogProps) {
  const tree = useCatalogTree();
  const [name, setName] = useState('');
  /** A ref: the name in a file arrives after the file is read. */
  const ownName = useRef(false);
  const words = props.subject.words;
  const [asked, setAsked] = useState<SourceName[]>([]);
  const [connectionOf, setConnectionOf] = useState<ReadonlyMap<string, string>>(new Map());
  const [databaseOf, setDatabaseOf] = useState<ReadonlyMap<string, string>>(new Map());

  const report = props.check.job?.report;
  const [seen, setSeen] = useState<ExcelReport | null>(null);
  // Adjusted while rendering: what was asked before stays, so its answers go with the import.
  // Not for a dialog opened for another file: that starts empty.
  if (report && report !== seen && (seen !== null || !props.fresh)) {
    setSeen(report);
    setAsked((before) => askedAfter(before, report));
    const { choices } = report;
    if (choices) {
      // A dialog opened again shows what the check was asked
      if (!name) setName(choices.name);
      const connections = new Map(connectionOf);
      for (const [key, target] of Object.entries(choices.sourceMap ?? {})) if (!connections.has(key)) connections.set(key, target.connectionId);
      if (choices.defaultSource && !connections.has(UNNAMED)) connections.set(UNNAMED, choices.defaultSource.connectionId);
      setConnectionOf(connections);
    }
  }

  const usable = tree.connections.filter((c) => c.capabilities.discovery);
  const answers = resolveAnswers(asked, { connections: connectionOf, databases: databaseOf }, usable, tree.databases);

  return (
    <ExcelImportDialog
      {...props}
      newSubject={{
        ready: !!name.trim(),
        sourcesReady: answers.every(isAnswered),
        request: (carried) => requestOf(name, answers, carried),
        onFile: (file) => {
          if (!ownName.current) {
            setName(file.name.replace(/\.(xlsx|ya?ml|json)$/i, '').slice(0, MAX_MODEL_NAME));
            // A document usually states the name itself
            if (words?.kind === 'yaml') {
              void file.text().then((text) => {
                const inside = modelNameFrom(text, file.name);
                if (inside && !ownName.current) setName(inside);
              });
            }
          }
          // Another file: its sources are asked anew, and reports are read from its check on
          setAsked([]);
          setConnectionOf(new Map());
          setDatabaseOf(new Map());
          setSeen(report ?? NO_REPORT);
        },
        fields: (
          <TextField
            label="Name of the model"
            required
            fullWidth
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              ownName.current = e.target.value !== '';
            }}
            inputProps={{ maxLength: MAX_MODEL_NAME }}
          />
        ),
        sources:
          asked.length > 0 ? (
            <NewModelSourceStep
              intro={`Choose the connection and the database for each source of the ${words?.noun ?? 'workbook'}, then check again.`}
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
