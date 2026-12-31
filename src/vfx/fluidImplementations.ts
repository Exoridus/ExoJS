// Register at construction so the default solver never imports optional shader programs.
export const pressureSolvers = new WeakSet<object>();
export const scalarTransports = new WeakSet<object>();
