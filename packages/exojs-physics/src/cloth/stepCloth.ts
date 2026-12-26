import type { ClothContact } from './ClothContact';
import type { ClothGrid } from './ClothGrid';
import type { SheetArea } from './SheetArea';

export const stepCloth = (g: ClothGrid, contacts: readonly ClothContact[], seconds: number, area: SheetArea | null): void => {
  for (const contact of contacts) {
    contact.sample();
  }

  const count = g.begin(seconds),
    h = seconds / count;

  for (let k = 0; k < count; k++) {
    g.predict(h, (k + 1) / count);

    for (let j = 0; j < g.iterations; j++) {
      let peak = g.solve(h, ((k + j) & 1) !== 0);

      if (area) {
        peak = Math.max(peak, area.solve(h, j === 0));
      }

      for (const contact of contacts) {
        peak = Math.max(peak, contact.solve(g, k, count, j === 0));
      }

      if (g.tolerance > 0 && peak <= g.tolerance) {
        break;
      }
    }

    for (const axis of g.axes) {
      axis.finish(h, g.maxSpeed);
    }
  }

  for (const contact of contacts) {
    contact.commit();
  }
};
