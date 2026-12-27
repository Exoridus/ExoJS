import type { FlowDefinition, SequenceDefinition } from './flow.ts';

export interface Delivery {
  camera: 'close' | 'wide' | 'home';
  gesture: 'greet' | 'lift' | 'bow' | 'settle';
  light: 'harbor' | 'stars' | 'off';
}

const home = { back: 'returning' };
const delivery = (route: 'harbor' | 'stars'): SequenceDefinition<Delivery> => [
  {
    op: 'parallel',
    join: 'all',
    lanes: [
      [{ op: 'action', name: 'camera', args: 'wide' }],
      [{ op: 'action', name: 'gesture', args: route === 'stars' ? 'lift' : 'bow' }],
      [
        { op: 'wait', ticks: 29 },
        { op: 'cue', name: route },
        { op: 'action', name: 'light', args: route },
      ],
    ],
  },
];

export const nightPost = {
  version: 1,
  initial: 'roost',
  states: {
    roost: { on: { call: 'approach' } },
    approach: { invoke: 'welcome', done: 'offer', on: home, error: 'rest' },
    offer: { choice: { harbor: 'flying', stars: 'flying' }, on: home },
    flying: { invoke: 'deliver', done: 'delivered', on: home, error: 'rest' },
    delivered: { on: home },
    returning: { invoke: 'home', done: 'roost', error: 'rest' },
    rest: { on: { retry: 'returning' } },
  },
  sequences: {
    welcome: [
      {
        op: 'parallel',
        join: 'all',
        lanes: [
          [{ op: 'action', name: 'camera', args: 'close' }],
          [{ op: 'action', name: 'gesture', args: 'greet' }],
          [
            { op: 'wait', ticks: 14 },
            { op: 'cue', name: 'hello' },
          ],
        ],
      },
      { op: 'cue', name: 'ask' },
    ],
    deliver: [{ op: 'branch', when: 'toHarbor', yes: delivery('harbor'), no: delivery('stars') }],
    home: [
      { op: 'cue', name: 'quiet' },
      {
        op: 'parallel',
        join: 'all',
        lanes: [
          [{ op: 'action', name: 'camera', args: 'home' }],
          [{ op: 'action', name: 'gesture', args: 'settle' }],
          [{ op: 'action', name: 'light', args: 'off' }],
        ],
      },
    ],
  },
} satisfies FlowDefinition<Delivery>;
