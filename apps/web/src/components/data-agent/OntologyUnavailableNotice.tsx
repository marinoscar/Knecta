import { Alert, AlertTitle } from '@mui/material';

interface OntologyUnavailableNoticeProps {
  ontologyName?: string;
  /** The ontology is being deleted (#751), not only switched off. */
  deleting?: boolean;
}

/** In place of the question box of a chat whose ontology the person no longer has access to (#1385). */
export function OntologyAccessRemovedNotice() {
  return (
    <Alert severity="warning" role="status" sx={{ mx: 2, mb: 2 }}>
      You no longer have access to this ontology. You can read this chat, but not ask new questions. Ask its owner or an administrator if you
      still need it.
    </Alert>
  );
}

/**
 * Shown above the (disabled) composer of a chat whose ontology is switched off
 * for the Data Agent. The chat stays readable; new questions wait until the
 * ontology is switched on again. An ontology that is being deleted takes its
 * chats with it.
 */
export function OntologyUnavailableNotice({ ontologyName, deleting = false }: OntologyUnavailableNoticeProps) {
  const subject = ontologyName ? `"${ontologyName}"` : 'This ontology';
  if (deleting) {
    return (
      <Alert severity="warning" role="status" sx={{ mx: 2, mb: 1, overflowWrap: 'anywhere' }}>
        <AlertTitle>This ontology is being deleted</AlertTitle>
        {ontologyName ? `“${ontologyName}”` : 'The ontology of this chat'} is being deleted, and its chats with it. This chat takes no new questions
        and goes away soon.
      </Alert>
    );
  }
  return (
    <Alert severity="info" role="status" sx={{ mx: 2, mb: 1 }}>
      <AlertTitle>Not available in the Data Agent</AlertTitle>
      {subject} is switched off for the Data Agent. You can read this chat, but it takes no new questions
      until someone with write access to ontologies switches it on again.
    </Alert>
  );
}
