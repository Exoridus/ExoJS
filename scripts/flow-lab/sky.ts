import { type Scene } from '@codexo/exojs';
import { Sprite, Texture } from '@codexo/exojs/rendering';

const surface = (scene: Scene, w: number, h: number, paint: (g: CanvasRenderingContext2D) => void) => {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  paint(canvas.getContext('2d')!);

  return scene.track(new Texture(canvas));
};

const halo = (g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) => {
  const grad = g.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, color);
  grad.addColorStop(1, `${color.slice(0, 7)}00`);
  g.fillStyle = grad;
  g.fillRect(x - r, y - r, 2 * r, 2 * r);
};

const panorama = (g: CanvasRenderingContext2D) => {
  let seed = 217;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sky = g.createLinearGradient(0, 0, 0, 1200);
  sky.addColorStop(0, '#061026');
  sky.addColorStop(0.35, '#193663');
  sky.addColorStop(0.55, '#8e668a');
  sky.addColorStop(0.684, '#ffb17a');
  sky.addColorStop(0.7, '#e47859');
  sky.addColorStop(1, '#0c1734');
  g.fillStyle = sky;
  g.fillRect(0, 0, 2000, 1200);
  halo(g, 1560, 315, 750, '#27b3e780');
  halo(g, 1070, 781, 455, '#ffc075ce');

  for (let i = 0; i < 3500; i++) {
    const x = rand() * 2000;
    const y = rand() * 760;
    const r = rand() ** 7 * 1.6 + 0.33;
    g.globalAlpha = rand() * (1 - y / 850);

    if (r > 1.8) {
      halo(g, x, y, r * 9, '#52dfffbd');
    }

    g.fillStyle = '#fffbdd';
    g.fillRect(x, y, r, r);
  }

  g.globalAlpha = 1;
  halo(g, 1350, 426, 438, '#40feff69');

  // The planet and rings are painted in two passes to occlude the far arc.
  const orbit = (front: boolean) => {
    for (let i = 0; i < 23; i++) {
      g.beginPath();
      g.ellipse(1350, 426, 435 + i * 5, 59 + i * 0.68, -0.36, front ? 0 : Math.PI, front ? Math.PI : Math.PI * 2);
      g.lineWidth = i === 7 ? 8 : 1 + rand() * 2;
      g.strokeStyle = i === 7 ? '#fff5cd9c' : '#bdfaff40';
      g.stroke();
    }
  };

  orbit(false);
  g.save();
  g.beginPath();
  g.arc(1350, 426, 296, 0, Math.PI * 2);
  g.clip();
  const globe = g.createRadialGradient(1458, 493, 23, 1458, 493, 415);
  globe.addColorStop(0, '#262756');
  globe.addColorStop(0.65, '#27537c');
  globe.addColorStop(0.92, '#43a4ba');
  globe.addColorStop(0.986, '#9bfff1');
  globe.addColorStop(1, '#fff6b8');
  g.fillStyle = globe;
  g.fillRect(1000, 90, 760, 700);

  for (let i = 0; i < 145; i++) {
    g.beginPath();
    g.ellipse(1320, rand() * 700 + 80, 620, 91, -0.36, 0, Math.PI);
    g.strokeStyle = i % 4 ? '#b4faff0c' : '#2125500d';
    g.lineWidth = rand() * 10;
    g.stroke();
  }

  g.restore();
  orbit(true);

  for (let i = 0; i < 175; i++) {
    const x = rand() * 2000;
    const y = 613 + rand() * 162;
    g.fillStyle = i % 3 ? '#ffc8b320' : '#69528126';
    g.beginPath();
    g.ellipse(x, y, rand() * 154, rand() * 7, 0, 0, Math.PI * 2);
    g.fill();
  }

  // Coastal silhouettes and islands dissolve into the sunset.
  for (let layer = 0; layer < 5; layer++) {
    const ridge = (x: number) =>
      787 +
      layer * 52 +
      Math.sin(0.014 * x + layer * 4) * 27 +
      Math.sin(0.041 * x) * 7 -
      Math.pow(Math.abs(x - 1080) / 1000, 2) * (244 + layer * 18) +
      Math.sin(0.004 * x + layer) * 64;
    const ink = ['#995579', '#6a456b', '#42345b', '#20294b', '#0c1733'][layer]!;
    g.beginPath();
    g.moveTo(0, 1200);

    for (let x = 0; x <= 2000; x += 2) {
      g.lineTo(x, ridge(x) + rand() * 12);
    }

    g.lineTo(2000, 1200);
    g.fillStyle = ink;
    g.fill();

    for (let i = 0; i < 150; i++) {
      const x = rand() * 2000;
      const y = ridge(x) + 12;
      const h = rand() ** 3 * 77 + 7;
      const w = rand() * 19 + 6;
      g.fillStyle = ink;
      g.fillRect(x, y - h, w, h + 12);

      if (h > 60) {
        g.fillRect(x + w / 2, y - h * 1.36, 2, h);
      }

      if (layer < 2) {
        continue;
      }

      for (let j = 0; j < h - 10; j += 7) {
        for (let k = 3; k < w - 2; k += 5) {
          if (rand() > 0.51) {
            continue;
          }

          g.fillStyle = rand() > 0.15 ? '#ffbf6b' : '#9ef2ff';
          g.fillRect(x + k, y - h + j + 4, 2, 3);
        }
      }
    }
  }

  // Foreground suspension cables, navigation beacons and a reflection path.
  g.fillStyle = '#101a32';
  g.fillRect(0, 1009, 2000, 191);

  for (let i = 0; i < 1450; i++) {
    const x = rand() * 2000;
    const y = 1011 + rand() * 191;
    g.globalAlpha = rand() * 0.55;
    g.fillStyle = Math.abs(x - 1120) < rand() * 230 ? '#ff9866' : '#385686';
    g.fillRect(x, y, rand() * 27, 1 + rand() * 3);
  }

  g.globalAlpha = 1;

  for (const x of [140, 320, 1770, 1940]) {
    const y = 685 + Math.sin(x) * 130;
    g.fillStyle = '#081227';
    g.fillRect(x - 12, y, 24, 1200 - y);
    g.fillRect(x - 34, y + 33, 68, 9);
    g.fillRect(x - 2, y - 46, 4, 50);
    halo(g, x, y - 46, 26, '#ff5933');
    g.fillStyle = '#ffe2a9';
    g.fillRect(x - 3, y - 50, 6, 8);

    for (let j = 0; j < 3; j++) {
      g.strokeStyle = '#09132a';
      g.lineWidth = j === 1 ? 4 : 2;
      g.beginPath();
      g.moveTo(x, y + 21 + j * 16);
      g.quadraticCurveTo(x + (x < 1000 ? 1 : -1) * 234, 1000, 1000, 898 + j * 30);
      g.stroke();
    }
  }
};

export const coastline = (scene: Scene) => {
  const background = scene.track(new Sprite(surface(scene, 2000, 1200, panorama))).setAnchor(0.5);
  scene.root.addChild(background);
  const star = surface(scene, 96, 96, g => {
    halo(g, 48, 48, 48, '#99f5ff9c');
    g.fillStyle = '#edffff';
    g.beginPath();
    g.moveTo(48, 13);

    for (const [x, y] of [
      [52, 43],
      [72, 48],
      [52, 53],
      [48, 83],
      [44, 53],
      [24, 48],
      [44, 43],
    ] as const) {
      g.lineTo(x, y);
    }

    g.fill();
  });
  const lamp = surface(scene, 104, 104, g => {
    halo(g, 52, 52, 52, '#ff641caa');
    g.fillStyle = '#ff913a';
    g.fillRect(40, 34, 24, 34);
    g.fillStyle = '#fff5a2';
    g.fillRect(42, 38, 20, 27);
    g.fillStyle = '#e65d18';
    g.fillRect(39, 66, 26, 4);
    g.fillRect(39, 32, 26, 4);
  });
  const air = Array.from({ length: 116 }, (_, i) => {
    const mote = scene.track(new Sprite(i < 52 ? lamp : star)).setAnchor(0.5);
    scene.root.addChild(mote);

    return mote;
  });

  return (time: number, width: number, height: number, zoom: number, warm: number, cold: number) => {
    const scale = Math.max(width / 2000, height / 1200) * (1.08 + 0.16 * (zoom - 1));
    background.setScale(scale).setPosition(width / 2 - Math.max(0, Math.min(350 * scale, 1000 * scale - width / 2)), height / 2);

    for (let i = 0; i < air.length; i++) {
      const sprite = air[i]!;
      const heat = i < 52;
      const speed = (i % 7) * 0.004 + 0.034;
      const f = (i * 0.3123 + time * speed) % 1;
      const x = ((i * 0.618) % 1) * width;
      const blink = 0.58 + 0.42 * Math.cos(i + time * 2);
      const size = height * (0.012 + 0.072 * ((i * 0.754) % 1) ** 4);
      sprite.setPosition(x + Math.sin(i + time) * 18, height * (1.04 - f * 1.2));
      sprite.setScale((size / 96) * (heat ? 1.66 : 1));
      const behindText = width > height && x < width * 0.49 && f > 0.23 && f < 0.7;
      sprite.alpha = (behindText ? 0.25 : 1) * (heat ? warm : blink * (i < 68 ? 0.65 : cold));
      sprite.visible = sprite.alpha > 0.01;
    }
  };
};
