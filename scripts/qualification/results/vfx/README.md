# VFX qualification evidence

The optional native VFX implementation is delivered through [Draft PR #1276](https://github.com/Exoridus/ExoJS/pull/1276), targeting v0.22 on published `next`.

| Evidence                                                                         | Source and meaning                                                                                                              |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [Published-next integration](integration-bcd9e1b8/README.md)                     | Current Core baseline `bcd9e1b8`; public source candidate `5e6b6e69`, successful complete CI and 30 completed software profiles |
| [Current complete-scene performance](integration-bcd9e1b8/performance/README.md) | Raw observations, all 30 derived cells, active devices, launch settings and integrity index                                     |
| [Historical performance](performance/README.md)                                  | Original `4b3e6e0` baseline and original source references; failures and later successful invocations remain distinct           |
| [Historical bundle comparison](bundles.json)                                     | Original baseline comparison; current-base bundles are inside the integration directory                                         |
| [Exact source recovery](SOURCE-PROVENANCE.md)                                    | Original local commit metadata, tree-identical published snapshots and recovery commands                                        |

The original performance and bundle results have not been reassigned to the new integration source. Source stamps, Git trees, commit references, served-file hashes and adapter identities describe different parts of provenance; read them together. Software measurements do not certify a physical GPU or establish a backend ranking. Later evidence-only PR descendants must pass their own required exact-head CI.
