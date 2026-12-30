import SearchOffIcon from '@mui/icons-material/SearchOff';

import { EmptyState, PageContainer } from '../../ui';

const LISTS = {
  semanticModels: { label: 'Go to semantic models', to: '/semantic-models' },
  ontologies: { label: 'Go to ontologies', to: '/ontologies' },
  dataImports: { label: 'Go to data imports', to: '/data-imports' },
} as const;

/**
 * The page of an address that answered 404. The API gives the same answer for
 * an id that does not exist and for an item that is not shared with the reader,
 * and so does this page: it never says which of the two it is.
 */
export function ItemNotFound({ list }: { list: keyof typeof LISTS }) {
  return (
    <PageContainer>
      <EmptyState
        isPage
        Icon={SearchOffIcon}
        title="Page not found"
        body="This page doesn’t exist, or you don’t have access to it. If someone sent you the link, ask them to share it with you."
        action={{ key: 'list', ...LISTS[list] }}
      />
    </PageContainer>
  );
}
