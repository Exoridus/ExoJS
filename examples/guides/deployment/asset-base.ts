// #region guide:asset-base
export const assetBaseFor = (base: string): string => {
  const deploymentBase = new URL(base, document.baseURI);

  return new URL('assets/', deploymentBase).href;
};
// #endregion guide:asset-base
