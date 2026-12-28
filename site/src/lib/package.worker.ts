import { initialize, ts, TypeScriptWorker } from 'monaco-editor/esm/vs/language/typescript/ts.worker.js';

import { packageSuggestions } from './package-suggestions';

class PackageWorker extends TypeScriptWorker {
  getPackageSuggestions(file: string, offset: number, prefix: string, modules: boolean) {
    return packageSuggestions(ts.typescript, this.getLanguageService(), this.getExtraLibs(), file, offset, prefix, modules);
  }
}

self.onmessage = () => initialize((context, data) => new PackageWorker(context, data));
