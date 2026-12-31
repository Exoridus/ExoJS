import { AabbTreeBroadPhase } from '#physics/2d/broadphase/AabbTreeBroadPhase';
import type { CandidatePair } from '#physics/2d/broadphase/BroadPhase';
import type { Collider } from '#physics/2d/Collider';
import { ContactGraph } from '#physics/2d/ContactGraph';
import type { ContactModifier } from '#physics/2d/ContactModifier';
import type { ContactSolvedEvent } from '#physics/2d/ContactSolvedEvent';
import type { SpatialIndex } from '#physics/2d/query/SpatialIndex';
import { ContactSolver } from '#physics/2d/solver/ContactSolver';

import type { PhysicsBackend } from './PhysicsBackend';

/**
 * The native, dependency-free backend: a dynamic-AABB-tree {@link AabbTreeBroadPhase}
 * feeding the {@link ContactGraph} that diffs touching pairs into events. The
 * dynamics solver plugs in here in a later phase without changing the frontend.
 */
export class NativePhysicsBackend implements PhysicsBackend {
  public readonly contactGraph = new ContactGraph();

  private readonly _broadPhase = new AabbTreeBroadPhase();
  private readonly _solver = new ContactSolver();
  private readonly _pairs: CandidatePair[] = [];

  public readonly spatialIndex: SpatialIndex = this._broadPhase;

  public get candidatePairs(): readonly CandidatePair[] {
    return this._pairs;
  }

  public detect(colliders: readonly Collider[]): void {
    this._broadPhase.computePairs(colliders, this._pairs);
    this.contactGraph.update(this._pairs);
  }

  public applyContactModifier(modifier: ContactModifier): void {
    this.contactGraph.applyModifier(modifier);
  }

  public prepareSolve(h: number, contactHertz: number, dampingRatio: number): void {
    this._solver.prepare(this.contactGraph.solidContacts, h, contactHertz, dampingRatio);
  }

  public warmStart(): void {
    this._solver.warmStart();
  }

  public solveVelocities(useBias: boolean): void {
    this._solver.solveVelocities(useBias);
  }

  public applyRestitution(): void {
    this._solver.applyRestitution();
  }

  public captureSolvedContacts(step: Seconds, output: ContactSolvedEvent[]): void {
    this._solver.captureSolvedContacts(step, output);
  }

  public removeCollider(collider: Collider): void {
    this.contactGraph.removeCollider(collider);
    this._broadPhase.removeCollider(collider);
  }

  public destroy(): void {
    this.contactGraph.clear();
    this._solver.clear();
    this._pairs.length = 0;
    this._broadPhase.destroy();
  }
}
import type { Seconds } from '#core/units';
