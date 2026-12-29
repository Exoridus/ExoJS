// The asset format contract is declared by Core and restated structurally by
// the build package, which Core is built with. Both must stay interchangeable.

import type * as Core from '@codexo/exojs/assets/formats';
import type * as Build from '@codexo/exojs-build';

type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Expect<T extends true> = T;

export type Contract = [
  Expect<Mutual<Core.AssetFormat, Build.AssetFormat>>,
  Expect<Mutual<Core.AssetImportFormat, Build.AssetImportFormat>>,
  Expect<Mutual<Core.AssetSchemaType, Build.AssetSchemaType>>,
  Expect<Mutual<Core.AssetAnalysis, Build.AssetAnalysis>>,
  Expect<Mutual<Core.AssetAnalysisContext, Build.AssetAnalysisContext>>,
];
