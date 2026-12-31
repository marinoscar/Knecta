import { azureV1Address, azureV1Fields } from './azure-v1';

describe('the v1 address of Azure OpenAI (#1563)', () => {
  it.each([
    ['https://r.openai.azure.com', 'https://r.openai.azure.com/openai/v1'],
    ['https://r.openai.azure.com/', 'https://r.openai.azure.com/openai/v1'],
    ['https://r.services.ai.azure.com//', 'https://r.services.ai.azure.com/openai/v1'],
    ['https://r.openai.azure.com/openai', 'https://r.openai.azure.com/openai/v1'],
    ['https://r.openai.azure.com/openai/', 'https://r.openai.azure.com/openai/v1'],
    ['https://r.openai.azure.com/openai/v1', 'https://r.openai.azure.com/openai/v1'],
    ['https://r.services.ai.azure.com/openai/v1/', 'https://r.services.ai.azure.com/openai/v1'],
    ['https://r.openai.azure.us/openai', 'https://r.openai.azure.us/openai/v1'],
    ['https://gw.example/team', 'https://gw.example/team/openai/v1'],
    // The path of a gateway, which the deployment address keeps as well
    ['https://gw.azure-api.net/openai', 'https://gw.azure-api.net/openai/openai/v1'],
  ])('%s', (endpoint, address) => {
    expect(azureV1Address(endpoint)).toBe(address);
  });

  it('has no API version, keeps the headers and names the deployment as model', () => {
    const configuration = { baseURL: 'b', defaultQuery: { 'api-version': '2024-02-01' }, defaultHeaders: { 'api-key': 'k' } };
    expect(azureV1Fields({ apiKey: 'k', configuration }, { endpoint: 'https://r.openai.azure.com', deployment: 'prod' })).toEqual({
      modelName: 'prod',
      configuration: { baseURL: 'https://r.openai.azure.com/openai/v1', defaultHeaders: { 'api-key': 'k' } },
    });
  });
});
