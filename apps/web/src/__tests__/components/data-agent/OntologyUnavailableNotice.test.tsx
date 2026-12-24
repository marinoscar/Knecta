import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import { OntologyUnavailableNotice } from '../../../components/data-agent/OntologyUnavailableNotice';

describe('OntologyUnavailableNotice', () => {
  it('names the ontology and says the chat is read-only', () => {
    render(<OntologyUnavailableNotice ontologyName="Legacy CRM" />);
    expect(screen.getByText('Not available in the Data Agent')).toBeInTheDocument();
    expect(screen.getByText(/"Legacy CRM" is switched off for the Data Agent/)).toBeInTheDocument();
    expect(screen.getByText(/You can read this chat, but it takes no new questions/)).toBeInTheDocument();
  });

  it('reads without a name', () => {
    render(<OntologyUnavailableNotice />);
    expect(screen.getByText(/This ontology is switched off for the Data Agent/)).toBeInTheDocument();
  });

  it('says that the ontology is being deleted', () => {
    render(<OntologyUnavailableNotice ontologyName="Legacy CRM" deleting />);
    expect(screen.getByRole('status')).toHaveTextContent('This ontology is being deleted');
    expect(screen.getByRole('status')).toHaveTextContent('“Legacy CRM”');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
