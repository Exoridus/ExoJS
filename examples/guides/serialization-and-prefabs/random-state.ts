import { Random, type RandomState } from '@codexo/exojs/math';

// #region guide:random-save
interface SimulationSave {
  readonly version: 1;
  readonly draws: number;
  readonly random: RandomState;
}

class Simulation {
  private readonly random = new Random(42);
  private draws = 0;

  public draw(): number {
    this.draws++;

    return this.random.next();
  }

  public save(): SimulationSave {
    return { version: 1, draws: this.draws, random: this.random.captureState() };
  }

  public load(save: SimulationSave): void {
    if (save.version !== 1 || !Number.isSafeInteger(save.draws) || save.draws < 0) {
      throw new Error('Unsupported simulation save');
    }

    this.random.restoreState(save.random);
    this.draws = save.draws;
  }
}

const original = new Simulation();

original.draw();
const saved = JSON.stringify(original.save());
const restored = new Simulation();

restored.load(JSON.parse(saved));
console.assert(original.draw() === restored.draw());
// #endregion guide:random-save
