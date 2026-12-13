import { OntologyGraphEventsService } from './ontology-graph-events.service';

describe('OntologyGraphEventsService', () => {
  it('notifies every registered listener', async () => {
    const events = new OntologyGraphEventsService();
    const a = jest.fn();
    const b = jest.fn().mockResolvedValue(undefined);
    events.onGraphChanged(a);
    events.onGraphChanged(b);

    await events.notifyGraphChanged('ont-1', 'rebuilt');

    expect(a).toHaveBeenCalledWith({ ontologyId: 'ont-1', reason: 'rebuilt' });
    expect(b).toHaveBeenCalledWith({ ontologyId: 'ont-1', reason: 'rebuilt' });
  });

  it('stops notifying after unsubscribe', async () => {
    const events = new OntologyGraphEventsService();
    const a = jest.fn();
    const off = events.onGraphChanged(a);
    off();
    await events.notifyGraphChanged('ont-1', 'deleted');
    expect(a).not.toHaveBeenCalled();
  });

  it('keeps going when a listener throws or rejects', async () => {
    const events = new OntologyGraphEventsService();
    const ok = jest.fn();
    events.onGraphChanged(() => {
      throw new Error('boom');
    });
    events.onGraphChanged(() => Promise.reject(new Error('later boom')));
    events.onGraphChanged(ok);

    await expect(events.notifyGraphChanged('ont-1', 'deleted')).resolves.toBeUndefined();
    expect(ok).toHaveBeenCalled();
  });
});
