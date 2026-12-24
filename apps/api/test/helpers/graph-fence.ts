/** The fence of `NeoOntologyService` (#772) for a double of that service: it lets every build in, and still asks for its claim. */
export const fakeGraphFence = () => ({
  take: jest.fn(async (_ontologyId: string, _token: string, prove: () => Promise<void>) => prove()),
  check: jest.fn(async () => undefined),
  remove: jest.fn(async (_ontologyId: string) => undefined),
});
