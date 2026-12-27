import type { Example } from './types';

export interface PlaygroundTopic {
  id: string;
  title: string;
  /** Catalog sections that belong here first of all. */
  sections: readonly string[];
  /** Tags that bring in examples from other sections. */
  tags?: readonly string[];
}

/** What a developer looks for, in plain words. An example can belong to several topics. */
export const PLAYGROUND_TOPICS: readonly PlaygroundTopic[] = [
  {
    id: '2d',
    title: '2D',
    sections: ['sprites-cameras', 'graphics-text', 'worlds-navigation'],
    tags: ['sprite', 'sprites', 'camera', 'tilemap'],
  },
  { id: '3d', title: '3D', sections: ['spatial'], tags: ['3d'] },
  { id: 'animation', title: 'Animation', sections: ['animation-game-feel'], tags: ['animation'] },
  { id: 'physics', title: 'Physics', sections: ['physics-collision'], tags: ['physics'] },
  {
    id: 'effects',
    title: 'Effects',
    sections: ['effects-rendering', 'lighting', 'particles'],
    tags: ['fx', 'vfx', 'shader', 'lighting', 'particles'],
  },
  { id: 'audio', title: 'Audio', sections: ['audio'], tags: ['audio'] },
  { id: 'ui-input', title: 'UI & input', sections: ['input-ui', 'scenes-assets'], tags: ['ui', 'input'] },
  { id: 'basics', title: 'Basics', sections: ['start-here'] },
];

const isRelated = (topic: PlaygroundTopic, example: Example): boolean =>
  (topic.id === 'basics' && example.level === 'intro') || (topic.tags?.some(tag => example.tags?.includes(tag)) ?? false);

/** The topics of an example, the one of its catalog section first. */
export const getExampleTopics = (example: Example): PlaygroundTopic[] => {
  const primary = PLAYGROUND_TOPICS.filter(topic => topic.sections.includes(example.section));

  return [...primary, ...PLAYGROUND_TOPICS.filter(topic => !primary.includes(topic) && isRelated(topic, example))];
};
