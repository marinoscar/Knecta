// The tabs of the Answers page, in order (epic #971). A new tab is one line
// here and its own component; the page draws the rest.
import type { ComponentType } from 'react';

import { AnswersListTab } from './AnswersListTab';
import { AnswersSettingsTab } from './AnswersSettingsTab';
import { InsightsTab } from './InsightsTab';
import { QuestionsTab } from './QuestionsTab';

export interface AnswersTabProps {
  ontologyId: string;
  ontologyName: string;
  /** The semantic model behind the ontology; absent when the ontology is not in the list read. */
  semanticModelId?: string | null;
  /** A switch that the tab bar depends on was saved here, or turned out to have changed elsewhere. */
  onSwitchesChanged?: () => void;
}

export interface AnswersTabDef {
  /** The value of `?tab=`; the first tab is the default and leaves it out. */
  key: 'answers' | 'insights' | 'questions' | 'settings';
  label: string;
  /**
   * `ontology`: the tab reads one ontology and a period, so the page shows
   * their pickers and waits for a choice. `none`: it shows neither, and gets
   * empty props.
   */
  scope: 'ontology' | 'none';
  /** The permission the tab needs besides the page's own; without it the tab is not shown. */
  permission?: string;
  /** Shown only while question usage is on (`features.usage`, QU.7). */
  needsUsage?: boolean;
  Component: ComponentType<AnswersTabProps>;
}

export const ANSWERS_TABS: readonly AnswersTabDef[] = [
  { key: 'answers', label: 'Answers', scope: 'ontology', Component: AnswersListTab },
  { key: 'insights', label: 'Insights', scope: 'ontology', Component: InsightsTab },
  { key: 'questions', label: 'Questions', scope: 'ontology', needsUsage: true, Component: QuestionsTab },
  { key: 'settings', label: 'Settings', scope: 'none', permission: 'system_settings:read', Component: AnswersSettingsTab },
];
