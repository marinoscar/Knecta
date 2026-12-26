// Change history, shared by semantic models and business ontologies (epic #1146).
export { CompareView, type CompareViewProps } from './CompareView';
export { DiffView, type DiffViewProps } from './DiffView';
export { ElementHistoryLink, HistoryOfLink } from './ElementHistoryLink';
export { ElementHistoryView, type ElementHistoryPlace, type ElementHistoryViewProps } from './ElementHistoryView';
export { HistoryList, type HistoryListProps } from './HistoryList';
export { HistoryProblem } from './HistoryProblem';
export { businessHistoryPaths, conceptHistoryPath, modelElementHistoryPath, modelHistoryPaths, type HistoryPaths } from './historyPaths';
export { RestorableHistory, type RestorableHistoryProps } from './RestorableHistory';
export { RestoreElementButton, RestoreEntryButton, RestoreVersionButton } from './RestoreButtons';
export { RestoreElementDialog, type ElementToRestore } from './RestoreElementDialog';
export { RestoreModelDialog, type VersionToRestore } from './RestoreModelDialog';
export { useElementPlace, type ElementPlace, type SetElementPlace } from './useElementPlace';
export { useRestore, type Restore, type RestoreOptions, type RestoreOutcome } from './useRestore';
export { CompareVersionsLink, ViewVersionLink } from './VersionLinks';
export { VersionChips } from './VersionChips';
export { VersionActor, WhatChanged } from './VersionParts';
export { VersionView, type VersionViewProps } from './VersionView';
export { actorName, elementsText, kindNoun, sentenceText, versionSentence, SUBJECT_NOUN, type SentencePart } from './versionSentence';
