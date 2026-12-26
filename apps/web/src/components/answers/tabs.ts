// The tabs of the Answers page, in order (epic #971). A new tab is one line
// here and its own component; the page draws the rest.
import type { ComponentType } from 'react';

import { AnswersListTab } from './AnswersListTab';
import { InsightsTab } from './InsightsTab';

export interface AnswersTabProps {
  ontologyId: string;
  ontologyName: string;
  /** The semantic model behind the ontology; absent when the ontology is not in the list read. */
  semanticModelId?: string;
}

export interface AnswersTabDef {
  /** The value of `?tab=`; the first tab is the default and leaves it out. */
  key: 'answers' | 'insights' | 'settings';
  label: string;
  /**
   * `ontology`: the tab reads one ontology and a period, so the page shows
   * their pickers and waits for a choice. `none`: it shows neither, and gets
   * empty props.
   */
  scope: 'ontology' | 'none';
  Component: ComponentType<AnswersTabProps>;
}

export const ANSWERS_TABS: readonly AnswersTabDef[] = [
  { key: 'answers', label: 'Answers', scope: 'ontology', Component: AnswersListTab },
  { key: 'insights', label: 'Insights', scope: 'ontology', Component: InsightsTab },
];
