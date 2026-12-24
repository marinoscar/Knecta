/** The Markdown of a generation context, shown (#643). Raw HTML stays text, and a remote image is never loaded. */
import { memo, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Box, Button, Typography } from '@mui/material';

/** Characters rendered at once: Markdown of a megabyte would freeze the page. */
const CHUNK = 60_000;

/** Pieces of about `CHUNK` characters that end at a blank line outside a code block, or at the end of a line, where there is one. */
export function previewChunks(text: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (text.length - start > CHUNK) {
    let fenced = false;
    let atBlank = -1;
    let atLine = -1;
    for (let line = start; line < start + CHUNK; ) {
      const end = text.indexOf('\n', line);
      if (end < 0 || end >= start + CHUNK) break;
      const content = text.slice(line, Math.min(end, line + 200)).trim();
      if (content.startsWith('```') || content.startsWith('~~~')) fenced = !fenced;
      else if (content === '' && !fenced) atBlank = end + 1;
      atLine = end + 1;
      line = end + 1;
    }
    const cut = atBlank > start + CHUNK / 4 ? atBlank : atLine > start ? atLine : start + CHUNK;
    chunks.push(text.slice(start, cut));
    start = cut;
  }
  chunks.push(text.slice(start));
  return chunks;
}

const heading = (component: 'h3' | 'h4' | 'h5', variant: 'h6' | 'subtitle1' | 'subtitle2') =>
  function Heading({ children }: { children?: React.ReactNode }) {
    return (
      <Typography component={component} variant={variant} sx={{ mt: 2, mb: 0.5, fontWeight: 600, '&:first-of-type': { mt: 0 } }}>
        {children}
      </Typography>
    );
  };
const small = heading('h5', 'subtitle2');

/** The page's own headings are h1 and h2: those of the text go below them. */
const COMPONENTS: React.ComponentProps<typeof ReactMarkdown>['components'] = {
  h1: heading('h3', 'h6'),
  h2: heading('h4', 'subtitle1'),
  h3: small,
  h4: small,
  h5: small,
  h6: small,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  img: ({ alt }) => <span>{alt ? `[image: ${alt}]` : '[image]'}</span>,
};

const Chunk = memo(function Chunk({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
      {text}
    </ReactMarkdown>
  );
});

export function ContextPreview({ text }: { text: string }) {
  const chunks = useMemo(() => previewChunks(text), [text]);
  const [shown, setShown] = useState(1);
  if (!/\S/.test(text)) {
    return (
      <Typography variant="body2" color="text.secondary">
        Nothing is written yet.
      </Typography>
    );
  }
  return (
    <Box
      sx={{
        typography: 'body2',
        overflowWrap: 'anywhere',
        '& p, & ul, & ol': { my: 1 },
        '& ul, & ol': { pl: 3 },
        '& a': { color: 'primary.main' },
        '& code': { fontFamily: 'monospace', fontSize: '0.875em', bgcolor: 'action.hover', borderRadius: 0.5, px: 0.5 },
        '& pre': { overflowX: 'auto', p: 1.5, bgcolor: 'action.hover', borderRadius: 1 },
        '& pre code': { bgcolor: 'transparent', p: 0 },
        '& table': { display: 'block', overflowX: 'auto', borderCollapse: 'collapse', my: 1 },
        '& th, & td': { border: 1, borderColor: 'divider', px: 1, py: 0.5, textAlign: 'left' },
        '& blockquote': { m: 0, pl: 1.5, borderLeft: 3, borderColor: 'divider', color: 'text.secondary' },
      }}
    >
      {chunks.slice(0, shown).map((chunk, i) => (
        <Chunk key={i} text={chunk} />
      ))}
      {shown < chunks.length && (
        <Button onClick={() => setShown((v) => v + 1)} sx={{ minHeight: 44 }}>
          Show more of the text ({shown} of {chunks.length} parts shown)
        </Button>
      )}
    </Box>
  );
}
