import { Alert, AlertTitle } from '@mui/material';

interface OntologyUnavailableNoticeProps {
  ontologyName?: string;
}

/**
 * Shown above the (disabled) composer of a chat whose ontology is switched off
 * for the Data Agent. The chat stays readable; new questions wait until the
 * ontology is switched on again.
 */
export function OntologyUnavailableNotice({ ontologyName }: OntologyUnavailableNoticeProps) {
  const subject = ontologyName ? `"${ontologyName}"` : 'This ontology';
  return (
    <Alert severity="info" role="status" sx={{ mx: 2, mb: 1 }}>
      <AlertTitle>Not available in the Data Agent</AlertTitle>
      {subject} is switched off for the Data Agent. You can read this chat, but it takes no new questions
      until someone with write access to ontologies switches it on again.
    </Alert>
  );
}
