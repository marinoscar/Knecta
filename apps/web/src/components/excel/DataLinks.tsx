/**
 * The data links of an ontology file in the report of its check (OSL.8,
 * mocks 02 and 15): what is left out and why, and, for a file of another or an
 * unnamed semantic model, what to do with the links that fit.
 */
import { useState } from 'react';
import { Alert, Box, Button, Radio, RadioGroup, Typography } from '@mui/material';
import type { DataLinkChoice, DataLinkReport, ExcelReport } from '../../services/excelWorkbooks';
import { n, plural } from './excelText';

/** What the import does when the person says nothing. */
export const defaultDataLinks = (links: DataLinkReport): DataLinkChoice => (links.state === 'other' ? 'leave_out' : 'use_fitting');

/** There is a choice to make: the file may be of another model, and some of its links fit this one. */
export const hasLinkChoice = (links: DataLinkReport | undefined): boolean =>
  !!links && (links.state === 'other' || links.state === 'unknown') && links.fit > 0;

const REASONS: Record<string, string> = {
  no_model: 'No semantic model',
  unknown_table: 'No such table',
  unknown_field: 'No such field',
  several_tables: 'Reads more than one table',
  unknown_relationship: 'No such relationship',
};

/* The choice made is kept in the browser: the report of an import does not say it. */
const choiceKey = (jobId: string) => `knecta.ontology.dataLinks.${jobId}`;

export function rememberLinkChoice(jobId: string, choice: DataLinkChoice): void {
  try {
    window.localStorage.setItem(choiceKey(jobId), choice);
  } catch {
    // The note after the import then states the default
  }
}

/** How many data links a completed import left out. */
export function linksLeftOut(jobId: string, report: Pick<ExcelReport, 'dataLinks'> | null | undefined): number {
  const links = report?.dataLinks;
  if (!links || links.state === 'none_in_file') return 0;
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(choiceKey(jobId));
  } catch {
    // As above
  }
  const choice = stored === 'use_fitting' || stored === 'leave_out' ? stored : defaultDataLinks(links);
  return choice === 'leave_out' ? links.links : links.links - links.fit;
}

export function LinkList({ links, label, cut }: { links: DataLinkReport['notFitting']; label: string; cut: boolean }) {
  const [open, setOpen] = useState(false);
  if (links.length === 0) return null;
  return (
    <Box>
      <Button onClick={() => setOpen((v) => !v)} aria-expanded={open} sx={{ minHeight: 44, px: 0 }}>
        {open ? 'Hide the list' : label}
      </Button>
      {open && cut && <Typography variant="body2">{`Only the first ${n(links.length)} are listed.`}</Typography>}
      {open && (
        <Box component="ul" aria-label="Data links left out" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {links.map((link, i) => (
            <Box component="li" key={`${link.concept} ${link.column} ${link.value} ${i}`} sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 2fr) minmax(0, 3fr) minmax(0, 2fr)' }, columnGap: 1.5, py: 1, borderTop: 1, borderColor: 'divider', color: 'text.primary' }}>
              <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                {link.concept}
              </Typography>
              <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                {`${link.column}: ${link.value}`}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {REASONS[link.reason] ?? 'Does not fit'}
              </Typography>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}

const hereName = (here: DataLinkReport['here']): string => (here && 'name' in here ? here.name : 'the semantic model here');
const versioned = (model: { name: string; version: number | null }) => `${model.name}${model.version == null ? '' : `, version ${model.version}`}`;

export function DataLinksSection({ links, choice, onChoice }: { links: DataLinkReport; choice: DataLinkChoice; onChoice: (choice: DataLinkChoice) => void }) {
  const left = links.links - links.fit;
  const list = (label: string) => <LinkList links={links.notFitting} label={label} cut={links.notFitting.length < left} />;

  if (links.state === 'none_in_file') return null;

  if (links.state === 'no_model') {
    if (links.links === 0) return null;
    return (
      <Alert severity="warning" variant="outlined">
        <Typography variant="body2">
          <strong>{`${plural(links.links, 'data link is', 'data links are')} not imported.`}</strong>{' '}
          This ontology has no semantic model yet, so there are no tables to link to. Your concepts are not affected. After the import, choose a semantic model to connect them.
        </Typography>
        {list(`See the ${plural(links.links, 'data link')}`)}
      </Alert>
    );
  }

  if (links.state === 'same') {
    if (left === 0) return null;
    return (
      <Alert severity="warning" variant="outlined">
        <Typography variant="body2">
          <strong>{`${n(left)} of ${plural(links.links, 'data link')} ${left === 1 ? 'does' : 'do'} not fit ${hereName(links.here)}.`}</strong>{' '}
          {left === 1 ? 'It is' : 'They are'} left out. Your concepts are not affected.
        </Typography>
        {list(`See the ${plural(left, 'data link')}`)}
      </Alert>
    );
  }

  const other = links.state === 'other';
  const canChoose = hasLinkChoice(links);
  return (
    <Box component="section" aria-label="Data links" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Alert severity="warning" variant="outlined">
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {other ? 'This file was made for another semantic model.' : 'This file does not say which semantic model it was made for.'}
        </Typography>
        {other && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 3 }}>
            {links.file?.name && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{`File: ${versioned(links.file)}`}</Typography>}
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
              {`This ontology: ${links.here && 'name' in links.here ? versioned(links.here) : 'another semantic model'}`}
            </Typography>
          </Box>
        )}
      </Alert>
      {links.links > 0 && (
        <>
          <Typography id="data-links-label" component="h3" variant="subtitle2">
            {`The ${plural(links.links, 'data link')} of ${plural(links.concepts, 'concept')}`}
          </Typography>
          {canChoose ? (
            <RadioGroup aria-labelledby="data-links-label" value={choice} onChange={(e) => onChoice(e.target.value as DataLinkChoice)} sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.5 }}>
              {(
                [
                  ['leave_out', 'Leave them out', 'Import the concepts, then match them to tables in Knecta.'],
                  [
                    'use_fitting',
                    'Use the ones that fit',
                    left === 0
                      ? `All ${n(links.links)} point to tables and fields that ${hereName(links.here)} has.`
                      : `${n(links.fit)} ${links.fit === 1 ? 'fits' : 'fit'} ${hereName(links.here)}. ${n(left)} ${left === 1 ? 'does not and is' : 'do not and are'} left out.`,
                  ],
                ] as const
              ).map(([value, label, help]) => (
                <Box component="label" key={value} sx={{ display: 'flex', gap: 1, alignItems: 'center', minHeight: 44, p: 1, border: 1, borderColor: choice === value ? 'primary.main' : 'divider', borderRadius: 2, cursor: 'pointer' }}>
                  <Radio value={value} inputProps={{ 'aria-label': label, 'aria-describedby': `data-links-${value}` }} />
                  <Box sx={{ minWidth: 0 }}>
                    <Typography sx={{ fontWeight: 600 }}>{label}</Typography>
                    <Typography id={`data-links-${value}`} variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                      {help}
                    </Typography>
                  </Box>
                </Box>
              ))}
            </RadioGroup>
          ) : (
            <Typography variant="body2" color="text.secondary">
              None of them fits {hereName(links.here)}, so they are left out. Your concepts are not affected.
            </Typography>
          )}
          {canChoose && choice !== defaultDataLinks(links) && (
            <Typography variant="body2" color="text.secondary" role="status">
              The list of changes shows {defaultDataLinks(links) === 'leave_out' ? 'the data links left out' : 'the data links that fit'}; the import follows your choice here.
            </Typography>
          )}
          {left > 0 && (
            <Box>
              {list(`See the ${plural(left, 'data link')} that ${left === 1 ? 'does' : 'do'} not fit`)}
            </Box>
          )}
        </>
      )}
    </Box>
  );
}
