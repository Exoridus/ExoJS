// Page chrome around the canvas: cast, stages, clip list and inspection tools.
import type { Showcase } from '../meridian.js';
import { CAST, GEAR } from './cast.js';
import type { StageName } from './stage.js';
import { PARTS, SIDES } from './view.js';

const STYLE = `
:root{--ink:#15120f;--paper:#efe6d6;--dim:#b9ab96;--line:#efe6d626;--copper:#d98a52;--glass:#15120fc4;font:14px/1.45 "Segoe UI",system-ui,sans-serif;color:var(--paper)}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:#0d0c0b;overflow:hidden}canvas{display:block;position:fixed;inset:0;width:100vw!important;height:100vh!important;touch-action:none}[hidden]{display:none!important}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;padding:.42em .8em;border-radius:3px}button:hover{background:#efe6d61a}button[aria-pressed=true]{background:var(--paper);color:var(--ink)}button:disabled{opacity:.4;cursor:default}:focus-visible{outline:2px solid var(--copper);outline-offset:1px}
header{position:fixed;left:24px;top:20px;display:grid;gap:10px;justify-items:start;text-shadow:0 1px 8px #000a}h1{margin:0;font:400 27px/1 "Palatino Linotype",Palatino,Georgia,serif}
.cast{display:grid;gap:2px;justify-items:start}.cast button{display:grid;grid-template-columns:52px auto auto;gap:8px;align-items:baseline;text-align:left;text-shadow:inherit}.cast button[aria-pressed=true]{text-shadow:none}.cast b{font:400 18px/1.2 "Palatino Linotype",Palatino,Georgia,serif}.cast span{font-size:13px;opacity:.85}.cast kbd{font:11px Consolas,monospace;opacity:.6}
.right{position:fixed;right:20px;top:20px;bottom:20px;display:flex;flex-direction:column;align-items:flex-end;gap:10px;pointer-events:none}.right>*{pointer-events:auto}.row,.stage{display:flex;gap:2px}.row{background:var(--glass);border-radius:5px;padding:3px}.mode{border-left:1px solid var(--line);border-radius:0 3px 3px 0}
.panel,.keys{width:330px;background:var(--glass);border-radius:5px;padding:14px 16px;backdrop-filter:blur(14px);overflow:auto;scrollbar-width:thin;scrollbar-color:#efe6d640 transparent}.panel{flex:0 1 auto;min-height:0}
.keys{display:grid;grid-template-columns:auto 1fr;gap:5px 14px;margin:0;flex:none}.keys dt{color:var(--copper)}.keys dd{margin:0}
section+section{border-top:1px solid var(--line);margin-top:14px;padding-top:12px}h2{margin:0 0 8px;font:400 18px/1.2 "Palatino Linotype",Palatino,Georgia,serif}h3{margin:9px 0 2px;font-size:12px;font-weight:600;color:var(--dim)}
.chips{display:flex;flex-wrap:wrap;gap:2px;margin:0 -6px 6px}.chips button{padding:.22em .55em;font-size:13px}.reset{border:1px solid var(--line);font-size:13px;padding:.3em .7em}.transport{display:flex;gap:10px;align-items:center}.transport button{border:1px solid var(--line);min-width:68px}.transport input{flex:1;min-width:0}input[type=range]{accent-color:var(--copper);height:18px}
.note{margin:6px 0;color:var(--dim);font-size:13px}.slide{display:grid;grid-template-columns:112px 1fr;align-items:center;font-size:13px}.item{display:grid;grid-template-columns:104px 1fr;align-items:center;font-size:13px}.item .chips{margin-bottom:0}
.prompt{position:fixed;left:50%;bottom:11%;transform:translateX(-50%);margin:0;padding:.5em 1.1em;background:var(--glass);border-radius:4px}.stats{position:fixed;left:24px;bottom:16px;margin:0;font:12px/1.5 Consolas,monospace;color:var(--paper);background:var(--glass);border-radius:4px;padding:5px 9px;white-space:pre}
.load{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);display:flex;gap:12px;align-items:center;background:var(--glass);padding:.6em 1.2em;border-radius:4px}.load i{width:14px;height:14px;border-radius:50%;border:2px solid var(--line);border-top-color:var(--copper);animation:turn 1s linear infinite}@keyframes turn{to{transform:rotate(1turn)}}
.motion{align-items:center;margin:0}.motion span{font-size:12px;opacity:.75;padding-right:.5em;text-transform:none}.stats:empty{display:none}.booting header,.booting .right,.booting .prompt{visibility:hidden}.bare header,.bare .right,.bare .prompt,.bare .stats,.bare .load{display:none}@media (prefers-reduced-motion:reduce){.load i{animation-duration:4s}}@media (max-width:760px){.panel,.keys{width:min(330px,calc(100vw - 40px))}.cast span,.cast kbd{display:none}.row{flex-wrap:wrap;justify-content:flex-end}.right{left:40%}}
.tools{position:fixed;top:10px;right:10px;z-index:2;background:var(--glass);min-height:40px}
.bare .tools,.booting .tools{display:none}
.tools[aria-expanded=false]~header,.tools[aria-expanded=false]~.right,.tools[aria-expanded=false]~.stats{display:none}
.right{top:60px}.stats{pointer-events:none}
@media (max-width:820px),(max-height:520px){
  header{top:12px;left:8px;max-width:calc(100vw - 110px);max-height:42vh;overflow:auto;gap:4px}
  .cast{display:flex;flex-wrap:wrap;background:var(--glass)}.cast button{display:block;min-height:36px}
  .cast span,.cast kbd,.stats,h1{display:none}
  .right{left:8px;top:45vh;right:8px;bottom:8px;overflow:auto;align-items:stretch}
  .row,.stage{flex-wrap:wrap;justify-content:center}.panel,.keys{width:100%;flex:none}
  .prompt{font-size:12px;width:max-content;max-width:88vw;text-align:center;pointer-events:none;bottom:4%}
  .tools[aria-expanded=true]~.prompt{display:none}
}
`;

type Props<K extends keyof HTMLElementTagNameMap> = Partial<HTMLElementTagNameMap[K]> & { data?: Record<string, string> };

const make = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props<K> = {},
  ...children: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] => {
  const e = Object.assign(document.createElement(tag), props);

  for (const [k, v] of Object.entries(props.data ?? {})) {
    (e.dataset as DOMStringMap)[k] = v;
  }

  e.append(...children.filter(c => c !== null && c !== undefined));

  return e;
};

const GROUPS: Array<[string, RegExp]> = [
  ['Standing', /^(idle|crouch_idle|threat|nod)/],
  ['Walking', /^(walk|crouch_[fblr])/],
  ['Running', /^(run|sprint)/],
  ['Turning', /^turn/],
  ['Air', /^jump/],
  ['Traversal', /^(climb|roll)/],
  ['Interaction', /^(interact|pick_up|kneel|throw|grip)/],
  ['Fighting', /^(strike|chop|block)/],
  ['Damage', /^(hit|knock|death|get_up)/],
];
export const MODES = ['Final image', 'Base colour', 'Normals', 'Roughness', 'Occlusion', 'Skin, metal, cloth', 'Geometry', 'Light only'];
const KEYS = [
  ['Click', 'look around with the mouse'],
  ['Esc', 'release the mouse'],
  ['Right mouse, drag', 'look around without locking'],
  ['Wheel', 'zoom'],
  ['R', 'reset the view'],
  ['Middle mouse, drag', 'raise or lower the free view'],
  ['W A S D', 'move'],
  ['Shift', 'sprint'],
  ['X', 'walk or run'],
  ['C', 'crouch'],
  ['Space', 'jump, climb a ledge'],
  ['Click or J', 'strike once the mouse is locked, repeat for a chain'],
  ['K', 'guard'],
  ['Q', 'roll or dash'],
  ['F', 'light a fire, interact'],
  ['E', 'draw or stow equipment'],
  ['L', 'raise the lantern'],
  ['G', 'take a hit'],
  ['H', 'collapse, move to get up'],
  ['1 2 3', 'change character'],
  ['V', 'free or following view'],
  ['B', 'other finish for Ixa'],
  ['M', 'other movement for Ixa'],
  ['Tab', 'inspect'],
];
const pretty = (n: string): string =>
  n
    .replace(
      /^(walk|run|sprint|crouch|turn)_([fblr])(?=_|$)/,
      (_: string, g: string, d: string) => `${g} ${({ f: 'forward', b: 'back', l: 'left', r: 'right' } as Record<string, string>)[d]}`,
    )
    .replace(/_/g, ' ');

export class Panel {
  private readonly show: Showcase;
  private readonly $: {
    cast: HTMLElement;
    stage: HTMLElement;
    mode: HTMLButtonElement;
    help: HTMLButtonElement;
    keys: HTMLDListElement;
    prompt: HTMLParagraphElement;
    load: HTMLDivElement;
    stats: HTMLParagraphElement;
    panel: HTMLElement;
    motion: HTMLElement;
  };
  private readonly elements: HTMLElement[];
  private said: string | null = null;
  private scrub?: HTMLInputElement;
  private play?: HTMLButtonElement;

  constructor(show: Showcase) {
    this.show = show;
    const $ = (this.$ = {} as Panel['$']);
    $.cast = make(
      'nav',
      { className: 'cast', ariaLabel: 'Characters' },
      ...Object.entries(CAST).map(([id, c], i) =>
        make(
          'button',
          { data: { id }, onclick: () => show.attempt(show.select(id)) },
          make('b', {}, c.title),
          make('span', {}, c.role),
          make('kbd', {}, String(i + 1)),
        ),
      ),
    );
    $.stage = make(
      'nav',
      { className: 'stage', ariaLabel: 'Places' },
      ...[
        ['court', 'Courtyard'],
        ['dusk', 'Dusk'],
        ['studio', 'Studio'],
        ['inspect', 'Neutral light'],
      ].map(([id, t]) => make('button', { data: { id }, onclick: () => show.attempt(show.setStage(id as StageName)) }, t)),
    );
    $.mode = make('button', { className: 'mode', onclick: () => show.setInspect(!show.inspect) }, 'Inspect');
    $.help = make('button', { className: 'mode', onclick: () => $.keys.toggleAttribute('hidden') }, 'Controls');
    $.keys = make('dl', { className: 'keys', hidden: true }, ...KEYS.flatMap(([k, t]) => [make('dt', {}, k), make('dd', {}, t)]));
    $.prompt = make('p', { className: 'prompt', hidden: true });
    $.load = make('div', { className: 'load' }, make('i'), make('span', {}, 'Loading'));
    $.stats = make('p', { className: 'stats' });
    $.panel = make('aside', { className: 'panel', hidden: true });
    $.motion = make('nav', { className: 'chips motion', ariaLabel: 'Movement', hidden: true });
    const style = make('style', { textContent: STYLE });
    const tools = make('button', { className: 'tools', ariaExpanded: 'false' }, 'Cast & tools');

    tools.onclick = () => {
      const open = tools.ariaExpanded !== 'true';
      tools.ariaExpanded = String(open);
      tools.textContent = open ? 'Close' : 'Cast & tools';
    };

    this.elements = [
      style,
      tools,
      make('header', {}, make('h1', {}, 'Meridian'), $.cast, $.motion),
      make('div', { className: 'right' }, make('div', { className: 'row' }, $.stage, $.mode, $.help), $.keys, $.panel),
      $.prompt,
      $.stats,
      $.load,
    ];
    document.body.append(...this.elements);
  }

  destroy(): void {
    for (const element of this.elements) {
      element.remove();
    }

    document.body.classList.remove('booting', 'bare', 'inspecting');
  }

  loading(text: string | null): void {
    // Without a stage there are no players, which every control of the panel relies on.
    this.$.panel.inert = this.show.changing || !this.show.stage;

    if (!text && this.show.booting) {
      return;
    }

    this.$.load.hidden = !text;
    (this.$.load.firstChild as HTMLElement).hidden = false;

    if (text) {
      this.$.load.lastChild!.textContent = text;
    }
  }

  failed(text: string): void {
    this.loading(text);
    (this.$.load.firstChild as HTMLElement).hidden = true;
  }

  prompt(text: string | null): void {
    if (this.said === text) {
      return;
    }

    this.said = text;
    this.$.prompt.hidden = !text;
    this.$.prompt.textContent = text ?? '';
  }

  stats(text: string): void {
    this.$.stats.textContent = text;
  }

  refresh(): void {
    const s = this.show,
      $ = this.$,
      f = s.figure;

    for (const b of $.cast.children as HTMLCollectionOf<HTMLElement>) {
      b.ariaPressed = String(b.dataset.id === s.current);
    }

    for (const b of $.stage.children as HTMLCollectionOf<HTMLElement>) {
      b.ariaPressed = String(b.dataset.id === s.stageName);
    }

    const sets = f?.info.motions;
    $.motion.hidden = !sets;

    if (sets) {
      $.motion.replaceChildren(
        make('span', {}, 'Movement'),
        ...Object.entries(sets).map(([k, m]) =>
          make('button', { ariaPressed: String(k === (f.motion ?? f.info.motion)), onclick: () => s.setMotion(f.id, k) }, m.title),
        ),
      );
    }

    if (s.inspect && !document.body.classList.contains('inspecting')) {
      const tools = this.elements.find(element => element.classList.contains('tools'));

      if (tools instanceof HTMLButtonElement && tools.ariaExpanded === 'false') {
        tools.click();
      }
    }

    $.mode.ariaPressed = String(s.inspect);
    $.panel.hidden = !s.inspect;
    document.body.classList.toggle('inspecting', s.inspect);

    if (!s.inspect || !f) {
      return;
    }

    const section = (title: string, ...c: Array<Node | null>) => make('section', {}, make('h2', {}, title), ...c),
      choice = <T>(list: Array<readonly [T, string]>, value: T | null, set: (value: T) => void) =>
        make(
          'div',
          { className: 'chips' },
          ...list.map(([v, t]) =>
            make(
              'button',
              {
                ariaPressed: String(v === value),
                onclick: () => {
                  set(v);
                  this.refresh();
                },
              },
              t,
            ),
          ),
        );
    const slider = (t: string, value: number, set: (value: number) => void, max = 1) =>
      make(
        'label',
        { className: 'slide' },
        make('span', {}, t),
        make('input', {
          type: 'range',
          min: '0',
          max: String(max),
          step: '0.01',
          value: String(value),
          oninput: e => set(+(e.target as HTMLInputElement).value),
        }),
      );
    const names = [...f.clips.keys()].filter(n => n !== 'grip'),
      groups = GROUPS.map(([t, r]): [string, string[]] => [t, names.filter(n => r.test(n))]).filter(([, l]) => l.length),
      c = s.clip === null ? undefined : f.clips.get(s.clip);
    this.scrub = make('input', {
      type: 'range',
      min: '0',
      max: '1',
      step: '0.001',
      value: '0',
      disabled: !c,
      ariaLabel: 'Clip position',
      oninput: e => {
        s.halted = true;
        s.seek = +(e.target as HTMLInputElement).value;
        this.play!.textContent = 'Play';
      },
    });
    this.play = make(
      'button',
      {
        disabled: !c,
        onclick: () => {
          s.halted = !s.halted;
          s.seek = null;
          this.play!.textContent = s.halted ? 'Play' : 'Pause';

          if (!s.halted) {
            s.preview(s.clip);
          }
        },
      },
      s.halted ? 'Play' : 'Pause',
    );
    const kept = $.panel.scrollTop;
    $.panel.replaceChildren(
      section(
        'View',
        choice(
          Object.entries(PARTS).map(([k, [t]]): [string, string] => [k, t]),
          null,
          v => s.rig.frame(s.player!, v),
        ),
        choice(
          Object.entries(SIDES).map(([k, [t]]): [string, string] => [k, t]),
          null,
          v => {
            s.rig.orbit.yaw = s.player!.heading + SIDES[v][1];
          },
        ),
        choice(
          [
            [false, 'Looks ahead'],
            [true, 'Looks at you'],
          ],
          s.eyeContact,
          v => {
            s.eyeContact = v;
          },
        ),
        make('button', { className: 'reset', onclick: () => s.rig.reset(s.player!) }, 'Reset the view'),
      ),
      section(
        'Animation',
        make('div', { className: 'transport' }, this.play, this.scrub),
        make(
          'p',
          { className: 'note' },
          c
            ? `${pretty(s.clip!)}, ${c.seconds.toFixed(2)} s${c.extras.loop ? ', loop' : ''}${c.extras.speed ? `, ${c.extras.speed.toFixed(2)} m/s` : ''}`
            : 'Live controller. Pick a clip to preview it.',
        ),
        choice(
          [
            [1, 'Full speed'],
            [0.5, 'Half'],
            [0.2, 'Slow'],
          ],
          s.speed,
          v => {
            s.speed = v;
          },
        ),
        make(
          'div',
          { className: 'clips' },
          ...groups.flatMap(([t, l]) => [
            make('h3', {}, t),
            choice(
              l.map(n => [n, pretty(n)]),
              s.clip,
              n => s.preview(n === s.clip ? null : n),
            ),
          ]),
        ),
      ),
      section(
        'Surface',
        f.info.finishes
          ? choice<string | null>(
              [[null, f.info.finishName ?? 'Standard'], ...Object.entries(f.info.finishes).map(([k, v]): [string, string] => [k, v.title])],
              s.finishes[f.id] ?? null,
              v => {
                this.loading('Loading finish');
                s.attempt(s.setFinish(f.id, v));
              },
            )
          : null,
        choice(
          MODES.map((t, i) => [i, t]),
          s.surface,
          v => s.setSurface(v),
        ),
        slider(
          'Skin scattering',
          s.shading[0],
          v => {
            s.shading[0] = v;
            s.applyShading();
          },
          2,
        ),
        slider(
          'Cloth fuzz',
          s.shading[1],
          v => {
            s.shading[1] = v;
            s.applyShading();
          },
          2,
        ),
        slider(
          'Normal strength',
          s.shading[2],
          v => {
            s.shading[2] = v;
            s.applyShading();
          },
          2,
        ),
      ),
      section(
        'Structure',
        choice(
          [
            [false, 'Skin only'],
            [true, 'Show joints'],
          ],
          s.skeleton.node.visible,
          v => {
            s.skeleton.node.visible = v;
          },
        ),
        choice(
          [
            [null, 'Automatic detail'],
            [0, 'LOD 0'],
            [1, 'LOD 1'],
            [2, 'LOD 2'],
          ],
          s.level,
          v => {
            s.level = v;
          },
        ),
      ),
      ...(f.info.gear.length
        ? [
            section(
              'Equipment',
              ...f.info.gear.map(id =>
                id === 'pack'
                  ? make(
                      'div',
                      { className: 'item' },
                      make('span', {}, 'Backpack'),
                      choice(
                        [
                          [true, 'Worn'],
                          [false, 'Off'],
                        ],
                        !f.hidden.has('pack'),
                        v => f.show('pack', v),
                      ),
                    )
                  : make(
                      'div',
                      { className: 'item' },
                      make('span', {}, GEAR[id].title),
                      choice<'held' | 'stowed' | 'off' | 'loose'>(
                        [
                          ['held', 'In hand'],
                          ['stowed', 'Stowed'],
                          ['off', 'Off'],
                        ],
                        f.gear.get(id)?.node.visible ? f.gear.get(id)!.place : 'off',
                        v => s.setGear(f, id, v),
                      ),
                    ),
              ),
            ),
          ]
        : []),
      ...(f.faces.length
        ? [
            section(
              'Face',
              ...[
                ['smile', 'Smile'],
                ['frown', 'Frown'],
                ['brow_up', 'Brows up'],
                ['brow_down', 'Brows down'],
                ['squint', 'Squint'],
              ].map(([k, t]) =>
                slider(t, f.expression[k], v => {
                  f.expression[k] = v;
                }),
              ),
            ),
          ]
        : []),
    );
    $.panel.scrollTop = kept;
  }

  progress(u: number): void {
    if (this.scrub && document.activeElement !== this.scrub) {
      this.scrub.value = String(u);
    }
  }
}
