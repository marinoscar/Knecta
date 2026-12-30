import { Link } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { LLM_PROVIDERS_PAGE } from '../../../utils/providerFault';
import { LLM_PROVIDERS_ADMIN_PATH } from '../../data-agent/NoLlmProviderBanner';

/** A sentence of `providerFaultText`, with the page it names as a link. Any other text is shown as it is. */
export function ProviderPageLink({ text }: { text: string }) {
  const at = text.indexOf(LLM_PROVIDERS_PAGE);
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <Link component={RouterLink} to={LLM_PROVIDERS_ADMIN_PATH} color="inherit">
        {LLM_PROVIDERS_PAGE}
      </Link>
      {text.slice(at + LLM_PROVIDERS_PAGE.length)}
    </>
  );
}
