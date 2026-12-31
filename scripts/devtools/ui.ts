import { decode, evidence } from './decode.ts';
import { type Command, profiles, type Resource, type Row, type Sample } from './protocol.ts';

type Child = HTMLElement | string;

const el = (tag: string, cls = '', ...children: Child[]) => {
  const node = document.createElement(tag);
  node.className = cls;
  node.append(...children);

  return node;
};

const button = (label: string, click: () => void, cls = '', pressed?: boolean) => {
  const btn = el('button', cls, label);
  btn.onclick = click;

  if (pressed !== undefined) {
    btn.setAttribute('aria-pressed', String(pressed));
  }

  return btn;
};

const ms = (n: number | null) => (n === null ? 'Unavailable' : `${n.toFixed(2)} ms`);
const signed = (n: number) => (n > 0 ? '+' : '') + n.toFixed(2);
const bytes = (n: number) =>
  Math.abs(n) >= 1048576 ? `${(n / 1048576).toFixed(2)} MiB` : Math.abs(n) >= 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${n} B`;
const stat = (title: Child, value: Child) =>
  el('div', 'line', el('span', '', title), typeof value === 'string' ? el('code', '', value) : value);
const note = (s: string) => el('p', '', s);
const title = (s: string) => el('h3', '', s);
const tools = (...items: Child[]) => el('div', 'tools', ...items);
const group = (...items: Child[]) => el('div', '', ...items);
const modes = ['Object', 'Resources', 'Frame', 'Network', 'Captures'] as const;
type Mode = (typeof modes)[number];
interface Link {
  send: (cmd: Command) => void;
  close: () => void;
}
type Connect = (receive: (data: unknown) => void, disconnect: () => void) => Link;

const save = (samples: Sample[]) => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(samples.map(evidence), null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'exo-frames.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
};

export const mount = (connect: Connect) => {
  const host = document.getElementById('inspector')!;
  let link: Link | undefined;
  let visible = false;
  let last = 0;
  let waiting = false;
  let requested = 0;
  let mode: Mode = 'Object';
  let tree: Row[] = [];
  let resources: Resource[] = [];
  let sample: Sample | undefined;
  let truncated = false;
  let selected = 0;
  let focusedAsset = 0;
  let passIndex = 0;
  const limit = 100;
  let timer: number | undefined;
  let first = 0;
  const rows = new Map<number, Row>();
  const expanded = new Set<number>();
  const parents = new Set<number>();
  const history: Sample[] = [];
  const captures: Sample[] = [];
  const list = el('div', 'scroll');
  const detail = el('section', 'detail');
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = 'Find name or #ID';
  search.setAttribute('aria-label', 'Find object');
  const count = el('small');
  const sidebar = el('aside', '', el('div', 'filter', search, count), list);
  const split = el('div', 'split', sidebar, detail);
  const bar = el('div', 'bar');
  const foot = el('div', 'foot');
  const send = (cmd: Command) => link?.send(cmd);

  const stop = () => {
    clearInterval(timer);
    const previous = link;
    link = undefined;

    if (previous) {
      try {
        previous.send('stop');
      } catch {
        /* Tab already closed. */
      }

      previous.close();
    }

    waiting = false;
    sample = undefined;
    tree = [];
    resources = [];
    rows.clear();
    expanded.clear();
    parents.clear();
    history.length = captures.length = 0;
    selected = focusedAsset = 0;
  };

  const empty = (message: string) => {
    stop();
    host.replaceChildren(el('div', 'empty', el('h2', '', 'ExoJS Inspector'), note(message), button('Reconnect', start, 'primary')));
  };

  const start = () => {
    if (!visible) {
      return;
    }

    stop();
    host.replaceChildren(el('div', 'empty', el('h2', '', 'Connecting to ExoJS…')));
    last = performance.now();
    const current = connect(
      data => {
        if (link !== current) {
          return;
        }

        try {
          const t = decode(data);
          last = performance.now();

          if (t.tree) {
            tree = t.tree;
            resources = t.resources!;
            truncated = !!t.truncated;
            rows.clear();
            parents.clear();

            for (const r of tree) {
              rows.set(r[0], r);
              parents.add(r[1]);
            }

            expanded.add(tree[0]![0]);
            renderTree();
          }

          if (!rows.has(t.sample.selected)) {
            throw new Error('Unknown selection');
          }

          sample = t.sample;
          history.push(sample);

          if (history.length > 60) {
            history.shift();
          }

          if (sample.capture) {
            waiting = false;
            captures.push(sample);

            if (captures.length > 2) {
              captures.shift();
            }

            mode = 'Captures';
          }

          if (selected !== sample.selected) {
            selected = sample.selected;
            focusedAsset = 0;
            passIndex = 0;
            search.value = '';
            reveal(selected);
          }

          if (!host.contains(bar)) {
            host.replaceChildren(bar, split, foot);
          }

          render();
        } catch {
          empty('The runtime returned an invalid trace. Check the bridge version.');
        }
      },
      () => {
        if (current === link) {
          empty('Tab disconnected. Open an opted-in HTTP loopback page and reconnect.');
        }
      },
    );
    link = current;

    const poll = () => {
      if (performance.now() - last > (sample ? 5000 : 12000)) {
        empty('No samples. Start the local demo, check site access and keep the game running.');

        return;
      }

      if (waiting && performance.now() - requested > 4500) {
        waiting = false;
        render();
      }

      send('poll');
    };

    poll();
    timer = window.setInterval(poll, 260);
  };

  const go = (next: Mode) => {
    split.classList.remove('browsing');
    mode = next;
    detail.scrollTop = 0;
    render();
  };

  const select = (id: number) => {
    if (!rows.has(id)) {
      return;
    }

    split.classList.remove('browsing');
    send(`node:${id}` as Command);

    if (id === selected) {
      search.value = '';
      reveal(id);
    }

    go('Object');
  };

  const path = (id: number) => {
    const result: Row[] = [];

    while (id && rows.has(id)) {
      const r = rows.get(id)!;
      result.push(r);
      id = r[1];
    }

    return result.reverse();
  };

  const reveal = (id: number) => {
    for (const [key] of path(id).slice(0, -1)) {
      expanded.add(key);
    }

    first = 0;
    renderTree(true);
    list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  };

  const renderTree = (revealSelection = false) => {
    const query = search.value.toLowerCase().trim();
    const show = new Map<number, number>([[0, 0]]);
    const matches: Row[] = [];

    for (const r of tree) {
      const [id, parent, name] = r;

      if (query) {
        if (`#${id}` === query || name.toLowerCase().includes(query)) {
          matches.push(r);
        }
      } else if (show.has(parent)) {
        matches.push(r);

        if (expanded.has(id)) {
          show.set(id, show.get(parent)! + 1);
        }
      }
    }

    if (revealSelection) {
      first = Math.max(0, matches.findIndex(r => r[0] === selected) - 25);
    }

    count.textContent = (query ? matches.length : tree.length) + (truncated ? '+' : '');
    const frag = document.createDocumentFragment();

    if (first >= matches.length) {
      first = 0;
    }

    if (first > 0) {
      frag.append(
        button(
          'Previous objects',
          () => {
            first = Math.max(0, first - limit);
            renderTree();
            list.scrollTop = 0;
          },
          'more',
        ),
      );
    }

    for (const [id, parent, name, g, peer] of matches.slice(first, first + limit)) {
      const toggle =
        parents.has(id) && !query
          ? button(
              expanded.has(id) ? '▾' : '▸',
              () => {
                if (expanded.has(id)) {
                  expanded.delete(id);
                } else {
                  expanded.add(id);
                }

                renderTree();
                const btn = list.querySelector<HTMLElement>(`[data-key="${id}"] .twist`);
                btn?.focus();
              },
              'twist',
            )
          : el('span', 'twist', g ? '◇' : '·');

      if (toggle.tagName === 'BUTTON') {
        toggle.setAttribute('aria-label', (expanded.has(id) ? 'Collapse ' : 'Expand ') + name);
      }

      const item = button(name, () => select(id), 'name');
      item.title = `${path(id)
        .map(r => r[2])
        .join(' / ')}  #${id}`;
      const row = el('div', `row${id === selected ? ' selected' : ''}`, toggle, item, el('small', '', peer ? `P${peer}` : `#${id}`));
      row.dataset['key'] = String(id);
      row.style.paddingLeft = `${9 + Math.min(7, show.get(parent) ?? 0) * 14}px`;
      frag.append(row);
    }

    if (matches.length > first + limit) {
      frag.append(
        button(
          `Show next ${Math.min(100, matches.length - first - limit)}`,
          () => {
            first += limit;
            list.scrollTop = 0;
            renderTree();
          },
          'more',
        ),
      );
    }

    if (!matches.length) {
      frag.append(el('div', 'empty', 'No matching objects'));
    }

    list.replaceChildren(frag);
  };

  search.oninput = () => {
    first = 0;
    list.scrollTop = 0;
    renderTree();
  };

  search.onkeydown = e => {
    if (e.key === 'Escape') {
      search.value = '';
      reveal(selected);
    }

    if (e.key === 'Enter') {
      list.querySelector<HTMLElement>('.name')?.click();
    }
  };

  const object = (s: Sample, r: Row) => {
    const peer = s.network?.peers[r[4] - 1];
    const users = tree.filter(row => row[3] === r[3]);
    const resourcesLink = button(
      r[3] ? `Geometry #${r[3]}  ›` : 'Browse assets  ›',
      () => {
        focusedAsset = r[3];
        go('Resources');
      },
      'action',
    );

    return el(
      'div',
      'cols',
      group(
        title('Transform'),
        stat('Local X / Y / Z', s.position.map(n => n.toFixed(2)).join('  ')),
        stat('Hierarchy visibility', s.visible ? 'Visible' : 'Hidden'),
        title('Ownership'),
        stat('Mesh data', resourcesLink),
        ...(r[3]
          ? [stat('Material', `#${r[6]}`), stat('Geometry users', String(users.length))]
          : [stat('Direct children', String(tree.filter(x => x[1] === selected).length))]),
      ),
      group(
        title('Render contribution'),
        stat('Source triangles', r[3] ? r[5].toLocaleString() : 'Group'),
        stat(
          'View submissions',
          button(s.passes.length + (s.passes.length === 1 ? ' pass  ›' : ' passes  ›'), () => go('Frame'), 'action'),
        ),
        note('Mesh counts precede culling. Shared batches have no exclusive node cost.'),
        title('Replication'),
        ...(r[4]
          ? [
              stat(
                `Client ${r[4]}`,
                button(peer ? `Tick ${peer.tick}  ›` : 'Disconnected  ›', () => go('Network'), 'action'),
              ),
              stat('Pending inputs', String(peer?.pending ?? 0)),
            ]
          : [note('No network binding on this node.')]),
      ),
    );
  };

  const assets = (s: Sample, r: Row) => {
    const id = focusedAsset || r[3];
    const asset = resources.find(a => a[0] === id);
    const users = tree.filter(row => row[3] === id);
    const sorted = resources.slice().sort((a, b) => b[2] - a[2]);

    return el(
      'div',
      'cols',
      group(
        title('Render targets'),
        ...s.targets.map(([name, w, h, on]) =>
          group(
            stat(`${name} · ${w} × ${h}`, bytes(w * h * 4)),
            on
              ? note('Active view · RGBA8 base level')
              : el('p', 'hint', `${name} still owns its texture while idle. Release the target in the scene when the view is finished.`),
          ),
        ),
        title('Engine estimates'),
        stat('Backend resources', bytes(s.memory)),
        stat('Spatial renderer', bytes(s.spatial)),
        note('Separate accounting scopes. Target estimates exclude depth, padding and mip levels.'),
      ),
      group(
        title('Geometry by source bytes'),
        ...sorted.slice(0, 20).map(a =>
          stat(
            `${a[1]} #${a[0]}`,
            button(
              bytes(a[2]),
              () => {
                focusedAsset = a[0];
                render();
              },
              '',
              id === a[0],
            ),
          ),
        ),
        ...(asset
          ? [
              title(`Geometry #${id} · ${users.length} borrowers`),
              note('The scene owns this geometry. Hiding a borrower keeps the allocation alive.'),
              tools(...users.slice(0, 12).map(u => button(`${u[2]} #${u[0]}`, () => select(u[0])))),
              ...(users.length > 12 ? [note(`First 12 of ${users.length} users.`)] : []),
            ]
          : [note('Select a geometry to reveal its users.')]),
      ),
    );
  };

  const frame = (s: Sample) => {
    const max = Math.max(16.67, ...history.map(v => v.cpu));
    const pass = s.passes[passIndex] ?? s.passes[0];

    return group(
      title(`CPU frame time · last ${history.length} samples`),
      el(
        'div',
        'chart',
        ...history.map(v => {
          const b = el('i', v.cpu > 16.67 ? 'slow' : '');
          b.style.height = `${Math.max(1, (v.cpu / max) * 100)}%`;
          b.title = `#${v.frame} · ${ms(v.cpu)}`;

          return b;
        }),
      ),
      el(
        'div',
        'cols',
        group(
          stat('CPU / frame interval', `${ms(s.cpu)} / ${ms(s.elapsed)}`),
          stat('Backend uploads', bytes(s.uploads)),
          stat('GPU sample', s.gpu === null ? 'Unavailable' : `${ms(s.gpu)} · #${s.gpuFrame}`),
          note(
            s.backend === 'webgl2'
              ? 'WebGL2 timer scope covers the GL stream when enabled.'
              : `WebGPU timers cover render passes when enabled. Encoder passes reported by Core: ${s.encoder ?? 'unavailable'}.`,
          ),
          note('GPU results arrive later. No GPU time is assigned to an individual node or draw.'),
        ),
        group(
          title('Views in submission order'),
          ...s.passes.map(([name, cpu, draws], i) =>
            stat(
              button(
                name,
                () => {
                  passIndex = i;
                  render();
                },
                '',
                pass === s.passes[i],
              ),
              `${ms(cpu)} CPU · ${draws} draws`,
            ),
          ),
          ...(pass
            ? [
                stat('Opaque / shadow / transparent', [pass[3], pass[4], pass[5]].join(' / ')),
                stat('View uploads', bytes(pass[6])),
                note('CPU measures view.render(), including encoding. Compare a capture with the extra view paused.'),
              ]
            : []),
        ),
      ),
    );
  };

  const network = (s: Sample, r: Row) => {
    const n = s.network;

    if (!n) {
      return note('No development transport registered.');
    }

    const peer = r[4];
    const p = n.peers[peer - 1];
    const conf = profiles[n.profile];
    const controls = group(
      title('Network Lab · local simulation'),
      tools(
        ...(['clean', 'mobile', 'burst'] as const).map((cmd, i) =>
          button(['Clean', 'Mobile', 'Burst'][i]!, () => send(cmd), '', n.profile === cmd),
        ),
      ),
      note(
        `One way ${conf.latency} ± ${conf.jitter} ms · ${conf.loss}% loss · ${conf.rate ? `${conf.rate} B/s` : 'uncapped'} · seed ${n.seed}. Profiles restart both peers.`,
      ),
      tools(
        ...(['predict', 'interpolate', 'snap'] as const).map((cmd, i) =>
          button(['Prediction', 'Interpolation', 'Server'][i]!, () => send(cmd), '', n.mode === cmd),
        ),
      ),
      note('Presentation only. Prediction continues in all modes. Interpolation trails by 2.5 ticks.'),
      tools(
        button(n.connected ? 'Disconnect' : 'Reconnect', () => send(n.connected ? 'disconnect' : 'reconnect')),
        ...(p ? [button('Request boost', () => send('boost'), 'action')] : []),
      ),
      stat('Latest probe · lost / copies / late', n.probes.join(' / ')),
      note('Ordered loss adds a retry delay. Only the separate latest probe can reorder or duplicate packets.'),
    );
    const diagnostic = group(title(peer ? `Client ${peer} · ${p?.id ? `session ${p.id}` : 'offline'}` : 'Unbound object'));

    if (!p) {
      diagnostic.append(
        note(peer ? 'Reconnect the local lab to start fresh.' : 'Choose a replicated pilot to inspect its corrections.'),
        tools(
          ...[1, 2]
            .map(i => tree.find(row => row[4] === i))
            .filter(row => !!row)
            .map(row =>
              button(row[2], () => {
                send(`node:${row[0]}`);
              }),
            ),
        ),
      );
    } else {
      diagnostic.append(
        stat('Tick / input / ACK', [p.tick, p.input, p.ack].join(' / ')),
        stat('ACK round trip', ms(p.rtt)),
        stat('Pending / replay / stalls', [p.pending, p.replay, p.stalls].join(' / ')),
        stat('Queued / retries / sent', [p.queued, p.retries, bytes(p.bytes)].join(' / ')),
        title(`Corrections · ${p.corrections}`),
      );

      if (p.last) {
        const [tick, ack, replay, error, boost] = p.last;
        diagnostic.append(
          el(
            'p',
            'hint',
            `${boost ? `The server disallowed boost #${boost}. ` : 'Authoritative state differed. '}Tick ${tick} acknowledged #${ack}. Replaying ${replay} inputs left a ${error.toFixed(1)} unit correction.`,
          ),
        );
      } else {
        diagnostic.append(note('Request boost while predicting. The local pilot accelerates, but the authority limits thrust.'));
      }
    }

    return el('div', 'cols', diagnostic, controls);
  };

  const compare = () => {
    const a = captures[0],
      b = captures[1];

    if (!a) {
      return note('Capture the next rendered frame. The two most recent captures stay here while connected.');
    }

    const summary = (item: Sample, key: string) =>
      group(
        title(`${key} · frame #${item.frame} · node #${item.selected}`),
        stat('CPU / latest GPU', `${ms(item.cpu)} / ${ms(item.gpu)}${item.gpuFrame === null ? '' : ` #${item.gpuFrame}`}`),
        stat('Backend estimate', bytes(item.memory)),
        ...item.passes.map(p => stat(p[0], `${p[2]} draws · ${ms(p[1])} CPU`)),
        stat('Network', item.network?.profile ?? 'Off'),
        ...(item.network?.peers.map((peer, i) =>
          stat(`P${i + 1} · tick / ACK / corrections`, [peer.tick, peer.ack, peer.corrections].join(' / ')),
        ) ?? []),
      );

    return group(
      el(
        'div',
        'cols',
        summary(a, 'A'),
        b ? summary(b, 'B') : group(title('Next capture'), note('Run or pause sonar in the scene, then capture another frame.')),
      ),
      ...(b
        ? [
            el(
              'p',
              'hint',
              `B − A   ·   ${signed(b.cpu - a.cpu)} ms CPU   ·   ${bytes(b.memory - a.memory)} backend   ·   ${b.passes.reduce((v, p) => v + p[2], 0) - a.passes.reduce((v, p) => v + p[2], 0)} spatial draws`,
            ),
          ]
        : []),
      tools(
        button('Export JSON', () => save(captures), 'action'),
        button('Clear', () => {
          captures.length = 0;
          render();
        }),
      ),
      note('Export includes numeric diagnostics and fixed mode names. No node names, URLs, packet bodies or images.'),
    );
  };

  // Keep the actual controls mounted across samples, including keyboard focus and pointer capture.
  const refresh = (parent: HTMLElement, ...next: Child[]) => {
    while (parent.childNodes.length > next.length) {
      parent.lastChild?.remove();
    }

    next.forEach((value, i) => {
      const old = parent.childNodes[i];

      if (!old) {
        parent.append(value);

        return;
      }

      if (typeof value === 'string') {
        if (old.nodeType !== Node.TEXT_NODE) {
          old.replaceWith(value);
        } else if (old.nodeValue !== value) {
          old.nodeValue = value;
        }
      } else if (old instanceof HTMLElement && old.tagName === value.tagName) {
        for (const name of old.getAttributeNames()) {
          if (!value.hasAttribute(name)) {
            old.removeAttribute(name);
          }
        }

        for (const attr of value.attributes) {
          if (old.getAttribute(attr.name) !== attr.value) {
            old.setAttribute(attr.name, attr.value);
          }
        }

        old.onclick = value.onclick;
        refresh(old, ...[...value.childNodes].map(n => (n instanceof HTMLElement ? n : (n.textContent ?? ''))));
      } else {
        old.replaceWith(value);
      }
    });
  };

  const render = () => {
    if (!sample) {
      return;
    }

    const s = sample,
      r = rows.get(selected)!;

    const pick = button(s.picking ? 'Cancel pick' : '⌖  Pick', () => send('pick'), 'pick', s.picking);
    pick.title = 'Select a mesh in the game viewport';
    refresh(
      bar,
      el('strong', 'wide', 'ExoJS'),
      button('Tree', () => split.classList.toggle('browsing'), 'small'),
      pick,
      el('nav', '', ...modes.map(m => button(m, () => go(m), '', m === mode))),
      el('span', 'grow'),
      el('span', 'live', s.backend === 'webgpu' ? 'WebGPU' : 'WebGL2'),
      button(
        waiting ? 'Capturing…' : 'Capture frame',
        () => {
          if (!waiting) {
            waiting = true;
            requested = performance.now();
            send('capture');
            render();
          }
        },
        'primary',
      ),
    );
    const pathBar = el(
      'div',
      'crumb',
      ...path(selected)
        .slice(-5)
        .flatMap(row => [button(row[2], () => select(row[0])), '›']),
    );
    pathBar.lastChild?.remove();
    const content =
      mode === 'Object'
        ? object(s, r)
        : mode === 'Resources'
          ? assets(s, r)
          : mode === 'Frame'
            ? frame(s)
            : mode === 'Network'
              ? network(s, r)
              : compare();
    refresh(
      detail,
      pathBar,
      el(
        'div',
        'flow',
        el('h2', '', mode === 'Object' ? r[2] : mode),
        el('code', 'dim', mode === 'Object' ? `${r[3] ? 'Mesh3D' : 'Node3D'} #${selected}` : `Frame #${s.frame}`),
      ),
      content,
    );
    refresh(
      foot,
      el('span', '', s.picking ? 'Select a mesh in the viewport' : `Live  ·  #${s.frame}`),
      `${ms(s.cpu)} CPU`,
      el('span', '', `${s.passes.reduce((v, p) => v + p[2], 0)} spatial draws`),
      el('span', '', `${bytes(s.memory)} backend est.`),
      el('span', 'grow'),
      el('span', 'wide', `Previous sample ${ms(s.overhead)}`),
    );
  };

  return (shown: boolean) => {
    if (visible === shown) {
      return;
    }

    visible = shown;

    if (shown) {
      start();
    } else {
      stop();
      host.replaceChildren();
    }
  };
};
