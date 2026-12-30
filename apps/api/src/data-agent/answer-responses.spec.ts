import { EventEmitter } from 'events';
import { countAnswerResponse, openAnswerResponses } from './answer-responses';

const response = (over: Record<string, unknown> = {}) => Object.assign(new EventEmitter(), over) as never;

describe('answer responses (#1405)', () => {
  it('counts one until it is closed, and not one that is over already', () => {
    const open = response();
    countAnswerResponse(open);
    countAnswerResponse(response({ destroyed: true }));
    countAnswerResponse(response({ writableFinished: true }));
    countAnswerResponse(undefined);
    expect(openAnswerResponses()).toBe(1);
    (open as unknown as EventEmitter).emit('close');
    expect(openAnswerResponses()).toBe(0);
  });
});
