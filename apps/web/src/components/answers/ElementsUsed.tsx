// "What is used" on the Questions tab (QU.7, #1058): the metrics, fields,
// datasets, concepts or joins the answers of the period used, or those of the
// current model that none used.
import { Alert, Box, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useCallback, useEffect } from 'react';

import { listUsageElements } from '../../services/answers';
import type { UsageElementItem, UsageElementKind, UsageElementsResponse } from '../../types/answers';
import { ErrorBanner, ListSkeleton, ResponsiveList, type Column, RelativeTime } from '../../ui';
import { Pager } from './Pager';
import { Count, pageOf, PHONE_ITEM, type QuestionsBlockProps } from './QuestionGroups';
import { Note, Section } from './Section';
import { useAnswersAddress } from './useAnswersAddress';
import { ELEMENT_WORDS, roleText, type ElementWords } from './usageText';
import { useUsageRead } from './useUsageRead';

const PAGE_SIZE = 10;
/** Names only, in up to three columns. */
const UNUSED_PAGE_SIZE = 30;

const number = (n: number) => n.toLocaleString();
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const isKind = (value: string | null): value is UsageElementKind => value !== null && Object.prototype.hasOwnProperty.call(ELEMENT_WORDS, value);

/** Fields left out of the counts and of "Never used"; empty when there are none. */
function untrackedText({ modelTotal, untracked }: Pick<UsageElementsResponse, 'modelTotal' | 'untracked'>, words: ElementWords): string {
  if (!untracked) return '';
  const more = modelTotal ? 'more ' : '';
  return untracked === 1
    ? `1 ${more}${words.one} is not counted: it is calculated, or shares a column with another ${words.one}, so its use cannot be told.`
    : `${number(untracked)} ${more}${words.many} are not counted: they are calculated, or share a column with another ${words.one}, so their use cannot be told.`;
}

/** "10 of the 12 metrics in the semantic model were used in this period." */
export function usedText(counts: Pick<UsageElementsResponse, 'modelTotal' | 'usedInModel' | 'untracked'>, words: ElementWords, used: boolean): string {
  const { modelTotal, usedInModel } = counts;
  const untracked = untrackedText(counts, words);
  if (modelTotal === null || usedInModel === null) return `${capital(words.model)} could not be read, so it is not known which ${words.many} were never used.`;
  if (modelTotal === 0) return untracked || `There are no ${words.many} in ${words.model}.`;
  const unused = modelTotal - usedInModel;
  const were = (n: number) => (n === 1 ? 'was' : 'were');
  const line = `${number(usedInModel)} of the ${number(modelTotal)} ${words.many} in ${words.model} ${were(usedInModel)} used in this period.`;
  return [line, !used && `${number(unused)} ${were(unused)} not.`, untracked].filter(Boolean).join(' ');
}

/** Buttons that wrap, each a touch target. */
const TOGGLES = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 1,
  '& .MuiToggleButtonGroup-grouped': { m: 0, minHeight: 44, px: 2, textTransform: 'none', border: 1, borderColor: 'divider', borderRadius: 1, '&.Mui-selected': { borderColor: 'primary.main' } },
} as const;

function UsedList({ data, words, loading, onPage }: { data: UsageElementsResponse; words: ElementWords; loading: boolean; onPage: (page: number) => void }) {
  const role = (item: UsageElementItem) => (item.role ? roleText(item.role) : '');
  const answers = (item: UsageElementItem) => number(item.answers ?? 0);
  const people = (item: UsageElementItem) => number(item.people ?? 0);
  const last = (item: UsageElementItem) => (item.lastUsedAt ? <RelativeTime value={item.lastUsedAt} /> : '—');
  const columns: Column<UsageElementItem>[] = [
    { key: 'name', header: capital(words.one), render: (item) => <Box sx={{ fontWeight: 500, minWidth: 200 }}>{item.name}</Box> },
    ...(words.roles ? [{ key: 'role', header: 'How it was used', width: 220, render: role }] : []),
    { key: 'answers', header: 'Answers', align: 'right', width: 110, render: answers },
    { key: 'people', header: 'People', align: 'right', width: 110, render: people },
    { key: 'last', header: 'Last used', align: 'right', width: 130, render: last },
  ];
  return (
    <ResponsiveList
      items={data.items}
      columns={columns}
      getKey={(item) => `${item.name}|${item.role ?? ''}`}
      aria-label={`${words.label} that were used`}
      renderCard={(item) => (
        <Box sx={PHONE_ITEM}>
          <Typography variant="body2" sx={{ fontWeight: 500 }}>
            {item.name}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {item.role ? `${role(item)} · last used ` : 'Last used '}
            {last(item)}
          </Typography>
          <Typography variant="body2" color="text.secondary" component="div" sx={{ display: 'flex', columnGap: 2, mt: 0.5 }}>
            <Count value={answers(item)}>{item.answers === 1 ? 'answer' : 'answers'}</Count>
            <Count value={people(item)}>{item.people === 1 ? 'person' : 'people'}</Count>
          </Typography>
        </Box>
      )}
      footer={<Pager noun={words.many} list={data} disabled={loading} note={words.roles ? `A ${words.one} has one row per way it was used.` : undefined} onPage={onPage} />}
    />
  );
}

function UnusedList({ data, words, loading, onPage }: { data: UsageElementsResponse; words: ElementWords; loading: boolean; onPage: (page: number) => void }) {
  const unused = data.modelTotal !== null && data.usedInModel !== null ? data.modelTotal - data.usedInModel : null;
  return (
    <>
      {data.truncated && (
        <Alert severity="info" sx={{ mb: 2 }}>
          <strong>This list is cut.</strong> It shows the first {number(data.total)}
          {unused !== null && ` of ${number(unused)}`} {words.many}, by name. The rest are not listed.
        </Alert>
      )}
      <Box component="ul" aria-label={`${words.label} that were never used`} sx={{ listStyle: 'none', p: 0, m: 0, columnCount: { xs: 1, sm: 2, lg: 3 }, columnGap: 4 }}>
        {data.items.map((item) => (
          <Typography key={item.name} component="li" variant="body2" sx={{ py: 1.25, borderBottom: 1, borderColor: 'divider', breakInside: 'avoid', overflowWrap: 'anywhere' }}>
            {item.name}
          </Typography>
        ))}
      </Box>
      <Pager noun={words.many} list={data} disabled={loading} onPage={onPage} />
      <Note>
        Never used means that no answer in this period read the {words.one}. It can still be needed by {words.neededBy}a question nobody has asked yet.
      </Note>
    </>
  );
}

export function ElementsUsed({ ontologyId, from, to, timeZone, onMissing }: QuestionsBlockProps) {
  const { params, setValues } = useAnswersAddress();
  const asked = params.get('kind');
  const kind: UsageElementKind = isKind(asked) ? asked : 'metric';
  const used = params.get('used') !== 'no';
  const page = pageOf(params.get('elementsPage'));
  const words = ELEMENT_WORDS[kind];
  const read = useCallback(
    async () => ({ kind, used, list: await listUsageElements(ontologyId, { from, to, timeZone, kind, used, page, pageSize: used ? PAGE_SIZE : UNUSED_PAGE_SIZE }) }),
    [ontologyId, from, to, timeZone, kind, used, page],
  );
  const { data, loading, error, reload } = useUsageRead(read, onMissing, { keep: true });
  // While a page loads the last one stays; another kind starts from nothing.
  const list = data && data.kind === kind && data.used === used ? data.list : null;

  const pastEnd = !loading && page > 1 && list !== null && list.items.length === 0 && list.total > 0;
  useEffect(() => {
    if (pastEnd) setValues({ elementsPage: null }, true);
  }, [pastEnd, setValues]);
  const onPage = (next: number) => setValues({ elementsPage: next > 1 ? String(next) : null }, true);

  const nothing = () => {
    if (used) return `No answer of this period used a ${words.one}.`;
    // The line above says why there is no list, or that the model has none.
    return list?.modelTotal ? `Every ${words.one} ${list.untracked ? 'that is counted ' : ''}was used in this period.` : null;
  };

  return (
    <Section title="What is used" subtitle={list ? usedText(list, words, used) : `The ${words.many} the answers of this period used.`}>
      <Stack direction={{ xs: 'column', md: 'row' }} sx={{ justifyContent: 'space-between', gap: { xs: 1.5, md: 2 }, mb: 2 }}>
        <ToggleButtonGroup exclusive value={kind} aria-label="What to list" onChange={(_, value: UsageElementKind | null) => value && setValues({ kind: value === 'metric' ? null : value, elementsPage: null }, true)} sx={TOGGLES}>
          {(Object.keys(ELEMENT_WORDS) as UsageElementKind[]).map((key) => (
            <ToggleButton key={key} value={key}>
              {ELEMENT_WORDS[key].label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        <ToggleButtonGroup exclusive value={used ? 'yes' : 'no'} aria-label="Used or never used" onChange={(_, value: string | null) => value && setValues({ used: value === 'no' ? 'no' : null, elementsPage: null }, true)} sx={{ ...TOGGLES, flexShrink: 0 }}>
          <ToggleButton value="yes">Used</ToggleButton>
          <ToggleButton value="no">Never used</ToggleButton>
        </ToggleButtonGroup>
      </Stack>
      <ErrorBanner error={error} onRetry={reload} />
      {error ? null : !list || pastEnd ? (
        <ListSkeleton rows={4} />
      ) : list.items.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          {nothing()}
        </Typography>
      ) : (
        <Box aria-busy={loading} sx={{ opacity: loading ? 0.6 : 1, '& .MuiTableCell-root': { py: 1.5 } }}>
          {used ? <UsedList data={list} words={words} loading={loading} onPage={onPage} /> : <UnusedList data={list} words={words} loading={loading} onPage={onPage} />}
        </Box>
      )}
    </Section>
  );
}
